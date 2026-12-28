import test from 'node:test';
import assert from 'node:assert/strict';

import { connFromBox } from '../boxConn.ts';
import {
  backendLabel, canEnableSteam, canGrantKeyboard, canOpenSavedPCs, controllerClient, controllerGate, runningReceiver, sameDevice, secureControllerBox, steamSetupMessage, systemLabel,
  ControllerVerificationError, type Backend, type ControllerCommand, type ControllerRequest,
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

test('mixed systems are labeled independently, ignoring issues for the unused roles', async () => {
  for (const [sender, receiver] of [['steamos', 'bazzite'], ['bazzite', 'steamos']]) {
    const { client } = fixture({ backend: 'standard', hooks: (i, body) => body ? undefined : i === 0
      ? { ...checked, model: 'Legion Go 2', os: sender, setupIssues: { receiver: 'No receiver access' } }
      : { ...checked, backend: 'standard', os: receiver, setupIssues: { sender: 'No handheld input' } } });
    const result = await client.check();
    assert.equal(result.handheld?.os, sender);
    assert.equal(result.receiver?.os, receiver);
    assert.deepEqual(result.issues, []);
    await client.enable(result, noop);
  }
  assert.equal(systemLabel('steamos'), 'SteamOS');
  assert.equal(systemLabel('bazzite'), 'Bazzite (experimental)');
  assert.equal(systemLabel('linux'), 'Linux');
  assert.equal(systemLabel((await fixture().client.check()).receiver?.os), '');
});

const bazzite = { ...checked, os: 'bazzite', backend: 'standard', canEnableSteam: true };

test('Bazzite driver activation only runs after approval, rechecks both devices and reports the actual mode before verification', async () => {
  for (const initial of ['standard', null]) {
    let loaded = false;
    const { calls, client } = fixture({ backend: null, hooks: (i, body) => {
      if (!body && i === 0) return { ...checked, os: 'steamos', model: 'Legion Go 2', canVerify: true };
      if (!body) return { ...bazzite, backend: loaded ? 'steam' : initial, canEnableSteam: !loaded };
      if (body.action === 'enable-steam') {
        loaded = true;
        return { ok: true };
      }
      if (body.action === 'verify') return { ok: false, error: 'Check the firewall.' };
    } });
    const approved = await client.check();
    assert.deepEqual(approved.issues, []);
    assert.equal(canEnableSteam(approved), true);
    assert.match(steamSetupMessage(approved), /UHID driver/);
    assert.match(steamSetupMessage(approved), initial ? /standard gamepad/ : /setup will stop/);
    assert.deepEqual(calls, [[0, undefined], [1, undefined]]);
    let actual;
    await assert.rejects(client.enable(approved, noop, false, fresh => { actual = fresh.receiver?.backend; }),
      ControllerVerificationError);
    assert.equal(actual, 'steam');
    assert.equal(approved.receiver?.backend, initial);
    assert.deepEqual(calls.slice(2, 7), [[0, undefined], [1, undefined], [1, { action: 'enable-steam' }],
      [0, undefined], [1, undefined]]);
    assert.deepEqual(calls.slice(7).map(([, cmd]) => cmd?.action), ['prepare', 'prepare', 'pair', 'pair', 'verify']);
    assert.deepEqual(calls.slice(-3, -1), [
      [0, { action: 'pair', role: 'handheld', peer: cards[1], backend: 'steam' }],
      [1, { action: 'pair', role: 'receiver', peer: cards[0], backend: 'steam' }],
    ]);
  }
});

test('a Bazzite refusal can use a rechecked, approved standard gamepad and preserve keyboard consent', async () => {
  let attempted = false;
  const { calls, client } = fixture({ backend: null, hooks: (i, body) => {
    if (!body) return i ? { ...bazzite, canEnableSteam: !attempted, keyboardAccess: true, canKeyboard: true }
      : { ...checked, model: 'ROG Ally X', canKeyboard: true };
    if (body.action === 'enable-steam') {
      attempted = true;
      return { ok: false, error: 'The driver is unavailable.' };
    }
    if (body.action === 'pair' && i === 1) return { ok: true, active: true, keyboard: true };
  } });
  const approved = await client.check();
  let actual;
  assert.equal(await client.enable(approved, noop, true, fresh => { actual = fresh.receiver?.backend; }), 'enabled');
  assert.equal(actual, 'standard');
  assert.equal(attempted, true);
  assert.deepEqual(calls.slice(-2), [
    [0, { action: 'pair', role: 'handheld', peer: cards[1], backend: 'standard' }],
    [1, { action: 'pair', role: 'receiver', peer: cards[0], backend: 'standard', keyboard: true }],
  ]);
});

test('older, malformed and non-Bazzite capabilities never trigger driver loading, nor do active or autostart receivers', async () => {
  for (const change of [{ os: 'steamos' }, { os: undefined }, { canEnableSteam: 'true' }, { canEnableSteam: undefined },
    { active: true, installed: true }, { autostart: true }, { backend: 'steam' }]) {
    const { calls, client } = fixture({ backend: 'standard', hooks: (i, body) => !body && i
      ? { ...bazzite, ...change } : undefined });
    const approved = await client.check();
    assert.equal(steamSetupMessage(approved), '');
    await client.enable(approved, noop);
    assert.ok(!calls.some(([, cmd]) => cmd?.action === 'enable-steam' || cmd?.action === 'stop'));
  }
});

test('mismatched running receiver modes require a separate, explicit stop before pairing', async () => {
  for (const active of [true, false]) {
    const { calls, client } = fixture({ backend: 'steam', hooks: (i, body) => !body && i
      ? { ...bazzite, backend: 'steam', savedBackend: 'standard', active, autostart: !active, installed: true } : undefined });
    const result = await client.check();
    assert.match(result.issues.join(' '), /Disable receiver/);
    assert.equal(runningReceiver(result), 'managed');
    await assert.rejects(client.enable(result, noop), /Check both/);
    assert.equal(calls.some(([, cmd]) => cmd), false);
  }
});

test('stale driver availability or a receiver starting during confirmation prevents activation', async () => {
  for (const change of [{ active: true }, { autostart: true }, { canEnableSteam: false }, { os: 'steamos' }]) {
    let changed = false;
    const { calls, client } = fixture({ backend: null, hooks: (i, body) => !body && i
      ? { ...bazzite, ...(changed ? change : {}) } : undefined });
    const approved = await client.check();
    changed = true;
    await assert.rejects(client.enable(approved, noop), /changed/);
    assert.equal(calls.some(([, cmd]) => cmd), false);
  }
});

test('an ambiguous driver result, changed session or unavailable fallback stops before preparation', async () => {
  for (const issue of ['unexpected', 'timeout', 'unconfirmed', 'stale grant', 'active', 'no fallback', 'retired']) {
    let attempted = false;
    const { calls, client, gate } = fixture({ backend: null, hooks: (i, body) => {
      if (!body && !i) return { ...checked, model: 'Steam Deck OLED', canKeyboard: true };
      if (!body) return { ...bazzite, active: attempted && issue === 'active', canKeyboard: true, keyboardAccess: true,
        keyboardEnabled: attempted && issue === 'stale grant',
        backend: issue === 'no fallback' ? null : attempted && ['active', 'stale grant'].includes(issue) ? 'steam' : 'standard' };
      if (body.action === 'enable-steam') {
        attempted = true;
        if (issue === 'retired') gate.retire();
        if (issue === 'timeout') throw { kind: 'timeout' };
        if (issue === 'unexpected') return { ok: false };
        if (issue === 'no fallback') return { ok: false, error: 'Driver unavailable.' };
        return { ok: true };
      }
    } });
    const approved = await client.check();
    await assert.rejects(client.enable(approved, noop, true), /changed|unavailable|try again|No reply/);
    assert.deepEqual(calls.filter(([, cmd]) => cmd), [[1, { action: 'enable-steam' }]]);
  }
});

test('only a fresh, explicit handheld capability triggers verification after receiver activation', async () => {
  for (const capability of [true, false, undefined, 'true', 1]) {
    let fresh = false;
    const { client, calls } = fixture({ backend: 'steam', hooks: (i, body) => {
      if (!body) return i === 0 ? { ...checked, model: 'ROG Ally', canVerify: fresh ? capability : capability !== true }
        : { ...checked, backend: 'steam', canVerify: true };
    } });
    const approval = await client.check();
    fresh = true;
    const result = await client.enable(approval, noop);
    assert.equal(result, capability === true ? 'verified' : 'enabled');
    const receiver = calls.findIndex(([role, cmd]) => role === 1 && cmd?.action === 'pair');
    assert.ok(receiver >= 0);
    assert.deepEqual(calls.slice(receiver + 1), capability === true ? [[0, { action: 'verify' }]] : []);
  }
});

test('failed handheld verify preserves pairing and retry only checks the pinned receiver', async () => {
  let error = 'Check the receiver firewall.';
  const { client, calls } = fixture({ backend: 'standard', hooks: (i, body) => {
    if (i === 0 && !body) return { ...checked, model: 'Steam Deck OLED', canVerify: true };
    if (body?.action === 'verify' && error) return { ok: false, error };
  } });
  await assert.rejects(client.enable(await client.check(), noop), (e: unknown) =>
    e instanceof ControllerVerificationError && e.message === 'Pairing saved. Handheld · Check the receiver firewall.');
  error = 'Pairing saved. Check the receiver firewall.';
  await assert.rejects(client.verify(), (e: unknown) =>
    e instanceof ControllerVerificationError && e.message === 'Handheld · Pairing saved. Check the receiver firewall.');
  const before = calls.length;
  error = '';
  await client.verify();
  assert.deepEqual(calls.slice(before), [[0, { action: 'verify' }]]);
});

test('verification timeout is separated from receiver startup failure and a retired pair', async () => {
  for (const failure of ['timeout', 'inactive', 'retired']) {
    const { client, calls, gate } = fixture({ backend: 'steam', hooks: (i, body) => {
      if (i === 0 && !body) return { ...checked, model: 'Legion Go 2', canVerify: true };
      if (i === 1 && body?.action === 'pair' && failure === 'inactive') return { ok: true, active: false };
      if (body?.action === 'verify') {
        if (failure === 'retired') gate.retire();
        throw { kind: 'timeout' };
      }
    } });
    await assert.rejects(client.enable(await client.check(), noop), failure === 'timeout'
      ? /Pairing saved.*Handheld.*No reply/ : failure === 'inactive' ? /didn’t start/ : /selected pair changed/);
    assert.equal(calls.filter(([, body]) => body?.action === 'verify').length, failure === 'inactive' ? 0 : 1);
  }
});

test('only explicit authorization adds keyboard to a capable receiver pair, never to the handheld', async () => {
  for (const grant of [undefined, false, true]) {
    const { client, calls } = fixture({ backend: 'steam', hooks: (i, body) => {
      if (!body) return { ...checked, model: i ? null : 'Steam Deck LCD', backend: i ? 'steam' : null,
        canKeyboard: true, keyboardEnabled: true, keyboardAccess: !!i, canVerify: true };
      if (i === 1 && body.action === 'pair') return { ok: true, active: true, keyboard: true };
    } });
    const approved = await client.check();
    assert.equal(canGrantKeyboard(approved), true);
    assert.equal(approved.handheld?.keyboardEnabled, undefined);
    assert.equal(approved.receiver?.keyboardEnabled, true);
    assert.equal(await client.enable(approved, noop, grant), 'verified');
    assert.deepEqual(calls.slice(-3), [
      [0, { action: 'pair', role: 'handheld', peer: cards[1], backend: 'steam' }],
      [1, { action: 'pair', role: 'receiver', peer: cards[0], backend: 'steam', ...(grant ? { keyboard: true } : {}) }],
      [0, { action: 'verify' }],
    ]);
  }
});

test('grant requires approved and rechecked support on both ends with unchanged receiver permission', async () => {
  for (const missing of ['old sender', 'old receiver', 'wrong access', 'malformed', 'stale access', 'stale grant']) {
    let fresh = false;
    const { client, calls } = fixture({ backend: 'standard', hooks: (i, body) => {
      if (body) return;
      return { ...checked, backend: i ? 'standard' : null, model: i ? null : 'ROG Ally',
        canKeyboard: missing !== (i ? 'old receiver' : 'old sender'),
        keyboardAccess: missing === 'malformed' ? 'true' : !i || !(missing === 'wrong access' || fresh && missing === 'stale access'),
        keyboardEnabled: fresh && missing === 'stale grant' };
    } });
    const approved = await client.check();
    assert.equal(canGrantKeyboard(approved), missing.startsWith('stale'));
    fresh = true;
    await assert.rejects(client.enable(approved, noop, true), /Keyboard access changed/);
    assert.equal(calls.some(([, body]) => body), false);
  }
});

test('receiver must affirm a requested keyboard grant even when the controller is active', async () => {
  for (const keyboard of [undefined, false, 'true']) {
    const { client } = fixture({ backend: 'standard', hooks: (i, body) => {
      if (!body) return { ...checked, backend: i ? 'standard' : null, model: i ? null : 'ROG Ally',
        canKeyboard: true, keyboardAccess: true };
      if (body.action === 'pair' && i === 1) return { ok: true, active: true, keyboard };
    } });
    await assert.rejects(client.enable(await client.check(), noop, true), /did not confirm keyboard access/);
  }
});

test('keyboard access can be revoked from a receiver alone with explicit confirmation', async () => {
  const calls: (ControllerCommand | undefined)[] = [];
  let keyboard: unknown;
  const client = controllerClient(undefined, second, async (conn, command) => {
    assert.deepEqual(conn, connFromBox(second));
    calls.push(command);
    return command ? { ok: true, keyboard } : { ...checked, keyboardEnabled: true, keyboardAccess: false };
  }, () => true);
  const result = await client.check();
  assert.equal(result.receiver?.keyboardEnabled, true);
  assert.equal(canGrantKeyboard(result), false);
  for (keyboard of [true, undefined, 'false']) await assert.rejects(client.disableKeyboard(), /confirm revocation/);
  keyboard = false;
  await client.disableKeyboard();
  assert.deepEqual(calls, [undefined, ...Array(4).fill({ action: 'disable-keyboard' })]);
});

test('specific issues replace generic guidance and an installed receiver stays manageable', async () => {
  const { client, calls } = fixture({ backend: null, hooks: (i, body) => body ? undefined : i === 0
    ? { ...checked, os: 'bazzite', setupIssues: { sender: 'Check input capture.' } }
    : { ...checked, os: 'linux', active: true, installed: true, setupIssues: { receiver: 'Check device permissions.' } } });
  const result = await client.check();
  assert.deepEqual(result.issues, ['Handheld · Check input capture.', 'Receiver · Check device permissions.']);
  assert.equal(runningReceiver(result), 'managed');
  await assert.rejects(client.enable(result, noop), /Check both/);
  assert.equal(calls.length, 2);
  await client.stop();
  assert.deepEqual(calls.at(-1), [1, { action: 'stop' }]);
});

test('rechecking approval catches a new setup issue, malformed issue, or changed system before writes', async () => {
  for (const change of [{ os: 'steamos' }, { setupIssues: { receiver: 'Update the receiver.' } },
    { setupIssues: { receiver: true } }, { setupIssues: 'unexpected' }]) {
    let changed = false;
    const { client, calls } = fixture({ backend: 'steam', hooks: (i, body) => i === 1 && !body
      ? { ...checked, backend: 'steam', os: 'bazzite', ...(changed ? change : {}) } : undefined });
    const approved = await client.check();
    changed = true;
    await assert.rejects(client.enable(approved, noop), /system changed|Update the receiver|Unexpected setup/);
    assert.equal(calls.some(([, body]) => body), false);
  }
});

test('legacy deck account error points to updating the individual device', async () => {
  const { client } = fixture({ backend: 'steam', hooks: i => ({ ok: false, error: i === 0
    ? 'Use Couchside under the signed-in SteamOS deck account.'
    : 'Use the SteamOS deck account or your signed-in Bazzite gaming account.' }) });
  const result = await client.check();
  assert.match(result.issues.join(' '), /Handheld · Update Couchside/);
  assert.match(result.issues.join(' '), /Receiver · Use the SteamOS deck account or your signed-in Bazzite gaming account/);
});

test('missing backend or stale hardware approval never triggers installation', async () => {
  const options: Fixture = { backend: 'steam' };
  const { client, calls } = fixture(options);
  const approval = await client.check();
  options.backend = 'standard';
  await assert.rejects(client.enable(approval, noop), /changed/);
  options.backend = null;
  const unsupported = await client.check();
  assert.match(unsupported.issues.join(' '), /Restart the receiver once/);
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
  await assert.rejects(client.enable(await client.check(), noop), /Restart the receiver once/);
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

test('saved PCs require a ready multi-PC launcher and opening never changes the receiver', async () => {
  const ready = { ...checked, model: 'Legion Go 2', installed: true, paired: true, canSelectPC: true };
  for (const override of [{}, { canSelectPC: undefined }, { installed: false }, { paired: false }, { model: null }]) {
    const { client, calls } = fixture({ backend: 'steam', hooks: (i, body) =>
      !i && !body ? { ...ready, ...override } : undefined });
    const state = await client.check();
    assert.equal(canOpenSavedPCs(state), Object.keys(override).length === 0);
    if (canOpenSavedPCs(state)) {
      await client.open();
      assert.deepEqual(calls.filter(([, body]) => body), [[0, { action: 'open' }]]);
    }
  }
});
