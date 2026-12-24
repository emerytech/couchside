import assert from 'node:assert/strict';
import test from 'node:test';
import type { Launcher, RecoPick } from '../api';
import { knownTitles, rememberTitles, resolvePick, subscribeToTitles, titleScope, validLaunchers } from '../playTitles.ts';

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

test('editing the host or port and reusing an address all isolate cached titles', () => {
  const original = titleScope('pc', 'living-room:8787');
  rememberTitles(original, [game]);
  assert.equal(resolvePick(pick, knownTitles(titleScope('pc', 'living-room:8787'))).name, game.label);
  assert.equal(knownTitles(titleScope('pc', 'office:8787')), undefined);
  assert.equal(knownTitles(titleScope('pc', 'living-room:8790')), undefined);
  assert.equal(knownTitles(titleScope('second-pc', 'living-room:8787')), undefined);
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
