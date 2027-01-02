import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

import {
  controllerBody, controllerLifetime, controllerNames, controllerSnapshot, parseControllerList, swapTargets,
  findController, type ControllerAction,
} from '../controllerOrder.ts';

const id1 = 'a'.repeat(32), id2 = 'b'.repeat(32), power = 'c'.repeat(32), swap = 'd'.repeat(32);
const steam = { player: 1, kind: 'steam', identify: id1, power };
const portal = { player: 2, kind: 'portal', identify: id2, power: '' };
const xbox = { player: 4, kind: 'xbox', identify: '', power: '' };
const fixture = {
  rows: [xbox, steam, portal],
  swaps: [{ a: 2, b: 1, token: swap }, { a: 1, b: 4, token: '' }],
};

test('list preserves actual Steam slots, including gaps, without naming generic pads as a phone', () => {
  const list = parseControllerList(fixture);
  assert.deepEqual(list.rows, [steam, portal, xbox]);
  assert.equal(controllerNames.xbox, 'Xbox-compatible pad');
  assert.equal(controllerNames.portal, 'Portal handheld');
  assert.deepEqual(swapTargets(list, 1), [{ player: 2, token: swap }]);
  assert.deepEqual(swapTargets(list, 2), [{ player: 1, token: swap }]);
  assert.deepEqual(swapTargets(list, 4), []);
  assert.deepEqual(parseControllerList({ rows: [], swaps: [] }), { rows: [], swaps: [] });
});

test('reject malformed or ambiguous lists and power controls on non-Steam pads', () => {
  for (const rows of [
    [steam, steam], [null], [{ ...xbox, player: 0 }], [{ ...xbox, player: '1' }],
    [{ ...xbox, player: 5 }], [{ ...steam, power: null }], [{ ...portal, power }],
    [{ ...xbox, power }], [{ ...xbox, kind: 'phone' }], [{ ...steam, identify: id1 + '0' }],
  ]) assert.throws(() => parseControllerList({ rows, swaps: [] }));
  for (const swaps of [
    [{ a: 1, b: 3, token: swap }], [{ a: 1, b: 1, token: swap }],
    [...fixture.swaps, { a: 1, b: 2, token: id1 }], [{ a: 2, b: 4, token: 'bad' }],
  ]) assert.throws(() => parseControllerList({ rows: fixture.rows, swaps }));
});

test('wire body includes only action and strict opaque token', () => {
  const extra = { action: 'swap' as const, token: swap, a: 2, b: 1, host: 'irrelevant' };
  assert.deepEqual(controllerBody(extra), { action: 'swap', token: swap });
  for (const token of ['', 'x'.repeat(32), 'A'.repeat(32), '1'.repeat(31), id1 + '/']) {
    assert.throws(() => controllerBody({ action: 'identify', token }));
  }
  assert.throws(() => controllerBody({ action: 'noop', token: swap } as unknown as ControllerAction));
});

test('only one authorized operation may use a snapshot, even after ambiguous failure', () => {
  const actions: ControllerAction[] = [
    { action: 'identify', token: id2 }, { action: 'power', token: power }, { action: 'swap', token: swap },
  ];
  for (const action of actions) {
    const session = controllerSnapshot(fixture, 100, () => 101);
    assert.equal(session.take({ action: 'power', token: id1 }), false);
    assert.equal(session.take({ action: 'identify', token: power }), false);
    assert.equal(session.take({ action: 'swap', token: id2 }), false);
    assert.equal(session.take(action), true);
    for (const next of actions) assert.equal(session.take(next), false);
  }
});

test('expire from the start of the read, including a write delayed in the TLS queue', () => {
  let now = 100 + controllerLifetime - 1;
  const session = controllerSnapshot(fixture, 100, () => now);
  assert.equal(session.take({ action: 'power', token: power }), true);
  assert.equal(session.fresh(), true);
  now++;
  assert.equal(session.fresh(), false);
  assert.equal(controllerSnapshot(fixture, 100, () => now).take({ action: 'swap', token: swap }), false);
  now = 99;
  assert.equal(session.fresh(), false);
});

const find = 'e'.repeat(32);
test('Find needs its own Steam Controller grant and is absent on older agents', () => {
  assert.equal(controllerSnapshot(fixture, Date.now()).take({ action: 'find', token: id1 }), false);
  const available = { rows: [{ ...steam, find }, { ...portal, find: '' }], swaps: [] };
  const snapshot = controllerSnapshot(available, Date.now());
  const command = { action: 'find', token: find } as const;
  assert.deepEqual(controllerBody(command), command);
  assert.equal(snapshot.take({ action: 'identify', token: find }), false);
  assert.equal(snapshot.take(command), true);
  assert.equal(snapshot.take(command), false);
  for (const row of [{ ...portal, find }, { ...xbox, find }, { ...steam, find: null },
    { ...steam, find: 'invalid' }, { ...steam, find: id1 }, { ...steam, find, identify: '' }]) {
    assert.throws(() => parseControllerList({ rows: [row], swaps: [] }));
  }
});

test('Find follows exactly the issued grants, two seconds apart, with a strict five-signal cap', async () => {
  const times: number[] = [], counts: number[] = [];
  let clock = 0;
  const grants = [find, swap, power, id2, id1];
  const sent = await findController(find, async (command, valid) => {
    assert.equal(valid(), true);
    assert.deepEqual(command, { action: 'find', token: grants[times.length] });
    times.push(clock);
    return { ok: true, next: grants[times.length] ?? find };
  }, () => true, n => counts.push(n), () => clock, async ms => { clock += ms; });
  assert.equal(sent, 5);
  assert.deepEqual(times, [0, 2000, 4000, 6000, 8000]);
  assert.deepEqual(counts, [1, 2, 3, 4, 5]);
});

test('Find stops on dismissal, a stale screen, timeout, or an early end from the host', async () => {
  for (const stop of ['dismissed', 'in-flight', 'late', 'ended', 'clock-change']) {
    let active = true, clock = 0, posts = 0, signals = 0;
    await findController(find, async (_, valid) => {
      posts++;
      if (stop === 'in-flight') { active = false; assert.equal(valid(), false); }
      return { ok: true, next: stop === 'ended' ? '' : id2 };
    }, () => active, () => signals++, () => clock, async () => {
      assert.notEqual(stop, 'ended');
      if (stop === 'dismissed') active = false;
      clock = stop === 'clock-change' ? -1 : stop === 'late' ? 10_000 : 2000;
    });
    assert.equal(posts, 1);
    assert.equal(signals, stop === 'in-flight' ? 0 : 1);
  }
});

test('Find never retries on failure or repeats a token, even if a response is lost', async () => {
  for (const result of [null, { ok: false, next: id2 }, { ok: true }, { ok: true, next: 'bad' },
    { ok: true, next: find }, new Error('lost reply')]) {
    let posts = 0;
    await assert.rejects(findController(find, async () => {
      posts++;
      if (result instanceof Error) throw result;
      return result;
    }, () => true, () => {}, () => 0, async () => {}));
    assert.equal(posts, 1);
  }
});

// Run the visibility effect and the actual Pad input guard without loading
// native modules. Android's Modal leaves the tab focused behind the sheet.
const sheet = readFileSync(new URL('../../components/ControllerOrder.tsx', import.meta.url), 'utf8');
const pad = readFileSync(new URL('../../app/(tabs)/pad.tsx', import.meta.url), 'utf8');
const remote = readFileSync(new URL('../../components/RemoteView.tsx', import.meta.url), 'utf8');

test('opening Controllers pauses Pad input through confirmation and releases the pause on dismissal or unmount', () => {
  const effect = sheet.match(/useLayoutEffect\(\(\) => \{\s*if \(!open\) return;[\s\S]+?\}, \[open, onVisibilityChange\]\);/);
  const guard = pad.match(/const pointerAvailable = (.+);/);
  assert.ok(effect && guard);
  let controllersOpen = false;
  const render = (open: boolean): (() => void) | undefined => runInNewContext(effect[0], {
    open, onVisibilityChange: (value: boolean) => { controllersOpen = value; },
    useLayoutEffect: (setup: () => void) => setup(),
  });
  const available = (stale = false) => runInNewContext(guard[1], {
    controllersOpen, stale, status: 'connected', inputBlocked: null,
  });
  assert.equal(render(false), undefined);
  assert.equal(available(), true);
  const unmount = render(true);
  assert.equal(available(), false);
  assert.ok(unmount);
  unmount();
  assert.equal(available(), true);
  assert.equal(available(true), false);
  assert.match(pad, /onVisibilityChange=\{setControllersOpen\}/);
  assert.match(pad, /stopCursorFlings\(\);\s*client.cancelMouseMove\(\);/);
  const air = pad.match(/<AirMouseControls\b[\s\S]*?\/>/g) ?? [];
  assert.equal(air.length, 3);
  for (const source of air) assert.match(source, /available=\{pointerAvailable\}/);
  assert.match(pad, /flingAllowed=\{!basic && pointerAvailable/);
  assert.match(pad, /<RemoteView[^>]+pointerPaused=\{controllersOpen\}/);
  assert.match(remote, /available=\{!pointerPaused && !tvPoll.error/);
  assert.match(remote, /if \(pointerPaused\) retireJoystick\(\);/);
  assert.match(remote, /joyEnabled=\{!pointerPaused &&/);
  assert.doesNotMatch(sheet, /\bclient\.(?:close|connect)\(/);
});

test('Steam already open has a fallback and uncertain writes never tell the user to retry blindly', () => {
  class ApiError { status = 503; }
  const start = sheet.indexOf('function failure(');
  const end = sheet.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const failure: (error: ApiError, writing: boolean) => string = runInNewContext(
    stripTypeScriptTypes(sheet.slice(start, end + 2)) + '\nfailure', { ApiError });
  assert.match(failure(new ApiError(), false), /already open.*controller settings/);
  assert.match(failure(new ApiError(), true), /Refresh to check Steam/);
});
