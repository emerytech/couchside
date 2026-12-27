import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { pairingKey, patchBox } from '../boxConn.ts';
import { puckTarget, replacePuckTarget, subscribePuckTargets } from '../openpuckFlash.ts';
import { keepPuckFlashResult } from '../openpuck.ts';

// As in usePoll.test.ts, exercise the shipped hooks with deferred responses
// before React/Expo dependencies are available in CI. Stop before the JSX.
const component = (name: string) =>
  readFileSync(new URL('../../components/' + name + '.tsx', import.meta.url), 'utf8');
const utilities = component('UtilitiesSection');
function between(source: string, start: string, end: string) {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, 'Update the test harness for ' + start);
  return source.slice(first, last);
}
const box = { id: 'one', name: 'PC', host: 'pc.local', port: 8787, token: 'test', padMode: 'gamepad' as const };
const updated = patchBox(box, { lastSeen: 200, lastIp: '10.1.1.2' })!;
const switched = patchBox(box, { host: 'desk.local' })!;

type Owner = symbol | 'flash' | null;
function busyState() {
  let owner: Owner = null;
  const source = between(utilities, 'const beginDeviceOperation =', '}, []);') + '}, []);';
  const begin: () => () => void = runInNewContext(source + '\nbeginDeviceOperation', {
    useCallback: (fn: Function) => fn, setNote() {},
    setBusy(value: Owner | ((current: Owner) => Owner)) {
      owner = typeof value === 'function' ? value(owner) : value;
    },
  });
  return { begin, owner: () => owner };
}

test('a stale release cannot unlock a newer OpenPuck operation', () => {
  const state = busyState();
  const outdated = state.begin(), current = state.begin();
  const owner = state.owner();
  outdated();
  assert.ok(owner);
  assert.equal(state.owner(), owner);
  current();
  assert.equal(state.owner(), null);
});

test('the firmware result survives a settings refresh, and a different pairing remounts the card', () => {
  assert.match(utilities, /<BoxUtilities key=\{boxKey\}/);
  assert.equal(pairingKey(box), pairingKey(updated));
  assert.notEqual(pairingKey(box), pairingKey(switched));
  const refreshEffect = between(utilities, 'live.current = true;', '}, [refresh, canProbe]);');
  assert.doesNotMatch(refreshEffect, /setLatest\s*\(/);
});

function harness(advanced: boolean) {
  const source = advanced
    ? between(component('OpenpuckAdvancedPairing'), 'const deviceKey =', 'function canPair(')
    : between(component('OpenpuckDeviceTools'), 'export function OpenpuckDeviceTools(', 'const button =');
  const code = source.replace('export function ', 'function ') +
    (advanced ? 'return { run, serial: devices[0]?.serial }; }\nAdvancedPairing'
      : 'return { run, serial: info?.serial }; }\nOpenpuckDeviceTools');
  const busy = busyState();
  const replies: ((value: object) => void)[] = [];
  const refs: { current: unknown }[] = [], state: unknown[] = [];
  const effects: { deps: unknown[]; cleanup?: () => void }[] = [];
  let r = 0, s = 0, e = 0, settings: typeof updated = box;
  type Controls = { run: (op?: string) => Promise<void>; serial?: string };
  const render: (props: object) => Controls = runInNewContext(stripTypeScriptTypes(code), {
    useTheme: () => ({}), useConfirm: () => () => true,
    useSettings: () => ({ settings, boxKey: pairingKey(settings) }),
    api: { openpuckDevice: () => new Promise(resolve => replies.push(resolve)) },
    useRef: (current: unknown) => refs[r++] ??= { current },
    useState(initial: unknown) {
      const i = s++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (v: unknown) => { state[i] = typeof v === 'function' ? v(state[i]) : v; }];
    },
    useEffect(setup: () => (() => void) | undefined, deps: unknown[]) {
      const i = e++, old = effects[i];
      if (old && deps.every((d, n) => Object.is(d, old.deps[n]))) return;
      old?.cleanup?.();
      effects[i] = { deps, cleanup: setup() };
    },
  });
  function draw(next = settings, active = true, extras: object = {}) {
    settings = next;
    r = s = e = 0;
    return render({ busy: !!busy.owner(), beginDeviceOperation: busy.begin, active, flashing: false, ...extras });
  }
  return {
    draw, owner: busy.owner,
    read: () => draw().run(advanced ? undefined : 'inspect'),
    replies,
    finish: (serial: string) => replies.shift()!({ ok: true, serial, devices: [{ id: 'rx', serial }], confirmation: 'fixture' }),
  };
}

for (const advanced of [false, true]) {
  const name = advanced ? 'Advanced pairing' : 'Device information';
  test(name + ' keeps the same-box reply across metadata writes and releases controls', async () => {
    const h = harness(advanced);
    const request = h.read();
    h.draw(updated);
    assert.ok(h.owner());
    h.finish('first');
    await request;
    assert.equal(h.owner(), null);
    h.draw(box);
    assert.equal(h.draw().serial, 'first');
  });
  test(name + ' drops an invalidated reply without unlocking a later read', async () => {
    const h = harness(advanced);
    const old = h.read();
    h.draw(switched);
    assert.equal(h.owner(), null);
    const current = h.read(), owner = h.owner();
    assert.ok(owner);
    h.finish('old');
    await old;
    assert.equal(h.owner(), owner);
    assert.equal(h.draw().serial, undefined);
    h.finish('new');
    await current;
    assert.equal(h.owner(), null);
    assert.equal(h.draw().serial, 'new');
  });
}

test('leaving Advanced pairing releases its read while the reply is still pending', async () => {
  const h = harness(true);
  const pending = h.read();
  assert.ok(h.owner());
  h.draw(box, false);
  assert.equal(h.owner(), null);
  h.finish('inactive');
  await pending;
  assert.equal(h.draw(box, true).serial, undefined);
});

test('an older service cannot reboot the receiver, and only the inspected serial is reserved', async () => {
  const h = harness(false);
  const reading = h.read();
  h.finish('RX1');
  await reading;
  await h.draw().run('bootloader');
  assert.equal(h.replies.length, 0);
  let expected, ack;
  const request = h.draw(updated, true, {
    serialGuard: true,
    beginBootloader: (value: string) => {
      expected = value;
      return (serial: string) => { ack = serial; };
    },
  }).run('bootloader');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(expected, 'RX1');
  h.draw(switched);
  h.replies.shift()!({ ok: true, expected_serial: 'RX1' });
  await request;
  assert.equal(ack, 'RX1');
  assert.equal(h.draw().serial, undefined);
});

// Run the real mutation and probe callbacks without React Native. The target
// store is shared just as it is by Actions and Setup, not by different hosts.
function firmware(boxKey: string, guard = true) {
  const target = puckTarget(boxKey);
  const receiver = { id: 'openpuck', state: 'board_ready', serial_guard: guard };
  const calls: { variant: string; expected?: string }[] = [];
  const probes: ((value: object) => void)[] = [];
  const lastUtils = { current: [receiver] };
  let result: object = {}, successes = 0;
  const code = [
    between(utilities, 'const refresh = useCallback(async () => {', 'useEffect(() => {'),
    between(utilities, 'const beginBootloader =', '// While auto-flash is on'),
    '({ beginBootloader, doFlash, refresh, cancelTarget })',
  ].join('\n');
  const noop = () => {};
  const controls = runInNewContext(stripTypeScriptTypes(code), {
    target, boxKey, replacePuckTarget, puckTarget, readTarget: () => puckTarget(boxKey),
    targetBusy: target?.stage === 'entering' || target?.stage === 'flashing',
    keepPuckFlashResult, settings: {}, live: { current: true }, lastUtils,
    probes: { current: { issued: 0, applied: 0, boxKey } }, probedTarget: target,
    useCallback: (fn: Function) => fn, confirm: () => true, setTimeout: noop, setBusy: noop,
    setNote: noop, setFlashedCount: noop, setProbedTarget: noop, setUtils: noop, setProbed: noop,
    hapticLight: noop, hapticSuccess: () => successes++, hapticWarning: noop,
    api: {
      utilities: () => new Promise(resolve => probes.push(resolve)),
      runUtility: (_: unknown, id: string, variant: string, opts?: { expected_serial: string }) => {
        assert.equal(id, 'openpuck');
        calls.push({ variant, expected: opts?.expected_serial });
        return result;
      },
    },
  });
  return { ...controls, calls, probes, lastUtils, respond: (r: object) => { result = r; }, successes: () => successes };
}

test('both tabs block batch and stale consent until the same receiver is verified', async () => {
  const host = 'fixture-1';
  const setup = firmware(host), actions = firmware(host);
  const observed: string[] = [];
  const stop = subscribePuckTargets(() => observed.push(puckTarget(host)?.stage ?? 'idle'));
  const finish = setup.beginBootloader('RX1');
  assert.equal(actions.beginBootloader('RX2'), null);
  await actions.doFlash('pinned', { silent: true });
  finish('RX1');
  await actions.doFlash('latest');
  assert.equal(actions.calls.length, 0);
  assert.equal(puckTarget('fixture-2'), null);
  const ready = firmware(host);
  await ready.doFlash('pinned', { silent: true });
  assert.equal(ready.calls.length, 0);
  ready.respond({ ok: true, verified_serial: 'RX2' });
  await ready.doFlash('latest');
  assert.equal(ready.successes(), 0);
  assert.equal(puckTarget(host)?.serial, 'RX1');
  assert.deepEqual(ready.calls, [{ variant: 'latest', expected: 'RX1' }]);
  const retry = firmware(host);
  retry.respond({ ok: true, verified_serial: 'RX1' });
  await retry.doFlash('pinned');
  assert.deepEqual(retry.calls, [{ variant: 'pinned', expected: 'RX1' }]);
  assert.equal(retry.successes(), 1);
  assert.equal(puckTarget(host), null);
  stop();
  assert.deepEqual(observed, ['entering', 'ready', 'flashing', 'ready', 'flashing', 'idle']);
});

test('missing or mismatched acknowledgements remain blocked until explicit cancellation', async () => {
  const host = 'fixture-3';
  for (const ack of [undefined, 'RX2']) {
    firmware(host).beginBootloader('RX1')(ack);
    const blocked = firmware(host);
    await blocked.doFlash('latest');
    assert.equal(blocked.calls.length, 0);
    assert.equal(puckTarget(host)?.stage, 'unconfirmed');
    await blocked.cancelTarget();
    assert.equal(puckTarget(host), null);
  }
  assert.equal(firmware(host, false).beginBootloader('RX1'), null);
  firmware(host).beginBootloader('RX1')('RX1');
  const downgraded = firmware(host, false);
  await downgraded.doFlash('pinned');
  assert.equal(downgraded.calls.length, 0);
  await downgraded.cancelTarget();
});

test('a stale probe cannot replace a later state or cross into a new handoff', async () => {
  const host = 'fixture-4', page = firmware(host);
  const older = page.refresh(), newer = page.refresh(), before = page.refresh();
  const respond = (index: number, state: string) =>
    page.probes[index]({ utilities: [{ id: 'openpuck', serial_guard: true, state }] });
  respond(1, 'puck_present');
  await newer;
  respond(0, 'board_ready');
  await older;
  assert.equal(page.lastUtils.current[0].state, 'puck_present');
  page.beginBootloader('RX1')('RX1');
  respond(2, 'board_ready');
  await before;
  assert.equal(page.lastUtils.current[0].state, 'puck_present');
  await firmware(host).cancelTarget();
});

test('targeted firmware uses only an allowlisted serial on the existing flash route', () => {
  const api = readFileSync(new URL('../api.ts', import.meta.url), 'utf8');
  const code = '({' + between(api, '  runUtility(\n', '\n  /**') + '})';
  const { runUtility } = runInNewContext(stripTypeScriptTypes(code), {
    request: (_: unknown, path: string, opts: { method: string }) => opts.method + ' ' + path,
  });
  for (const v of ['pinned', 'latest']) {
    const base = 'POST /api/utilities/openpuck/run?variant=' + v;
    assert.equal(runUtility({}, 'openpuck', v, { expected_serial: 'RX1' }), base + '&expected_serial=RX1');
    assert.equal(runUtility({}, 'openpuck', v), base);
  }
  for (const bad of ['', '../image', 'https://example.com', 'X&variant=latest', 'X'.repeat(17)]) {
    assert.throws(() => runUtility({}, 'openpuck', 'pinned', { expected_serial: bad }));
  }
  assert.equal(runUtility({}, 'decky', undefined, { op: 'install' }), 'POST /api/utilities/decky/run?op=install');
});
