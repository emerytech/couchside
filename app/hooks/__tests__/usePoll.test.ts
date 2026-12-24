import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the actual hook with controllable focus, foreground and request
// ordering. This suite runs before React or Expo are installed in CI.
const source = stripTypeScriptTypes(readFileSync(new URL('../usePoll.ts', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

function harness() {
  const requests: { resolve: (s: string) => void; reject: (e: Error) => void }[] = [];
  const fetch = () => new Promise<string>((resolve, reject) => { requests.push({ resolve, reject }); });
  const delays: number[] = [];
  const refs: { current: unknown }[] = [];
  const state: unknown[] = [];
  let r = 0, s = 0;
  let focus: () => (() => void) | undefined;
  let onChange: (event: string) => void;
  const usePoll: typeof import('../usePoll').usePoll = runInNewContext(source + '\nusePoll', {
    Error,
    useCallback: (fn: Function) => fn,
    useEffect: () => {}, // fixed key throughout
    useFocusEffect: (fn: typeof focus) => { focus = fn; },
    useRef: (current: unknown) => refs[r++] ??= { current },
    useState: (initial: unknown) => {
      const i = s++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (v: unknown) => { state[i] = v; }];
    },
    AppState: { addEventListener: (_: string, cb: typeof onChange) => {
      onChange = cb;
      return { remove() {} };
    } },
    setTimeout: (_: Function, ms: number) => delays.push(ms),
    clearTimeout: () => {},
  });
  function render(enabled = true) {
    r = s = 0;
    return usePoll(fetch, 10000, enabled, 'same-pc');
  }
  render();
  const blur = focus!()!;
  return { requests, delays, render, blur, focus: () => focus(), foreground: () => onChange('active') };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('an old failure after blur and refocus cannot replace a live reading or reschedule its timer', async () => {
  const h = harness();
  h.blur();
  h.focus();
  h.requests[1].resolve('current');
  await flush();
  h.requests[0].reject(new Error('late failure'));
  await flush();
  const poll = h.render();
  assert.equal(poll.data, 'current');
  assert.equal(poll.error, null);
  assert.deepEqual(h.delays, [10000]);
});

test('disable then re-enable on the same PC ignores the old success while the new fetch is pending', async () => {
  const h = harness();
  h.blur();
  h.render(false);
  h.focus();
  assert.equal(h.requests.length, 1);
  h.render(true);
  h.focus();
  h.requests[0].resolve('old');
  await flush();
  const pending = h.render();
  assert.equal(pending.data, null);
  assert.equal(pending.lastSuccess, null);
  assert.equal(pending.loading, true);
  assert.deepEqual(h.delays, []);
  h.requests[1].resolve('new');
  await flush();
  assert.equal(h.render().data, 'new');
  assert.deepEqual(h.delays, [10000]);
});

test('foreground refresh keeps the latest failure and fast retry when an older success lands', async () => {
  const h = harness();
  h.foreground();
  h.requests[1].reject(new Error('offline'));
  await flush();
  h.requests[0].resolve('old');
  await flush();
  const poll = h.render();
  assert.equal(poll.data, null);
  assert.equal(poll.error?.message, 'offline');
  assert.deepEqual(h.delays, [2000]);
});
