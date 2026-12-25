import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { redirectLicenseLink, getLicenseActivation, resetLicenseActivation } from '../licenseActivation.ts';
import { DEEPLINK_FORMS, isPairIntent, parsePairLink } from '../pairLink.ts';

// Load the production middleware and request store without starting React Native.
function source(path: string) {
  return stripTypeScriptTypes(readFileSync(new URL(path, import.meta.url), 'utf8'))
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
}

function nativeIntent(direct: boolean) {
  return runInNewContext(source('../../app/+native-intent.tsx') + '\nredirectSystemPath', {
    process: { env: { EXPO_PUBLIC_DIRECT: direct ? '1' : '0' } },
    redirectLicenseLink, isPairIntent,
  }) as typeof import('../../app/+native-intent').redirectSystemPath;
}

for (const initial of [true, false]) {
  test((initial ? 'cold' : 'warm') + ' pairing is handled once, without a Setup route', () => {
    const redirect = nativeIntent(false);
    for (const path of [
      'couchside://setup?host=192.168.1.2&token=test-12345',
      'https://couchside.tv/pair#host=deck.local&port=8787&token=test-12345',
    ]) {
      assert.ok(parsePairLink(path, { forms: DEEPLINK_FORMS, defaultPort: 8787 }).ok);
      assert.equal(redirect({ path, initial }), null);
    }
    for (const path of [
      'couchside://setup?host=example.com&token=test-12345',
      'couchside://setup?host=deck.local&token=short',
      'https://couchside.tv/pair#host=deck.local&token=test-12345&token=test-12345',
      'couchside://setup?%74oken=test-12345',
    ]) {
      assert.equal(parsePairLink(path, { forms: DEEPLINK_FORMS, defaultPort: 8787 }).ok, false);
      assert.equal(redirect({ path, initial }), null);
    }
    assert.equal(redirect({ path: 'couchside://setup?tab=account', initial }), 'couchside://setup?tab=account');
    assert.equal(redirect({ path: '/setup?tab=account', initial }), '/setup?tab=account');
    const key = 'CS1.' + Buffer.from('{}').toString('base64url') + '.' + 'A'.repeat(86);
    const path = 'couchside:///setup?license=' + key;
    assert.equal(redirect({ path, initial }), '/setup');
    assert.match(nativeIntent(true)({ path, initial })!, /^\/setup\?tab=account&activation=\d+$/);
    assert.equal(getLicenseActivation()?.key, key);
    resetLicenseActivation();
  });
}

function store() {
  const api: typeof import('../postPair') = runInNewContext(
    source('../postPair.ts') + '\n({ navigateAfterPair, usePairRequest, takePairDestination })',
    { useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot() },
  );
  function pair(id: string) {
    api.navigateAfterPair({ id, name: id, host: 'deck.local', port: 8787, token: 'test-12345', padMode: 'swipe' });
    return api.usePairRequest()!;
  }
  return { pair, read: api.usePairRequest, take: api.takePairDestination };
}

const view = { activeId: 'a', basic: false, busy: false, remoteOnly: false, hidePad: false, leaf: 'setup' };

test('repeat scans and changed hosts never displace a visible tour or redirect on dismissal', () => {
  const { pair, read, take } = store();
  for (const leaf of ['(tabs)', 'actions', 'setup']) {
    for (const activeId of ['a', 'a', 'b']) {
      const request = pair(activeId);
      assert.deepEqual(Object.keys(request), ['id']);
      assert.equal(take(request, { ...view, activeId, leaf, busy: true, hidePad: true }), null);
      assert.equal(read(), null);
      assert.equal(take(request, { ...view, activeId, leaf }), null);
    }
  }
});

test('a late completion cannot consume a newer scan or redirect another box', () => {
  const { pair, read, take } = store();
  const old = pair('a');
  const current = pair('a');
  assert.equal(take(old, view), null);
  assert.equal(read(), current);
  assert.equal(take(current, { ...view, activeId: 'b' }), null);
  assert.equal(read(), null);
});

test('after the tour, pairing respects the visible tabs and avoids replacing the current route', () => {
  const { pair, take } = store();
  assert.equal(take(pair('a'), view), '/(tabs)/pad');
  assert.equal(take(pair('a'), { ...view, hidePad: true }), '/(tabs)');
  assert.equal(take(pair('a'), { ...view, remoteOnly: true }), '/(tabs)/remote');
  assert.equal(take(pair('a'), { ...view, leaf: 'pad' }), null);
  assert.equal(take(pair('a'), { ...view, leaf: '(tabs)', hidePad: true }), null);
});

test('Basic re-pair on a PC without a Pad lands on Actions and never the locked Console', () => {
  const { pair, take } = store();
  const basic = { ...view, basic: true, hidePad: true };
  assert.equal(take(pair('a'), basic), '/(tabs)/actions');
  assert.equal(take(pair('a'), { ...basic, leaf: 'actions' }), null);
  assert.equal(take(pair('a'), { ...basic, hidePad: false }), '/(tabs)/pad');
  assert.equal(take(pair('a'), { ...basic, busy: true }), null);
});
