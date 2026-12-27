/** A setup session is scoped to the two selected pairings, never the active tab's box. */
import type { ConnSettings } from './api';
import { connFromBox, connIsPinned } from './boxConn.ts';
import { isValidLanIp } from './lanIp.ts';
import type { Box } from './settings';

export type Backend = 'steam' | 'standard';
type Role = 'handheld' | 'receiver';
type Route = { address: string; route: 'Ethernet' | 'Wi-Fi' | 'LAN' };
type Card = { cert: string; bluetooth: string; routes: Route[] };
export type ControllerCommand =
  | { action: 'prepare'; role: Role }
  | { action: 'pair'; role: Role; backend: Backend; peer: Card }
  | { action: 'open' | 'stop' };

type Status = {
  model: string | null;
  backend: Backend | null;
  active: boolean;
  autostart: boolean;
  installed: boolean;
  paired: boolean;
};
export type Check = { handheld: Status | null; receiver: Status | null; issues: string[] };
export type ControllerRequest = (
  connection: ConnSettings, body: ControllerCommand | undefined, current: () => boolean,
) => Promise<unknown>;

export function secureControllerBox(box: ConnSettings): boolean {
  return connIsPinned(box) && box.secure === true && !!box.token.trim() &&
    !!box.host.trim() && /^[a-f0-9]{64,}$/i.test(box.pinModulus ?? '') &&
    Number.isInteger(box.tlsPort) && box.tlsPort! > 0 && box.tlsPort! <= 65535;
}

export function sameDevice(a: Box, b: Box): boolean {
  const host = (box: Box) => box.host.trim().toLowerCase().replace(/\.$/, '');
  return a.id === b.id || host(a) === host(b) ||
    (!!a.pinModulus && a.pinModulus.toLowerCase() === b.pinModulus?.toLowerCase());
}

export function backendLabel(backend: Backend) {
  return backend === 'steam' ? 'Steam Controller 2' : 'Standard gamepad (Xbox style)';
}

export function runningReceiver(check: Check | null) {
  if (!check?.receiver?.active && !check?.receiver?.autostart) return null;
  return check.receiver.installed ? 'managed' : 'legacy';
}

const missingAccess = 'Restart the Steam Machine once after installing or updating Couchside, then check both devices again. Couchside needs permission to create a controller.';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function status(r: Record<string, unknown>): Status {
  const { model, backend, active, autostart = false, installed, paired } = r;
  if ((model !== null && (typeof model !== 'string' || !model.trim())) ||
      (backend !== null && backend !== 'steam' && backend !== 'standard') ||
      typeof active !== 'boolean' || typeof autostart !== 'boolean' ||
      typeof installed !== 'boolean' || typeof paired !== 'boolean') {
    throw new Error('Unexpected controller status. Update Couchside on both devices and check again.');
  }
  return { model, backend, active, autostart, installed, paired };
}

function publicCard(card: unknown): Card {
  // Only transfer the public certificate and local routes. A future agent
  // adding fields must never silently expand what the phone forwards.
  const invalid = new Error('Invalid pairing details. Check both devices again.');
  if (!object(card)) throw invalid;
  const { cert, bluetooth, routes } = card;
  if (typeof cert !== 'string' || cert.length > 8192 ||
      !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----\r?\n?$/.test(cert) ||
      typeof bluetooth !== 'string' || (bluetooth && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(bluetooth)) ||
      !Array.isArray(routes) || routes.length > 16) throw invalid;
  return {
    cert, bluetooth,
    routes: routes.map((item): Route => {
      if (!object(item) || typeof item.address !== 'string' || !isValidLanIp(item.address) ||
          !/^(?:10|172|192)\./.test(item.address) ||
          (item.route !== 'Ethernet' && item.route !== 'Wi-Fi' && item.route !== 'LAN')) throw invalid;
      return { address: item.address, route: item.route };
    }),
  };
}

function requestError(e: unknown): string {
  if (object(e)) {
    if (e.status === 404) return 'Update this device to Couchside agent 2.9.144 or newer.';
    if (e.kind === 'unauthorized' || e.status === 403 || e.hint === 'repair' || e.hint === 'secure_down') {
      return 'Pair this device again in Setup using a secure connection.';
    }
    if (e.kind === 'timeout') return 'No reply yet. Check both devices again before retrying.';
  }
  return 'Could not reach this device. Check that it’s awake and on the same network.';
}

export function controllerClient(
  handheld: Box | undefined, receiver: Box, request: ControllerRequest, current: () => boolean,
) {
  if (handheld && sameDevice(handheld, receiver)) throw new Error('Choose two different devices.');
  if ((handheld && !secureControllerBox(handheld)) || !secureControllerBox(receiver)) {
    throw new Error('Pair both devices securely in Setup first.');
  }
  const devices = { handheld: handheld && connFromBox(handheld), receiver: connFromBox(receiver) };
  const guard = () => {
    if (!current()) throw new Error('The selected pair changed.');
  };
  const send = async (role: Role, body?: ControllerCommand) => {
    guard();
    const conn = devices[role];
    if (!conn) throw new Error('Select a handheld before continuing.');
    let reply: unknown;
    const label = role === 'receiver' ? 'Steam Machine' : 'Handheld';
    try {
      reply = await request(conn, body, current);
    } catch (e) {
      throw new Error(label + ' · ' + requestError(e));
    }
    guard();
    if (!object(reply) || reply.ok !== true) {
      const reason = object(reply) && typeof reply.error === 'string' && reply.error.trim()
        ? reply.error.slice(0, 300) : 'Check this device and try again.';
      if (role === 'receiver' && /virtual input device|check (?:controller |its )?permissions/i.test(reason)) {
        throw new Error(missingAccess);
      }
      throw new Error(label + ' · ' + reason);
    }
    return reply;
  };
  async function check(): Promise<Check> {
    // Keep a reachable receiver manageable even when its handheld is asleep.
    const issues: string[] = [];
    const read = async (role: Role) => {
      try { return status(await send(role)); }
      catch (e) {
        issues.push((e as Error).message);
        return null;
      }
    };
    const [h, r] = await Promise.all([handheld ? read('handheld') : null, read('receiver')]);
    guard();
    if (h && !h.model) issues.push('Choose a supported SteamOS handheld for the first device.');
    if (handheld && r && !r.backend) issues.push(missingAccess);
    return { handheld: h, receiver: r, issues };
  }
  async function enable(approved: Check, progress: (text: string) => void) {
    const backend = approved.receiver?.backend;
    if (!handheld || !backend || !approved.handheld?.model || approved.issues.length) {
      throw new Error('Check both devices first.');
    }
    const fresh = await check();
    if (fresh.issues.length) throw new Error(fresh.issues.join('\n'));
    if (fresh.receiver?.backend !== backend || fresh.handheld?.model !== approved.handheld.model) {
      throw new Error('The available controller changed. Check both devices again.');
    }
    progress('Preparing both devices…');
    const prepare = async (role: Role) => publicCard((await send(role, { action: 'prepare', role })).card);
    // Wait out both downloads even if one fails, so Retry can't start a
    // second prepare against a device still working on the first one.
    const [h, rcv] = await Promise.allSettled([prepare('handheld'), prepare('receiver')]);
    guard();
    if (h.status === 'rejected') throw h.reason;
    if (rcv.status === 'rejected') throw rcv.reason;
    const left = h.value, right = rcv.value;
    if (left.cert.replace(/\s/g, '') === right.cert.replace(/\s/g, '')) {
      throw new Error('Both devices returned the same pairing identity. Choose two different devices.');
    }
    guard();
    progress('Pairing the handheld…');
    await send('handheld', { action: 'pair', role: 'handheld', peer: right, backend });
    progress('Enabling the receiver…');
    const r = await send('receiver', { action: 'pair', role: 'receiver', peer: left, backend });
    if (r.active !== true) throw new Error('The receiver didn’t start. Check both devices again.');
  }
  return {
    check, enable,
    open: async () => { await send('handheld', { action: 'open' }); },
    stop: async () => {
      const result = await send('receiver', { action: 'stop' });
      if (result.active === true) throw new Error('The receiver is still active. Check again.');
    },
  };
}

/** Lock synchronously before showing consent. Retirement also cancels queued TLS writes. */
export function controllerGate() {
  let owner: symbol | null = null;
  return {
    begin() {
      if (owner) return null;
      const run = owner = Symbol();
      return () => owner === run;
    },
    busy() { return owner !== null; },
    retire() { owner = null; },
  };
}
