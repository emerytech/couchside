import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePuckFirmware, keepPuckFlashResult, puckCheckMessage, puckReleaseHint, pairingNameValid, pairingDeviceLabel, pairingSlotLabel, pairingSlotSummary } from '../openpuck.ts';

test('firmware hints distinguish connected receivers, mounted boards and batch mode', () => {
  assert.match(puckReleaseHint('puck_present', false), /Inspect.*compare versions.*bootloader/);
  assert.match(puckReleaseHint('no_board', false), /NICENANO/);
  assert.match(puckReleaseHint('board_ready', false), /update mode/);
  for (const state of ['puck_present', 'board_ready', 'no_board']) {
    assert.match(puckReleaseHint(state, true), /pinned version/);
    assert.doesNotMatch(puckReleaseHint(state, false), /up to date|on the newest/i);
  }
});

test('a confirmed flash survives the USB reboot, including a temporary disconnect', () => {
  for (const [from, to] of [
    ['board_ready', 'puck_present'], ['board_ready', 'no_board'], ['no_board', 'puck_present'],
  ]) {
    assert.ok(keepPuckFlashResult(from, to, 'ok'));
    for (const tone of ['err', 'info', undefined]) assert.equal(keepPuckFlashResult(from, to, tone), false);
  }
  assert.equal(keepPuckFlashResult('puck_present', 'board_ready', 'ok'), false);
  assert.equal(keepPuckFlashResult('puck_present', 'no_board', 'ok'), false);
  assert.equal(keepPuckFlashResult('no_board', 'board_ready', 'ok'), false);
  assert.equal(keepPuckFlashResult(undefined, 'puck_present', 'ok'), false);
});
test('installed device build determines update need, not the agent pin', () => {
  assert.equal(comparePuckFirmware('0.9.39', '0.9.40'), 'older');
  assert.equal(comparePuckFirmware('0.9.40', '0.9.40'), 'current');
  assert.equal(comparePuckFirmware('0.9.41', '0.9.40'), 'newer');
  assert.equal(comparePuckFirmware('0.9.40-custom', '0.9.41'), 'unknown');
  assert.equal(comparePuckFirmware('0.9.40', '0.9.41', true), 'unknown');
});
test('USB pass does not imply wireless or full controller validation', () => {
  assert.match(puckCheckMessage({ ok: true, usb_ok: true, wireless_ok: false, responses: 20 }), /Wireless input not confirmed/);
  assert.match(puckCheckMessage({ ok: true, usb_ok: true, wireless_ok: true, responses: 20 }), /does not verify every button/);
  assert.doesNotMatch(puckCheckMessage({ ok: false, error: 'Disconnected' }), /passed|confirmed/);
});

test('pairing labels distinguish controller routes and preserve slot shortcuts', () => {
  const pad = { kind: 'controller' as const, id: 'u:PAD', serial: 'PAD', slots: [] };
  assert.equal(pairingDeviceLabel(pad), 'USB controller PAD');
  assert.equal(pairingDeviceLabel({ ...pad, via: 'RECEIVER' }), 'Wireless controller PAD');
  assert.equal(pairingSlotLabel(pad, 1), 'Slot 1 · R1');
  assert.equal(pairingSlotLabel(pad, 2), 'Slot 2 · L1');
  assert.equal(pairingSlotLabel({ ...pad, kind: 'puck' }, 4), 'Slot 4');
  for (const name of ['Den', 'Living room', 'x'.repeat(15)]) assert.ok(pairingNameValid(name));
  for (const name of ['', ' Sofa', 'Sofa ', 'x'.repeat(16), 'A\0B', '📺']) assert.ok(!pairingNameValid(name));
});

test('collapsed pairing summaries distinguish active slots from available space', () => {
  const pad = { id: 'u:PAD', serial: 'PAD', kind: 'controller' as const, slots: [
    { slot: 1, used: true, active: true, name: 'Valve' },
    { slot: 2, used: false, active: false, name: '' },
  ] };
  assert.equal(pairingSlotSummary(pad), 'Selected slot 1 · 1 free');
  const full = pad.slots.map(slot => ({ ...slot, used: true, active: false }));
  assert.equal(pairingSlotSummary({ ...pad, slots: full }), '0 free');
  const puck = { ...pad, kind: 'puck' as const, slots: [
    ...pad.slots, { ...pad.slots[0], slot: 3 }, { ...pad.slots[1], slot: 4 },
  ] };
  assert.equal(pairingSlotSummary(puck), 'Live slots 1, 3 · 2 free');
  assert.equal(pairingSlotSummary({ ...puck, slots: pad.slots }), 'Live slot 1 · 1 free');
});
