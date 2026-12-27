import type { ConnSettings, Ping } from './api';
import type { Box } from './settings';
import { connFromBox, connIsPinned } from './boxConn.ts';
import { buildPairLink } from './pairLink.ts';

export type SharedPairing =
  | { state: 'ready'; url: string }
  | { state: 'offline' | 'unverified' | 'manual' };

function needsVerifiedShare(box: Box): boolean {
  return !!box.secure || box.pinModulus !== undefined || box.tlsPort !== undefined || box.fp !== undefined;
}

/**
 * A changed LAN address can cause the same agent key to re-sign its certificate.
 * Read the current fingerprint over the saved pinned connection on every share.
 * Never replace the saved key or fall back to an old fingerprint on error.
 */
export async function sharePairingLink(
  box: Box,
  ping: (conn: ConnSettings) => Promise<Ping>,
): Promise<SharedPairing> {
  if (!needsVerifiedShare(box)) {
    const url = buildPairLink(box);
    return url ? { state: 'ready', url } : { state: 'manual' };
  }
  const conn = connFromBox(box);
  if (!connIsPinned(conn)) return { state: 'unverified' };
  let live: Ping;
  try {
    live = await ping(conn);
  } catch (err) {
    // The transport also reports a changed key as unreachable, with a repair hint.
    const hint = (err as { hint?: unknown } | null)?.hint;
    return { state: hint === 'repair' || hint === 'secure_down' ? 'unverified' : 'offline' };
  }
  if (live?.ok !== true || live.app !== 'couchside-agent' ||
      live.config_ok === false || live.tls_port !== conn.tlsPort ||
      typeof live.tls_fp !== 'string' || !/^[0-9a-f]{64}$/i.test(live.tls_fp)) {
    return { state: 'unverified' };
  }
  const url = buildPairLink({ ...box, fp: live.tls_fp, lastIp: live.ip || box.lastIp });
  return url ? { state: 'ready', url } : { state: 'unverified' };
}
