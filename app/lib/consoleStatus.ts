import type { ApiError, Status } from './api.ts';
import type { PollState } from '../hooks/usePoll.ts';

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function hasLoadAndDisks(raw: Status): boolean {
  return Array.isArray(raw.load) && finite(raw.load[0]) && Array.isArray(raw.disks) &&
    raw.disks.every(d => d && typeof d.mount === 'string' && finite(d.used_gb) &&
      finite(d.total_gb) && finite(d.pct));
}

function hasAgentIdentity(raw: Status): boolean {
  return typeof raw.hostname === 'string' && raw.hostname.trim().length > 0 &&
    typeof raw.agent_version === 'string' && raw.agent_version.trim().length > 0 &&
    finite(raw.time) && finite(raw.uptime_s);
}

/** Validate the core values Console dereferences. CPU/OS metadata is optional
 * in the protocol (including on Windows and older Linux agents). */
export function usableConsoleStatus(raw: Status | null | undefined): Status | null {
  if (!raw || typeof raw !== 'object' || 'error' in raw ||
      !raw.mem || !hasLoadAndDisks(raw) ||
      !finite(raw.mem.total_mb) || raw.mem.total_mb <= 0 || !finite(raw.mem.used_mb) ||
      raw.mem.used_mb < 0) return null;
  return raw;
}

/** An authenticated response can prove reachability without providing
 * enough values to draw a chart. Only accept known probe fallbacks. */
export function readAgentStatus(raw: Status | null | undefined): { vitals: Status | null } | null {
  if (!raw || typeof raw !== 'object' || 'error' in raw) return null;
  // Linux read_mem() returns three zeros if /proc/meminfo cannot be read.
  // Require the rest of the agent response, and never divide by that total.
  if (raw.mem?.total_mb === 0 && raw.mem.used_mb === 0 && raw.mem.available_mb === 0) {
    return hasAgentIdentity(raw) && hasLoadAndDisks(raw) ? { vitals: null } : null;
  }
  // The Mac agent omits disks, and its load/memory probes can independently
  // fail (vm_stat can also leave only total_mb).
  if (raw.os?.name === 'macOS' && raw.disks === undefined) {
    if (!hasAgentIdentity(raw) ||
        (raw.load !== undefined && (!Array.isArray(raw.load) || !finite(raw.load[0]))) ||
        (raw.mem !== undefined && (!raw.mem || !finite(raw.mem.total_mb) || raw.mem.total_mb <= 0 ||
          (raw.mem.used_mb !== undefined && (!finite(raw.mem.used_mb) || raw.mem.used_mb < 0))))) return null;
    return { vitals: usableConsoleStatus({ ...raw, disks: [] }) };
  }
  const vitals = usableConsoleStatus(raw);
  return vitals ? { vitals } : null;
}

export type BoxConnection = 'unconfigured' | 'checking' | 'online' | 'reconnecting' | 'offline' | 'auth';

/** One decision for both header dots, the message and the recovery actions.
 * usePoll retains its last good reading after a failure, including across sleep.
 * A current authenticated reply is stronger evidence than an independent ping. */
export function consoleConnection(input: {
  configured: boolean;
  ping: 'reachable' | 'offline' | 'unknown' | undefined;
  hasReading: boolean;
  lastSuccess: number | null;
  intervalMs: number;
  error: (Error & Partial<Pick<ApiError, 'kind' | 'hint'>>) | null;
}, now: number): BoxConnection {
  const { configured, ping, hasReading, lastSuccess, intervalMs, error } = input;
  if (!configured) return 'unconfigured';
  if (error?.kind === 'unauthorized' || error?.hint === 'repair' || error?.hint === 'secure_down') {
    return 'auth';
  }
  // Allow the next scheduled poll time to finish, even on the 30s preference.
  if (!error && hasReading && lastSuccess != null && now >= lastSuccess && now - lastSuccess <= intervalMs + 8000) {
    return 'online';
  }
  if (error && ping === 'offline') return 'offline';
  if (error || lastSuccess != null) return 'reconnecting';
  return 'checking';
}

export const connectionDisplay = {
  unconfigured: { color: 'slate', label: 'Not set up' },
  checking: { color: 'amber', label: 'Checking…' },
  online: { color: 'green', label: 'Online' },
  reconnecting: { color: 'amber', label: 'Reconnecting…' },
  offline: { color: 'red', label: 'Offline' },
  auth: { color: 'red', label: 'Check pairing' },
} as const;

/** A just-focused tab can reuse the layout's authenticated reading while its
 * power controls load. Never override a failure with the 30s fallback. A
 * Basic user has only the layout poll, including after their trial expires. */
export function activeConnection(input: {
  configured: boolean;
  boxKey: string;
  intervalMs: number;
  power: PollState<Status> | null;
  caps: PollState<Status> | null;
  ping: Parameters<typeof consoleConnection>[0]['ping'];
}, now: number) {
  const { configured, boxKey, intervalMs, power, caps, ping } = input;
  const useCaps = !power || (power.loading && !power.error && !caps?.error && caps?.dataKey === boxKey);
  const poll = useCaps ? caps : power;
  const current = poll?.dataKey === boxKey;
  const reading = current ? readAgentStatus(poll.data) : null;
  // A failed first request has no dataKey. A retained reading with a key
  // from a previous address cannot describe this box, including its error.
  const error = !poll?.dataKey || current ? poll?.error ?? null : null;
  // A malformed HTTP success ends "checking" but must never advance last-seen.
  const lastSuccess = current ? poll.lastSuccess : null;
  const connection = consoleConnection({
    configured, ping, hasReading: reading != null, lastSuccess,
    intervalMs: useCaps ? 30000 : intervalMs, error,
  }, now);
  // A retry or wake must always refresh the live screen's poll.
  const status = poll && {
    ...poll, data: reading?.vitals ?? null, error, lastSuccess: reading ? lastSuccess : null,
    refresh: power?.refresh ?? poll.refresh,
  };
  return { connection, status };
}
