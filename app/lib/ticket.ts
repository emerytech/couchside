/**
 * Short-lived scoped authorization for native image loaders and file uploads.
 *
 * The app pins its own socket for the API/WS, but the platform <Image> loader
 * (cover art) cannot pin a self-signed cert. So on
 * a `secure` box the app mints a ticket over the ALREADY-PINNED channel (agent
 * POST /api/ticket) and passes it as ?ticket= on those requests — the real bearer
 * token never rides those cleartext URLs. A ticket grants only cover reads
 * (multi-use, short TTL) or one upload (single-use); it can't drive the box.
 * File uploads now use a dedicated pinned HTTPS native module as well: their
 * tickets retain least authority, and their payloads are encrypted. The image
 * loader remains a separate HTTP path; a ticket alone is not encryption.
 *
 * Plaintext boxes keep ?token= (there is no TLS to protect anyway). Imports only
 * the fast-glob-safe boxTransport boundary — no native package at module load.
 */
import { pinnedRequest } from './boxTransport.ts';

type Conn = {
  host: string;
  port: number;
  token: string;
  secure?: boolean;
  tlsPort?: number;
  pinModulus?: string;
};

function canPin(c: Conn): c is Conn & { tlsPort: number; pinModulus: string } {
  return !!(c.secure && c.tlsPort && c.pinModulus);
}

const imageCache = new Map<string, { ticket: string; exp: number }>();
const inflight = new Set<string>();

const keyOf = (host: string, port: number, pairing = ''): string => `${pairing}|${host}:${port}`;
const imageListeners = new Set<() => void>();

// Subscribers read only the snapshot for their current pairing and resolved host.
export function subscribeImageTickets(listener: () => void) {
  imageListeners.add(listener);
  return () => { imageListeners.delete(listener); };
}

/** The current valid multi-use image ticket for this box, or null. Synchronous —
 *  callers read it inline for an <Image> uri and fall back to the text card when
 *  it's null (the first ~second on a fresh secure box, before the mint lands). */
export function getImageTicket(host: string, port: number, pairing = ''): string | null {
  const e = imageCache.get(keyOf(host, port, pairing));
  return e && e.exp > Date.now() ? e.ticket : null;
}

/** Keep a fresh multi-use image ticket warm for a secure box (fire-and-forget).
 *  No-ops when one is still valid (>1min left) or a mint is already in flight. */
export function ensureImageTicket(c: Conn, host: string, pairing = '', request = pinnedRequest): void {
  if (!canPin(c)) return;
  const k = keyOf(host, c.port, pairing);
  const e = imageCache.get(k);
  if (e && e.exp > Date.now() + 60_000) return;
  if (inflight.has(k)) return;
  inflight.add(k);
  request(host, c.tlsPort, c.pinModulus, { method: 'POST', path: '/api/ticket', token: c.token })
    .then((r) => {
      if (r.status !== 200) return;
      const j = JSON.parse(r.body || '{}');
      if (typeof j.ticket === 'string' && j.ticket) {
        const ttl = typeof j.ttl === 'number' ? j.ttl : 300;
        // Expire our copy 30s early so we never present a ticket the box just dropped.
        imageCache.set(k, { ticket: j.ticket, exp: Date.now() + ttl * 1000 - 30_000 });
        imageListeners.forEach(listener => listener());
      }
    })
    .catch(() => {})
    .finally(() => {
      inflight.delete(k);
    });
}

/** Mint a fresh SINGLE-USE upload ticket over the pinned channel. Null on failure
 *  (not pinnable, or the pinned request failed). The caller FAILS CLOSED on null
 *  for a secure box — it never degrades to a cleartext token header (KI-096). */
export async function mintUploadTicket(
  c: Conn, host: string, request = pinnedRequest,
): Promise<string | null> {
  if (!canPin(c)) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await request(host, c.tlsPort, c.pinModulus, {
        method: 'POST',
        path: '/api/ticket?once=1',
        token: c.token,
      });
      if (r.status !== 200) return null;
      const j = JSON.parse(r.body || '{}');
      return typeof j.ticket === 'string' && /^[0-9a-f]{32}$/i.test(j.ticket) ? j.ticket : null;
    } catch (error) {
      // A phone's file picker can outlive the pooled socket. The transport has
      // already discarded that socket; retry once and re-verify the saved pin.
      // Minting only creates an expiring ticket: no file or control command has
      // been sent. Never retry the upload POST itself, or trust/auth failures.
      if (attempt === 0 && error instanceof Error && error.name === 'PinnedSocketClosedError') continue;
      return null;
    }
  }
  return null;
}
