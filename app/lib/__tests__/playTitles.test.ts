import assert from 'node:assert/strict';
import test from 'node:test';
import type { Launcher, Recommendation, RecoPick } from '../api';
import { pairingKey, patchBox } from '../boxConn.ts';
import { buildWidgetPayload } from '../widget/widgetPayload.ts';
import { indexTitles, knownTitles, needsTitles, rememberTitles, resolvePick, subscribeToTitles, validLaunchers } from '../playTitles.ts';

const game: Launcher = { kind: 'steam', id: 'steam:620', appid: 620, label: 'Portal 2' };
const pick: RecoPick = {
  appid: '620', name: 'App 620', score: 74, tag: 'Rediscover', hours: 8,
  installed: true, bucket: 'rediscover', days_since: 17, reason: 'Pick it up again.',
};

test('a local Steam title replaces just the placeholder and keeps recommendation order, IDs and details', () => {
  rememberTitles('legion', [game, { ...game, kind: 'shortcut', label: 'Ignore me' }]);
  const picks = [pick, { ...pick, appid: '200', name: 'App 200' }, { ...pick, name: 'My custom title' }];
  const resolved = picks.map(p => resolvePick(p, knownTitles('legion')));
  assert.deepEqual(resolved, [{ ...pick, name: 'Portal 2' }, picks[1], picks[2]]);
  assert.equal(pick.name, 'App 620');
  assert.equal(resolvePick({ ...pick, name: '620' }, knownTitles('legion')).name, 'Portal 2');
  assert.equal(resolvePick({ ...pick, name: '' }).name, 'App 620');
});

test('Play never borrows a title from another PC or in demo, and refresh replaces the snapshot', () => {
  let calls = 0;
  const unsubscribe = subscribeToTitles(() => calls++);
  rememberTitles('pc', [game]);
  assert.equal(knownTitles(null), undefined);
  assert.equal(knownTitles('other'), undefined);
  assert.equal(resolvePick(pick, knownTitles('pc')).name, game.label);
  rememberTitles('pc', []);
  assert.equal(resolvePick(pick, knownTitles('pc')).name, pick.name);
  unsubscribe();
  rememberTitles('other', [game]);
  assert.equal(knownTitles('pc'), undefined);
  assert.equal(calls, 2);
});

test('editing a host, re-pairing at the same address or switching PCs isolate cached titles', () => {
  const pc = { id: 'pc', name: 'PC', host: 'living-room', port: 8787, token: 'old', padMode: 'gamepad' as const };
  rememberTitles(pairingKey(pc), [game]);
  const renamed = patchBox(pc, { name: 'Living room' })!;
  assert.equal(resolvePick(pick, knownTitles(pairingKey(renamed))).name, game.label);
  for (const change of [{ host: 'office' }, { port: 8790 }, { token: 'new' }]) {
    assert.equal(knownTitles(pairingKey(patchBox(pc, change)!)), undefined);
  }
  assert.equal(knownTitles(pairingKey({ ...pc, id: 'second-pc' })), undefined);
});

test('missing launcher lists clear names and malformed labels cannot break Launch or Play', () => {
  for (const raw of [null, undefined, {}]) {
    rememberTitles('pc', [game]);
    rememberTitles('pc', validLaunchers(raw));
    assert.equal(resolvePick(pick, knownTitles('pc')).name, pick.name);
  }
  const games = validLaunchers([null, { ...game, label: 42 }, { ...game, label: null }, game]);
  assert.deepEqual(games, [game]);
  rememberTitles('pc', games);
  assert.equal(resolvePick({ ...pick, name: 42 } as unknown as RecoPick, knownTitles('pc')).name, game.label);
});

const recommendation: Recommendation = {
  available: true, generated: 10, primary: pick, alternates: [], counts: {},
};

test('opening Play before Launch fills the primary, rail and widget from one local list', () => {
  const primary = { ...pick, appid: '489830', name: 'App 489830' };
  const alternates = [
    { ...pick, appid: '1868140', name: '1868140' },
    { ...pick, appid: '3710390', name: '' },
    { ...pick, name: 'Personal display name' },
  ];
  const data = { ...recommendation, primary, alternates };
  const fromLaunch = knownTitles('cold-start');
  assert.equal(needsTitles(data, fromLaunch), true);
  const names = ['The Elder Scrolls V: Skyrim Special Edition', 'DAVE THE DIVER', 'Prison Escape Simulator: Dig Out Demo'];
  const games = [489830, 1868140, 3710390].map((appid, i) => ({
    ...game, id: 'steam:' + appid, appid, label: names[i],
  }));
  const index = indexTitles(validLaunchers([game, ...games]));
  const picks = [primary, ...alternates].map(p => resolvePick(p, fromLaunch, index));
  assert.deepEqual(picks.map(p => p.name), [...names, alternates[2].name]);
  assert.deepEqual(picks.map(p => p.appid), ['489830', '1868140', '3710390', '620']);
  assert.equal(primary.name, 'App 489830');
  assert.equal(buildWidgetPayload({ ...data, primary: picks[0] }, null, 42).tonight?.title, names[0]);
  assert.equal(knownTitles('cold-start'), undefined);
});

test('the launcher lookup runs only for an unresolved pick, including a rail-only miss', () => {
  const named = { ...pick, name: 'Portal 2' };
  const ready = { ...recommendation, primary: named, alternates: [named] };
  assert.equal(needsTitles(null), false);
  assert.equal(needsTitles({ ...recommendation, available: false }), false);
  assert.equal(needsTitles({ ...recommendation, primary: null }), false);
  assert.equal(needsTitles(ready), false);
  const missing = { ...ready, alternates: [pick] };
  assert.equal(needsTitles(missing), true);
  assert.equal(needsTitles(missing, indexTitles([game])), false);
  assert.equal(needsTitles(missing, indexTitles([{ ...game, kind: 'shortcut' }])), true);
  assert.equal(resolvePick(named, indexTitles([{ ...game, label: 'Other' }])), named);
});

test('malformed or placeholder launcher names cannot replace good titles or hide failed lookups', () => {
  const bad = validLaunchers([{}, null, { ...game, label: 42 }, { ...game, label: '  app 620 ' }, { ...game, label: '620' }]);
  assert.equal(indexTitles(bad).size, 0);
  assert.equal(resolvePick(pick, undefined, indexTitles([game, ...bad])).name, game.label);
  assert.equal(resolvePick({ ...pick, name: ' ' }, undefined, indexTitles(bad)).name, 'App 620');
});
