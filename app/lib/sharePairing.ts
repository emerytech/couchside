import type { ConnSettings, Ping } from './api';
import type { Box } from './settings';
import { connFromBox, connIsPinned } from './boxConn.ts';
import { buildPairLink } from './pairLink.ts';

export function needsVerifiedShare(box: Box): boolean {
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
): Promise<string | null> {
  if (!needsVerifiedShare(box)) return buildPairLink(box);
  const conn = connFromBox(box);
  if (!connIsPinned(conn)) return null;
  try {
    const live = await ping(conn);
    if (live.ok !== true || live.config_ok === false || live.tls_port !== conn.tlsPort ||
        typeof live.tls_fp !== 'string' || !/^[0-9a-f]{64}$/i.test(live.tls_fp)) return null;
    return buildPairLink({ ...box, fp: live.tls_fp, lastIp: live.ip || box.lastIp });
  } catch {
    return null;
  }
}
