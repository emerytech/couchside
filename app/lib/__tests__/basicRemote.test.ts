import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenSetupPage, canShowPrefSection, basicSessionActions, effectivePadMode, usableBoxes, checkPairingLimit, BoxLimitError } from '../basicRemote.ts';

test('expiry projects existing box layouts onto the mouse and keeps the saved choice available on unlock', () => {
  for (const saved of ['gamepad', 'swipe', 'trackpad', 'move', 'menus', 'remote', 'tvnav', 'note'] as const) {
    assert.equal(effectivePadMode(saved, true, true), 'trackpad');
    assert.equal(effectivePadMode(saved, false, false), saved);
    assert.equal(effectivePadMode(saved, false, true), ['gamepad', 'move'].includes(saved) ? 'swipe' : saved);
  }
});

test('only advertised recovery and mode-switch actions qualify for basic access', () => {
  const offered = ['reboot', 'restart-session', 'custom-script', 'switch-desktop', 'poweroff'];
  assert.deepEqual(offered.filter(id => basicSessionActions.has(id)), ['restart-session', 'switch-desktop']);
  assert.equal(basicSessionActions.has('return-gamemode'), true);
});

test('expiry keeps the active box, preserves the saved fleet and allows same-box repair', () => {
  const fleet = [{ id: 'desk' }, { id: 'living-room' }];
  assert.deepEqual(usableBoxes(fleet, 'living-room', true), [fleet[1]]);
  assert.throws(() => checkPairingLimit(true, 'living-room', 'desk'), BoxLimitError);
  assert.throws(() => checkPairingLimit(true, 'living-room'), BoxLimitError);
  checkPairingLimit(true, 'living-room', 'living-room');
  checkPairingLimit(true, null);
  assert.deepEqual(usableBoxes(fleet, 'living-room', false), fleet);
  checkPairingLimit(false, 'living-room', 'desk');
  checkPairingLimit(false, 'living-room');
});

test('Basic can adjust preferences and manage Portal, with only one active box', () => {
  const tabs = ['boxes', 'prefs', 'logs', 'account'];
  assert.deepEqual(tabs.filter(tab => canOpenSetupPage(tab, true)), ['boxes', 'prefs', 'account']);
  assert.deepEqual(tabs.filter(tab => canOpenSetupPage(tab, false)), tabs);
  assert.equal(canOpenSetupPage('addons', false), false);
  assert.equal(canOpenSetupPage('portal', true), true);
  assert.equal(canOpenSetupPage('portal', false), true);
  assert.throws(() => checkPairingLimit(true, 'desktop', 'handheld'), BoxLimitError);
});

test('ending the free Portal beta leaves Basic preferences and Forever access intact', () => {
  assert.equal(canOpenSetupPage('portal', true, false), false);
  assert.equal(canOpenSetupPage('prefs', true, false), true);
  assert.equal(canOpenSetupPage('portal', false, false), true);
  assert.equal(canOpenSetupPage('logs', true, true), false);
});

test('Basic preferences expose only shared app and input sections', () => {
  const sections = ['general', 'appearance', 'input', 'touch', 'diagnostics', 'padLayout', 'padBehavior', 'media', 'stream'] as const;
  assert.deepEqual(sections.filter(id => canShowPrefSection(id, true)), ['general', 'appearance', 'input', 'touch']);
  assert.deepEqual(sections.filter(id => canShowPrefSection(id, false)), sections);
});
