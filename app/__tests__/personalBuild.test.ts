import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
