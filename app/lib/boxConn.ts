import type { ConnSettings } from './api';
import type { Box } from './settings';

// A re-pair can replace the credentials in place. Give each pairing a
// process-local poll key, never including a token or pin in a key or in storage.
// Metadata-only writes inherit the old key (e.g. learning lastSeen).
const pairingKeys = new WeakMap<Box, string>();
let sequence = 0;
export function pairingKey(box: Box): string {
  let key = pairingKeys.get(box);
  if (!key) {
    key = 'pairing-' + ++sequence;
    pairingKeys.set(box, key);
  }
  return key;
}

/** Invalidate host-specific controller data without touching unrelated caps.
 * A replacement host may reuse the same LAN name as the old pairing. */
export function forgetControllerState(box: Box): Box {
  const next = { ...box };
  delete next.steamControllerSeen;
  if (next.caps?.controller_menu !== undefined) {
    next.caps = { ...next.caps };
    delete next.caps.controller_menu;
  }
  return next;
}

export function patchBox(box: Box, patch: Partial<Omit<Box, 'id'>>, expectedKey?: string): Box | null {
  if (expectedKey !== undefined && expectedKey !== pairingKey(box)) return null;
  const next = { ...box, ...patch };
  if (next.host === box.host && next.port === box.port && next.token === box.token &&
      next.secure === box.secure && next.tlsPort === box.tlsPort &&
      next.pinModulus === box.pinModulus && next.fp === box.fp) {
    pairingKeys.set(next, pairingKey(box));
  } else {
    return forgetControllerState(next);
  }
  return next;
}

/**
 * The fields `connFromBox` reads off a stored box. A structural subset so this
 * module stays free of react-native / expo imports and runs in the bare-Node
 * strip-types test glob (a type-only import of ConnSettings is erased at build).
 */
export type BoxConnFields = ConnSettings;

/**
 * Turn a stored box into the ConnSettings the API layer expects, ALWAYS carrying
 * the TLS pin fields (secure / tlsPort / pinModulus).
 *
 * Hand-rolling `{ host, port, token, lastIp }` at a call site drops those three,
 * and `attempt()` (api.ts) gates the pinned transport on all three being present
 * — so an authed request to a securely-paired box silently falls to the plaintext
 * `fetch` path and puts `Authorization: Bearer <token>` on the wire in cleartext
 * (KI-096; found leaking on the Fleet tab's status poll and RemotePowerBar's
 * wol-relay). Every UI path that turns a box into a conn MUST use this, so the
 * pin fields can never be forgotten again. `fp` is intentionally omitted: it is
 * not in ConnSettings and `pinModulus` is the load-bearing pin (see boxTls.ts).
 */
export function connFromBox(box: BoxConnFields): ConnSettings {
  return {
    host: box.host,
    port: box.port,
    token: box.token,
    lastIp: box.lastIp,
    secure: box.secure,
    tlsPort: box.tlsPort,
    pinModulus: box.pinModulus,
  };
}

/**
 * True when this conn will drive the pinned TLS transport (bearer token stays off
 * the wire). The exact gate `attempt()` uses; exported so a test can assert a
 * securely-paired box never produces a conn that would send the token in the
 * clear.
 */
export function connIsPinned(conn: ConnSettings): boolean {
  return !!(conn.secure && conn.pinModulus && conn.tlsPort);
}

/** Test the edited address, never a cached fallback. Keep the existing pairing
 * pin and refuse an incomplete secure pairing before sending a credential. */
export function connectionForTest(
  box: BoxConnFields & { fp?: string },
  draft: Pick<ConnSettings, 'host' | 'port' | 'token'>,
): ConnSettings | null {
  if ((box.secure || box.fp || box.pinModulus || box.tlsPort != null) && !connIsPinned(box)) return null;
  return { ...connFromBox(box), ...draft, lastIp: undefined, token: draft.token || box.token };
}
