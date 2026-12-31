import type { ConnSettings } from './api';
import { canManagePortal, portalInProgress, type PortalStatus } from './portalAddon.ts';
import { secureControllerBox } from './virtualController.ts';

export const handhelds = { 'deck-oled': 'Steam Deck', deck: 'Legion Go 2' } as const;
export type Handheld = keyof typeof handhelds;
export type HeadlessAction = { action: 'install' | 'disable' } | { action: 'pair'; profile: Handheld; steam: boolean };
export type HeadlessCommand = HeadlessAction | { action: 'poll' | 'cancel'; session: string };
export type SetupCommand = HeadlessCommand | { action: 'authorize'; code: string };
export type PairScreen = { state: 'waiting' } | { state: 'code'; check: string; pin?: string };
export type SetupResult = 'installing' | 'paired' | 'expired' | 'failed' | 'cancelled';

export function headlessAllowed(p: PortalStatus, action: HeadlessAction['action'] | 'authorize') {
  if (p.headless !== true || p.role !== 'host' || !p.supported || portalInProgress(p)) return false;
  // The local code window itself suspends remote viewing and controls.
  if (action === 'authorize') return p.setup_ready === true;
  if (p.remote_paused || p.busy || p.setup_ready) return false;
  return action === 'pair' ? p.available && p.installed && p.enabled : canManagePortal(p, action === 'install');
}

function validSession(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

// This capability lives only for the current Portal setup visit. It cannot be
// serialized from the view, reused with another pairing or extended by polling.
export function setupGrant(value: unknown, conn: ConnSettings, started: number) {
  if (!secureControllerBox(conn) || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.state !== 'authorized' || !validSession(r.proof) ||
      typeof r.expires_in !== 'number' || !Number.isSafeInteger(r.expires_in) ||
      r.expires_in < 1 || r.expires_in > 900 || !Number.isFinite(started) || started > Date.now()) return null;
  const expires = started + r.expires_in * 1000;
  if (Date.now() >= expires) return null;
  let proof = r.proof;
  const { host, port, pinModulus, tlsPort, token } = conn;
  function matches(target: ConnSettings) {
    return Date.now() < expires && secureControllerBox(target) &&
      target.host === host && target.port === port && target.pinModulus === pinModulus &&
      target.tlsPort === tlsPort && target.token === token;
  }
  function valid(target: ConnSettings) { return !!proof && matches(target); }
  return {
    expires, valid,
    clear() { proof = ''; },
    forHost(target: ConnSettings) { return valid(target) ? proof : null; },
    // Only a pending pair may retain a one-shot cancellation on blur. It
    // cannot authorize a second action, a poll or another host.
    cancellation(target: ConnSettings) {
      let pending = valid(target) ? proof : '';
      return {
        expires, valid: () => false,
        forHost(other: ConnSettings, cmd?: SetupCommand) {
          if (cmd?.action !== 'cancel' || !validSession(cmd.session) || !matches(other)) return null;
          const once = pending;
          pending = '';
          return once || null;
        },
      };
    },
  };
}
export type SetupGrant = NonNullable<ReturnType<typeof setupGrant>>;
export type RequestGrant = SetupGrant | ReturnType<SetupGrant['cancellation']>;

// The code is exchanged exactly once, and never sent with a proof. No dynamic
// URLs, shell arguments or extra fields from the host or handheld are accepted.
export function headlessRequest(conn: ConnSettings, cmd: SetupCommand, grant?: RequestGrant) {
  if (!secureControllerBox(conn)) throw new Error('Secure pairing required.');
  const path = '/api/addons/headless';
  const { action } = cmd;
  if (action === 'authorize') {
    if (typeof cmd.code !== 'string' || !/^[0-9]{8}$/.test(cmd.code)) throw new Error('Expected eight digits.');
    return { path, body: { action, code: cmd.code } };
  }
  const proof = grant?.forHost(conn, cmd);
  if (!validSession(proof)) throw new Error('Local setup permission required.');
  if (action === 'install' || action === 'disable') return { path, body: { action, proof } };
  if (action === 'pair' && (cmd.profile === 'deck' || cmd.profile === 'deck-oled') && typeof cmd.steam === 'boolean') {
    return { path, body: { action, profile: cmd.profile, steam: cmd.steam, proof } };
  }
  if ((action === 'poll' || action === 'cancel') && validSession(cmd.session)) {
    return { path, body: { action, session: cmd.session, proof } };
  }
  throw new Error('Invalid Portal setup request.');
}

type Request = (conn: ConnSettings, cmd: HeadlessCommand, current: () => boolean) => Promise<unknown>;

// A single confirmed operation. The session stays here, bound to the original
// pinned connection, and the PIN never enters React state until comparison.
export function startHeadless(conn: ConnSettings, command: HeadlessAction, request: Request,
  show: (screen: PairScreen) => void, done: (result: SetupResult) => void) {
  let session = '';
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let check = '';
  let pin = '';
  let revealed = false;
  const current = () => !closed;

  async function abort() {
    if (!session) return;
    const previous = session;
    session = '';
    // Only this session may be cancelled after a box switch or tab change.
    try { await request(conn, { action: 'cancel', session: previous }, () => true); }
    catch { /* The host also expires abandoned sessions. */ }
  }

  function finish(result: SetupResult, silent = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    check = pin = '';
    if (result === 'cancelled' || result === 'failed') void abort();
    session = '';
    if (!silent) done(result);
  }

  async function run() {
    if (closed) return;
    try {
      const polling = !!session;
      const data = await request(conn, polling ? { action: 'poll', session } : command, current);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return finish('failed');
      const r = data as Record<string, unknown>;
      if (!polling && command.action === 'pair' && r.state === 'waiting' && validSession(r.session)) {
        session = r.session;
        // A pair request can already be on the wire at the moment of dismissal.
        if (closed) return void abort();
      }
      if (closed) return;
      if (command.action !== 'pair') return finish(r.state === 'installing' ? 'installing' : 'failed');
      if (!session) return finish('failed');
      if (r.state === 'code' && polling && typeof r.check === 'string' && /^[A-F0-9]{4} [A-F0-9]{4}$/.test(r.check)
          && typeof r.pin === 'string' && /^[0-9]{6}$/.test(r.pin)) {
        // The same comparison must stay bound to a single challenge.
        if (check && (check !== r.check || pin !== r.pin)) return finish('failed');
        if (!check) {
          check = r.check;
          pin = r.pin;
          show({ state: 'code', check });
        }
      } else if (r.state === 'waiting' && !check && !('pin' in r || 'check' in r)) {
        if (!polling) show({ state: 'waiting' });
      } else if (polling && (r.state === 'paired' || r.state === 'expired')) {
        return finish(r.state);
      } else return finish('failed');
      timer = setTimeout(run, 1000);
    } catch { finish('failed'); }
  }

  void run();
  return {
    match(displayed: string) {
      if (!closed && !revealed && check && displayed === check) {
        revealed = true;
        show({ state: 'code', check, pin });
      }
    },
    cancel: () => finish('cancelled'),
    retire: () => finish('cancelled', true),
  };
}
