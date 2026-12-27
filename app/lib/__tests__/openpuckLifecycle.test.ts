import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { pairingKey, patchBox } from '../boxConn.ts';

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
  function draw(next = settings, active = true) {
    settings = next;
    r = s = e = 0;
    return render({ busy: !!busy.owner(), beginDeviceOperation: busy.begin, active, flashing: false });
  }
  return {
    draw, owner: busy.owner,
    read: () => draw().run(advanced ? undefined : 'inspect'),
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
