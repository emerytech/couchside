import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

import { normalizeCollapsed } from '../prefSections.ts';
import { TV_STEPS, TV_STEP_DEFAULT } from '../tvNav.ts';
import { MEDIA_HOLD_SKIP_SECS, MEDIA_SKIP_SECS } from '../mediaSeek.ts';
import { isControllerThemePref } from '../gameTheme.ts';
import { isAuraVividness } from '../auraLibrary.ts';

// Exercise the real load, normalize and save path with an in-memory native
// SecureStore. Capture the import-time promise so no timers are needed.
const source = stripTypeScriptTypes(readFileSync(new URL('../prefs.ts', import.meta.url), 'utf8'))
  .replace(/^import [^;]*;/gm, '')
  .replace(/^export /gm, '')
  .replace('void loadPrefs();', 'const loaded = loadPrefs();');

function fixture(initial?: object) {
  const values = new Map<string, string>();
  if (initial) values.set('couchside.prefs.v1', JSON.stringify(initial));
  return async function launch() {
    const mod = runInNewContext(source + '\n({ loaded, getPref, setPref })', {
      Platform: { OS: 'android' },
      SecureStore: {
        getItemAsync: async (key: string) => values.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { values.set(key, value); },
      },
      normalizeCollapsed, TV_STEPS, TV_STEP_DEFAULT, MEDIA_HOLD_SKIP_SECS, MEDIA_SKIP_SECS,
      isControllerThemePref, isAuraVividness,
    }) as Pick<typeof import('../prefs.ts'), 'getPref' | 'setPref'> & { loaded: Promise<void> };
    await mod.loaded;
    return mod;
  };
}

test('new and upgraded installs show Controllers and keep Air Mouse off when unset', async () => {
  for (const stored of [undefined, { keyboardMode: true }, { padShowControllers: 0, airMouseEnabled: 'true' }]) {
    const app = await fixture(stored)();
    assert.equal(app.getPref('padShowControllers'), true);
    assert.equal(app.getPref('airMouseEnabled'), false);
    if (stored?.keyboardMode) assert.equal(app.getPref('keyboardMode'), true);
  }
});

test('each explicit Controllers and Air Mouse preference survives relaunch and later toggles', async () => {
  for (const value of [false, true]) {
    const launch = fixture({ padShowControllers: value, airMouseEnabled: value });
    const first = await launch();
    for (const key of ['padShowControllers', 'airMouseEnabled'] as const) {
      assert.equal(first.getPref(key), value);
      await first.setPref(key, !value);
    }
    const next = await launch();
    assert.equal(next.getPref('padShowControllers'), !value);
    assert.equal(next.getPref('airMouseEnabled'), !value);
  }
});
