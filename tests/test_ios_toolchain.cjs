'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');

const app = path.resolve(__dirname, '../app');
const scripts = require('../app/package.json').scripts;
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'couchside-xcode-'));
after(() => fs.rmSync(bin, { recursive: true, force: true }));
before(() => {
    // Exercise the real npm hooks on Linux, with only the two Apple tools stubbed.
    fs.writeFileSync(path.join(bin, 'xcodebuild'), `#!/bin/sh
[ "$*" = "-version" ] || exit 2
echo "Xcode $TOOLS"
echo "Build version 27C47"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'xcrun'), `#!/bin/sh
[ "$*" = "--sdk iphoneos --show-sdk-version" ] || exit 2
echo "$SDK"
`, { mode: 0o755 });
});

function check(command, env, expected) {
    const result = spawnSync('/bin/sh', ['-c', command], {
        cwd: app, encoding: 'utf8', timeout: 5000,
        env: { PATH: `${bin}:/usr/bin:/bin`, TOOLS: '27.3', SDK: '27.3', ...env },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected === 'reject' ? 1 : 0, result.stderr || result.stdout);
    if (expected === 'pass') assert.match(result.stdout, /verified Xcode 27\.3 and iOS SDK 27\.3/);
    if (expected === 'reject') assert.match(result.stderr, /requires Xcode 27\.3/);
    if (expected === 'skip') assert.equal(result.stdout, '');
}

test('local check requires the exact Xcode and device SDK', () => {
    const command = scripts['check:ios'];
    check(command, {}, 'pass');
    check(command, { TOOLS: '27.4' }, 'reject');
    check(command, { SDK: '26.5' }, 'reject');
});

test('EAS rejects an older image for iOS release builds only', () => {
    const command = scripts['eas-build-pre-install'];
    const ios = { EAS_BUILD_PLATFORM: 'ios', EAS_BUILD_PROFILE: 'release-candidate' };
    check(command, ios, 'pass');
    for (const profile of ['production', 'release-candidate', 'beta', 'tf-local', 'simulator']) {
        check(command, { ...ios, EAS_BUILD_PROFILE: profile, TOOLS: '26.6' }, 'reject');
    }
    check(command, { ...ios, EAS_BUILD_PLATFORM: 'android', TOOLS: '26.6' }, 'skip');
    check(command, { ...ios, EAS_BUILD_PROFILE: 'personal', TOOLS: '26.6' }, 'skip');
});

test('Xcode Release checks the actual target settings again', () => {
    const command = 'sh scripts/check-ios-toolchain.sh target';
    const release = { CONFIGURATION: 'Release', XCODE_VERSION_ACTUAL: '2730', SDK_VERSION: '27.3' };
    check(command, release, 'pass');
    check(command, { ...release, XCODE_VERSION_ACTUAL: '2720' }, 'reject');
    check(command, { ...release, SDK_VERSION: '27.2' }, 'reject');
    check(command, { CONFIGURATION: 'Release' }, 'reject');
    check(command, { CONFIGURATION: 'Debug' }, 'skip');
});
