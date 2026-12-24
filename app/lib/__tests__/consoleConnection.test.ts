import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingKey, patchBox } from '../boxConn.ts';
import type { Status } from '../api.ts';
import type { PollState } from '../../hooks/usePoll.ts';
import { activeConnection, consoleConnection, connectionDisplay, readAgentStatus, usableConsoleStatus } from '../consoleStatus.ts';

const initial = {
  configured: true, ping: undefined, hasReading: false, lastSuccess: null, intervalMs: 5000, error: null,
};
const live = { ...initial, hasReading: true, lastSuccess: 1000 };
const timeout = new Error('Timed out');

test('new target stays neutral until both failures are confirmed', () => {
  assert.equal(consoleConnection({ ...initial, configured: false }, 1000), 'unconfigured');
  for (const ping of [undefined, 'unknown', 'reachable', 'offline'] as const) {
    assert.equal(consoleConnection({ ...initial, ping }, 1000), 'checking');
  }
  assert.equal(consoleConnection({ ...initial, error: timeout }, 1100), 'reconnecting');
  assert.equal(consoleConnection({ ...initial, error: timeout, ping: 'offline' }, 1200), 'offline');
});

test('a current dashboard reply wins over delayed or failed pings, even after a switch', () => {
  for (const ping of [undefined, 'unknown', 'reachable', 'offline'] as const) {
    assert.equal(consoleConnection({ ...live, ping }, 1200), 'online');
  }
  assert.equal(consoleConnection({ ...live, hasReading: false, ping: 'reachable' }, 1200), 'reconnecting');
});

test('cached vitals do not imply a live connection during an outage or after sleep', () => {
  assert.equal(consoleConnection({ ...live, error: timeout, ping: 'reachable' }, 6000), 'reconnecting');
  assert.equal(consoleConnection({ ...live, error: timeout, ping: 'offline' }, 6000), 'offline');
  assert.equal(consoleConnection(live, 60000), 'reconnecting');
  assert.equal(consoleConnection({ ...live, intervalMs: 30000 }, 31000), 'online');
  assert.equal(consoleConnection({ ...live, lastSuccess: 60000 }, 60000), 'online');
});

test('token and TLS failures always offer repair regardless of ping state or cached data', () => {
  for (const ping of [undefined, 'reachable', 'offline'] as const) {
    for (const reason of [{ kind: 'unauthorized' }, { hint: 'repair' }, { hint: 'secure_down' }] as const) {
      const error = Object.assign(new Error('Connection failed'), reason);
      assert.equal(consoleConnection({ ...live, ping, error }, 1200), 'auth');
    }
  }
});

test('pending, active and confirmed failure use distinct colors and accessible labels', () => {
  assert.equal(connectionDisplay.checking.color, 'amber');
  assert.equal(connectionDisplay.reconnecting.color, 'amber');
  assert.equal(connectionDisplay.online.color, 'green');
  assert.equal(connectionDisplay.offline.color, 'red');
  assert.equal(connectionDisplay.auth.color, 'red');
  const labels = Object.values(connectionDisplay).map(entry => entry.label);
  assert.equal(new Set(labels).size, labels.length);
});

const boxKey = '127.0.0.1:39997';
const data = { load: [0.42], disks: [], mem: { used_mb: 34, total_mb: 100 } } as unknown as Status;
const caps: PollState<Status> = {
  data, dataKey: boxKey, error: null, lastSuccess: 1000, loading: false, refresh: () => {},
};
const checking: PollState<Status> = {
  data: null, dataKey: undefined, error: null, lastSuccess: null, loading: true, refresh: () => {},
};
const tab = { configured: true, ping: 'offline' as const, boxKey, intervalMs: 5000, power: checking, caps };

// agent/couchsided.py read_mem() returns this exact fallback if /proc/meminfo
// cannot be read. real_status() may also omit os on older Linux builds.
const linux: Status = {
  hostname: 'living-room', agent_version: '2.9.140', time: 1730000000, uptime_s: 300,
  load: [0.2, 0.4, 0.5], disks: [], cpu_temp_c: null,
  mem: { total_mb: 0, used_mb: 0, available_mb: 0 },
};

test('a fresh Linux reply with an unavailable memory probe can confirm wake without drawing vitals', () => {
  const snapshot = { ...caps, data: linux };
  assert.equal(usableConsoleStatus(linux), null);
  assert.deepEqual(readAgentStatus(linux), { vitals: null });
  for (const power of [null, checking, snapshot]) {
    const result = activeConnection({ ...tab, caps: snapshot, power }, 1500);
    assert.equal(result.connection, 'online');
    assert.equal(result.status?.dataKey, boxKey);
    assert.equal(result.status?.lastSuccess, snapshot.lastSuccess);
    assert.equal(result.status?.data, null);
  }
  assert.equal(activeConnection({ ...tab, power: { ...snapshot, error: timeout } }, 1500).connection, 'offline');
  assert.equal(activeConnection({ ...tab, power: snapshot }, 60000).connection, 'reconnecting');
  assert.equal(activeConnection({ ...tab, power: snapshot, boxKey: 'other:8787' }, 1500).connection, 'checking');
});

test('zero memory cannot mask bad identity, malformed probes or agent errors', () => {
  for (const bad of [
    { hostname: '' }, { agent_version: 123 }, { time: null }, { uptime_s: 'bad' },
    { error: 'unauthorized' }, { load: [] }, { disks: [{}] }, { disks: undefined },
    { mem: { total_mb: 0, used_mb: 0 } }, { mem: { ...linux.mem, used_mb: 2 } },
    { mem: { ...linux.mem, available_mb: 1 } },
  ]) {
    const power = { ...caps, data: { ...linux, ...bad } as unknown as Status };
    assert.equal(readAgentStatus(power.data), null);
    const result = activeConnection({ ...tab, power }, 1500);
    assert.equal(result.connection, 'reconnecting');
    assert.equal(result.status?.lastSuccess, null);
  }
});

// agent/mac/couchsided-mac.py real_status() omits disks, even when both
// system probes succeed, and may report total memory without used memory.
const mac = {
  hostname: 'office', agent_version: '0.1.0-mac', os: { name: 'macOS' },
  time: 1730000000, uptime_s: 300, caps: { steam: true, gamepad: false },
};

test('Mac agent without a disk probe can still display its real load and memory', () => {
  const reply = { ...mac, load: [0.1, 0.2, 0.3], mem: data.mem } as unknown as Status;
  const result = activeConnection({ ...tab, power: { ...caps, data: reply } }, 1500);
  assert.equal(result.connection, 'online');
  assert.deepEqual(result.status?.data, { ...reply, disks: [] });
  assert.equal('disks' in reply, false);
});

test('a live Mac with incomplete probes stays online across Basic, paid and Fleet without invented vitals', () => {
  for (const extra of [{}, { mem: data.mem }, { load: [0.5, 0.2, 0.1], mem: { total_mb: 256 } }]) {
    const snapshot = { ...caps, data: { ...mac, ...extra } as unknown as Status };
    assert.deepEqual(readAgentStatus(snapshot.data), { vitals: null });
    for (const power of [null, checking, snapshot]) {
      const result = activeConnection({ ...tab, caps: snapshot, power }, 1500);
      assert.equal(result.connection, 'online');
      assert.equal(result.status?.data, null);
      assert.equal(result.status?.lastSuccess, 1000);
    }
    assert.equal(activeConnection({ ...tab, power: { ...snapshot, error: timeout } }, 1500).connection, 'offline');
    assert.equal(activeConnection({ ...tab, power: snapshot }, 60000).connection, 'reconnecting');
    assert.equal(activeConnection({ ...tab, power: snapshot, boxKey: 'other:8787' }, 1500).connection, 'checking');
  }
});

test('bad payloads cannot enable power, advance last seen or masquerade as a partial Mac', () => {
  for (const reply of [
    {}, { os: mac.os }, { ...mac, hostname: '' }, { ...mac, error: 'busy' },
    { ...mac, disks: [{}] }, { ...mac, load: ['bad'] }, { ...mac, mem: null },
    { ...mac, mem: { total_mb: 64, used_mb: -1 } }, { ...data, error: 'busy' },
  ]) {
    const power = { ...caps, data: reply as unknown as Status };
    assert.equal(readAgentStatus(power.data), null);
    const result = activeConnection({ ...tab, power }, 1500);
    assert.equal(result.connection, 'reconnecting');
    assert.equal(result.status?.data, null);
    assert.equal(result.status?.lastSuccess, null);
  }
});

test('failed ping and live authenticated readings stay online on all tabs and Basic', () => {
  for (const power of [checking, caps, null]) {
    const result = activeConnection({ ...tab, power }, 1500);
    assert.equal(result.connection, 'online');
    assert.equal(result.status?.data, data);
    assert.equal(result.status?.refresh, power?.refresh ?? caps.refresh);
  }
});

test('a fresh tab never borrows another address or reports stale data as live', () => {
  const switched = activeConnection({ ...tab, boxKey: '127.0.0.2:39997' }, 2000);
  assert.equal(switched.connection, 'checking');
  assert.equal(switched.status?.data, null);
  assert.equal(switched.status?.lastSuccess, null);
  assert.equal(activeConnection(tab, 60000).connection, 'reconnecting');
  assert.equal(activeConnection(tab, 200).connection, 'reconnecting');
  assert.equal(activeConnection({ ...tab, power: null, caps: checking }, 2000).connection, 'checking');
  assert.equal(activeConnection({ ...tab, power: null, caps: { ...caps, data: {} as Status } }, 2000).connection, 'reconnecting');
});

test('fresh power or Basic failures take precedence over old good readings', () => {
  for (const [error, state] of [
    [timeout, 'offline'],
    [Object.assign(new Error('Invalid'), { kind: 'unauthorized' }), 'auth'],
    [Object.assign(new Error('TLS'), { hint: 'secure_down' }), 'auth'],
  ] as const) {
    const failure = { ...caps, error };
    assert.equal(activeConnection({ ...tab, power: failure }, 3000).connection, state);
    assert.equal(activeConnection({ ...tab, power: null, caps: failure }, 3000).connection, state);
    assert.equal(activeConnection({ ...tab, power: { ...checking, loading: false, error } }, 3000).connection, state);
    assert.equal(activeConnection({ ...tab, power: caps, caps: failure }, 3000).connection, 'online');
  }
});

test('a late response cannot light up a new pairing on the same host or advance Last Seen', () => {
  const old = { id: 'pc', name: 'PC', host: 'pc.local', port: 8787, token: 'old', padMode: 'gamepad' as const };
  const replaced = patchBox(old, { token: 'new' })!;
  const snapshot = { ...caps, dataKey: pairingKey(old) };
  for (const power of [null, checking, snapshot]) {
    const result = activeConnection({ ...tab, boxKey: pairingKey(replaced), power, caps: snapshot }, 1500);
    assert.equal(result.connection, 'checking');
    assert.equal(result.status?.lastSuccess, null);
    assert.equal(result.status?.data, null);
  }
});
