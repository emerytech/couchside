import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { isValidLanIp } from '../lanIp.ts';
import { forgetControllerState, pairingKey, patchBox } from '../boxConn.ts';
import {
  buildPairLink, DEEPLINK_FORMS, isAllowedPairHost, PairLinkVerificationError,
  parsePairLink, SCAN_FORMS,
} from '../pairLink.ts';
import type { AddBoxInput } from '../SettingsContext';
import type { Box, BoxesState } from '../settings';

const legacy = { host: 'pc.local', port: 8787, token: 'synthetic-new', lastIp: '10.1.1.7' };
const advert = { tlsPort: 8788, fp: 'ab'.repeat(32) };
const invitation = { ...legacy, ...advert };
const pin = { ...advert, secure: true as const, pinModulus: 'ca'.repeat(128) };
const saved = { ...legacy, ...pin, id: 'saved', name: 'Gaming PC', padMode: 'gamepad' as const,
  lastIp: '10.1.1.6', token: 'synthetic-old', fp: 'de'.repeat(32), pinModulus: 'ed'.repeat(128) };

test('QR and scheme links require both TLS fields or neither', () => {
  for (const [base, forms] of [
    ['https://couchside.tv/pair#', SCAN_FORMS], ['couchside://setup?', DEEPLINK_FORMS],
  ] as const) {
    const parse = (tail: string) => parsePairLink(base + 'host=pc.local&token=synthetic-new' + tail,
      { forms, defaultPort: 8787 });
    for (const fields of ['&tlsport=8788', '&fp=' + advert.fp, '&tlsport=&fp=', '&fp',
      '&tlsport=0&fp=' + advert.fp, '&tlsport=65536&fp=' + advert.fp,
      '&tlsport=8788&fp=bad', '&tlsport=8788&fp=' + 'g'.repeat(64)]) {
      assert.deepEqual(parse(fields), { ok: false, reason: 'bad-tls' });
    }
    const good = parse('&tlsport=8788&fp=' + advert.fp.toUpperCase());
    assert.ok(good.ok);
    assert.equal(good.link.fp, advert.fp);
    assert.equal(good.link.tlsPort, advert.tlsPort);
    const old = parse('');
    assert.ok(old.ok);
    assert.equal('tlsPort' in old.link, false);
  }
  assert.equal(buildPairLink({ ...legacy, secure: true }), null);
  assert.equal(buildPairLink({ ...legacy, tlsPort: 8788 }), null);
  assert.equal(buildPairLink({ ...legacy, fp: advert.fp }), null);
  assert.ok(buildPairLink(invitation)?.includes('&tlsport=8788&fp=' + advert.fp));
});

// Exercise production addBox under the same install-free VM harness as the
// lifecycle tests. A commit updates in-memory settings before storage finishes.
const provider = readFileSync(new URL('../SettingsContext.tsx', import.meta.url), 'utf8');
const start = provider.indexOf('const addBox = useCallback(');
const end = provider.indexOf('const updateBox = useCallback(', start);
assert.ok(start >= 0 && end > start);
const addSource = stripTypeScriptTypes(provider.slice(start, end)) + '\naddBox';

function fleet(initial: Box[] = [], resolved: typeof pin | null = null) {
  const current: { current: BoxesState } = { current: { boxes: initial, activeBoxId: null } };
  const commits: BoxesState[] = [];
  const probes: unknown[][] = [];
  const add: (input: AddBoxInput) => Promise<Box> = runInNewContext(addSource, {
    current, forgetControllerState, access: { current: { ready: true, basic: false } },
    checkPairingLimit() {}, useCallback: (fn: Function) => fn,
    sameTarget: (b: Box, host: string, port: number) => b.host === host && b.port === port,
    PairLinkVerificationError, isAllowedPairHost, isValidLanIp,
    getPref: () => 'gamepad', DEFAULT_PORT: 8787, nextBoxId: () => 'fresh',
    resolveTlsPin: async (...args: unknown[]) => { probes.push(args); return resolved; },
    commit: async (state: BoxesState) => { commits.push(state); current.current = state; },
  });
  return { add, commits, current, probes };
}

test('an unverified first link never creates a box, even when a field is missing', async () => {
  const state = fleet();
  for (const input of [invitation, { ...legacy, tlsPort: 8788 }, { ...legacy, fp: advert.fp }]) {
    await assert.rejects(state.add(input), PairLinkVerificationError);
  }
  assert.deepEqual(state.probes, [[legacy.lastIp, 8787, advert.tlsPort, advert.fp]]);
  assert.equal(state.commits.length, 0);
  assert.deepEqual(state.current.current, { boxes: [], activeBoxId: null });
});

test('failed re-pair leaves saved encryption, token, address and selection untouched', async () => {
  const prior = { ...saved };
  const state = fleet([prior]);
  await assert.rejects(state.add(invitation), PairLinkVerificationError);
  assert.equal(state.commits.length, 0);
  assert.deepEqual(state.current.current, { boxes: [saved], activeBoxId: null });
  const paired = await state.add(legacy);
  assert.equal(paired.secure, true);
  assert.equal(paired.pinModulus, saved.pinModulus);
  assert.equal(paired.fp, saved.fp);
  assert.equal(paired.tlsPort, saved.tlsPort);
  assert.equal(state.probes.length, 1);
});

test('fresh pairing clears controller history and capability without mutating the previous host', async () => {
  const prior = { ...saved, steamControllerSeen: 123, caps: {
    gamepad: true, steam: true, media: false, tv: true, screen: true, power_schedule: false, controller_menu: true,
  } };
  const key = pairingKey(prior);
  for (const input of [invitation, { ...legacy, token: saved.token }]) {
    const { add } = fleet([prior], pin);
    const paired = await add(input);
    assert.notEqual(pairingKey(paired), key);
    assert.equal(paired.steamControllerSeen, undefined);
    assert.equal(paired.caps?.controller_menu, undefined);
    assert.equal(paired.caps?.tv, true);
    assert.equal(patchBox(paired, { steamControllerSeen: 456 }, key), null);
    assert.equal(prior.caps.controller_menu, true);
    assert.equal(prior.steamControllerSeen, 123);
  }
});

test('verified pairing can create a secure box or refresh a saved pin', async () => {
  for (const initial of [[], [saved]]) {
    const state = fleet(initial, pin);
    const paired = await state.add(invitation);
    assert.equal(paired.id, initial.length ? saved.id : 'fresh');
    assert.equal(paired.secure, true);
    assert.equal(paired.fp, advert.fp);
    assert.equal(paired.pinModulus, pin.pinModulus);
    assert.equal(paired.token, legacy.token);
    assert.equal(state.commits.length, 1);
  }
});

test('legacy links and discovery keep their existing enrollment behavior', async () => {
  const state = fleet();
  assert.equal((await state.add(legacy)).secure, undefined);
  assert.equal(state.probes.length, 0);
  assert.equal((await state.add({ ...invitation, fromDiscovery: true })).secure, undefined);
  assert.equal(state.probes.length, 1);
});

// Exercise the real resolver with fake HTTP and certificate primitives so the
// fast suite needs neither a live host nor the native TLS stack.
const resolver = readFileSync(new URL('../boxTlsPair.ts', import.meta.url), 'utf8');
const at = resolver.indexOf('export async function resolveTlsPin(');
assert.ok(at >= 0);
const pinSource = stripTypeScriptTypes(resolver.slice(at + 'export '.length)) + '\nresolveTlsPin';

test('certificate fetch rejects a mismatched fingerprint or an interrupted body', async () => {
  let mode: 'ok' | 'offline' | 'stalled' = 'ok';
  let derived = 0;
  let aborted = false;
  const resolve: typeof import('../boxTlsPair').resolveTlsPin = runInNewContext(pinSource, {
    AbortController, setTimeout, clearTimeout,
    certFpFromPem: () => advert.fp,
    modulusFromPem: () => { derived++; return pin.pinModulus; },
    fetch: async (_url: string, opts: { signal: AbortSignal }) => {
      if (mode === 'offline') throw new Error('unreachable');
      return { ok: true, json: async () => {
        if (mode !== 'stalled') return { cert: 'synthetic-certificate' };
        // A broken timeout must fail the assertion, not hang the suite.
        return new Promise((resolve, reject) => {
          const fallback = setTimeout(() => resolve({ cert: 'late' }), 100);
          opts.signal.addEventListener('abort', () => {
            aborted = true;
            clearTimeout(fallback);
            reject(new Error('aborted'));
          });
        });
      } };
    },
  });
  const verify = (fp = advert.fp) => resolve(legacy.host, legacy.port, advert.tlsPort, fp, 10);
  assert.equal(await verify(saved.fp), null);
  assert.equal(derived, 0);
  mode = 'offline';
  assert.equal(await verify(), null);
  mode = 'stalled';
  assert.equal(await verify(), null);
  assert.equal(aborted, true);
  mode = 'ok';
  const accepted = await verify();
  assert.equal(accepted?.secure, true);
  assert.equal(accepted?.pinModulus, pin.pinModulus);
  assert.equal(derived, 1);
});

test('sharing uses a live certificate on the saved key after an address change', async () => {
  const { sharePairingLink } = await import('../sharePairing.ts');
  const previous = { ...saved };
  const fresh = await sharePairingLink(saved, async conn => {
    assert.equal(conn.pinModulus, saved.pinModulus);
    assert.ok(conn.secure);
    assert.equal(conn.tlsPort, saved.tlsPort);
    return { ok: true, app: 'couchside-agent', version: '2.9.143', ip: legacy.lastIp,
      tls_port: advert.tlsPort, tls_fp: advert.fp };
  });
  assert.equal(fresh.state, 'ready');
  const parsed = parsePairLink(fresh.url, { forms: SCAN_FORMS, defaultPort: 8787 });
  assert.ok(parsed.ok);
  assert.equal(parsed.link.fp, advert.fp);
  assert.equal(parsed.link.ip, legacy.lastIp);
  assert.equal(parsed.link.token, saved.token);
  assert.deepEqual(saved, previous);
});

test('sharing withholds a secure code on failure and preserves legacy sharing', async () => {
  const { sharePairingLink } = await import('../sharePairing.ts');
  let queries = 0;
  const unavailable = async () => { queries++; throw new Error('offline'); };
  assert.deepEqual(await sharePairingLink(saved, unavailable), { state: 'offline' });
  for (const hint of ['repair', 'secure_down']) {
    const refused = async () => { throw Object.assign(new Error('unreachable'), { hint }); };
    assert.deepEqual(await sharePairingLink(saved, refused), { state: 'unverified' });
  }
  assert.deepEqual(await sharePairingLink({ ...saved, pinModulus: undefined }, unavailable), { state: 'unverified' });
  const plain = { ...saved, secure: undefined, pinModulus: undefined, tlsPort: undefined, fp: undefined };
  assert.deepEqual(await sharePairingLink(plain, unavailable), { state: 'ready', url: buildPairLink(plain) });
  assert.equal(queries, 1);
  const reply = { ok: true, app: 'couchside-agent', version: '2.9.143',
    tls_port: advert.tlsPort, tls_fp: advert.fp };
  for (const patch of [{ app: 'wrong' }, { ok: false }, { config_ok: false }, { tls_fp: 'bad' },
    { tls_fp: undefined }, { tls_port: 9001 }, { tls_port: undefined }]) {
    assert.deepEqual(await sharePairingLink(saved, async () => ({ ...reply, ...patch })), { state: 'unverified' });
  }
});
