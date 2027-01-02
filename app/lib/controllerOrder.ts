// Only the paired agent knows Steam's controller identities. A displayed player
// number or a device name is never authority to act on a controller.
export const controllerNames = {
  portal: 'Portal handheld', steam: 'Steam Controller', xbox: 'Xbox-compatible pad', other: 'Controller',
};
export type ControllerRow = {
  player: number; kind: keyof typeof controllerNames; identify: string; power: string; find?: string;
};
type Swap = { a: number; b: number; token: string };
export type ControllerList = { rows: ControllerRow[]; swaps: Swap[] };
export type ControllerAction = { action: 'identify' | 'find' | 'power' | 'swap'; token: string };

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid controller response');
}
function record(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
}
function token(value: unknown): asserts value is string {
  check(typeof value === 'string' && /^[a-f0-9]{32}$/.test(value));
}
function player(value: unknown): asserts value is number {
  check(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4);
}

export function parseControllerList(raw: unknown): ControllerList {
  record(raw);
  check(Array.isArray(raw.rows) && raw.rows.length <= 4 && Array.isArray(raw.swaps) && raw.swaps.length <= 6);
  const players = new Set<number>(), pairs = new Set<string>();
  const rows = raw.rows.map((item: unknown): ControllerRow => {
    record(item);
    const { player: n, kind, identify, power, find } = item;
    player(n);
    check(!players.has(n));
    players.add(n);
    check(kind === 'portal' || kind === 'steam' || kind === 'xbox' || kind === 'other');
    if (identify !== '') token(identify);
    if (power !== '') { check(kind === 'steam'); token(power); }
    if (find !== undefined && find !== '') {
      check(kind === 'steam' && identify !== '');
      token(find);
      check(find !== identify && find !== power);
    }
    return { player: n, kind, identify, power, ...(find ? { find } : {}) };
  });
  const swaps: Swap[] = [];
  for (const item of raw.swaps) {
    record(item);
    const { a, b, token: grant } = item;
    player(a); player(b);
    const pair = [a, b].sort().join('-');
    check(players.has(a) && players.has(b) && a !== b && !pairs.has(pair));
    pairs.add(pair);
    if (grant === '') continue;
    token(grant);
    swaps.push({ a, b, token: grant });
  }
  return { rows: rows.sort((a, b) => a.player - b.player), swaps };
}

export function swapTargets(list: ControllerList, first: number) {
  return list.swaps.filter(s => s.a === first || s.b === first)
    .map(s => ({ player: s.a === first ? s.b : s.a, token: s.token }));
}

export function controllerBody(command: ControllerAction) {
  const { action, token: grant } = command;
  check(action === 'identify' || action === 'find' || action === 'power' || action === 'swap');
  token(grant);
  return { action, token: grant };
}

export const findLimit = 5;
export const findDuration = 10_000;

// The host authorizes exactly one signal per grant. Never refresh or look up
// the player again mid-search, even if their seat number hasn't changed.
export async function findController(
  first: string, send: (action: ControllerAction, valid: () => boolean) => Promise<unknown>,
  current: () => boolean, onSignal: (count: number) => void,
  now = Date.now, wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
) {
  const started = now();
  const valid = () => current() && now() >= started && now() < started + findDuration;
  const used = new Set<string>();
  let grant = first;
  while (used.size < findLimit && valid()) {
    token(grant);
    check(!used.has(grant));
    used.add(grant);
    const result = await send({ action: 'find', token: grant }, valid);
    if (!current()) break;
    record(result);
    check(result.ok === true);
    onSignal(used.size);
    if (result.next === '' || used.size === findLimit || !valid()) break;
    token(result.next);
    grant = result.next;
    await wait(2000);
  }
  return used.size;
}

// Consume the snapshot before starting a write, even if the response is lost.
// The transport also checks current() immediately before writing pinned TLS.
export const controllerLifetime = 30_000;
export function controllerSnapshot(raw: unknown, started: number, now = Date.now) {
  const list = parseControllerList(raw);
  let used = false;
  const expires = started + controllerLifetime;
  const fresh = () => now() >= started && now() < expires;
  return {
    list, expires, fresh,
    take(command: ControllerAction) {
      if (used || !fresh()) return false;
      const { action, token: grant } = controllerBody(command);
      if (action === 'swap' ? !list.swaps.some(s => s.token === grant)
        : !list.rows.some(r => r[action] === grant)) return false;
      used = true;
      return true;
    },
  };
}
