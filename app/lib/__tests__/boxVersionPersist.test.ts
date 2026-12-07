import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { isValidLanIp } from '../lanIp.ts';
import { CURRENT_CONTROLS, normalizeCustomPresets, normalizePadPreset } from '../padPresets.ts';

// A long-paired box must come back from storage with its last-known service
// version. loadBoxes used to drop Box.version on every cold launch, so
// useCapsSync rewrote it on the first /api/status answer — a settings write (and
// a new `settings` object) every launch with nothing actually changed.
//
// settings.ts imports react-native and expo-secure-store, which bare Node cannot
// load, so this executes the REAL source with those stubbed (the
// statusLearning.test.ts approach): Platform.OS 'web' routes storage through a
// fake localStorage, and loadBoxes/saveBoxes run unmodified.
const source = stripTypeScriptTypes(readFileSync(new URL('../settings.ts', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '')
  .replace(/^export \{[^}]*\};\n/gm, '')
  .replace(/^export /gm, '');

const KEY = 'couchpilot.boxes.v1';

function coldLaunch(stored: Record<string, string>) {
  const ls = {
    getItem: (k: string) => (k in stored ? stored[k] : null),
    setItem: (k: string, v: string) => { stored[k] = v; },
  };
  const context: any = {
    Platform: { OS: 'web' }, SecureStore: {}, isValidLanIp, normalizeCustomPresets, normalizePadPreset, window: { localStorage: ls },
  };
  runInNewContext(source, context);
  return context as {
    loadBoxes: () => Promise<{ boxes: any[]; activeBoxId: string | null }>;
    saveBoxes: (s: unknown) => Promise<void>;
  };
}

function persisted(box: Record<string, unknown>): Record<string, string> {
  return { [KEY]: JSON.stringify({ boxes: [{ id: 'box-0', host: 'steam-machine.local', port: 8787, token: 't', padMode: 'swipe', ...box }], activeBoxId: 'box-0' }) };
}

test('a learned service version survives save -> cold launch', async () => {
  const stored: Record<string, string> = {};
  const first = coldLaunch(stored);
  await first.saveBoxes({
    boxes: [{ id: 'box-3', name: 'Living room', host: 'steam-machine.local', port: 8787, token: 't', padMode: 'swipe', version: '2.9.129' }],
    activeBoxId: 'box-3',
  });
  const { boxes, activeBoxId } = await coldLaunch(stored).loadBoxes();
  assert.equal(activeBoxId, 'box-3');
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].version, '2.9.129');
});

test('the version is kept verbatim, never cleaned up', async () => {
  // useCapsSync compares the raw agent_version against this value. Trimming or
  // reformatting it here would make the two disagree and bring the per-launch
  // write back; the Windows suffix is also what isWindowsAgent reads.
  for (const v of ['0.4.12-win', '2.9.129', ' 2.9.129 ']) {
    const { boxes } = await coldLaunch(persisted({ version: v })).loadBoxes();
    assert.equal(boxes[0].version, v);
  }
});

test('control: a non-string or empty version is dropped, the box still loads', async () => {
  for (const v of [42, 0, true, null, {}, ['2.9.129'], '']) {
    const { boxes } = await coldLaunch(persisted({ version: v, lastIp: '10.1.1.38' })).loadBoxes();
    assert.equal(boxes.length, 1, `box with version ${JSON.stringify(v)} must still load`);
    assert.equal(boxes[0].version, undefined, `version ${JSON.stringify(v)} must be dropped`);
    assert.equal(boxes[0].host, 'steam-machine.local');
    assert.equal(boxes[0].lastIp, '10.1.1.38');
  }
});

test('a box that never learned a version stays unknown', async () => {
  const { boxes } = await coldLaunch(persisted({})).loadBoxes();
  assert.equal(boxes.length, 1);
  assert.equal('version' in boxes[0] ? boxes[0].version : undefined, undefined);
});

test('preset survives cold launch per box; returning to Current preserves the original mode', async () => {
  const stored: Record<string, string> = {};
  const stardew = { version: 1, id: 'stardew', size: 'larger' };
  const base = { host: 'mock.local', port: 8787, token: 't', padMode: 'trackpad' };
  await coldLaunch(stored).saveBoxes({ boxes: [
    { ...base, id: 'one', controlPreset: stardew }, { ...base, id: 'two' },
  ], activeBoxId: 'one' });
  const state = await coldLaunch(stored).loadBoxes();
  assert.deepEqual(state.boxes[0].controlPreset, stardew);
  assert.deepEqual(state.boxes[1].controlPreset, CURRENT_CONTROLS);
  state.boxes[0].controlPreset = CURRENT_CONTROLS;
  await coldLaunch(stored).saveBoxes(state);
  const restored = await coldLaunch(stored).loadBoxes();
  assert.equal(restored.boxes[0].padMode, 'trackpad');
  assert.deepEqual(restored.boxes[0].controlPreset, CURRENT_CONTROLS);
});

test('corrupt preset does not discard a saved box or its settings', async () => {
  for (const controlPreset of [null, { version: 42, id: 'stardew', size: 'larger' }, { version: 1, id: 'stardew', size: 'invalid' }]) {
    const { boxes } = await coldLaunch(persisted({ controlPreset })).loadBoxes();
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].padMode, 'swipe');
    assert.deepEqual(boxes[0].controlPreset, CURRENT_CONTROLS);
  }
});


test('custom library and active mapping survive actual settings save and cold load per box', async () => {
  const custom = { version: 1, id: 'custom-farm', name: 'My farm', bindings: { x: { output: 'rt', label: 'Tool' } } };
  const preset = { version: 1, id: 'stardew', size: 'larger', custom };
  const stored = persisted({ controlPreset: preset, customPresets: [preset] });
  const loaded = await coldLaunch(stored).loadBoxes();
  assert.deepEqual(JSON.parse(JSON.stringify(loaded.boxes[0].customPresets)), [preset]);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded.boxes[0].controlPreset)), preset);
  loaded.boxes.push({ ...loaded.boxes[0], id: 'box-2', customPresets: [], controlPreset: CURRENT_CONTROLS });
  await coldLaunch(stored).saveBoxes(loaded);
  const again = await coldLaunch(stored).loadBoxes();
  assert.equal(again.boxes[1].customPresets.length, 0);
  assert.equal(again.boxes[1].controlPreset.id, 'current');
  assert.equal(again.boxes[0].customPresets[0].custom.name, 'My farm');
});

test('a freed Basic slot stays empty across restart with other trial pairings saved', async () => {
  const stored = persisted({});
  const { boxes } = await coldLaunch(stored).loadBoxes();
  await coldLaunch(stored).saveBoxes({ boxes, activeBoxId: null });
  const reopened = await coldLaunch(stored).loadBoxes();
  assert.equal(reopened.activeBoxId, null);
  assert.equal(reopened.boxes[0].token, 't');

  for (const priorId of [undefined, 'missing-box']) {
    await coldLaunch(stored).saveBoxes({ boxes, activeBoxId: priorId });
    assert.equal((await coldLaunch(stored).loadBoxes()).activeBoxId, 'box-0');
  }
});
