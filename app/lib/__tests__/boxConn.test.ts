/**
 * connFromBox must ALWAYS carry the TLS pin fields, so no UI path can hand-roll a
 * conn that drops secure/tlsPort/pinModulus and leaks the bearer token over
 * plaintext to a securely-paired box (KI-096: fleet.tsx status poll,
 * RemotePowerBar wol-relay). Install-free (strip-types glob).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { connectionForTest, connFromBox, connIsPinned, pairingKey, patchBox } from '../boxConn.ts';

const secureBox = {
  host: 'steam-machine.local',
  port: 8787,
  token: 'tok-abc',
  lastIp: '10.1.1.38',
  secure: true as const,
  tlsPort: 8788,
  pinModulus: 'a'.repeat(64),
};

const plainBox = {
  host: 'oldbox.local',
  port: 8787,
  token: 'tok-xyz',
  lastIp: '10.1.1.50',
};

test('a secure box keeps all three pin fields, so the transport stays pinned', () => {
  const c = connFromBox(secureBox);
  assert.equal(c.secure, true, 'secure carried');
  assert.equal(c.tlsPort, 8788, 'tlsPort carried');
  assert.equal(c.pinModulus, 'a'.repeat(64), 'pinModulus carried');
  assert.ok(connIsPinned(c), 'attempt() would take the pinned path (token off the wire)');
  // and it still carries what a request needs
  assert.equal(c.host, 'steam-machine.local');
  assert.equal(c.token, 'tok-abc');
  assert.equal(c.lastIp, '10.1.1.38');
});

test('a plaintext-paired box stays plaintext (no pin fabricated)', () => {
  const c = connFromBox(plainBox);
  assert.equal(connIsPinned(c), false, 'a box that was never TLS-paired is not forced pinned');
  assert.equal(c.secure, undefined);
  assert.equal(c.tlsPort, undefined);
  assert.equal(c.pinModulus, undefined);
});

test('no secure field is ever silently dropped (the KI-096 regression)', () => {
  // The failure the leak came from: a conn built for a secure box that is MISSING
  // any one pin field falls to the plaintext token path. connFromBox must never
  // produce that from a secure box.
  const c = connFromBox(secureBox);
  const missingAny = c.secure === undefined || c.tlsPort === undefined || c.pinModulus === undefined;
  assert.equal(missingAny, false, 'a secure box never yields a conn missing a pin field');
});

const paired = { ...secureBox, id: 'one', name: 'PC', padMode: 'gamepad' as const };

test('metadata learning preserves the poll and never persists a pairing key', () => {
  const key = pairingKey(paired);
  assert.ok(!key.includes(paired.token) && !key.includes(paired.pinModulus));
  const metadata = { lastSeen: 101, lastIp: '10.1.1.12', version: '3', name: 'Renamed' };
  const next = patchBox(paired, metadata, key)!;
  assert.equal(pairingKey(next), key);
  assert.deepEqual(next, { ...paired, ...metadata });
  assert.notEqual(pairingKey({ ...paired }), key);
});

test('Steam Controller sightings stay with the original paired host', () => {
  const key = pairingKey(paired);
  const seen = patchBox(paired, { steamControllerSeen: 123, caps: {
    gamepad: true, steam: true, media: true, tv: false, screen: true, power_schedule: true, controller_menu: true,
  } }, key)!;
  assert.equal(pairingKey(seen), key);
  assert.equal(patchBox(seen, { name: 'TV' })?.steamControllerSeen, 123);
  const replacement = patchBox(seen, { token: 'new' })!;
  assert.equal(replacement.steamControllerSeen, undefined);
  assert.equal(replacement.caps?.controller_menu, undefined);
  assert.equal(seen.caps?.controller_menu, true);
  assert.equal(replacement.caps?.gamepad, true);
  assert.equal(patchBox(replacement, { steamControllerSeen: 456 }, key), null);
});

test('a re-pair or edited endpoint rejects late metadata and last-seen writes', () => {
  const oldKey = pairingKey(paired);
  for (const patch of [
    { token: 'replacement' }, { pinModulus: 'b'.repeat(64) }, { fp: 'new' },
    { secure: false }, { tlsPort: 8800 }, { host: 'other.local' }, { port: 1234 },
  ]) {
    const next = patchBox(paired, patch)!;
    const key = pairingKey(next);
    assert.notEqual(key, oldKey);
    assert.equal(patchBox(next, { lastSeen: 200 }, oldKey), null);
    assert.equal(patchBox(next, { lastIp: '10.1.1.12' }, oldKey), null);
    assert.equal(patchBox(next, { lastSeen: 300 }, key)?.lastSeen, 300);
  }
});

test('connection repair tests the edited address and never drops a pairing pin', () => {
  const draft = { host: 'new.local', port: 8787, token: '' };
  const s = connectionForTest(secureBox, draft);
  assert.ok(s && connIsPinned(s));
  assert.equal(s.pinModulus, secureBox.pinModulus);
  assert.equal(s.token, secureBox.token);
  assert.equal(s.host, draft.host);
  assert.equal(s.lastIp, undefined);
  assert.equal(connectionForTest({ ...secureBox, pinModulus: undefined }, draft), null);
  assert.equal(connectionForTest({ ...plainBox, fp: 'incomplete' }, draft), null);
  assert.equal(connectionForTest(plainBox, { ...draft, token: 'edited' })?.token, 'edited');
});
