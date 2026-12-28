import assert from 'node:assert/strict';
import test from 'node:test';

import type { DeckyPlugin, DeckyPluginsList } from '../api';
import {
  PANEL_ZIP, panelCompletion, panelProbe, panelReply, type PanelJob, type PanelStatus, type PanelStep,
} from '../couchsidePlugin.ts';

const installed = '0.2.110';
const version = '0.2.111';
const status: PanelStatus = { installed, pin_required: true, busy: false };
const idle = { kind: 'idle' } as const;
const check = { action: 'check' } as const;
const start = { action: 'start', version } as const;
const offer = { kind: 'offer', version } as const;
const done: PanelJob = { id: 'job-a', version, phase: 'done', done: true, ok: true };
const target = { kind: 'waiting', id: 'job-a', version } as const;

test('status reads never require store access, missing panels stay hidden, legacy requires a known install', async () => {
  const absent = async () => null;
  const never = async () => assert.fail('unexpected inventory call');
  assert.deepEqual(await panelProbe(async () => status, never), { legacy: false, status });
  const missing = { ...status, installed: null };
  assert.deepEqual(await panelProbe(async () => missing, never), { legacy: false, status: missing });
  assert.equal(await panelProbe(absent, absent), null);
  await assert.rejects(panelProbe(async () => { throw new Error('offline'); }, never), /offline/);
});

test('the manual Game Mode URL is pinned and only offered to a known affected, active legacy plugin', async () => {
  assert.equal(PANEL_ZIP, 'https://github.com/emerytech/couchside-decky/releases/download/v0.2.111/Couchside.zip');
  const plugin: DeckyPlugin = {
    name: 'Couchside', protected: true, folder: 'Couchside', version: installed, root: true, author: 'ETS3D',
    hidden: false, frozen: false, disabled: false, running: null, update: null,
  };
  const legacy = (entry: Partial<DeckyPlugin>, list?: Partial<DeckyPluginsList>) =>
    panelProbe(async () => null, async () => ({
      available: true, source: 'fs', flags_available: true, running_probe: 'unknown',
      updates: null, store_checked_at: null, unreadable: 0, job: null, plugins: [{ ...plugin, ...entry }], ...list,
    }));
  assert.deepEqual(await legacy({}), { legacy: true, installed, canRepair: true });
  assert.deepEqual(await legacy({ version: '0.2.103' }), { legacy: true, installed: '0.2.103', canRepair: true });
  assert.equal(await legacy({ protected: false }), null);
  assert.equal(await legacy({ name: 'Other' }), null);
  assert.equal(await legacy({}, { available: false }), null);
  assert.equal(await legacy({}, { plugins: [plugin, plugin] }), null);
  for (const v of [version, '0.2.112', '1.0.0', '0.2.9b', '0.2', 'v0.2.7', '0.2.010', '', null]) {
    assert.deepEqual(await legacy({ version: v }), { legacy: true, installed: v, canRepair: false });
  }
  for (const entry of [{ root: false }, { folder: 'Other' }, { frozen: true }, { frozen: null },
    { disabled: true }, { disabled: null }]) {
    assert.deepEqual(await legacy(entry), { legacy: true, installed, canRepair: false });
  }
  assert.deepEqual(await legacy({}, { flags_available: false }), { legacy: true, installed, canRepair: false });
});

test('only a verified newer version can be offered, and failures never claim current', () => {
  const result = { ok: true, latest: version, available: true } as const;
  assert.deepEqual(panelReply(check, result, installed, idle), offer);
  for (const latest of ['0.2.108', installed, '', '0.2.112-beta']) {
    assert.equal(panelReply(check, { ...result, latest }, installed, idle).kind, 'error');
  }
  assert.equal(panelReply(check, { ...result, available: false }, installed, idle).kind, 'error');
  assert.equal(panelReply(check, { ...result, available: false }, version, idle).kind, 'idle');
  assert.deepEqual(panelReply(check, { ok: false, error: 'Signature missing.' }, installed, idle),
    { kind: 'error', message: 'Signature missing.' });
});

test('PIN retry preserves the original deadline, cancellation drops the challenge, expiry fails closed', () => {
  const session = 'test-session';
  const step = panelReply(start, { ok: true, session, version }, installed, offer, 100);
  assert.deepEqual(step, { kind: 'pin', version, session, expires: 120100 });
  const confirm = { action: 'confirm', session, pin: '001234' } as const;
  const wrong = { ok: false, retry_pin: true, error: 'Try again.' } as const;
  assert.deepEqual(panelReply(confirm, wrong, installed, step, 5100), { ...step, message: wrong.error });
  assert.equal(panelReply(confirm, wrong, installed, step, 120100).kind, 'error');
  assert.deepEqual(panelReply({ action: 'cancel', session }, { ok: true }, installed, step), idle);
  assert.equal(panelReply(start, { ok: true, session: '', version }, installed, offer).kind, 'error');
});

test('preauthorized and PIN-confirmed updates only start polling for an identified job', () => {
  const reply = { ok: true, version, job_id: target.id } as const;
  assert.deepEqual(panelReply(start, reply, installed, offer), target);
  const step: PanelStep = { kind: 'pin', version, session: 'test-session', expires: 500 };
  assert.deepEqual(panelReply({ action: 'confirm', session: step.session, pin: '012345' }, reply, installed, step, 200), target);
  assert.equal(panelReply(start, { ...reply, job_id: '' }, installed, offer).kind, 'error');
  assert.equal(panelReply(start, { ok: true }, installed, offer).kind, 'error');
});

test('an offer, approval session and job must agree on the target', () => {
  const changed = '0.2.112';
  const job = { ok: true, version: changed, job_id: target.id } as const;
  const session = 'test-session';
  const pin = { kind: 'pin', version, session, expires: 500 } as const;
  assert.equal(panelReply(start, job, installed, offer).kind, 'error');
  assert.equal(panelReply({ ...start, version: changed }, job, installed, offer).kind, 'error');
  assert.equal(panelReply(start, { ok: true, session, version: changed }, installed, offer).kind, 'error');
  assert.equal(panelReply({ action: 'confirm', session, pin: '123456' }, job, installed, pin, 200).kind, 'error');
});

test('a failed installation can be repaired only for the exact installed version', () => {
  const result = { ok: true, latest: version, available: true, repair: true } as const;
  const repair = panelReply(check, result, version, idle);
  assert.deepEqual(repair, { ...offer, repair: true });
  assert.equal(panelReply(check, result, installed, idle).kind, 'error');
  assert.equal(panelReply(check, result, '0.2.112', idle).kind, 'error');
  const job = { ok: true, version, job_id: target.id } as const;
  assert.deepEqual(panelReply(start, job, version, repair), target);
  const session = 'test-session';
  const pin = panelReply(start, { ok: true, version, session }, version, repair, 100);
  assert.deepEqual(panelReply({ action: 'confirm', session, pin: '123456' }, job, version, pin, 200), target);
});

test('a missing, running or unrelated job cannot satisfy the request, even after a service restart', () => {
  for (const job of [null, { ...done, id: 'job-b' }, { ...done, done: false }]) {
    assert.equal(panelCompletion(target, { ...status, installed: version, job }), null);
  }
  assert.equal(panelCompletion(target, { ...status, job: done })?.kind, 'error');
  assert.equal(panelCompletion(target, { ...status, installed: version, job: { ...done, version: installed } })?.kind, 'error');
  assert.deepEqual(panelCompletion(target, { ...status, job: { ...done, ok: false, error: 'Signature invalid.' } }),
    { kind: 'error', message: 'Signature invalid.' });
  assert.equal(panelCompletion(target, { ...status, installed: version, job: done })?.kind, 'idle');
  assert.deepEqual(panelCompletion(target, { ...status, installed: version, job: { ...done, restart_required: true } }),
    { kind: 'restart', version });
});
