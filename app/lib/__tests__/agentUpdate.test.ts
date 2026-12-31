import assert from 'node:assert/strict';
import test from 'node:test';
import { canStartUpdate, manualUpdateHint, updateHighlight, updateSummary } from '../agentUpdate.ts';

const win = { installed: '0.4.17-win', latest: '0.4.18-win', checked_at: 1, tag: null, notes: null,
  available: true, apply_enabled: true };
test('disabled and inconclusive checks never claim the installed agent is current', () => {
  assert.match(updateSummary({ ...win, disabled: true, available: false }), /off/);
  assert.match(updateSummary({ ...win, error: 'offline', available: false }), /Couldn/);
  assert.match(updateSummary({ ...win, latest: null, available: false }), /Couldn/);
  assert.match(updateSummary({ ...win, available: false, latest: win.installed }), /Up to date/);
  assert.match(updateSummary(win), /0.4.18-win/);
});
test('blocked Windows builds get installer guidance and no update action', () => {
  const blocked = { ...win, apply_blocked: 'preview' };
  assert.equal(canStartUpdate(win), true);
  assert.equal(canStartUpdate(blocked), false);
  assert.equal(canStartUpdate({ ...win, disabled: true }), false);
  assert.equal(canStartUpdate({ ...win, apply_enabled: false }), false);
  assert.match(manualUpdateHint(blocked), /couchside.tv\/windows/);
  assert.doesNotMatch(manualUpdateHint(win), /couchside update/);
  assert.match(manualUpdateHint({ ...win, installed: '2.9.142' }), /couchside update/);
});
test('a Windows installer already in progress cannot be started again', () => {
  for (const state of ['running', 'launched', 'completed']) {
    const pending = { ...win, apply_state: { state } };
    assert.equal(canStartUpdate(pending), false);
    assert.match(manualUpdateHint(pending), /Check the installer/);
  }
});

test('the current Portal highlight is just the first sentence, without version-specific setup steps', () => {
  const notes = '- **Couchside Portal is an optional beta.** In Couchside 2.9.92, open Setup → Add-ons.\n- Another change.';
  assert.equal(updateHighlight(notes), 'Couchside Portal is an optional beta.');
});

test('headings, wrapped text, linked labels and version numbers stay readable in the preview', () => {
  assert.equal(updateHighlight('## Mock update 2.9.9\r\n\r\n- A shiny new thing\r\n- A small fix'), 'A shiny new thing');
  assert.equal(updateHighlight('- **Virtual Controller (Beta)** now detects\n  SteamOS and Bazzite separately. More.'),
    'Virtual Controller (Beta) now detects SteamOS and Bazzite separately.');
  assert.equal(updateHighlight('1. Try [Portal](https://example.org) in `2.9.93`! More.'), 'Try Portal in 2.9.93!');
  assert.equal(updateHighlight('Wake from the couch\n\nMore details'), 'Wake from the couch');
});

test('no preview for missing notes, structural markup or a bare link', () => {
  for (const notes of [null, undefined, '', '\n ## Changes\n', '---', 'https://example.org', '<!-- comment -->', '```sh\ncmd']) {
    assert.equal(updateHighlight(notes), null);
  }
});
