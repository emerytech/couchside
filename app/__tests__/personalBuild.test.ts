import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { GamepadClient } from '../lib/gamepad.ts';

const { Server: WebSocketServer } = createRequire(import.meta.url)('ws');

// Exercise the shipped entitlement and gate modules with isolated native adapters.
// This also lets each test run with a different set of Metro build constants.
function loadModule(file: string, dependencies: Record<string, unknown>, flags = {}, dev = false) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
  } });
  const exports = {};
  runInNewContext(outputText, { exports, __DEV__: dev, process: { env: flags },
    require(name: string) {
      assert.ok(name in dependencies, name);
      return dependencies[name];
    },
  });
  return exports as Record<string, Function>;
}

function expiredInstall(flags: Record<string, string>, dev = false, billing = "none") {
  let restores = 0;
  const stored = new Map([['couchpilot.entitlement.first-launch.v1', String(Date.now() - 8 * 86400000)]]);
  const entitlement = loadModule('../lib/entitlement.ts', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-secure-store': { getItemAsync: (k: string) => stored.get(k), setItemAsync: (k: string, v: string) => stored.set(k, v) },
    './license': {},
    './purchase': { restore: () => { restores++; return { state: billing }; }, getProduct: () => ({}) },
  }, flags, dev);
  return { entitlement, stored, restores: () => restores };
}

for (const dev of [true, false]) {
  test('day eight retains full gamepad on a personal ' + (dev ? 'development' : 'release') + ' build', async () => {
    const { entitlement, stored, restores } = expiredInstall(dev ? {} : { EXPO_PUBLIC_PERSONAL_BUILD: '1' }, dev);
    const local = await entitlement.getEntitlement();
    const validated = await entitlement.revalidateWithStore(local);
    assert.equal(validated.state, 'purchased');
    assert.equal(entitlement.isGenuinelyPurchased(validated), false);
    assert.equal(restores(), 0);
    assert.equal(stored.size, 1);
    const { Gated } = loadModule('../components/Gated.tsx', {
      react: React,
      '@/components/Paywall': {},
      '@/lib/EntitlementContext': { useEntitlement: () => ({ entitlement: validated, ready: true }) },
    });
    const screen = Gated({ children: 'full' }).props.children;
    assert.equal(screen, 'full');

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const client = new GamepadClient();
    try {
      await once(server, 'listening');
      const connection = once(server, 'connection');
      client.connect({ host: '127.0.0.1', port: server.address().port, token: 'fixture' });
      const [peer] = await connection;
      const connected = new Promise<void>(resolve => {
        client.onStatus(status => { if (status === 'connected') resolve(); });
      });
      peer.send(JSON.stringify({ t: 'hello', dev: 'test pad' }));
      await connected;
      for (const value of [1, 0] as const) {
        const received = once(peer, 'message');
        client.sendButton('a', value);
        const [frame] = await received;
        assert.deepEqual(JSON.parse(frame.toString()), { t: 'b', k: 'a', v: value });
      }
    } finally {
      client.close();
      for (const peer of server.clients) peer.terminate();
      server.close();
    }
  });
}

test('day eight keeps the store and Direct policies, even with a conflicting personal flag', async () => {
  for (const flags of [{}, { EXPO_PUBLIC_STORE_EDITION: '1', EXPO_PUBLIC_PERSONAL_BUILD: '1' },
    { EXPO_PUBLIC_DIRECT: '1', EXPO_PUBLIC_PERSONAL_BUILD: '1' }] as Record<string, string>[]) {
    const { entitlement, restores } = expiredInstall(flags);
    const local = await entitlement.getEntitlement();
    assert.equal((await entitlement.revalidateWithStore(local)).state, 'expired');
    assert.equal(restores(), flags.EXPO_PUBLIC_DIRECT ? 0 : 1);
  }
});

test('background wishlist checks allow the uncached fallback only for unmarked builds', async () => {
  const editions: Record<string,string>[] = [{EXPO_PUBLIC_STORE_EDITION:'1'}, {EXPO_PUBLIC_DIRECT:'1'}];
  for (const flags of editions) {
    const f = expiredInstall(flags, false, 'unavailable');
    assert.equal(await f.entitlement.canCheckWishlist(), false);
    assert.equal(f.restores(), 0);
  }
  const f = expiredInstall({}, false, 'unavailable');
  assert.equal(await f.entitlement.canCheckWishlist(), true);
  assert.equal(f.stored.size, 1);
  assert.equal(await expiredInstall({}).entitlement.canCheckWishlist(), false);
});

function widgetForPackage(applicationId: string) {
  const appVersion = loadModule('../lib/appVersion.ts', {
    'expo-application': { applicationId },
    'expo-constants': {},
    'react-native': { Platform: { OS: 'android' } },
    './resolveAppVersion': { resolveAppVersion: () => ({}) },
  });
  const widget = loadModule('../lib/widget/render.tsx', {
    react: React,
    'react-native-android-widget': { FlexWidget: 'view', TextWidget: 'text' },
    '../appVersion': appVersion,
  });
  return { personal: appVersion.IS_PERSONAL_APK, uri: widget.renderWidgetFromPayload({}).props.clickActionData.uri };
}

test('Play and Direct keep their existing widget link and update channels', () => {
  for (const appId of ['com.ets3d.rescueremote', 'com.ets3d.rescueremote.direct']) {
    assert.deepEqual(widgetForPackage(appId), { personal: false, uri: 'couchside://play' });
  }
});

test('standalone Android personal build isolates app data, links and release bundling', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'couchside-personal-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'source');
  const out = join(root, 'out');
  mkdirSync(app);
  const source = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  source.expo.android.scheme = 'couchside';
  source.expo.android.intentFilters = [{ action: 'VIEW', data: [{ scheme: 'couchside' }] }];
  const sourceConfig = JSON.stringify(source);
  writeFileSync(join(app, 'app.json'), sourceConfig);
  for (const dir of ['app', 'assets', 'components', 'hooks', 'lib', 'modules', 'plugins', 'scripts']) {
    mkdirSync(join(app, dir));
  }
  for (const file of ['index.android.js', 'index.js', 'package-lock.json', 'package.json', 'tsconfig.json']) {
    writeFileSync(join(app, file), '{}');
  }
  writeFileSync(join(app, '.env'), 'EXPO_PUBLIC_STORE_EDITION=1');

  // Run the real recipe with local stand-ins for the SDK and network tools.
  function stub(name: string, script: string) {
    writeFileSync(join(root, name), '#!/bin/sh\nset -eu\n' + script, { mode: 0o700 });
  }
  // Metro can reuse an inlined Play flag even across two distinct source directories.
  mkdirSync(join(root, 'metro-cache'));
  const sentinel = join(root, 'metro-cache', 'from-play');
  writeFileSync(sentinel, 'Play');
  stub('npm', 'test "$1" = ci');
  stub('npx', `
    test "$1" = expo && test "$2" = prebuild
    test ! -e .env
    test "$EXPO_PUBLIC_PERSONAL_BUILD" = 1
    test -d "$TMPDIR"
    test ! -e "$TMPDIR/metro-cache/from-play"
    echo "$TMPDIR" > "$FIXTURE_ROOT/build-tmp"
    cp app.json "$FIXTURE_ROOT/prebuild.json"
    mkdir android
    cp "$FIXTURE_ROOT/gradlew" android/gradlew
  `);
  stub('gradlew', `
    test "$1" = :app:assembleRelease
    test "$TMPDIR" = "$(cat "$FIXTURE_ROOT/build-tmp")"
    test ! -e "$TMPDIR/metro-cache/from-play"
    echo "$EXPO_PUBLIC_PERSONAL_BUILD" > "$FIXTURE_ROOT/marker"
    mkdir -p app/build/outputs/apk/release app/build/generated/sourcemaps/react/release app/build/generated/assets/react/release
    echo apk > app/build/outputs/apk/release/app-release.apk
    echo map > app/build/generated/sourcemaps/react/release/index.android.bundle.map
    echo bundle > app/build/generated/assets/react/release/index.android.bundle
  `);
  stub('unzip', 'echo bundle');
  mkdirSync(join(root, 'build-tools', 'test'), { recursive: true });
  stub('build-tools/test/aapt2', `echo "package: name='$TEST_PACKAGE' versionCode='7' versionName='1.0'"`);
  const script = join(import.meta.dirname, '../../scripts/android-local-build.sh');
  const personal = 'com.ets3d.rescueremote.personal';
  const run = (extra = {}, ...args: string[]) => spawnSync('bash', [
    script, '--app-dir', app, '--out', out, '--personal', ...args,
  ], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: root + ':' + process.env.PATH, JAVA_HOME: root, ANDROID_HOME: root,
    TMPDIR: root, FIXTURE_ROOT: root, TEST_PACKAGE: personal, ...extra } });
  for (const flag of ['EXPO_PUBLIC_STORE_EDITION', 'EXPO_PUBLIC_DIRECT', 'EXPO_PUBLIC_BETA_UNLOCK']) {
    assert.match(run({ [flag]: '1' }).stderr, /Cannot mix/);
  }
  assert.match(run({}, '--direct').stderr, /mutually exclusive/);
  assert.match(run({}, '--archive-only').stderr, /fresh build/);
  assert.match(run({ TEST_PACKAGE: 'com.ets3d.rescueremote' }).stderr, /wrong package/);
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const config = JSON.parse(readFileSync(join(root, 'prebuild.json'), 'utf8')).expo;
  assert.equal(config.name, 'Couchside Personal');
  assert.equal(config.android.package, personal);
  assert.equal(config.scheme, 'couchside-personal');
  assert.deepEqual(widgetForPackage(config.android.package), { personal: true, uri: config.scheme + '://play' });
  assert.equal(config.android.scheme, undefined);
  assert.equal(config.android.intentFilters, undefined);
  assert.notEqual(config.slug, source.expo.slug);
  assert.equal(readFileSync(join(app, 'app.json'), 'utf8'), sourceConfig);
  assert.equal(existsSync(join(app, 'android')), false);
  assert.ok(existsSync(join(out, 'couchside-personal-1.0-vc7.apk')));
  const buildTemp = readFileSync(join(root, 'build-tmp'), 'utf8').trim();
  assert.notEqual(buildTemp, root);
  assert.equal(existsSync(buildTemp), false);
  assert.equal(readFileSync(sentinel, 'utf8'), 'Play');
  const marker = readFileSync(join(root, 'marker'), 'utf8').trim();
  const { entitlement, restores } = expiredInstall({ EXPO_PUBLIC_PERSONAL_BUILD: marker });
  const local = await entitlement.getEntitlement();
  assert.equal(local.state, 'purchased');
  assert.equal((await entitlement.revalidateWithStore(local)).state, 'purchased');
  assert.equal(restores(), 0);
});
