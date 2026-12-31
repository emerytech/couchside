import assert from 'node:assert/strict';
import test from 'node:test';
import { pairingKey, patchBox } from '../boxConn.ts';
import { controllerGate } from '../virtualController.ts';
import {
  canManagePortal, canManagePortalStartup, canVerifyPortal, portalAction, portalApprovalTitle, portalDescription,
  portalInProgress, portalMessage, portalRequest, portalSource, portalStatus, portalSummary, type PortalCommand, type PortalStatus,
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

test('Portal source matches the installed public beta even when an update is offered', () => {
  for (const beta of [37, 38, 39, 100]) {
    const installed = { ...active, version: `0.1.0-beta.${beta}`, update_available: true };
    assert.deepEqual(portalSource(installed), {
      url: `https://downloads.couchside.tv/portal/0.1.0-beta.${beta}/Couchside-Portal-source.tar.gz`,
      label: `Portal beta.${beta} source and licenses`,
    });
  }
});

test('offline, uninstalled, private and malformed versions use the trusted beta.38 archive', () => {
  const fallback = {
    url: 'https://downloads.couchside.tv/portal/0.1.0-beta.38/Couchside-Portal-source.tar.gz',
    label: 'Portal beta.38 source and licenses',
  };
  assert.deepEqual(portalSource(), fallback);
  assert.deepEqual(portalSource(null), fallback);
  assert.deepEqual(portalSource({ ...idle, version: '0.1.0-beta.37' }), fallback);
  for (const version of ['', '0.1.0-beta.36', '0.1.0-beta.039', '0.1.0-beta.39/../../other',
    '0.1.0-beta.39?url=https://example.org', 'https://example.org/0.1.0-beta.39',
    '0.1.0-beta.39\n', '0.1.0-beta.9007199254740993', '0.2.0-beta.39']) {
    assert.deepEqual(portalSource({ ...active, version }), fallback);
  }
});

test('a startup host with a pending update explains verification and pairing retention first', () => {
  for (const streaming_startup of ['off', 'pending', 'ready', 'fallback', 'incompatible'] as const) {
    const description = portalDescription({ ...active, streaming_startup, update_available: true });
    assert.match(description, /Update Portal to verify streaming.*stay paired/);
    assert.doesNotMatch(description, /blocks streaming/);
  }
});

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
  assert.match(portalDescription(stock), /If hosting is off, choose Host/);
  for (const patch of [{ update_available: true }, { available: false }, { busy: true }, { enabled: false }]) {
    assert.doesNotMatch(portalDescription({ ...stock, ...patch }), /choose Host/);
  }
  assert.match(portalDescription({ ...active, headless: true }), /Bazzite.*stream games/);
  assert.match(portalDescription(active), /requires a compatible host/);
  assert.match(portalDescription(idle), /compatible host/);
  assert.equal(portalStatus({ ...idle, controller_only: true }), null);
  assert.equal(portalStatus({ ...active, controller_only: 'true' }), null);
  assert.equal(portalStatus({ ...stock, headless: true }), null);
});

test('streaming startup always leaves Portal enabled and cannot fall through to another request', () => {
  for (const startup of [true, false]) {
    const cmd = { enabled: true, startup, reboot: true, id: 'other' } as const;
    assert.deepEqual(portalRequest(cmd), {
      path: '/api/addons/request', body: { id: 'portal', enabled: true, startup },
    });
  }
  for (const cmd of [{ startup: true }, { enabled: false, startup: false }, { enabled: false, startup: true },
    { enabled: true, pin: '004200', startup: true }, { enabled: true, startup: 'false' },
    { enabled: true, startup: null }, { enabled: true, startup: 0 }, { enabled: true, startup: undefined }]) {
    assert.throws(() => portalRequest(cmd as PortalCommand), /startup/);
  }
});

test('only a capable Steam Machine offers streaming startup, with controls for its reported state', () => {
  for (const [streaming_startup, enable, disable, description] of [
    ['off', true, false, /after your next restart/],
    ['pending', false, true, /already restarted.*wait a minute and refresh.*Remote → Steam Machine.*paired handheld/],
    ['ready', false, true, /Streaming is ready.*paired handheld.*Remote → Steam Machine.*L3 \+ R3.*Show game on handheld/],
    ['fallback', true, true, /couldn’t verify streaming.*standard setup unless you retry/],
    ['incompatible', false, true, /Host is on in Portal.*refresh.*may not support streaming.*controller/],
  ] as const) {
    const host = { ...active, controller_only: streaming_startup !== 'ready', streaming_startup };
    assert.ok(portalStatus(host));
    assert.match(portalDescription(host), description);
    assert.doesNotMatch(portalDescription(host), /choose Host/);
    assert.equal(canManagePortalStartup(host, true), enable);
    assert.equal(canManagePortalStartup(host, false), disable);
    assert.equal(canManagePortalStartup({ ...host, available: false }, true), false);
    assert.equal(canManagePortalStartup({ ...host, available: false }, false), disable);
  }
  const fallback = { ...active, streaming_startup: 'fallback' } as const;
  for (const p of [idle, active, { ...active, controller_only: true }, { ...active, headless: true },
    { ...fallback, busy: true }, { ...fallback, retry_after: 15 }, { ...fallback, remote_paused: true },
    { ...fallback, state: 'installing' as const }, { ...fallback, state: 'preparing' as const }]) {
    assert.equal(canManagePortalStartup(p, true), false);
    assert.equal(canManagePortalStartup(p, false), false);
  }
  for (const patch of [{ role: 'handheld' }, { supported: false }, { installed: false }, { enabled: false },
    { headless: true }, { streaming_startup: 'unknown' }, { streaming_startup: false }, { streaming_startup: null }]) {
    assert.equal(portalStatus({ ...fallback, ...patch }), null);
  }
});

test('the PIN prompt identifies both streaming changes independently of Portal updates', () => {
  assert.equal(portalApprovalTitle(pending), 'Install Portal?');
  const request = { ...pending, role: 'host', installed: true, enabled: true, update_available: true } as const;
  for (const requested_startup of [true, false]) {
    const p = { ...request, streaming_startup: requested_startup ? 'off' : 'ready', requested_startup } as const;
    assert.ok(portalStatus(p));
    assert.ok(canVerifyPortal(p));
    assert.equal(canManagePortalStartup(p, requested_startup), false);
    assert.equal(portalApprovalTitle(p), requested_startup ? 'Turn on streaming at startup?' : 'Turn off streaming at startup?');
    assert.equal(canVerifyPortal({ ...p, expires_in: 0 }), false);
    const saving = { ...p, state: 'installing', remote_paused: false } as const;
    assert.ok(portalStatus(saving));
    assert.match(portalMessage(saving), /Saving streaming/);
  }
  assert.equal(portalStatus({ ...request, requested_startup: true }), null);
  const enable = { ...request, streaming_startup: 'off', requested_startup: true };
  for (const patch of [{ requested_startup: 'true' }, { requested_startup: false }, { requested_enabled: false },
    { requested_enabled: null }, { streaming_startup: 'incompatible' }, { state: 'idle' }]) {
    assert.equal(portalStatus({ ...enable, ...patch }), null);
  }
});
