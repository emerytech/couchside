import assert from 'node:assert/strict';
import test from 'node:test';
import { pairingKey, patchBox } from '../boxConn.ts';
import { controllerGate } from '../virtualController.ts';
import {
  canManagePortal, canVerifyPortal, portalAction, portalDescription, portalInProgress, portalMessage,
  portalRequest, portalStatus, portalSummary, type PortalStatus,
} from '../portalAddon.ts';

const idle: PortalStatus = {
  id: 'portal', role: 'handheld', supported: true, available: true, busy: false,
  installed: false, enabled: false, version: '', update_available: false, detail: '',
  state: 'idle', requested_enabled: null, remote_paused: false,
  expires_in: 0, attempts_remaining: 5, retry_after: 0,
};
const active: PortalStatus = { ...idle, role: 'host', installed: true, enabled: true, version: '0.2' };
const pending: PortalStatus = {
  ...idle, state: 'pending', requested_enabled: true, remote_paused: true, expires_in: 120, retry_after: 150,
};

test('Portal requests always target one bundled add-on and preserve leading zeros', () => {
  assert.deepEqual(portalRequest(), { path: '/api/addons/portal' });
  for (const enabled of [true, false]) {
    const cmd = { enabled, url: 'ignored', id: 'other', stable_wifi: true };
    assert.deepEqual(portalRequest(cmd), { path: '/api/addons/request', body: { id: 'portal', enabled } });
  }
  const cmd = { pin: '004200', path: 'ignored', enabled: false };
  assert.deepEqual(portalRequest(cmd), { path: '/api/addons/verify', body: { id: 'portal', pin: '004200' } });
  for (const pin of ['12345', '1234567', '1234 5', '123456 ', '１２３４５６', 123456]) {
    assert.throws(() => portalRequest({ pin: pin as string }), /six digits/);
  }
});

test('malformed replies cannot offer controls, including partial 403 error replies', () => {
  for (const p of [idle, active, pending, { ...pending, error: 'Incorrect PIN.' },
    { ...idle, role: '', supported: false }]) assert.ok(portalStatus(p));
  for (const p of [null, '1', 1, {}, { error: 'Wrong device' }, { ...idle, id: 'ports' },
    { ...idle, role: 'pc' }, { ...idle, enabled: 'false' }, { ...pending, state: 'unknown' },
    { ...pending, attempts_remaining: -1 }, { ...idle, retry_after: undefined },
    { ...pending, requested_enabled: 1 }, { ...pending, expires_in: NaN }]) {
    assert.equal(portalStatus(p), null);
  }
});

test('Prefs only shows Portal state or an available action from a complete status read', () => {
  assert.equal(portalSummary(idle), 'Install');
  assert.equal(portalSummary(active), 'On');
  assert.equal(portalSummary({ ...active, state: 'approved', enabled: false }), 'Off');
  assert.equal(portalSummary({ ...active, update_available: true }), 'Update');
  for (const reply of [null, { enabled: true }, pending, { ...active, state: 'failed' },
    { ...idle, available: false }, { ...idle, busy: true }, { ...active, supported: false },
    { ...active, headless: true, setup_ready: true }, { ...active, update_available: true, available: false }]) {
    assert.equal(portalSummary(reply), 'Manage');
  }
});

test('only an approved, available device status can offer the intended action', () => {
  assert.equal(portalAction(idle, true), 'Install');
  assert.equal(canManagePortal(idle, true), true);
  assert.equal(canManagePortal(idle, false), false);
  assert.equal(canManagePortal(active, true), false);
  assert.equal(canManagePortal(active, false), true);
  assert.equal(portalAction(active, false), 'Disable');
  const disabled = { ...active, enabled: false };
  assert.equal(portalAction(disabled, true), 'Enable');
  assert.equal(canManagePortal(disabled, true), true);
  assert.equal(canManagePortal({ ...disabled, available: false }, true), false);
  assert.equal(canManagePortal({ ...active, available: false }, false), true);
  const update = { ...active, update_available: true };
  assert.equal(portalAction(update, true), 'Update');
  assert.equal(canManagePortal(update, true), true);
  assert.equal(canManagePortal(update, false), true);
  for (const patch of [{ busy: true }, { supported: false }, { retry_after: 2 }, { remote_paused: true }]) {
    assert.equal(canManagePortal({ ...update, ...patch }, true), false);
    assert.equal(canManagePortal({ ...update, ...patch }, false), false);
  }
});

test('only a pending, paused, unexpired approval with remaining attempts accepts a PIN', () => {
  assert.equal(canVerifyPortal(pending), true);
  assert.equal(canVerifyPortal({ ...pending, requested_enabled: false }), true);
  for (const patch of [{ remote_paused: false }, { expires_in: 0 }, { attempts_remaining: 0 },
    { requested_enabled: null }, { supported: false }]) assert.equal(canVerifyPortal({ ...pending, ...patch }), false);
  for (const state of ['preparing', 'pending', 'installing'] as const) {
    const p = { ...active, state };
    assert.equal(portalInProgress(p), true);
    assert.equal(canManagePortal(p, false), false);
    assert.equal(canVerifyPortal(p), false);
  }
  for (const state of ['approved', 'declined', 'locked', 'failed', 'expired'] as const) {
    const p = { ...pending, state };
    assert.equal(portalInProgress(p), false);
    assert.equal(canVerifyPortal(p), false);
    if (state !== 'approved') assert.ok(portalMessage(p));
  }
});

test('the approval session survives metadata updates and is retired on re-pair or target change', () => {
  const box = { id: 'dev', name: 'Deck', host: 'deck.local', token: 'old', port: 8787, padMode: 'swipe' as const };
  const metadata = patchBox(box, { lastIp: '10.1.1.2' })!;
  const repaired = patchBox(metadata, { token: 'new' })!;
  assert.equal(pairingKey(box), pairingKey(metadata));
  assert.notEqual(pairingKey(metadata), pairingKey(repaired));
  assert.notEqual(pairingKey(box), pairingKey({ ...box, id: 'other' }));
  const gate = controllerGate();
  const request = gate.begin()!;
  assert.equal(request(), true);
  gate.retire();
  assert.equal(gate.begin()!(), true);
  assert.equal(request(), false);
});

test('stock Steam Machine explicitly shows the video limitation while Bazzite can stream', () => {
  const stock = { ...active, controller_only: true };
  assert.ok(portalStatus(stock));
  assert.match(portalDescription(stock), /Controller only.*cannot stream video/);
  assert.match(portalDescription({ ...active, headless: true }), /Bazzite.*stream games/);
  assert.match(portalDescription(active), /requires a compatible host/);
  assert.match(portalDescription(idle), /compatible host/);
  assert.equal(portalStatus({ ...idle, controller_only: true }), null);
  assert.equal(portalStatus({ ...active, controller_only: 'true' }), null);
  assert.equal(portalStatus({ ...stock, headless: true }), null);
});
