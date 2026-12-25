import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as tour from '../../lib/tour.ts';

const TOUR = 'couchside.tour.v1';
const FLEET = 'couchpilot.boxes.v1';
const noSteam = ['index', 'actions', 'pad', 'setup'];
const gaming = [...noSteam, 'launch', 'play'];
const source = stripTypeScriptTypes(readFileSync(new URL('../useFeatureTour.ts', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

// Load the real persistence hook as on a cold start. Inspect what the router
// sees during render, before React gets a chance to run any recovery effects.
async function coldStart(os: string, data: Map<string, string>) {
  const effects: (() => void)[] = [];
  const writes: string[] = [];
  const ctx = {
    ...tour,
    Platform: { OS: os },
    SecureStore: {
      getItemAsync: async (k: string) => data.get(k) ?? null,
      setItemAsync: async (k: string, v: string) => { writes.push(k); data.set(k, v); },
    },
    useCallback: (fn: Function) => fn,
    useEffect: (fn: () => void) => effects.push(fn),
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  };
  const hook: typeof import('../useFeatureTour').useFeatureTour =
    runInNewContext(source + '\nuseFeatureTour', ctx);
  await new Promise(resolve => setImmediate(resolve));
  return {
    writes,
    render: (tabs: string[], paired = true, enabled = true) => hook(paired, enabled, tabs),
    flush: () => effects.splice(0).forEach(effect => effect()),
  };
}

for (const os of ['ios', 'android']) {
  test(`#675 ${os}: recover a saved Launch step before navigation and keep both pairings`, async () => {
    const fleet = JSON.stringify({ activeBoxId: 'a', boxes: [
      { id: 'a', host: 'one.local', token: 'test-a', caps: { steam: false, gaming: false, gamepad: true } },
      { id: 'b', host: 'two.local', token: 'test-b', secure: true, tlsPort: 9443, pinModulus: 'ab'.repeat(64) },
    ] });
    const data = new Map([[FLEET, fleet], [TOUR, JSON.stringify({ step: 1, done: false })]]);
    const h = await coldStart(os, data);
    const first = h.render(noSteam);
    assert.equal(first.visible, true);
    assert.equal(tour.currentStep(first.state)?.anchor, 'pad.modes');
    assert.equal(tour.stepLabel(first.state, noSteam), '2 of 5');
    assert.deepEqual(h.writes, []);
    h.flush();
    assert.deepEqual(h.writes, [TOUR]);
    assert.equal(data.get(FLEET), fleet);

    const reopened = await coldStart(os, data);
    const resumed = reopened.render(noSteam);
    reopened.flush();
    assert.equal(tour.currentStep(resumed.state)?.anchor, 'pad.modes');
    assert.deepEqual(reopened.writes, []);
    resumed.back();
    const consoleStep = reopened.render(noSteam);
    assert.equal(tour.currentStep(consoleStep.state)?.tab, 'index');
    consoleStep.next();
    const pad = reopened.render(noSteam);
    assert.equal(tour.currentStep(pad.state)?.anchor, 'pad.modes');
    pad.next();
    assert.equal(tour.currentStep(reopened.render(noSteam).state)?.anchor, 'pad.keybar');
    reopened.render(noSteam).skip();
    pad.next(); // A stale callback cannot reopen a dismissed tour.
    assert.equal((await coldStart(os, data)).render(gaming).visible, false);
    assert.equal(data.get(FLEET), fleet);
    assert.ok(reopened.writes.every(k => k === TOUR));
  });
}

test('late capabilities hide Launch and both Pad steps, without racing a newer dismissal', async () => {
  const data = new Map([[TOUR, JSON.stringify({ step: 1, done: false })]]);
  const h = await coldStart('ios', data);
  assert.equal(tour.currentStep(h.render(gaming).state)?.tab, 'launch');
  const tabs = ['index', 'actions', 'setup'];
  const changed = h.render(tabs);
  assert.equal(tour.currentStep(changed.state)?.tab, 'actions');
  assert.equal(tour.stepLabel(changed.state, tabs), '2 of 3');
  changed.skip();
  h.flush();
  assert.equal(h.render(tabs).visible, false);
  assert.deepEqual(h.writes, [TOUR]);
});

test('no repair writes before pairing, while disabled or after dismissal', async () => {
  const h = await coldStart('android', new Map([[TOUR, JSON.stringify({ step: 1, done: false })]]));
  assert.equal(h.render(noSteam, false).visible, false);
  assert.equal(h.render(noSteam, true, false).visible, false);
  h.flush();
  assert.deepEqual(h.writes, []);
  const done = await coldStart('ios', new Map([[TOUR, JSON.stringify(tour.TOUR_FINISHED)]]));
  assert.equal(done.render(noSteam).visible, false);
  done.flush();
  assert.deepEqual(done.writes, []);
});

test('every saved step resolves only to a visible destination for every tab subset', () => {
  const tabs = [...new Set(tour.TOUR_STEPS.map(s => s.tab))];
  for (let mask = 0; mask < (1 << tabs.length); mask++) {
    const shown = tabs.filter((_, i) => mask & (1 << i));
    for (let step = 0; step < tour.TOUR_STEPS.length; step++) {
      const resolved = tour.visibleTourState({ step, done: false }, shown);
      const expected = tour.TOUR_STEPS.slice(step).find(s => shown.includes(s.tab));
      assert.equal(tour.currentStep(resolved), expected ?? null);
      assert.equal(resolved.done, !expected);
      assert.equal(tour.visibleTourState(resolved, shown), resolved);
      if (!resolved.done) {
        const back = tour.previousTour(resolved, shown);
        assert.ok(shown.includes(tour.currentStep(back)!.tab));
        if (back.step < resolved.step) assert.deepEqual(tour.advanceTour(back, shown), resolved);
      }
    }
  }
});
