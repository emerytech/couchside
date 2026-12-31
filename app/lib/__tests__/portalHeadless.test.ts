import assert from 'node:assert/strict';
import test from 'node:test';
import { portalStatus, type PortalStatus } from '../portalAddon.ts';
import { headlessAllowed, headlessRequest, setupGrant, startHeadless, type HeadlessAction,
  type HeadlessCommand, type PairScreen, type SetupResult } from '../portalHeadless.ts';

const conn = { host: 'gaming.local', port: 8787, secure: true, token: 'test',
  tlsPort: 8788, pinModulus: 'a'.repeat(128) };
const idle: PortalStatus = {
  id: 'portal', role: 'host', supported: true, available: true, busy: false, headless: true,
  installed: false, enabled: false, version: '', update_available: false, detail: '',
  state: 'idle', requested_enabled: null, remote_paused: false,
  expires_in: 0, attempts_remaining: 5, retry_after: 0,
};
const enabled = { ...idle, installed: true, enabled: true };
const pair = { action: 'pair', profile: 'deck-oled', steam: false } as const;
const session = '12ab'.repeat(16);
const issued = { state: 'authorized', proof: 'ab12'.repeat(16), expires_in: 900 };
const waiting = { state: 'waiting', session };
const code = { state: 'code', check: 'B32F 00AF', pin: '001293' };
const poll = { action: 'poll', session } as const;
const cancel = { action: 'cancel', session } as const;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('local authorization is required and the install and pairing gates are distinct', () => {
  assert.equal(headlessAllowed(idle, 'install'), true);
  assert.equal(headlessAllowed(idle, 'pair'), false);
  assert.equal(headlessAllowed(enabled, 'install'), false);
  assert.equal(headlessAllowed({ ...enabled, retry_after: 3 }, 'pair'), true);
  assert.equal(headlessAllowed({ ...idle, retry_after: 3 }, 'install'), false);
  assert.equal(portalStatus({ ...idle, headless: 'true' }), null);
  for (const patch of [{ headless: false }, { headless: undefined }, { role: 'handheld' as const },
    { busy: true }, { state: 'pending' as const }, { supported: false }, { remote_paused: true }]) {
    assert.equal(headlessAllowed({ ...idle, ...patch }, 'install'), false);
    assert.equal(headlessAllowed({ ...enabled, ...patch }, 'pair'), false);
  }
});

test('headless POST has a single path, a pinned destination and fixed, allowlisted fields', () => {
  for (const bad of [{ secure: false }, { token: '' }, { pinModulus: '' }, { tlsPort: 0 }]) {
    assert.throws(() => headlessRequest({ ...conn, ...bad }, pair), /Secure pairing/);
  }
  const access = setupGrant(issued, conn, Date.now())!;
  for (const command of [pair, { ...pair, profile: 'deck', steam: true }, { action: 'install' }, { action: 'disable' }, poll, cancel] as const) {
    const extra = { ...command, extra: 'ignored', proof: 'caller-specified' };
    assert.throws(() => headlessRequest(conn, extra), /permission/);
    const actual = headlessRequest(conn, extra, access);
    assert.deepEqual(actual, { path: '/api/addons/headless', body: { ...command, proof: issued.proof } });
  }
  for (const bad of [{ ...pair, steam: 'true' }, { ...pair, profile: 'steam' }, { action: 'other' },
    { ...poll, session: session.toUpperCase() }, { ...cancel, session: '52' }]) {
    assert.throws(() => headlessRequest(conn, bad as HeadlessCommand, access), /Invalid/);
  }
});

function fixture(replies: unknown[], cmd: HeadlessAction = pair) {
  const commands: HeadlessCommand[] = [];
  const screens: PairScreen[] = [];
  const results: SetupResult[] = [];
  const op = startHeadless(conn, cmd, async (recipient, body, current) => {
    assert.equal(recipient, conn);
    assert.ok(current());
    commands.push(body);
    return replies.shift();
  }, r => screens.push(r), r => results.push(r));
  return { commands, screens, results, op };
}

test('installation is issued once and returned to the normal status poll', async () => {
  const f = fixture([{ state: 'installing' }], { action: 'install' });
  await tick();
  assert.deepEqual(f.commands, [{ action: 'install' }]);
  assert.deepEqual(f.results, ['installing']);
  assert.deepEqual(f.screens, []);
});

test('polls every second and reveals a leading-zero PIN only for the displayed challenge', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture([waiting, code, code, { state: 'paired' }]);
  await tick();
  f.op.match(code.check);
  t.mock.timers.tick(999);
  assert.deepEqual(f.commands, [pair]);
  t.mock.timers.tick(1);
  await tick();
  f.op.match('FFFF FFFF');
  assert.deepEqual(f.screens, [{ state: 'waiting' }, { state: 'code', check: code.check }]);
  f.op.match(code.check);
  f.op.match(code.check);
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(f.screens.length, 3);
  assert.deepEqual(f.screens[2], code);
  t.mock.timers.tick(1000);
  await tick();
  f.op.cancel();
  t.mock.timers.tick(5000);
  assert.deepEqual(f.commands, [pair, poll, poll, poll]);
  assert.deepEqual(f.results, ['paired']);
});

test('cancel posts to the original host once and ignores any late poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: (r: unknown) => void;
  const late = new Promise(resolve => { release = resolve; });
  const f = fixture([waiting, late]);
  await tick();
  t.mock.timers.tick(1000);
  f.op.cancel();
  f.op.retire();
  release(code);
  await tick();
  f.op.match(code.check);
  assert.deepEqual(f.commands, [pair, poll, cancel]);
  assert.deepEqual(f.results, ['cancelled']);
  assert.deepEqual(f.screens, [{ state: 'waiting' }]);
});

test('backgrounding even before a session arrives cancels it without publishing state', async () => {
  const f = fixture([waiting]);
  f.op.retire();
  await tick();
  assert.deepEqual(f.commands, [pair, cancel]);
  assert.deepEqual(f.screens, []);
  assert.deepEqual(f.results, []);
});

test('a late session after blur can only be cancelled once on the original paired host', async () => {
  const access = setupGrant(issued, conn, Date.now())!;
  const cleanup = access.cancellation(conn);
  const sent: unknown[] = [];
  const op = startHeadless(conn, pair, async (target, command) => {
    sent.push(headlessRequest(target, command, command.action === 'cancel' ? cleanup : access).body);
    return waiting;
  }, () => assert.fail('retired screen changed'), () => assert.fail('retired operation reported a result'));
  op.retire();
  access.clear();
  assert.throws(() => headlessRequest(conn, cancel, access));
  assert.throws(() => headlessRequest({ ...conn, host: 'other.local' }, cancel, cleanup));
  for (const cmd of [pair, poll, {action:'install'}, {action:'disable'}] as const)
    assert.throws(() => headlessRequest(conn, cmd, cleanup));
  await tick();
  assert.deepEqual(sent, [{ ...pair, proof:issued.proof }, { ...cancel, proof:issued.proof }]);
  assert.throws(() => headlessRequest(conn, cancel, cleanup));
});

test('invalid session, changed challenge, failure and expiry all retire the credentials', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bad = fixture([{ ...waiting, session: 'a' }]);
  await tick();
  assert.deepEqual(bad.commands, [pair]);
  assert.deepEqual(bad.results, ['failed']);
  for (const reply of [{ ...code, check: '0000 ABBB' }, { ...code, pin: '999999' },
    { ...code, pin: '123' }, { state: 'waiting' }, { state: 'failed' }, { state: 'expired' }]) {
    const f = fixture([waiting, code, reply]);
    await tick();
    t.mock.timers.tick(1000);
    await tick();
    t.mock.timers.tick(1000);
    await tick();
    f.op.match(code.check);
    assert.deepEqual(f.screens, [{ state: 'waiting' }, { state: 'code', check: code.check }]);
    assert.deepEqual(f.results, [reply.state === 'expired' ? 'expired' : 'failed']);
    assert.deepEqual(f.commands, reply.state === 'expired' ? [pair, poll, poll] : [pair, poll, poll, cancel]);
  }
});

test('only the local setup window allows exchanging eight digits, even during a remote pause', () => {
  const status = { ...enabled, setup_ready: true, remote_paused: true };
  assert.ok(portalStatus(status));
  assert.equal(headlessAllowed(status, 'authorize'), true);
  for (const action of ['install', 'pair', 'disable'] as const) {
    assert.equal(headlessAllowed(status, action), false);
    assert.equal(headlessAllowed({ ...status, remote_paused: false }, action), false);
  }
  assert.equal(headlessAllowed(enabled, 'authorize'), false);
  for (const patch of [{ headless: false }, { role: 'handheld' }, { setup_ready: 'true' }, { supported: false }]) {
    assert.equal(portalStatus({ ...status, ...patch }), null);
  }
  const auth = { action: 'authorize', code: '00123456' } as const;
  const extra = { ...auth, proof: issued.proof };
  assert.deepEqual(headlessRequest(conn, extra), { path: '/api/addons/headless', body: auth });
  for (const input of ['1234567', '123456789', '１２３４５６７８', '1234 5678', '12345678 ', 'abcdefgh', 12345678]) {
    assert.throws(() => headlessRequest(conn, { ...auth, code: input as string }), /eight digits/);
  }
  assert.throws(() => headlessRequest({ ...conn, secure: false }, auth), /Secure pairing/);
});

test('only a bounded, server-issued approval on the selected secure pairing is usable', () => {
  const now = Date.now();
  for (const patch of [{ proof: null }, { proof: 'c'.repeat(63) }, { proof: 'z'.repeat(64) },
    { proof: issued.proof.toUpperCase() }, { state: 'expired' }, { expires_in: 0 }, { expires_in: 901 },
    { expires_in: 1.1 }, { expires_in: '900' }, { expires_in: NaN }]) {
    assert.equal(setupGrant({ ...issued, ...patch }, conn, now), null);
  }
  assert.equal(setupGrant(issued, conn, now - 900000), null);
  assert.equal(setupGrant(issued, { ...conn, secure: false }, now), null);
  const access = setupGrant(issued, conn, now)!;
  assert.equal(JSON.stringify(access).includes(issued.proof), false);
  assert.equal(access.valid({ ...conn, lastIp: '192.168.1.1' }), true);
  for (const patch of [{ host: 'other.local' }, { token: 'new' }, { tlsPort: 8200 }, { port: 8789 },
    { pinModulus: '3'.repeat(128) }, { secure: false }]) {
    assert.equal(access.valid({ ...conn, ...patch }), false);
    assert.throws(() => headlessRequest({ ...conn, ...patch }, pair, access));
  }
  access.clear();
  assert.equal(access.forHost(conn), null);
  assert.throws(() => headlessRequest(conn, poll, access), /permission/);
});

test('approval expires on schedule even if a write was queued before expiry', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
  const access = setupGrant(issued, conn, Date.now())!;
  t.mock.timers.tick(899999);
  assert.equal(access.valid(conn), true);
  t.mock.timers.tick(1);
  assert.equal(access.valid(conn), false);
  assert.throws(() => headlessRequest(conn, pair, access), /permission/);
});

test('disable uses the original host only once and does not require a downloadable package', async () => {
  assert.equal(headlessAllowed({ ...enabled, available: false }, 'disable'), true);
  assert.equal(headlessAllowed(idle, 'disable'), false);
  assert.equal(headlessAllowed({ ...enabled, available: false }, 'pair'), false);
  const f = fixture([{ state: 'installing' }], { action: 'disable' });
  await tick();
  assert.deepEqual(f.commands, [{ action: 'disable' }]);
  assert.deepEqual(f.results, ['installing']);
});
