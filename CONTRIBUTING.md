# Contributing to Couchside

Start with the [code map](docs/CODE_MAP.md) to find the component you need. The Linux
service is MIT-licensed; the phone app has its own [license](app/LICENSE). Keep
changes focused enough that another contributor can understand and revert them.

## Before publishing

Run `python3 tests/test_public_tree.py` after staging your changes and before
pushing. It checks the Git index, including files added with `git add -f`.
CI checks the pull request title and description on submission and after edits.
Public logs give a file number. Run the check locally to see the matching path.
Read through commit messages, screenshots and logs before sharing them. GitHub
can retain older versions. Use a GitHub no-reply commit address if you want to
keep your personal email private.

Use example hostnames, addresses such as `192.0.2.10`, and documentation MAC
addresses such as `00:00:5e:00:53:01` for test hardware. Keep pairing codes,
real device addresses, local paths, account caches and credentials out of
public files and discussion. The check uses patterns and cannot catch everything.

## Local development

CI uses Python 3.11 and Node.js 22. Agent tests use the Python standard library;
they do not need an installed service or a paired phone. Run commands below from
the repository root. Installing the production agent is not a prerequisite.

For app work:

```sh
npm ci --prefix app --no-audit --no-fund
npx --prefix app tsc --noEmit -p app
```

For a browser preview, see [scripts/web-dev.sh](scripts/web-dev.sh). It serves a
local mock/proxy alongside the exported app. A browser preview does not verify
native permissions, pairing, purchases, wake packets, or physical input devices.
Mock mode also is not a filesystem sandbox: use temporary paths for file tests.

## Choose checks for the boundary you change

| Change | Useful starting checks |
| --- | --- |
| File uploads | `python3 tests/test_upload.py`, `python3 tests/test_tls_ticket.py`, app `fileUpload.test.ts`, and native transport checks below |
| Authentication, pairing or TLS | `python3 tests/test_tls_ticket.py`, `python3 tests/test_pair_page.py`, `python3 tests/test_tls_smoke.py` |
| Action/configuration dispatch | `python3 tests/test_actions_inject.py` and `python3 tests/test_config_write.py` |
| Shared API contract | `python3 tests/test_protocol_parity.py` plus affected platform tests |
| App code | Typecheck above, then affected tests under `app/lib/__tests__` or `app/hooks/__tests__` |
| Adding an agent test | `python3 tests/test_ci_wiring.py`; add the new suite to CI |
| Agent imports or dependencies | `python3 tests/test_agent_dependencies.py` |

These are starting points, not the whole release gate. The executable inventory
is [.github/workflows/ci.yml](.github/workflows/ci.yml). Read the relevant job for
its working directory, runtime and exact command rather than inventing an
`npm test` target. Most agent suites are standalone scripts, not pytest tests.

App unit tests run from `app/`, for example:

```sh
node --experimental-strip-types --test --test-timeout=60000 lib/__tests__/*.test.ts hooks/__tests__/*.test.ts
```

TV drivers and crypto have separate CI suites. Run those when touching their
boundaries. Passing unit tests is not evidence of compatibility with every TV,
SteamOS/Bazzite version, phone permission flow or signed store build.

## Make a change easy to review

1. Describe the observed problem, affected component and behavior to preserve.
2. For a bug, add a regression that fails for the actual failure condition. Use
   temporary directories, loopback servers and fixtures instead of personal data.
3. Keep behavior changes separate from broad formatting, renames, dependency
   upgrades and module moves. Prefer small named helpers over another long branch.
4. Preserve response shapes, capabilities, configuration defaults and compatibility
   with older apps/agents. Explain any intentional change or migration.
5. Run the relevant checks and `git diff --check`. Record what was tested, what
   was not, and how to roll back. Update the code map when a boundary moves.

Security-sensitive changes need explicit checks for authorization, rejected input,
resource limits, interrupted work and concurrent requests where applicable. Keep
commands as fixed argument lists and paths constrained by the operation's policy.
Do not widen sudo permissions or add network destinations as incidental cleanup.

The Linux agent is distributed as a **signed single file**. Splitting it into
imports changes the installer and update contract. First design signed packaging,
installation, upgrade and rollback together; until then, improve internal
boundaries and tests without breaking the deployed artifact.

### Core Python dependency policy

CI parses all import statements in the Linux daemon, Windows daemon and shared
`agent/qr.py`, including imports inside functions and platform guards. Core files
use Python's standard library; only the Windows daemon may import the bundled
`qr` sibling. The sibling is checked too. Common dynamic-import calls and relative
imports are rejected rather than silently skipped. This is a static architecture
check, not a complete detector for arbitrary Python loading or dependency risks.

Optional standalone processes (for example the GObject portal) are outside this
core policy. New exceptions require a reviewed, narrowly scoped policy change
and dependency documentation; installing a package in CI does not approve it.
Windows certificate generation has one explicit exception: the six reviewed
PyCA symbols imported inside the module-level `_tls_identity` function. This
does not allow other cryptography modules, imports elsewhere, or any third-party
imports in the Linux daemon or QR helper. `cryptography==46.0.7` is pinned in the
Windows installer/build tooling; TLS connections and transfers use stdlib.

## Before sharing or releasing

Review the exact staged diff and file list. Do not include pairing tokens, TV
credentials, signing keys, `.env` files, device logs, personal screenshots or local
assistant notes. An ignored file is not protected if it was already tracked.
Use synthetic credentials in tests. Report suspected vulnerabilities privately
to [support@couchside.tv](mailto:support@couchside.tv), without posting live keys.

For device-affecting work, arrange a focused check on the affected hardware before
release. Record the exact app and agent builds used. Keep publication, signed
artifacts and release notes as an explicit release step; a local test pass does
not mean that customers have received the change.

## iOS release builds

`app/.xcode-version` pins Xcode and the iOS SDK for the next release. Check
the selected toolchain from `app/` before an archive or simulator QA run:

```sh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer npm run check:ios
```

For a local store build, set `EXPO_PUBLIC_STORE_EDITION=1` before Expo
prebuild and keep it set for the build. Regenerate the native project when
switching profiles. The generated Release target checks the compiler and
SDK again. The simulator runtime and minimum supported iOS version are
independent of the SDK.

Before queuing a cloud build, check [EAS iOS images](https://docs.expo.dev/build-reference/infrastructure/).
The `latest` alias can lag or advance beyond the required version. Until
a matching image is available, use a Mac with the pinned tools for QA.
When Expo lists a matching image, set its exact name in the iOS profiles
in `app/eas.json` (`release-candidate` inherits `production`). The EAS
pre-install hook stops the job on a mismatch.

## Native file-upload checks

The native uploader has small transport cores that compile independently of Expo.
`.github/workflows/native-upload.yml` runs both against the real agent upload
handler on loopback, using temporary certificates, tickets and files:

```sh
# Android transport (JDK 17, Gradle 8.13)
gradle -p tests/native-upload installDist
python3 tests/test_native_upload.py --client tests/native-upload/build/install/couchside-native-upload-tests/bin/couchside-native-upload-tests

# Apple transport (macOS with Xcode)
swiftc app/modules/couchside-file-transfer/ios/PinnedUpload.swift tests/native-upload/main.swift -o /tmp/couchside-upload-test
python3 tests/test_native_upload.py --client /tmp/couchside-upload-test
```

These check real TLS, a wrong saved key, redirects, stalled/disconnected transfers,
response limits, one-use authorization and exact binary file contents. They do not
exercise the Expo bridge, document picker, phone suspension or background tasks.
Before release, compile both app modules and test a fresh native build on iPhone
and Android: send a small file and a large file, compare hashes on the box, leave
and resume the app during transfer, test a disconnect, then retry. Verify progress,
existing pairings and the legacy HTTP path. A JavaScript-only update cannot add
this module to an older binary; it fails closed if the module is absent.
