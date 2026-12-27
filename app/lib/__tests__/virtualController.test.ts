import test from 'node:test';
import assert from 'node:assert/strict';

import { connFromBox } from '../boxConn.ts';
import {
  backendLabel, controllerClient, controllerGate, runningReceiver, sameDevice, secureControllerBox,
  type Backend, type ControllerCommand, type ControllerRequest,
} from '../virtualController.ts';

const first = { id: 'a', host: 'deck.local', name: 'Deck', token: 'only-for-deck',
  port: 8787, tlsPort: 8788, secure: true, pinModulus: '1'.repeat(128), padMode: 'swipe' as const };
const second = { ...first, id: 'b', host: 'box.local', name: 'Box', token: 'only-for-box',
  pinModulus: 'a'.repeat(128), lastIp: '10.10.10.10' };
const cert = (data: string) => ['-----BEGIN CERTIFICATE-----', data, '-----END CERTIFICATE-----'].join('\n');
const cards = [
  { cert: cert('QUFB'), bluetooth: '', routes: [] },
  { cert: cert('QkJC'), bluetooth: '11:22:33:44:55:66', routes: [{ address: '192.168.1.4', route: 'Ethernet' }] },
];
const checked = { ok: true, model: null, installed: false, paired: false, active: false, backend: null };
const noop = () => {};
type Fixture = {
  backend: Backend | null;
  hooks?: (index: number, body?: ControllerCommand) => unknown;
};
function fixture(options: Fixture = { backend: 'steam' }) {
  const gate = controllerGate();
  const current = gate.begin()!;
  const calls: Array<[number, ControllerCommand | undefined]> = [];
  const request: ControllerRequest = async (conn, body, live) => {
    const index = conn.host === first.host ? 0 : 1;
    assert.deepEqual(conn, connFromBox(index === 0 ? first : second));
    assert.equal(live, current);
    assert.equal(live(), true);
    calls.push([index, body]);
    const result = options.hooks?.(index, body);
    if (result !== undefined) return result;
    if (!body) return index === 0 ? { ...checked, model: 'Steam Deck LCD' }
      : { ...checked, backend: options.backend };
    if (body.action === 'prepare') return { ok: true, card: {
      ...cards[index], privateKey: 'hidden', token: 'hidden',
      routes: cards[index].routes.map(item => ({ ...item, extra: 'hidden' })),
    } };
    return { ok: true, active: body.action === 'pair' && index === 1 };
  };
  return { gate, calls, client: controllerClient(first, second, request, current) };
}

test('missing credentials and two names for the same pinned computer are refused before network access', () => {
  const noCall = () => { throw new Error('Unexpected request'); };
  for (const bad of [{ secure: false }, { token: '' }, { pinModulus: '' }, { tlsPort: undefined }, { tlsPort: -1 }]) {
    const box = { ...second, ...bad };
    assert.equal(secureControllerBox(box), false);
    assert.throws(() => controllerClient(first, box, noCall, () => true), /securely/);
  }
  for (const duplicate of [{ id: second.id }, { host: 'BOX.LOCAL.' }, { pinModulus: 'A'.repeat(128) }]) {
    const box = { ...first, ...duplicate };
    assert.equal(sameDevice(box, second), true);
    assert.throws(() => controllerClient(box, second, noCall, () => true), /different/);
  }
});

for (const backend of ['steam', 'standard'] as const) {
  test('check is read-only, both pairs use approved ' + backend + ' and public fields only', async () => {
    const { client, calls } = fixture({ backend });
    const result = await client.check();
    assert.deepEqual(result.issues, []);
    assert.deepEqual(calls, [[0, undefined], [1, undefined]]);
    assert.equal(result.receiver?.backend, backend);
    assert.match(backendLabel(backend), backend === 'steam' ? /Steam Controller 2/ : /Xbox/);
    await client.enable(result, noop);
    await client.open();
    await client.stop();
    assert.deepEqual(calls.slice(2), [
      [0, undefined], [1, undefined],
      [0, { action: 'prepare', role: 'handheld' }],
      [1, { action: 'prepare', role: 'receiver' }],
      [0, { action: 'pair', role: 'handheld', peer: cards[1], backend }],
      [1, { action: 'pair', role: 'receiver', peer: cards[0], backend }],
      [0, { action: 'open' }], [1, { action: 'stop' }],
    ]);
  });
}

test('missing backend or stale hardware approval never triggers installation', async () => {
  const options: Fixture = { backend: 'steam' };
  const { client, calls } = fixture(options);
  const approval = await client.check();
  options.backend = 'standard';
  await assert.rejects(client.enable(approval, noop), /changed/);
  options.backend = null;
  const unsupported = await client.check();
  assert.match(unsupported.issues.join(' '), /Restart the Steam Machine once/);
  await assert.rejects(client.enable(unsupported, noop), /Check both/);
  assert.equal(calls.some(([, body]) => body), false);
});

test('card identity and route checks fail before either peer can be registered', async () => {
  for (const card of [cards[0], { ...cards[1], cert: 'PRIVATE KEY' },
    { ...cards[1], routes: [{ address: '127.0.0.1', route: 'LAN' }] }]) {
    const { client, calls } = fixture({ backend: 'steam', hooks: (i, body) =>
      i === 1 && body?.action === 'prepare' ? { ok: true, card } : undefined });
    await assert.rejects(client.enable(await client.check(), noop), /pairing/);
    assert.equal(calls.some(([, body]) => body?.action === 'pair'), false);
  }
});

test('a failed first pair or timeout blocks the receiver write, with no automatic retry', async () => {
  for (const reason of ['failure', 'timeout']) {
    const { client, calls } = fixture({ backend: 'steam', hooks: (_, body) => {
      if (body?.action !== 'pair') return;
      if (reason === 'timeout') throw { kind: 'timeout' };
      return { ok: false, error: 'This handheld is already paired.' };
    } });
    await assert.rejects(client.enable(await client.check(), noop),
      reason === 'timeout' ? /before retrying/ : /already paired/);
    assert.equal(calls.filter(([, body]) => body?.action === 'pair').length, 1);
  }
});

test('receiver must confirm active, and an offline handheld does not hide an active receiver', async () => {
  const options: Fixture = { backend: 'steam', hooks: (i, body) =>
    i === 1 && body?.action === 'pair' ? { ok: true } : undefined };
  const { client } = fixture(options);
  await assert.rejects(client.enable(await client.check(), noop), /didn’t start/);
  options.hooks = i => {
    if (i === 0) throw { status: 404 };
    return { ...checked, backend: 'steam', active: true, installed: true };
  };
  const result = await client.check();
  assert.match(result.issues.join(' '), /2\.9\.144/);
  assert.equal(runningReceiver(result), 'managed');
});

test('a running legacy receiver needs setup to allow in-app management', async () => {
  const { client } = fixture({ backend: 'steam', hooks: (index, command) =>
    index === 1 && !command ? { ...checked, backend: 'steam', active: true } : undefined });
  const result = await client.check();
  assert.equal(runningReceiver(result), 'legacy');
  await client.enable(result, noop);
});

test('missing receiver permission after setup prompts a restart without switching modes', async () => {
  const { client } = fixture({ backend: 'steam', hooks: (index, command) =>
    index === 1 && command?.action === 'pair'
      ? { ok: false, error: 'Receiver did not start. Check controller permissions and retry.' } : undefined });
  await assert.rejects(client.enable(await client.check(), noop), /Restart the Steam Machine once/);
});

test('single-flight lock rejects duplicate taps and retires a request after a pairing or focus change', async () => {
  const options: Fixture = { backend: 'steam' };
  const { client, calls, gate } = fixture(options);
  assert.equal(gate.begin(), null);
  options.hooks = (_, body) => {
    if (body?.action === 'pair') gate.retire();
  };
  await assert.rejects(client.enable(await client.check(), noop), /selected pair changed/);
  assert.equal(calls.some(([i, body]) => i === 1 && body?.action === 'pair'), false);
  const latest = gate.begin()!;
  await assert.rejects(client.open(), /selected pair changed/);
  assert.ok(latest());
  assert.equal(gate.begin(), null);
});

test('an inactive receiver that still starts at login can be disabled', async () => {
  const client = controllerClient(undefined, second, async (_, body) => ({
    ...checked, installed: true, autostart: !body,
  }), () => true);
  assert.equal(runningReceiver(await client.check()), 'managed');
  await client.stop();
});

test('the authenticated receiver can be checked and disabled after a handheld is removed', async () => {
  const calls: (ControllerCommand | undefined)[] = [];
  const client = controllerClient(undefined, second, async (connection, command) => {
    assert.deepEqual(connection, connFromBox(second));
    calls.push(command);
    return { ...checked, active: !command, installed: true };
  }, () => true);
  const result = await client.check();
  assert.equal(runningReceiver(result), 'managed');
  assert.equal(result.handheld, null);
  await assert.rejects(client.enable(result, noop), /Check both/);
  await assert.rejects(client.open(), /Select a handheld/);
  await client.stop();
  assert.deepEqual(calls, [undefined, { action: 'stop' }]);
});
