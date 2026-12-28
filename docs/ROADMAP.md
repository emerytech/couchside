# Couchside Roadmap

Living plan. Move items between sections; **never delete**. Only mark Complete after the
§8 checklist in `CLAUDE.md` passed and the work is verified (not merely written).

Entry fields: `priority` (P0 blocker → P3 nice) · `risk` · `affects` · `depends_on` · notes.

---

<!-- RECONCILED -->
## ⚡ Reconciliation — verified against `main` on 2026-08-27

Every In-Progress / Planned / Backlog entry below was checked against the actual code on `origin/main`, because this roadmap had drifted badly (finished work still listed as pending). Result of 42 entries: **20 DONE** (shipped, should move to Completed), **8 PARTIAL**, **14 genuinely OPEN**.

Each entry now carries a `✅ DONE` / `🟡 PARTIAL` / `📋 OPEN` banner with its verified current status. The whole **In Progress** section is shipped except the trackpad-#245 root cause; TLS, remote desktop (incl. H.264), remote-only TV control, the setup card, Playlog, and the Utilities/OpenPuck flow are all live on `main`. Trust the banners over the original prose. (Done entries are annotated in place rather than physically relocated, to avoid mangling this hand-maintained file.)

## 🔨 In Progress

### Legion Go 2 automatic controller recovery
- P1 · Medium risk · Linux agent and handheld Virtual Controller · Depends on SteamOS, InputPlumber and Steam.
- After suspend, check for a stale InputPlumber hide rule on the virtual Legion Go 2 controller. Reconnect at most once per wake and verify that Steam reopened the device. Preserve the original profile and exclude active Virtual Controller capture.
- Linux agent 2.9.149. Three normal wakes required no intervention. Controlled fault tests on the Legion exposed a device number reuse race. After fixing it, Steam opened a different device and the original profile was restored. Both grips and Quick Access worked. An overnight recurrence remains unverified.

### Linux service restart after a phone update
- P1 · Medium risk · Linux installer, Decky plugin and phone app.
- Use the existing helper for an unattended restart. Limit the legacy sudo fallback to the exact Couchside unit when the helper is absent. Verify that the app reconnects to the new running version.
- Passed an isolated test and a live system service update on a Legion Go 2. Android Direct 2.9.90 triggered installation of signed 2.9.147 from a temporary 2.9.146 build pointed at the candidate installer. Distribution requires a signed release and a matching installer on couchside.tv.

### SteamOS and Bazzite Virtual Controller (Beta)
- **priority:** P2 · **risk:** medium · **affects:** Linux agent, installer, handheld launcher, app and Decky panel · **depends_on:** signed controller add-on, Steam, local network and compatible input permissions.
- App 2.9.89 and agent 2.9.146 add saved PCs, automatic LAN discovery and a dedicated controller PIN for pairing from the handheld. The interactive installer can add or refresh the Steam shortcut. Phone setup remains available for keyboard grants and receiver management.
- A Legion Go 2 paired with SteamOS and Bazzite receivers using a fresh profile. Both PCs recognized the Steam Controller, and the first PC remained selected after relaunch. Before promoting to stable, verify Bazzite handheld capture and cold boot, receiver restart and disable, and recovery on both gamepad modes. Repeat setup and removal on the original Go, Go S, Ally, Ally X and both Steam Deck models.

### Couchside-Ports — installable game-port catalog (2026-11-01)
- **priority:** P2 · **risk:** medium (runs an installer on the box) · **affects:** agent + app + install.sh · **depends_on:** per-port GitHub release (engine AppImage + bootstrap/setup/uninstall).
- A catalog of native game ports the app lists and installs onto a paired SteamOS/Bazzite box on demand. First + template entry = `couchside-bbport` (native Bloodborne; engine-only; player supplies their own 1.09 dump). Add a port = entry in `ports/index.json` + mirror into the agent's frozen `_PORTS` + cut the port's own release + ship an agent update.
- **Security:** the catalog IS the allowlist — a phone sends only a port `id`, looked up in frozen `_PORTS` (unknown → 404). The only thing executed is the recipe's frozen https GitHub-release bootstrap (argv lists: https fetch to tmp, then `bash <file>` detached; no shell, no client string, no game data). Runs as the desktop user (no root). OFF until `couchside allow-ports on` (marker-only opt-in) → 403 `needs_optin`.
- **Built (branch `claude/couchside-ports`):** agent `GET /api/ports` + `POST /api/ports/install|uninstall` (flatpak-style detached-log + poll); `ports/index.json`; install.sh `allow-ports` verb + help + uninstall cleanup; app `api.ports/installPort/uninstallPort`, `lib/ports.ts`, `app/ports.tsx`, `components/PortsCard.tsx` on Setup.
- **Verified:** agent compiles; `tests/test_ports_catalog.py` + `tests/test_ports_install.py` green (parity, URL safety, auth, unknown-id-runs-nothing, opt-in gate, frozen argv, 409, 502) and registered in CI; install.sh `bash -n`; `lib/__tests__/ports.test.ts` green (6); app typechecks clean except the known stale expo-router generated-type class (same `/ports`-not-assignable artifact as shipped `/discover`, `/steam-themes`). **NOT verified:** UI not pressed in the web harness; not run end-to-end on a real box this session (the bbport release's bootstrap flow was exercised in a prior session).

### Optional PAD presets and rotation Help (2026-10-29)
- **priority:** P2 · **risk:** medium (input lifecycle) · **affects:** phone app only · **depends_on:** existing controller transport and host bindings.
- **Status:** integrated for the next release cycle; gameplay acceptance remains open. No release is included in this change.
- Setup → Prefs → PAD Layout offers an inert preview and deliberate Apply/Cancel for Current controls or Stardew Valley, with Standard/Larger controls and an optional farm backdrop. Existing themes, default PAD/MOVE geometry, portrait controls and saved preferences remain intact. Choices are local to each saved box.
- Includes a one-time, dismissible portrait PAD rotation hint, Help replay, and coordination with the existing tour. Layout transitions release held inputs and reject stale responders.
- **Acceptance:** physical iPhone shared PAD overlap and independent releases passed; the owner also confirmed a five-minute Stardew gameplay session on Windows. Steam Machine mapping follow-up is owner-deferred; do not swap client X/Y globally. Remaining gates include lifecycle transitions, broader controls and final-binary acceptance.
- **PAD chrome follow-up:** portrait Rotate uses the existing landscape lock, with Auto/Exit restoring normal behavior. Current/Stardew horizontal PAD adds a preferences shortcut beside Exit. It opens and reveals PAD Layout, with Controller theme next to Control presets. Actions retire held fingers before rotation/navigation. Native acceptance of these new shortcuts is pending.
- **Scope boundary:** no host-agent changes, remote play, dependency changes, private build-number bumps, or publishing steps.

### Player sample catalog prototype (2026-10-20)
- **priority:** P2 · **risk:** medium (playback) · **affects:** Linux player + Watch · **depends_on:** installed Couchside Player.
- Isolated branch `codex/player-catalog-prototype`; one embedded Stremio-shaped catalog with the Big Buck Bunny trailer, fixed source lookup, existing Chrome playback and phone transport.
- Local API, browser playback and Watch button checks pass. A repeatable real HTTP-to-Chrome acceptance script passed on 2026-10-21, including Stop and title cleanup. Steam/gamescope launch, audio output and physical-phone checks remain pending; deployment requires explicit owner coordination.
- First hardware trial failed and Player was rolled back with Themes baseline intact. A Linux request-thread/parent-death defect has since been reproduced and corrected using persistent browser ownership; local regression and revised hardware launch/control checks pass. The hardware retest exposed small centered video on the TV; Player-only rollback completed. A dedicated viewport-filling TV surface is now prepared and passes local multi-size browser checks; actual 4K TV sizing passed the approved retest, but moving playback froze with a captured decoder error. Player-only rollback verified; a test-only software-decoding mitigation and explicit failure telemetry are prepared, with real local frame-progress/seek/reopen checks. The approved software-decoding hardware retest passed sustained video motion, seek/pause/mute, reopen, and full sample completion, with user TV confirmation. All 220 protected Themes files and existing Steam shortcuts remained unchanged. The isolated test remains installed but stopped; native phone-app validation and arbitrary-media support remain outstanding. The subsequent existing-iPhone compatibility package passed local checks, but its new Steam shortcut launch did not start and that deployment was rolled back. Production sample sizing/software decoding and shared media-error reporting are now fixed and locally checked; integrated Steam/Flatpak and installed-phone acceptance are still pending. Player is not yet hardware release-accepted.
- This is a fixed sample provider, not general third-party Stremio add-on installation. See `docs/PLAYER_CATALOG_PROTOTYPE.md`.

### Secure iOS upload continuation (2026-10-29)
- **priority:** P1 · **risk:** medium · **affects:** native iOS file-transfer lifecycle.
- **Status:** implementation and local checks in progress on a separate held branch.
- iOS26 user-initiated continued-processing tasks preserve existing pin/redirect/ticket
  protections. Older iOS retains bounded foreground sending. No agent API change.
- Physical iPhone build 273.3: 128 MiB background completion passed with exact
  size/hash and no remaining staging parts; owner confirmed the polished
  “Transfer complete” / 100% display. Completion-display polish is complete.
- Physical iPhone build 273.3 system-activity Stop, partial-file cleanup and fresh
  background retry passed; the retry matched the source size/hash. Cancellation
  copy still exposes native error details and can be simplified separately.
- Remaining device gates still apply; this does not add process-kill recovery or
  automatic POST replay.
- Design: `docs/IOS_SECURE_UPLOAD_CONTINUATION.md`. No release authorized.

### Security hardening — phase 1: ticket permissions (2026-10-09)
- **priority:** P1 · **risk:** low-medium (authorization) · **affects:** Linux agent and tests · **depends_on:** existing TLS tickets.
- **Status:** released in Linux agent 2.9.131 with app release 2.9.75 (2026-10-10, PR #624). Verified with a physical iPhone against an isolated server before release.
- Preserve existing ticket URLs, response shape and bearer-authenticated uploads while enforcing image/upload scopes.
- Regression coverage includes image loading, actual file uploads, expiry, replay rejection and concurrent single-use requests. iPhone 2.9.75 (248) rendered test covers and uploaded a byte-verified file through the native picker; a fresh physical Android upload check was not part of that release verification. Existing native image/upload HTTP ticket transport is unchanged and does not encrypt payloads.

### Security hardening — phase 2: private upload staging (2026-10-11)
- **priority:** P1 · **risk:** low-medium (file handling) · **affects:** Linux agent, regression tests and maintainer docs.
- **Status:** prepared for Linux agent 2.9.132; not published. Each upload owns a unique private staging file, rejects existing destination symlinks and atomically replaces the final file. Existing route, ticket/bearer auth and success response are unchanged.
- Eight focused suites pass (302 checks), including interrupted writes, disk failures and simultaneous same-name uploads. Razr native uploads passed against isolated patched servers on physical SteamOS and Bazzite machines. A fresh iPhone native upload passed against the corrected Bazzite fixture with three unfinished TLS peers present, matching bytes/hash and mode `0600`. Corrected-fixture native iPhone upload on SteamOS was not verified. No app build or production install is included in this phase.
- Contributor guide and symbol-based code map establish current entry points. A future agent module split needs a separate signed packaging and rollback design.

### Security hardening — phase 3: TLS handshake isolation (2026-10-11)
- **priority:** P1 · **risk:** low-medium (connection lifecycle) · **affects:** Linux agent and TLS tests.
- **Status:** prepared for Linux agent 2.9.132; not published. TLS negotiation runs inside the existing capped workers with a five-second deadline, so an idle handshake cannot monopolize the accept loop. Established HTTP/WebSocket timeout policies and certificates are unchanged.
- Verified locally: 43 handshake checks plus nine surrounding suites, including idle/partial/malformed peers, worker-cap recovery, thread-start failure, authenticated HTTPS/WSS and the existing TLS watchdog. The pre-fix control fails eight checks. Seven selected suites and 15 isolated LAN checks passed on each physical SteamOS/Bazzite machine; Razr native uploads passed with three unfinished TLS peers present. Corrected-fixture iPhone/Bazzite authenticated status and native upload also passed during contention; corrected-fixture native iPhone upload on SteamOS was not verified. Production services were unchanged during these checks. Release remains separate; no structural refactoring or app reporting change is included.
### Windows: caret / text-field detection → auto-raise the app keyboard (osk parity)
- **priority:** P3 · **risk:** low (read-only Win32 probe + existing outbound push; no new cap, no protocol change) ·
  **affects:** agent `agent/win/couchsided-win.py` (`_caret_query`, `_fg_watch_tick`, `fg-watch` thread);
  consumes the EXISTING app path (`gamepad.ts` `msg.t === 'osk'` → `pad.tsx` `onOsk`) ·
  **depends_on:** the gamepad holder/session infra (done).
- **status:** BUILT + unit-tested on the mac dev host (`tests/test_fg_watch.py`): the pure caret-focus
  decision (`hwndCaret` non-null OR `GUI_CARETBLINKING`), the edge-trigger dedup (one `{"t":"osk"}` per
  not-focused→focused edge, re-fires after blur), and degrade-closed off Windows all green; `py_compile`
  + protocol parity green.
- **VERIFIED on real Windows (EMERY-PC, session 2 desktop, Python 3.12.7 64-bit, 2026-10-21):** a
  standalone probe mirroring the exact ctypes calls fired `CARET EDGE -> would push {"t":"osk"}`
  (hwndCaret=0x30994, non-null) ONCE per field focus — `GetGUIThreadInfo(0, ...)` returns a real caret
  handle on a focused field and the edge dedup holds (not continuous). Headless-SSH run separately
  confirmed degrade-closed on real hardware (no foreground → None, no exception). NOT re-exercised: the
  final WebSocket send + app `onOsk` keyboard-raise, which is the PRE-EXISTING osk path (unchanged here).
- **allowlist:** no client input — a background poll that only READS the foreground thread's caret and
  pushes an existing signal to the holder. Degrades closed (probe failure → None → no push).
- **left open:** real-Windows verification; documented API limit — many apps and most browsers draw their
  own caret and report none here, so auto-raise is native-Win32-field only (Notepad, Explorer, dialogs).

### Windows: foreground-app awareness → additive `{"t":"foreground"}` push
- **priority:** P3 · **risk:** low (additive outbound frame, no app consumer required yet; no cap, no protocol change) ·
  **affects:** agent `agent/win/couchsided-win.py` (`_fg_query`, `_fg_exe_for_pid`, `_fg_classify`,
  `_exe_basename`, shared `fg-watch` poll) ·
  **depends_on:** nothing.
- **status:** BUILT + unit-tested on mac (class filter: skip `Shell_TrayWnd`/`Shell_SecondaryTrayWnd`,
  special-case `Progman`/`WorkerW`; exe-basename split on both separators; on-change dedup pushes once per
  distinct `(title, exe)`). App safely ignores the unknown frame (else-if chain, no throw).
- **VERIFIED on real Windows (EMERY-PC, 2026-10-21):** the probe pushed `{"t":"foreground"}` once per app
  switch with the correct title + exe basename — `powershell.exe`, `SearchHost.exe` (Windows Search), and
  `new 1 - Notepad++` → `notepad++.exe`. `GetForegroundWindow` + `GetWindowTextW` +
  `QueryFullProcessImageNameW` work and the on-change dedup holds (one frame per real switch).
- **allowlist:** no client input; read-only foreground probe, holder-only push, degrade-closed.
- **left open:** real-Windows verification; the app-side per-app smart-button consumer is a SEPARATE larger
  ROADMAP item (Planned) and intentionally not built here — this just lays the additive signal.

### Game Aura — paint the strip from game artwork (Phase 1, PR `feat/game-aura-artwork`)
- **priority:** P3 · **risk:** low (additive route + app-side sampler; no new cap, no agent image lib) ·
  **affects:** agent `POST /api/leds/aura` + the `aura` payload flag; app `lib/auraPalette` (pure sampler),
  `lib/auraArt` (fetch+decode+sample), `api.paintStripAura`, StripLightCard "Paint from game artwork" control ·
  **depends_on:** LED Studio strip engine (`_seq_*`, done).
- **status:** Phase 1 BUILT + harness-verified (pressed the control on the mock Console → cover fetched,
  canvas-decoded, sampled to 8 colours, `POST /api/leds/aura → 200`, GET active reflects `effect:aura`).
  NOT hardware-verified (no strip photons). The "Paint from artwork" CONTROL is gated to
  web/harness ONLY (`Platform.OS === 'web'`) because native cover decode is Phase 1b — the
  endpoint + sampler are proven, but a phone can't decode the cover yet, so the button is
  hidden on native rather than shipped guaranteed-to-fail. Agent tests + sampler unit test
  green; `tsc` clean.
- **allowlist:** strip prefix looked up in the live strip set (404 unknown, never interpolated); `colors` is a
  fixed-shape validated frame (list of exactly the strip's member count, each `{r,g,b}` 0-255, else 400 and
  nothing painted); paints via the existing `_seq` fixed-literal writers, so Steam stand-down + the 2.9.117
  dark-frame guard still apply. Gated on the existing `ledcontrol`/strip cap — NO new cap.
- **left open:** Phase 1b = native (iOS/Android) cover decode (a pure-JS JPEG/PNG decoder feeding the same
  sampler) so the control can appear on a phone; a Phase-2
  per-game aura theme LIBRARY that reuses this same N-colour route.

### User-selectable app icon — store icon vs. gold Pro in the direct edition (user request 2026-09-26)
- **priority:** P3 · **risk:** low-medium (manifest surgery via a config plugin; launcher quirks) ·
  **affects:** app (direct edition first; store app + iOS later if wanted), `build/direct-apk` config plugin ·
  **depends_on:** nothing shipped; the direct APK already overrides the icon in `app.config.js`.
- **Why:** a direct-edition user prefers the Play Store icon over the gold "Pro" one and asked for a choice.
  Android has no alternate-icon API; the standard mechanism is one `<activity-alias>` per icon (each with
  its own adaptive-icon resources and optional label), exactly one enabled, switched at runtime with
  `PackageManager.setComponentEnabledSetting()` — enable the new alias BEFORE disabling the old one, with
  `DONT_KILL_APP` (some OEM launchers kill the app mid-switch otherwise). Works in any APK, store or direct;
  iOS gets the same feature through `setAlternateIconName`.
- **Plan:** (1) config plugin (or `expo-alternate-app-icons`, verified against the INSTALLED SDK 57 / RN 0.86
  packages — never assumed) that injects two aliases + copies the store and gold icon sets at prebuild;
  (2) Setup › Appearance row "App icon: Standard / Pro" (Theme packs is the natural home); (3) default stays
  gold, opt-in to standard — or flip the default, owner's call; (4) HW test on the Razr: switch both ways,
  cold start after each, pinned-shortcut behaviour, the app never disappears for more than a moment.
- **Caveats to state in the UI:** pinned shortcuts/widgets bound to the old alias can reset on some launchers;
  every icon must exist at build time (new icon = new APK). Stopgap for the user today: any launcher with icon
  overrides (Nova, Lawnchair, Samsung Theme Park) or an icon pack.
- **STATUS 2026-09-26: 🔨 IN PROGRESS — branch `feat/app-icon-choice`.** `expo-alternate-app-icons` 8.0.0 pinned;
  `lib/appIcon.ts` (pure parser of `expo.extra.appIcons`, bare-node tests 6/6) + `lib/appIconNative.ts`;
  Setup › APPEARANCE "App icon" SegPref renders only when a build declares ≥2 choices. Store build declares
  none. Review round 1 (fix-first): the package's runtime switch keys on the LAUNCH Activity, so a second switch
  in one process no-ops → switching now done by our local module `app/modules/app-icon-switch` (PackageManager
  truth, enable-then-disable-others, refuse undeclared); direct config declares `android.intentFilters` so
  aliases keep the couchside:// deep link; alias names PascalCase + append-only forever. Next: re-verify → merge; `build/direct-apk` declares [Pro default, Standard], vc5; gandalf build;
  aapt proof of the aliases; Razr press-test both ways with cold starts; host.
- **Ships in:** direct vc5; store app/iOS only if asked.

### SteamOS keeps dropping our /etc files — keep-list + install_health + installer repair (KI-088 follow-up, 2026-09-26)
- **priority:** P1 · **risk:** medium (touches install.sh's root section) · **affects:** agent, install.sh, app · **depends_on:** agent 2.9.114 token mirror (shipped)
- **Status:** 🔨 draft PR on `feat/install-health`. Not merged, not released.
- **Why:** a SteamOS image update drops every `/etc` change that is not on Valve's keep-list. The
  Deck OLED lost `/etc/couchside`, the udev rules, modules-load and the sudoers grant, while the
  unit survived. Mechanism verified on the Deck (read-only) against Valve's source:
  `docs/memory/steamos-etc-persistence.md`.
- **Built:** install.sh (f4) SteamOS keep-list drop-in; (g1) install manifest; unconditional
  re-write confirmed and test-pinned; (d) mirror now beats pre-rename tokens; `couchside update`
  reinstalls a damaged box; quick-path damage note. Agent `install_health` on `/api/status`,
  additive (not a cap). App Console banner with the one-liner + Copy.
- **Gate to Done:** release the agent + install.sh, re-run the installer on the Deck (restores
  everything + writes the drop-in), then apply the NEXT SteamOS update and confirm the footprint
  survives. Follow-ups: Decky plugin writes the same drop-in + manifest; move the SteamOS helper
  fallback out of the user-owned `/var/lib/couchside` (task chip filed).

### App crash export — local error log, Copy/Share, native-crash help, source-map archive (field report 2026-09-26)
- **priority:** P1 (a paying direct-edition user cannot report a crash) · **risk:** low-medium
  (sits in the path of every JS fatal — chained, never swallows, control-tested) · **affects:**
  app + build recipe (no agent change) · **depends_on:** none
- **Origin:** a direct-edition APK user on Android 15 reported intermittent crashes while
  spamming buttons on the Pad tab's Remote mode. There was no way to get a crash out without
  adb: the crash screen showed 4 lines of `error.message`, nothing persisted, the Pad
  diagnostics "copy" only vibrated, and no APK had an archived Hermes source map.
- **Built (branch `feat/app-crash-export`, DRAFT PR):** crash screen Copy details + Show
  details; local ring buffer of the last 20 errors (`lib/crashLog.ts` / `crashLogCore.ts`) fed
  by a chained `ErrorUtils` handler (sync SecureStore write before the fatal proceeds) and the
  error boundary; a "closed unexpectedly" session marker for native deaths; next-launch banner
  (once per crash); Setup › Account › APP ERROR LOG with Copy / Share / Clear and `adb logcat -b
  crash` help naming the package id; Pad diagnostics Copy that copies;
  `scripts/android-local-build.sh` archiving `<artifact>-vc<N>.map` next to the APK.
- **Gate to Done:** on a real Android release build — a forced JS fatal lands in the log and the
  banner offers it on relaunch; a real native crash yields the inferred exit entry; the map from
  the build box symbolicates a stack copied from the app (none of these are device-verified yet).
- **Not in scope:** iOS dSYM / JS-map archiving; unhandled promise rejections (RN 0.86 on
  Hermes tracks them only under `__DEV__`, straight into ExceptionsManager — they never reach
  `ErrorUtils` and do not crash; `Libraries/Core/polyfillPromise.js`); any upload of any kind.
### Decky-free: removing the Couchside panel in Decky is remembered (user report 2026-09-26)
- **priority:** P1 · **risk:** medium (the installer's Decky hand-off runs on every update) ·
  **affects:** `install.sh` (+ `couchside update` text, README) · **depends_on:** none
- **Status 2026-09-26:** BUILT on `fix/installer-decky-removal` (draft PR). Shell-tested both
  directions (`tests/test_installer_decky_panel.sh`, 71 checks) and control-checked: against the
  pre-fix installer the removal cases fail and every never-removed case replays byte-identical.
  **NOT hardware-verified, NOT deployed** — it reaches boxes only once couchside.tv/install.sh is
  re-synced from a release (the phone update and `couchside update` both fetch that copy).
- **Problem:** removing Couchside in Decky's own Settings > Plugins is safe (no `_uninstall`; the
  service keeps running), but `decky_installed()` tests for Decky LOADER, so every plain run —
  including `couchside update` and the app's update button — re-did the dormant `disable --now`
  hand-off AND reinstalled the panel ("stamp matches but the plugin is gone -> reinstall").
  `--no-decky` was not persisted.
- **Fix:** `decky_panel_resolve` decides once per run. Stamp present + panel dir gone + Decky
  installed ⇒ the owner removed it ⇒ write `/var/lib/couchside/no-decky-panel` (STATE_DIR, survives
  the KI-088 /etc loss) and take the standalone branch (enabled + restarted, `DECKY_OWNS_AGENT=0`, so
  no h3 poll and no exit-trap re-arm). `--no-decky` writes the same marker; `--decky` clears it
  (and a stale stamp, so a failed reinstall is not re-read as "removed"). Stamp AND panel both
  absent stays ambiguous ⇒ today's behaviour (install). Never-removed boxes: unchanged.
- **Gate to Done:** the maintainer HW steps in the PR body on bazzite 10.1.1.60, then an
  install.sh release + couchside.tv sync.
- **Follow-ups (not in this change):** app copy `DECKY_PANEL_MISSING` ("Re-run the Couchside
  installer to add the Couchside panel") should say `--decky` for boxes that opted out; a panel
  DISABLED (not removed) in Decky still gets the dormant hand-off; the coexistence hand-off race
  itself (inapp-update-decky-race) is untouched for boxes that keep the panel.
### Boot session survives an OS image update (Bazzite 43 -> 44 stranding) — draft PR, branch `fix/session-os-update`
- **priority:** P0 (a box stranded at the SDDM greeter after an OS update) · **risk:** medium
  (touches the arm/consume lifecycle and adds an unattended display-manager restart) ·
  **affects:** agent · **depends_on:** none
- **Measured 2026-09-26 on the living-room Bazzite box (10.1.1.60, agent 2.9.114, pref game):**
  the ExecStop arm at the 43 -> 44 update's shutdown wrote `Session=gamescope-session.desktop`
  (resolved against 43); 44 ships only `gamescope-session-ogui-steam.desktop` /
  `gamescope-session-steam.desktop` / `plasma.desktop`, so SDDM logged "Unable to find
  autologin session entry" and came up at a greeter. On 44 `steamosctl` answers, the backend
  flipped to steamosctl, and consume walked away from the orphaned drop-in. 44 also lost the
  `couchmode` cap (unknown session names).
- **Built:** 44 names in `_GAMESCOPE_SESSION_FILES` (ordered so the distro's own autologin name
  wins); consume removes our drop-in whatever the backend (migration rule kept); arm skips and
  disarms when `/run/ostree/staged-deployment` exists; one-shot bounded rescue that fires the
  EXISTING stock `restart-session` action only when our drop-in named a missing session and
  seat0 is greeter-only. Tests in `test_session_default.py` / `test_couchmode_gate.py`, with
  controls that fail on the old code.
- **Gate to Done:** the maintainer's hardware steps in the PR body (greeter rescue on a real
  stranded boot, a staged-update reboot that arms nothing, couchmode back in caps on 44).

> 🔨 **IN PROGRESS 2026-09-06 — branch `feat/decky-manager` (agent 2.9.105 · helper 1.1.0 · app 2.9.58).** Spec: `docs/memory/project_decky-manager.md` (adversarially reviewed, revision 2). Was: 📋 OPEN since the 2026-08-27 reconciliation.
> **Scope built:** (a) install / repair-or-update / uninstall Decky Loader from the phone via ONE root wrapper (`/etc/couchside/couchside-decky-loader`, an install.sh heredoc) run only through a pinned oneshot template unit, started by helper verb `decky.loader` or an exact-argv sudoers grant; (b) KI-004 made explicit — a stopped loader is a STATE (`installed_stopped`, `stopped_reason:self_stop_recent`) with the existing `restart-decky` action and Repair offered, never a silent restart; (c) plugin listing (filesystem, containment-checked), per-plugin update / uninstall / reload as jobs over the loader's loopback WebSocket (own bounded client), store browse/search + icon proxy + install by store id; (d) one box-side opt-in `couchside allow-decky on|off|status` (offered once by an interactive install), marker read by helper, unit and wrapper; (e) Utilities tenant `decky`, Setup `DeckyCard`, `app/app/decky.tsx`; (f) `--mock-decky <state>` harness.
> **Not in scope (follow-ups F1–F9, spec §17):** enable/disable/hide/freeze; picking an older store version; "update all" / the Decky slice of "update everything"; loader self-update through Decky's own updater (deliberately never); prerelease channel; vendoring the wrapper into couchside-decky for plugin-only boxes (`needs_installer` until F5); marker-gating the standing `restart plugin_loader` grant (F9).
> **Gate to Done:** the constraint checklist + the hardware items in spec §16 (helper-sandbox `--no-block` start of the template instance, the three-way Steam split, a real `/proc/net/tcp` row, the `/proc/<pid>/cmdline` fixture for `running`) observed on the Bazzite box in BOTH states — every one was UNVERIFIED at build time (KI-068…KI-072).
>
### Decky self-heal (update / reinstall from the phone) — now the Decky manager
- **priority:** P2 · **risk:** low · **affects:** agent · **depends_on:** none
- **Requested by likwidtek (Discord, 2026-07-22):** "a solution to decky crashing and needing
  to be updated — an action to update or reinstall decky to keep it from crashing."
- **Partly exists:** `restart-decky` is already an INJECTED action, gated on the unit existing
  AND the NOPASSWD grant being present (`_inject_decky_action`). What does not exist is
  update-or-reinstall.
- Directly related to **KI-004** (Decky Loader vanishes on every Steam CEF restart; worked
  around, not fixed). Worth reading that before designing — a reinstall button that papers
  over a known root cause is worse than fixing the cause.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped and on main — LED Studio effect engine, presets, persistence, and OpenRGB are all wired (agent 2.9.101, caps ledcontrol+openrgb).
>
### ✅ LED Studio — SHIPPED 2026-08-13 (app 2.9.46 / agent 2.9.86, tag v2.9.46) — MOVE TO COMPLETED
> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Duplicate header for the shipped LED Studio feature; editor, presets, effects, persistence, OpenRGB and strip all live on main.
>
### LED Studio — editor + presets + effects + persistence + OpenRGB + addressable strip (owner ask 2026-08-13)
- **priority:** P2 · **risk:** medium (effect thread + a new loopback OpenRGB subsystem;
  strictly allowlisted) · **affects:** agent + app · **depends_on:** the LIGHT card below;
  OpenRGB installed + `--server` running on the box (P3+). **Spec:**
  `docs/memory/project_led-studio.md`.
- Builds the LIGHT card out per the owner's ask: easier editor (native hue/brightness
  sliders), **saved custom presets** (app-side `couchside.ledpresets.v1`), **automation /
  effects** (`breathe`/`pulse`/`rainbow`/`strobe` + a **night-rider `scanner`**), and
  **survive reboot** (agent persists the active effect to `~/.config/couchside/leds.json`
  and re-applies on login). Two backends behind one effect engine: the existing
  `/sys/class/leds` path (works on the Steam Machine today) and a new **OpenRGB** stdlib
  SDK client (127.0.0.1:6742) for whole-system / addressable RGB — the real multi-zone
  scanner. Owner chose *both in one push*, *addressable real sweep*, *native sliders*.
- **Caps:** keep `ledcontrol` (effects/presets ride on additive `/api/leds` payload fields,
  no new cap); add ONE cap `openrgb` (install-gated subsystem). New routes
  `POST /api/leds/effect`, `GET/POST /api/openrgb[/set]` — all bearer-gated, effect names a
  frozen set, params reject-don't-sanitise, OpenRGB writes bounded by server-reported counts.
- **BUILT (agent 2.9.84).** Kernel half: `led-fx` render thread + `POST /api/leds/effect` +
  additive `effects`/`active` on GET /api/leds + persistence (`~/.config/couchside/leds.json`,
  restored on login); `RgbLedCard` rewritten with native hue/brightness sliders + effect/speed
  chips + a per-phone preset library (`lib/ledPresets.ts`, seeded incl. Night Rider). OpenRGB
  half: hand-rolled stdlib SDK client (127.0.0.1:6742) + `orgb-fx` per-LED scanner +
  `GET/POST /api/openrgb[/set]` + cap `openrgb` (six sites) + `OpenRgbCard` ("SYSTEM RGB").
  Shared `lib/ledColor.ts` + `components/TrackSlider.tsx`.
- **Verified:** 69/69 test files green incl. new `test_led_effects.py` + `test_openrgb.py`
  (the latter's mock-OpenRGB-server test CAUGHT a real bug — `_update_leds` sent no body).
  Both endpoints exercised vs `--mock` over curl (401/404/400/200 + observe-both). App
  PRESSED in the harness (§6): effect chips, Night Rider preset, sliders, Save; SYSTEM RGB
  scanner moved /api/openrgb active. See BUILD_LOG 2026-08-13.
- **✅ SHIPPED (agent 2.9.86, app 2.9.46, tag v2.9.46, full chain 2026-08-13).** Kernel effect
  engine + persistence + presets (PRs #450/#451/#452 merged). **Addressable strip = the
  marquee, HARDWARE-PROVEN on a real Steam Machine:** 17 `valve-leds` nodes with FIRMWARE
  effects (scanner→patrol night-rider survives app-close/reboot), per-LED **manual** paint +
  pattern presets, agent-driven so the app just controls it. App: one-row flipped strip,
  named/protected presets, gesture-handler sliders (fix nav-swipe collision). Agent signed +
  published (boxes auto-update, folds in the AMD CPU-temp fix #453); iOS 2.9.46/176 in App
  Store review, Android vc94 in Play production. 72/72 tests green.
- **Still open (follow-ups, not blockers):** OpenRGB against a REAL daemon (mock-server proven
  only); non-valve strip flip generalization; box-side preset-library sync.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — the LIGHT card and /api/leds[/set] with the ledcontrol cap are on main (the install-time udev grant / hardware-lit follow-up remains a box-side concern).
>
### Front light-bar / status-LED control (owner ask 2026-08-12)
- **priority:** P2 · **risk:** medium (writes a hardware sysfs path; strictly allowlisted +
  validated) · **affects:** agent + app · **depends_on:** an install-time udev grant (below)
- **BUILT (agent 2.9.81, branch `claude/lightbar-led`).** Console-tab LIGHT card: pick an
  LED's colour (preset swatches) + brightness (Off/25/50/75/100) with a tap. `GET /api/leds`
  enumerates the writable LEDs; `POST /api/leds/set {led,brightness?,color?}` writes. Cap
  `ledcontrol` (six sites, parity green). Mirrors [[the audio switcher]] (`audioswitch`).
- **Allowlist:** the client `led` must be an EXACT member of the live
  `os.listdir(/sys/class/leds)` set AND writable → else 404, **nothing written**. Attribute
  files are fixed literals (`brightness`/`multi_intensity`/`trigger`); trigger is only ever
  `none`; colour is reordered into the device's `multi_index` order + scaled; brightness/colour
  range-checked (reject, don't sanitise); path contained under `/sys`. `notable` name-heuristic
  is presentation-only, NEVER gates authorization. Built from a research pass on the kernel
  multicolor-LED ABI + a 4-lens adversarial review of the diff.
- **Verified:** `tests/test_led_control.py` (refused/traversal/non-writable ids write NOTHING;
  colour reordered to device channel order; trigger only `none`; validation rejects bad
  colour/brightness; mock observable) + protocol parity + CI step. Agent end-to-end vs `--mock`
  over curl (401 no/wrong-token, 404 unknown, 400 colour-on-mono/bad-brightness, colour moves).
  App in the harness: pressed a swatch and a level, box state moved to green @ 50%, ring
  followed the re-read (observe both states, §11).
- **NOT verified / the real gate:** no real LED hardware lit. On a stock box the sysfs files
  are **root-owned**, so `writable:false` → the card **hides** until an **install-time udev
  grant** makes a specific LED writable — that rule is **not written yet**, must be scoped to
  the target LED (don't blanket-open every LED), and proven on the home Legion Go S / an
  AYANEO before this is "done". Also unverified: which node exists per box, write contention
  with Steam/InputPlumber, AYN `led_mode` gotcha, reported-colour accuracy. Classifier tested
  only on SYNTHETIC names (no `/sys/class/leds` fixtures yet).
- **Follow-ups:** the scoped udev rule + hardware pass; real sysfs fixtures for the classifier.
  Editor/presets/effects/OpenRGB now tracked as **LED Studio** above
  (`docs/memory/project_led-studio.md`) — OpenRGB is no longer "deferred".

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — AUDIO OUTPUT card, /api/audio + /api/audio/default and the audioswitch cap are all on main and wired to the Console tab.
>
### Audio output switcher — pick the box's sink from the phone (user ask 2026-08-12)
- **priority:** P2 · **risk:** low · **affects:** agent + app · **depends_on:** none
- **BUILT (agent 2.9.80, branch `claude/audio-output-switcher`).** Console-tab AUDIO OUTPUT
  card: lists the box's audio sinks and one tap sets the default (TV/HDMI ↔ Bluetooth ↔
  analog), moving already-playing streams too.
- **Allowlist:** the client `sink` is looked up in the LIVE set `_pactl_sinks()` reported and
  404s otherwise; only ever reaches subprocess as one argv element of `pactl set-default-sink`.
  Distinct from Couch Mode's audio move — a deliberate user pick, so no guess-to-restore
  (the hazard the `_PRIOR_DEFAULT_SINK` note documents).
- **Cap:** new `audioswitch` (all six sites; parity green). `GET /api/audio`,
  `POST /api/audio/default`. `MOCK_SINKS` + remembered mock default so the switch is
  observable off-box.
- **Verified:** agent proven end-to-end vs `--mock` (GET lists, 401 no-token, POST moves the
  default HDMI→BT, unknown/injection → 404); `tests/test_audio_switch.py` + protocol parity.
  App: typecheck clean, harness tap = the last step before merge.
- **NOT yet:** on-box against real pactl (multi-sink box with HDMI + a BT device); native row
  overflow for long device descriptions (harness can't judge, §6).

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped through Stage 2.5 — detection, OpenPuck flash, and runtime firmware-fetch from the emerytech fork are all on main; only Stage 3 extra tenants remain backlog.
>
### Setup → Utilities menu — extensible one-click hardware/setup helpers (owner ask 2026-08-08)
- **priority:** P2 · **risk:** medium-high (agent runs hardware-touching flashes + signed
  setups; must stay strictly allowlisted) · **affects:** agent + app · **depends_on:** nothing
- **Owner:** an extensible Utilities section that grows with the app. **Launch with two
  tenants: OpenPuck flash + HDMI-CEC.** **Opt-in, off by default.**
- **STAGE 1 DONE (PR #399, agent 2.9.74).** Read-only DETECTION: `GET /api/utilities`
  reports each tenant's live state. New cap `utilities` (six sites); frozen tenant set;
  OpenPuck target = known bootloader label + `INFO_UF2.TXT` marker; degrade-closed. App:
  `UtilitiesSection.tsx` gated on `utilitiesEnabled` pref (default false).
- **STAGE 2 DONE (PR #399, agent 2.9.75).** OpenPuck FLASH: `POST /api/utilities/openpuck/run`
  copies the pinned firmware onto a DFU board (id in the frozen `_UTILITY_RUN_IDS`, target
  from the bootloader-mount match, no-shell copy, ENXIO/EIO = success). CEC turned out NOT to
  be a runtime button — instead: honest detector
  (`enabled` now gated on `os.access` openability, so a permission gap is observable both ways,
  §11) + an install-time udev regroup-to-`input` rule for /dev/cec* (`cec` is NOT in
  `_UTILITY_RUN_IDS`; POST cec/run → 404). App Flash button harness-verified end-to-end.
  **NOT verified on hardware:** a real board in DFU, the udev rule flipping a real
  `needs_enable` box, and a real release publishing the .uf2 (box was off-subnet).
- **STAGE 2.5 DONE (agent 2.9.77).** OpenPuck firmware = RUNTIME FETCH from the EmeryTech
  fork, not a Couchside bundle — a licensing change (Couchside references, never embeds, the
  AGPL-3.0 firmware). The agent downloads the pinned build (`0.9.40`,
  `OpenPuck-0.9.40-standard.uf2`, sha `ee2de6a4…`) from the fork at flash time (cache → fork
  download → install seed, every source re-verified sha256 + UF2 magic + ~370 KB size);
  install.sh seeds the same file straight from the fork (its own sha pin) for offline flashing;
  release-agent.sh no longer republishes the .uf2 (ships only the AGPL notice). Opt-in
  "check for newer": `GET /api/utilities/openpuck/latest` + `POST …/openpuck/run?variant=latest`
  (variant is an allowlisted enum; bogus → 400; NEVER auto-flashes). App: Utilities gains a
  "Check for newer firmware" control + "Flash newest"; new `Setup → Account → Open source
  licenses` screen (`app/app/licenses.tsx`) names OpenPuck AGPL-3.0, credits safijari (modified
  by EmeryTech), links source at the shipped tag (`.../tree/0.9.40` = the §6 offer). NOTICE +
  README updated for the modified fork. **Verified:** agent tests (verify/resolve/pick-asset/
  variant), tsc, harness (check-newer, pinned flash on the wire as `?variant=pinned`, licenses
  screen), and a REAL fork download (376832 B, sha match). **NOT verified on hardware:** a real
  board in DFU flashed via the runtime-fetched firmware.
- **STAGE 3 (later, backlog):** more tenants on the two engines — board flasher (ZMK/QMK/
  WLED/Pico), guided installer (Sunshine/Tailscale/Decky/xone/fwupd/EmuDeck).
- **Allowlist model (non-negotiable):** a client selects WHICH utility runs; never supplies a
  command, firmware URL, or device. Firmware = pinned+sha256-verified; target = matched
  bootloader VID:PID/mount, path-contained, fail-closed.
- **Full spec + tenant detail: `docs/memory/project_utilities-menu.md`** (+ memory
  [[openpuck-utilities-idea]]).

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — element-spotlight tour with the skip-unregistered-anchor rule is on main across all tab screens (roadmap's 'unmerged on feat/launch-confirm' is stale).
>
### Feature tour — element spotlights
- **priority:** P2 · **risk:** low (app-only, additive) · **affects:** app only ·
  **depends_on:** nothing
- **DONE 2026-08-06, unmerged on `feat/launch-confirm`.** The tour spotlights real elements
  (CPU temp, display info, the game grid, the pad mode selector, action groups, the Logs
  segment) instead of only tab-bar icons, scrolling below-the-fold targets into view.
- The load-bearing rule: **a step whose anchor is not registered is SKIPPED.** Screens
  register anchors only for what they rendered, so the tour can no longer explain a control
  the user does not have. This replaced four separate "the tour describes something absent"
  bugs found by driving the app on a phone.
- Also fixed: the Prefs toggle did nothing until a relaunch (tour state was per-hook state,
  now an external store like `lib/prefs.ts`); a step naming a caps-hidden tab wedged the tour
  permanently; the logs step pointed at Console, which has no logs UI.
- **Verified** on the simulator against the real lenovodesktop box, all 13 steps, both the
  spotlight and the skip paths. **NOT verified on Android** — `collapsable={false}` is
  reasoned, not observed.
- **Follow-ups (from the same audit, NOT done):** the launch confirm sheet drops the compat
  rating the tile shows; dead space under a short library grid; Console title clips under the
  sticky header; duplicate EDIT affordances on box rows; the Pad looks live while disconnected
  and lacks the cellular hint Setup has.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped well beyond roadmap's 'Phase 1 uncommitted' — Remote tab, remoteOnlyMode, and Roku + Google TV + LG app-direct drivers are all on main.
>
### Remote-only mode — Couchside as just a TV remote, no box
- **priority:** P2 · **risk:** medium (new app-side transport; shared tab/entitlement
  plumbing) · **affects:** app only · **depends_on:** nothing for Phase 1; Phase 2 depends
  on a self-signed-TLS spike
- **Full spec: `docs/memory/project_remote-only-mode.md`.** Read it first — the transport
  ladder, the phase plan and the verification ledger are all there.
- **Owner ask 2026-08-04:** a mode for people with a smart TV and no gaming computer —
  "a way to toggle remote only mode so its just a tv remote app." This is the AGENTLESS
  half of the 2026-07-17 freemium decision; the FREE half stays deferred and separate.
- **PHASE 1 BUILT 2026-08-04** (uncommitted, `claude/remote-only-smart-tv-ecb9b3`): the
  toggle, an app-side TV store, a direct Roku ECP client, a Remote tab, and the Setup card.
  Harness-verified by PRESSING every control against a stub Roku and reading the wire —
  18 presses, exactly the right ECP keys, both toggle directions, and a public IP refused
  with nothing sent. 13 new tests (mutation-checked), 170/170 suite, tsc clean.
- **The structural finding that shapes everything:** all TV control today is
  agent-mediated and every TV credential lives on the BOX, so a box-less path is net-new
  code, not a re-mount of `SmartTvSetup`.
- **Roku is the only brand app-direct today, and that is a capability statement:** its ECP
  is plain unauthenticated HTTP. LG/Samsung/Google TV/VIDAA need raw TLS with self-signed
  certs, which RN's WebSocket cannot do at all and `react-native-tcp-socket` can only do by
  PINNING a cert it has no way to obtain first. Phase 2 starts with that spike, on the
  owned LG and Samsung sets — no UI work until it resolves.
- **NOT verified:** no real Roku is owned, so no store copy may claim Roku support yet;
  the paywall's expired state, the iOS Local Network prompt and row overflow all need a
  device.
- **SCAN FOR TVS added 2026-08-04 (late)** on `feat/tv-scan-direct`: a /24 HTTP sweep of
  `GET :8060/query/device-info` (the boxDiscovery pattern — iOS blocks UDP, so SSDP/mDNS
  were never options), 48 workers x 900ms, candidates gated by the same KI-033-hardened
  LAN-IP rule as TV hosts (cellular/VPN = no sweep at all). Found TVs stream into the
  Setup card and ADD stores them pre-identified. Unit-tested (candidates both directions,
  identified-only results, abort stops workers); harness-pressed (scanning → honest empty
  state). A real FIND needs Roku hardware.
- **Google TV app-direct: the protocol half is PROVEN (2026-08-05, real hardware).** A JS
  spike against the bedroom Hisense (10.1.1.98) minted a client cert in **pure JS**
  (node-forge, RSA-2048 in 0.2s — the headline blocker, since the agent shells to
  `openssl`), ported the `_atv_*` protobuf codec, PAIRED, **reconnected silently** on the
  persisted cert, and injected keys the owner watched land across three classes: POWER
  toggled the TV, VOLUME_UP took it to 30, and HOME/DOWN/RIGHT/UP moved the on-screen
  selection. So "the app cannot speak this protocol" is now false, and **no part of the
  protocol layer remains unproven**.
- **The remaining blocker is narrower and unchanged in kind: react-native-tcp-socket TLS on
  a device.** Node needed `rejectUnauthorized:false` for the TV's self-signed leaf; that lib
  exposes only `ca` pinning — the TV's cert IS fetchable out-of-band first, so TOFU pinning
  is plausible but UNPROVEN, as are client key/cert options on iOS.
- **Shape for the build when it happens:** the proven codec/crypto goes in
  `lib/tvdirect/androidtv.ts` behind an INJECTED socket interface, so it stays bare-Node
  testable against the real TV and only the RN adapter is device-gated. Adding the native
  dependency touches the shared build pipeline — the "shared-infra blast radius" the
  freemium analysis named as the top risk to the core — so it wants a device to hand.
- **NOT verified even now:** node-forge keygen time on a PHONE (0.2s on this Mac says
  nothing about a mid-range Android); anything LG (webOS is JSON-over-WSS with no client
  cert — easier, same pinning question); and the RN socket itself. Both brands work
  agent-mediated today and the setup card says so.
- **Observation lesson worth keeping:** the first nav test read as a failure and was merely
  unwatched. Key inject is fire-and-forget, so the human IS the instrument — give them a
  countdown lead-in and space the keys, or the run produces no evidence in either direction.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — the fresh-install gaming-vs-remote-only chooser (onboarding.tsx) is on main (roadmap's 'NOT in iOS build 115' is stale).
>
### First-run mode chooser — "gaming box" vs "remote only"
- **priority:** P2 · **risk:** low (app only, one new route + one pref) · **affects:** app ·
  **depends_on:** remote-only mode (this branch)
- **Full spec: `docs/memory/project_first-run-mode-chooser.md`.** Owner ask 2026-08-04: "a
  first time download tutorial that allows the user to select gaming mode or remote only
  mode."
- One full-screen chooser on a truly FRESH install (no boxes, no TVs, pref unset): a gaming
  card into the existing Setup funnel, a smart-TV card that flips `remoteOnlyMode` and lands
  on the TV card, and a "decide later" skip. Upgrading users must never see it — the
  empty-state guards carry that, not the pref alone.
- NOT in iOS build 115 (spec was written while that build compiled).

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Partial — idle-churn fixed and strong mitigations shipped (diagnostics + watchdog recovery + one-tap hardReset), but per code comments the couch-switch root cause (KI-053) is still open and the recovery is symptom treatment.
>
### Trackpad WS liveness on iOS: the couch-switch half (#245)
`priority: P1` · `risk: med (input path)` · `affects: app/lib/gamepad.ts` · `depends_on: —`
- **Idle churn: DONE, shipped** in agent 2.9.53 (box-driven WS PING; the phone's OS
  auto-PONG feeds the idle timer below the frozen JS timer). Live-verified.
- **Couch-switch half: STILL OPEN.** Trackpad dies after a Desktop switch, pill stays
  green, only a force-quit recovers. Ruled OUT by measurement: the compositor
  (libinput enumerates the pad fine) and a stale uinput device (agent 2.9.54
  recreated it — node changed both directions — and the cursor stayed dead).
  A fresh SOCKET fixes it, so it is socket/holder-layer.
- Three hypotheses remain and need different fixes: (a) the recovery condition never
  becomes true, (b) sendRaw is never reached, (c) recovery fires and the rebuilt
  socket is mute too. Evidence leans (c) — the box's mouse event node kept changing
  during an episode, i.e. reconnects were happening while the cursor was dead.
- **Instrumentation shipped** (#260, app 2.9.28): on-Pad diagnostics panel
  (long-press the pill — must NOT be in Setup, since leaving the Pad closes the
  socket) + inputSends / inputDropped / recoveries / opens counters.
- **NEXT:** capture one reading during a real episode; that picks the fix.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — P1–P4b remote desktop (still-frame poller, MJPEG, H.264/WebCodecs tiers, fullscreen + keyboard) and gamescope game-mode nav are all on main; only an app-store EAS build to ship H.264 binaries to users remains a release step.
>
### Remote desktop — fullscreen viewer + on-screen controls + lower latency (owner ask 2026-08-10)
`priority: P2` · `risk: med (phases 1-3) → high (phase 4)` · `affects: agent, app` · `depends_on: #245 learnings`
- **Owner:** "screen viewer, when clicked, opens fullscreen with on-screen pad controls to
  control the desktop like remote desktop / RustDesk; reduce latency so it feels fluid."
- **Current state (mapped 2026-08-10, two agents):**
  - VIEWER = still-frame poller. `GET /api/screen/frame` → ONE downscaled (960px, q80) JPEG per
    HTTP GET, Bearer header, `no-store`. Capture: `gamescopectl screenshot` (~1.4s, 4K PNG) in
    Game Mode / `spectacle` JPEG (~0.7s) on KDE. Server-capped ~2 captures/s (`SCREEN_MIN_INTERVAL_S`
    0.5 + 500ms cache + single-flight). App polls 1000ms (700ms in the existing tap→`<Modal>`
    fullscreen). `components/ScreenPreview.tsx`, `api.ts:screenFrameSource`. On the Console tab.
    `ScreenInfo` has NO width/height. `lib/immersive.ts` fullscreen store exists; no fullscreen route.
  - INPUT = separate `/ws/gamepad` WebSocket (`lib/gamepad.ts`), injected via direct `/dev/uinput`
    evdev writes behind a frozenset allowlist (§3-clean). Mouse is **relative-only** (`{t:'m',dx,dy}`,
    EV_REL); coalesced ~90Hz — input latency is already LOW. `hooks/useTrackpad` + `components/RemoteView`
    already overlay a trackpad + click/scroll/meta/overview/esc over this path.
- **The two asks are different problems.** Controls-in-fullscreen is easy reuse; "fluid" is architectural:
  MEASURED ceiling ~1.2/1.4 fps, and **true VNC/fluid video is off the table on the screenshot pipeline** —
  each frame is a full screenshot+decode. Fluid (15-60fps) needs a whole new capture→encode→transport stack.
- **⚡ BREAKTHROUGH 2026-08-10 — the path is xdg-desktop-portal, NOT raw uinput; P2+P4a UNIFY.** Raw-uinput
  absolute is a PROVEN DEAD END on Wayland (kwin honors the portal, not a virtual EV_ABS device — legacy = no
  motion; modern tablet/touchscreen classify but the cursor never moves). RustDesk shows the approach (AGPL →
  borrow mechanism, never code). **Portal cursor PROVEN pixel-exact** on the KDE box (contamination-free: mouse
  parked, portal warped to two arbitrary targets, menu tracked to each ~8px). **Capture PROVEN** via gstreamer
  `pipewiresrc` on the SAME portal session — ONE consent grants input AND capture ("See what's on the screen" +
  "Control input devices"). So **P2 (absolute input) + P4a (fluid capture) are ONE opt-in portal module.** The
  portal driver needs `gi`/`Gio` (third-party) → lives in a session-scoped helper (user, not root); the agent
  stays pure-stdlib. Consent is per-session on this box's (older) KDE (no persist checkbox); newer KDE persists.
  Full unified spec: **`docs/memory/project_remote-desktop.md`**. gamescope Game Mode is OUT *for the portal path* —
  BUT hardware-probed 2026-08-11 and menu-nav is DOABLE via a DIFFERENT stack (see the game-mode sub-entry below).
- **Phased plan:**
  - **P1 (low, app-only, ship-now): Fullscreen control mode.** Screen frame as a live background +
    a RemoteView-style trackpad + button overlay + `immersive.ts` chrome-hide + landscape. Reuses the
    whole input path — relative-mouse control at ~1.4fps ("confirm-by-frame"): genuinely useful for
    occasional desktop tasks (click, close, type), NOT motion. No agent change.
  - **P2 (med, agent+app): absolute tap-to-click** — add an EV_ABS uinput mouse (+BTN_TOUCH), a
    `{t:'ma',x,y}` protocol frame (additive), width/height on `ScreenInfo`, tap→coordinate mapping,
    frame-age gating. Proven on Plasma; gamescope needs the zoom/crosshair. Makes P1 feel like remote desktop.
  - **P3 (med, agent+app): faster frames** — smaller region/res, and stream frames (MJPEG multipart or
    WS-framed JPEG) instead of one HTTP GET each. Realistic ~5-10fps of small JPEGs. Better, not "fluid."
  - **P4 (HIGH, large — the true "RustDesk" answer): fluid hardware-encoded video, as an OPT-IN MODULE.**
    Owner framing (2026-08-10): make it "an additional option that adds more dependencies to the install
    and more system access to enable the feature." This is the CORRECT shape and it fits the constraints:
    - **Core agent stays pure-stdlib single-file.** No third-party PYTHON import — the module SHELLS OUT to
      system binaries (gstreamer/ffmpeg/pipewire) via the existing argv allowlist, exactly like today's
      gamescopectl/spectacle/ffmpeg capture. The extra DEPS are SYSTEM packages the user opts into, not
      pip/bundled python.
    - **Gated by caps + probe-and-appear.** A new `caps.screenstream` (six edit sites, §4) advertises the
      module; the app shows the fluid viewer ONLY when present, else degrades to the still-frame poller
      (P1-P3). Never a guess.
    - **Opt-in deps + access** (precedent: Decky channel, the privileged helper). A separate install step /
      ujust recipe installs gstreamer+VAAPI+pipewire, grants the PipeWire screencast-portal permission (and
      maybe a unit/helper). "More access" (continuous screen capture, HW encoder) is explicit + documented.
      Distribution like the signed helper/Decky channel, not the base install.sh.
    - **Transport:** avoid full WebRTC (ICE/DTLS/SRTP = needs aiortc = FORBIDDEN). Either H264/VP8-over-WS
      or MJPEG-over-WS on the existing hand-rolled RFC6455 socket; encoder subprocess stdout → framed to the WS.
    - **The one ASYMMETRY to know:** the BOX side is cleanly opt-in, but the APP-side decoder is NOT
      per-box optional — a single app binary ships to everyone. Two tiers:
      - **P4a (recommended first): MJPEG "fast-capture" module** — pipewire continuous grab → small JPEGs
        over WS. Opt-in box deps + screencast access, ~15-25fps, and **NO new app native dep** (JPEG decode
        reuses `<Image>`). Most of the "fluid" win, cleanly optional end-to-end.
      - **P4b (max): H264/VAAPI stream** — true 30-60fps/~50-150ms, but forces `react-native-webrtc` (or a
        native H264 player) into EVERY app build (bloat + iOS build surface) even for non-users.
    - gamescope continuous capture still unproven (gamescopectl is one-shot); may be desktop-session-only.
      New stream endpoint = a new "video of your screen" data flow → security pass (token-authed, LAN-only).
- **STATUS 2026-08-11 (marathon): P4a MJPEG remote-desktop SHIPPED (MERGED #435) + a big polish/keyboard/latency
  pass ON PR #436 (branch `claude/remote-desktop-p4b-h264`, ~26 commits, pushed, NOT merged).** Desktop-mode MJPEG
  control is now GOOD (owner "working great"). Done this pass: persistent per-session encoder (killed the stale/
  black/laggy-reopen bug) + newest-only pump/decode + 20s zombie-socket timeout (latency solved); idle-TTL teardown;
  CONTROL button gated to desktop mode; poller fallback (no infinite "Approve…" spin); precise ring+dot cursor;
  landscape fullscreen "Remote Desktop" surface + double-tap window-drag; a FULL KEYBOARD (portrait iOS system kbd +
  a landscape custom translucent floating QWERTY, both via the uinput `{t:'kt'}/{t:'k'}` path — portal keyboard
  probed + REJECTED as dead on this kwin); install.sh refreshes the opt-in helper on agent update; Console SCREEN
  card moved up + hold-to-edit reorder/hide ([[console-hold-to-edit-cards]]). **Full detail: auto-memory
  [[remote-desktop-and-screen-capture]].** BEFORE MERGE: strip the TEMP `[screenstat]` latency instrumentation.
- **P4b (H.264) = BUILT + DEVICE-VERIFIED via WebCodecs (Stages B/C/D all done, branch `spike/webcodecs-h264`).** The
  react-native-webrtc path was a DEAD END on RN 0.86; the unblock is **H.264 Annex-B over a plain WebSocket → WebCodecs
  `VideoDecoder` → `<canvas>` in react-native-webview** (moonlight-web arch). No SDP/ICE/libnice. **All device-verified
  2026-08-12 on bazzite 10.1.1.60 + the owner's iPhone (iOS 18.7):**
  - **Stage B (box, 6209e5a):** helper `stream_h264` verb + codec-aware persistent encoder (`vah264enc → h264parse
    config-interval=-1 → byte-stream/alignment=au`, raw Annex-B passthrough, MJPEG untouched) + relaxed
    `_h264_available` (VA encoder present; dropped the webrtc-only nice check); agent `/ws/h264` (mirrors `/ws/screen`,
    raw in-order pump); `tests/test_h264_stream.py` (16 checks, CI-wired). Live e2e ~32 fps @ 720p30, AUD·SPS·PPS·IDR.
  - **Stage C (decoder, e17d47a):** `components/H264DecoderView.tsx` — a react-native-webview whose OWN JS opens
    ws://box/ws/h264, segments AUs on the AUD start code, parses the codec from the SPS, feeds `VideoDecoder` (Annex-B,
    no description, optimizeForLatency), paints to a canvas. baseUrl `http://localhost/` = secure context + ws:// with no
    mixed-content block (the KEY). Device: live desktop rendered, secureCtx/hasVideoDecoder true, all 4 profiles, errs=0
    q=0 (decode headroom), first frame 0.9–1.7s.
  - **Stage D (wire, e9b6f3e):** H.264 is tier 1 in `desktop.tsx` (> MJPEG > poller) in BOTH the portrait laptop layout
    and the landscape `DesktopFullscreen`; input overlays unchanged (WebView pointerEvents=none, tap-to-point over the
    canvas). Poller covers the black canvas during spin-up; one-way demote to MJPEG on no-decoder / cfgerror /
    close-before-frame. Agent cap 2 for the rotate remount. Owner verdict: "very smooth", tap + rotate "works great".
  - **Cleanup (4f89a5d, 2747559):** stripped the temp probe/test routes; stripped the dead react-native-webrtc dep
    (~20MB + camera/mic/SYSTEM_ALERT_WINDOW Play perms) + its config plugin + `.npmrc`. Tiers are now H.264 → MJPEG →
    poller. The AGENT keeps `/ws/webrtc` + the helper webrtc verb as the parked ceiling reference.
- **STATUS 2026-08-14 (SHIPPED 2.9.49, agent 2.9.87): Game Mode remote-screen lag FIXED — and fluid-in-Game-Mode
  proven a gamescope PLATFORM LIMIT, not agent-fixable.** The ~10s lag was FALSE-POSITIVE caps: gamescope Game Mode has
  NO portal ScreenCast/RemoteDesktop backend (both interfaces UnknownMethod; Introspect shows only
  Trash/GameMode/NetworkMonitor/…), so /ws/screen + /ws/h264 101-then-close — but the box advertised
  screenstream[_h264]=True, so the app burned an 8s connect timeout on EACH dead tier before the ~1.5s poller. Fix =
  truthful, SESSION-VOLATILE caps: portal helper `verb_status` checks a real backend via a consent-free
  `Properties.Get(version)`; agent gates the caps on it AND recomputes them per `/api/status` (`live_screenstream_caps`,
  5s TTL) like `desktop`, so a Game Mode↔desktop switch tracks with no agent restart. Game Mode now goes straight to the
  poller. **Continuous fluid capture under gamescope is NOT achievable from the agent** — the gamescope pipewire
  Video/Source node is single-shot (RATE=0/suspended at 59fps, one preroll frame per connect). True fluid-in-Game-Mode
  needs a gamescope-level continuous pipewire stream (future / distro-dependent). Detail: [[shipped-2.9.49-full-release]].
  - **REMAINING:** an EAS app-store build (billed cloud; owner's timing) to ship H.264 to users, and merge the spike
    branch. Steam Machine (AMD Navi33) lacks a gst VA encoder → stays MJPEG; H.264 is Intel/AMD-with-VA boxes.
  Detail in [[h264-tier-webcodecs-not-webrtc]] + [[remote-desktop-and-screen-capture]].
- **✅ SHIPPED 2026-08-11 (agent 2.9.79, PR #438) — Game-mode (gamescope) MENU navigation.** DEVICE-VERIFIED on a
  Steam Machine (owner: touch tap-to-point "spot on" = the xdotool click lands where you tap). New §3-clean agent
  verb `{t:'gm'}` drives gamescope's Xwayland via an xdotool argv (`_gamescope_pointer`, mirrors `{t:'ma'}`;
  `tests/test_gamemode_input.py` CI-wired); app un-gates CONTROL in game mode (session-driven, NO cap), Touch default
  + D-pad/Select keyboard fallback; portrait local cursor shipped alongside. VIEW = the existing gamescopectl
  still-frame (already game-mode-capable). TV shows no cursor in game mode = gamescope `--hide-cursor-delay` +
  Big-Picture controller-UI (box-side, NOT an app bug). Original probe notes kept below (§7). APP STORE build still
  deferred (agent verb released; app UI on main, needs an EAS build + the react-native-webrtc strip).
- **📋 (original probe) Game-mode (gamescope) MENU navigation (owner ask 2026-08-11; PROVEN doable, NOT built).** Owner
  narrowed scope to "just menu nav, not control while a game runs." Hardware-probed on lenovodesktop (gamescope
  1.4.10): **VIEW already works** — the agent's existing gamescopectl still-frame reads the real scanout buffer, so
  Big-Picture menus come through non-black (~1.4fps, fine for menus). **INPUT proven** — xdotool on gamescope's
  Xwayland `:0` moved the pointer to exact coords (routes XTEST→gamescope EIS→wlserver); libei socket present. Portal
  is dead in game mode (irrelevant here). The fluid pipewire node (`node.name=gamescope`, ~75fps) is BLACK for
  fullscreen apps (direct-scanout) — needs `--force-composition`; NOT needed for menu nav. **Build (small, ~1–2
  sessions):** un-gate the CONTROL button in game mode (or a game-mode variant); view = existing still-frame; input =
  a new allowlisted agent verb driving xdotool/libei on `:0` OR reuse the uinput gamepad for D-pad+A. **Owner UX pref:
  game mode defaults to TOUCH (tap-to-point), Mouse as a toggle.** Detail in [[remote-desktop-and-screen-capture]].

## 📋 Planned

### Engagement layer — recurring reasons to open Couchside (owner ask 2026-09-28)
- **priority:** P2 · **risk:** low->medium per phase · **affects:** agent + app (+ couchside.tv guides)
  · **depends_on:** the shipped Steam integration. Full spec: `docs/memory/project_engagement-layer.md`
  (phases 0-4 + M). Thesis: aggregate the Steam-adjacent data (price/all-time-low, compat,
  time-to-beat, progress) into per-game *decisions*, and keep Couchside's edge — every pick/deal is a
  one-tap **launch/install on the box**, which pure-companion apps can't do. No cloud/accounts, ever.
- **Phase 0 — ITAD all-time-low (IN PROGRESS, `feat/itad-price-check`).** Opt-in IsThereAnyDeal key
  (mirrors the Steam key: box-side 0600, masked, never logged, guide page + in-app link). Deals +
  Wishlist rows gain an "is this the lowest ever?" badge. Agent fixed-host client
  (api.isthereanydeal.com) lookup/v1 + historylow/v1; new `GET /api/itad/lows?appids=`; global data,
  no per-account cache; degrade-closed. couchside.tv `/itad-setup` guide like `/steam-setup`.
- **Phase 1 — Box-watched wishlist price-drop alerts (owner-picked).** The always-on box polls
  wishlist prices; app shows "N dropped / all-time low" on open + optional **local** notification
  (expo-notifications, NOT cloud push — refused). Turns the no-cloud constraint into a differentiator.
- **Phase 2 — Home-screen widget (owner-picked).** Tonight's pick / best wishlist deal -> daily
  re-engagement. expo-widgets (already transitive).
- **Phase 3 — Discover: in-app Steam store search (owner-picked).** Search the catalog -> per-game
  card -> "Add to wishlist" or "Install on box". Keyless Steam Storefront.
- **Phase 4 — Per-game recommended settings (owner-picked, lowest pri).** Community-sourced Deck
  settings per game; data source TBD (ToS review first).
- **Phase M — couchside.tv marketing (owner ask 2026-09-28).** Showcase the Steam + engagement suite
  on the site: market what's live now, add each feature as it ships, plus the `/itad-setup` guide.
  Repo `~/Developer/ets3d`; gaming-first; never name a competitor on the public site.


### View + share your Steam achievements (user request 2026-09-26)
- **priority:** P2 · **risk:** medium (a NEW parser for a proprietary, undocumented binary
  format that drifts across Steam updates; a NEW client-appid path; the visual share card needs
  net-new native deps) · **affects:** agent (local reads) + app (optional opt-in internet for
  global rarity ONLY) · **depends_on:** nothing hard-blocks local viewing. Full spec:
  `docs/memory/project_steam-achievements.md` (5 phases, Phase 0 = HW spike first).
- **Data is LOCAL — no key, no internet.** Definitions in `appcache/stats/UserGameStatsSchema_<appid>.bin`,
  per-user unlock state in `UserGameStats_<accountid>_<appid>.bin` (`data.AchievementTimes` =
  {index: unix_ts}; present = unlocked+dated, absent = locked; total from the schema → count/%
  offline). Binary KeyValues, the same family the agent already parses in `_appinfo_bvdf`
  (couchsided.py:11256, pure `struct`, no new import). Icons on disk → served over the LAN like cover
  art, never fetched.
- **LAN-only split:** the AGENT does local reads only — a new read-only, token-authed
  `GET /api/steam/achievements?appid=`, additive probe-and-appear fields. §3 gate: the appid is
  LOOKED UP against the on-disk `UserGameStatsSchema_*` set (that set IS the allowlist, like the
  shipped `_installable_appids`), numeric-only, path contained under `appcache/stats`; absent = 404,
  never a pass-through; degrade closed on any parse failure. Global RARITY % is NOT on disk → APP-side,
  opt-in, off by default (compat-lookup infra); the agent never fetches it.
- **Honesty caveats (§11):** PARTIAL CACHE — only LAUNCHED games have these files; owned-but-never-
  launched reads "no data", never "0". FRESHNESS — a client cache, can be stale → "as of last sync".
  Format is proprietary/undocumented → fail closed, fixture-tested on real HW.
- **Share:** TEXT share works TODAY (RN's built-in `Share`, see `CrashLogCard.tsx`) — ship first,
  free. A VISUAL showcase card is net-new (`react-native-view-shot` → PNG + `expo-sharing`/Share url +
  a dev-client rebuild; `app/package.json` has neither today).
- **Dedupe:** net-new — NOT the achievement-EVENTS LED hook punted under **SignalBar-style reactive /
  ambient LED modes** (a real-time trigger with "no clean non-Decky hook"); static VIEWING of earned
  achievements is a different, untried path. Rarity fetch follows the app-side-internet opt-in
  precedent from **Install a game you own but have not downloaded** / **Library triage**.

### Track Steam store sales + alert on a watched game's discount (user request 2026-09-26)
- **priority:** P2 for price VIEWING · P3 for the sale ALERT (best-effort only) · **risk:** medium —
  viewing is low-risk (reuses the shipped keyless `appdetails` infra; the one trap is the 30-day cache
  TTL, right for name/type but WRONG for price); the alert is medium-high (net-new native deps + a
  permission prompt + an unreliable OS-throttled background path) · **affects:** app ONLY — the agent
  gains ZERO outbound path and stays LAN-only · **depends_on:** the app-side keyless
  `store.steampowered.com/api/appdetails` path is already LIVE (`lib/steamStore.ts` +
  `steamStoreParse.ts`, gated on the opt-in `compatLookups` pref). Full spec:
  `docs/memory/project_steam-sales.md` (3 phases).
- **Price VIEWING is nearly free.** `price_overview` (initial / final / discount_percent /
  final_formatted / currency) rides in the SAME `appdetails` payload the app already fetches for
  name/type (`steamStoreParse.ts:41` — "rides in the SAME payload … no extra request"); it is just
  NOT parsed today → a net-new field on `parseAppDetails`. No Web API key. Surface a "-N%" badge +
  price on tiles + `GameSheet` with a buy deep-link (`lib/steamLinks.ts`), reusing the opt-in
  `compatLookups` pref. CAVEATS: SPLIT the cache — the current 30-day TTL (`steamStore.ts`) would
  surface expired sale prices → short-TTL (hours); `price_overview` is region/currency-specific
  (IP-geolocated absent `&cc=`); stay polite against Valve's ~200/5min cap.
- **LAN-only split:** ALL app-side. The AGENT never fetches `store.steampowered.com` (its only
  outbound URLs are agent-chosen, non-client-steered: self-update / Decky store / OpenPuck). It only
  supplies the LOCAL appid lists the app resolves. ZERO agent network path added.
- **The ALERT is the hard part — state it honestly:** Couchside has NO server and NO reliable
  background. `app/package.json` has NEITHER `expo-notifications` NOR any background-fetch/task-manager
  package (only `expo-clipboard`), so even best-effort scheduling is net-new native deps + a permission
  prompt. The wall is in code at `hooks/useDownloadWatch.ts:13-16` and in **Install a game you own but
  have not downloaded**. Most that is possible on SDK 57 / RN 0.86: an OS-THROTTLED, unreliable
  best-effort background wake polls the watch list's prices app-side and fires a LOCAL notification on a
  drop — NEVER a guaranteed server push. Ship the alert as explicitly best-effort, or ship Phases 1–2
  (viewing + an in-app "on sale now" list, the reliable core) and stop.
  - **✅ Phase 1a DONE (app 2.9.70 / agent 2.9.127):** on-open Play-tab `WishlistAlertsBanner` +
    `GET /api/steam/wishlist/alerts` (per-account last-seen baseline, seed-on-first-look). The reliable core.
  - **✅ Phase 1b DONE (branch `feat/wishlist-alert-notifications`, this build):** the explicitly
    best-effort background LOCAL notification. Added `expo-notifications` + `expo-background-task` +
    `expo-task-manager` (SDK-57 pinned); headless `TaskManager` task (`lib/wishlistAlertTask.ts`, defined
    at module scope, imported at the app root) reuses the SAME `decideWishlistNotify` logic as the banner,
    reaches the box over the LAN, fires ONE notification on a drop, then acks (so the banner won't
    double-nag). Opt-in Prefs toggle (OFF by default, asks notification permission). Honest ceiling stated
    in the toggle copy: LAN-only + OS-throttled. Native/web split via `.web` stubs so the harness stays
    clean. Decision logic unit-tested (both states); on-device background firing + tap deep-link are
    inherently un-harnessable (need an EAS build on a real device).
  - **✅ Phase 2 (Android widget) DONE (branch `feat/wishlist-alert-notifications`, this build):** a home-screen
    widget (`react-native-android-widget`, Android-first per owner) showing tonight's pick + best wishlist drop.
    Widget UI in JSX (zero Kotlin); pure `lib/widget/widgetPayload.ts` builder (unit-tested) is the source of truth;
    the Play tab writes the snapshot, the widget shows it (no networking in-widget); tap opens Play. Custom app
    entry (`index.js` / `index.android.js`) registers the headless task handler. iOS widget + the direct-APK
    config-plugin wiring are the remaining follow-ups. On-device render/tap NOT harness-verifiable — needs an
    Android build on a real device (the owner's Razr).
  - **✅ Phase 3 (Discover) DONE (branch `feat/wishlist-alert-notifications`, this build):** in-app Steam store
    search. APP-SIDE + KEYLESS (`lib/steamSearch` → store.steampowered.com storesearch) — leaves the PHONE,
    never the box; gated on the SAME `compatLookups` opt-in as the other store lookups, with plain disclosure
    that search terms go to Steam. Dedicated `/discover` route pushed from a Play-tab entry; tap a result →
    `openInSteamStore`. Parser unit-tested against a VERBATIM captured response. Harness-verified end-to-end
    (gate → enable → debounced search fires the correct URL → clean empty state on the web CORS block); real
    results are device-only (browser CORS; native has none). No agent change, no new dep.
- **Dedupe:** net-new (only grep hit is "wholesale") — NOT the "Notifications" Steam-settings slug in
  **Find the missing Steam settings slugs**, NOT the Fleet-units watchlist. Extends the keyless
  `appdetails` path from **Install a game you own but have not downloaded** and the opt-in fetch pattern
  from **Library triage**. ToS: prefer the vetted keyless `appdetails` over scraping IsThereAnyDeal /
  SteamDB (library-triage Phase 3 was DROPPED for scraping HowLongToBeat).

### Deck overlay — a Decky-free Game-Mode quick panel via gamescope (owner request 2026-09-24)
- **priority:** P2 · **risk:** high until a Phase-0 hardware prototype proves it · **affects:** agent
  (in-session launcher + hotkey listener), install.sh, a new overlay launcher, Utilities/Setup ·
  **depends_on:** Phase-0 validation on a real Deck. Full spec: `docs/memory/project_deck-overlay.md`.
- **STATUS 2026-09-24 (HW-verified on the box):**
  - **Phase 0 DONE — the mechanism below is superseded.** A true compositor overlay is NOT viable on a
    stock box: gamescope has ONE `GAMESCOPE_EXTERNAL_OVERLAY` slot and `mangoapp` holds it permanently.
    The realistic path is a **focus-swap kiosk panel** (the game pauses while it is up), which the Player
    already ships (`steamos-add-to-steam` + `steam://rungameid`). So the panel ≈ "the Player, pointed at
    a new on-box page."
  - **Phase 1a DONE (PR #552):** `GET /panel` serves a self-contained page gated loopback+Host EXACTLY
    like `/pair` (it embeds the bearer token); `POST /api/panel {op:open|close}` launches/closes it in
    Game Mode via the Player's kiosk path (bearer-authed, op-validated, rate-limited).
  - **Phase 1b DONE (PR #552):** the page renders LIVE vitals from `/api/status` (temp, load, memory,
    battery, CPU clock, network, uptime — each field independently optional, degrades to fewer tiles)
    plus a **Quick actions** grid from `/api/actions` (POST by server-provided id, looked up in the
    ACTIONS allowlist; `danger:high` arms a 3s cancellable countdown). **HW-verified on `steam-machine`:**
    launched in Game Mode, rendered fullscreen with live box vitals + all 7 real allowlist actions.
  - **RELEASED in agent 2.9.113 (2026-09-25, PR #553; Decky v0.2.85 bundles it).** Agent side is live;
    the **app button** (Launch → Watch → "Show the Couchside panel on the TV", gated on
    `supportsBoxPanel(settings.version)` ≥ 2.9.113, hidden on Windows/unknown) is built and
    harness-pressed — users see it once the next app build ships.
    The same release fixed **KI-087** on BOTH agents: the shared loopback Host gate prefix-matched
    `"127."`, a DNS-rebinding hole on `/pair`, `/update`, `/panel`; now parsed via `ipaddress`.
  - **Still open:** (1c) hotkey toggle via the non-grabbing evdev reader; a **dedicated panel tile**
    (today it reuses the Player's single kiosk tile/conf — transient clobber, self-heals on next Player
    open — a second Steam-shortcut registration is its own HW-gated task); Decky coexistence (defer when
    Decky is present + healthy).
- **Why:** the durable answer to **KI-004** (Decky breaks on every Steam CEF update because it injects
  into Steam's private frontend) + the Decky store's AI-dev gatekeeping. Give Deck/SteamOS users an
  on-box quick panel that touches NEITHER Decky NOR Steam's frontend — and defer to Decky when it is
  present + healthy (coexistence, exactly like install.sh).
- **Mechanism:** overlay at the COMPOSITOR layer, not the Steam-UI layer. A borderless Xwayland window
  with the `GAMESCOPE_EXTERNAL_OVERLAY` atom, composited by gamescope over Game Mode (no CEF hooks, so
  a Steam update cannot break it). Panel content = the console we ALREADY serve on localhost, shown in
  a kiosk browser (reuse the Player's Chromium-launch infra) → the FULL console, same UI as the phone,
  not a cramped plugin. Toggle = a configurable hotkey via the existing evdev/uinput path, not a Steam
  button. Launched in-session via `systemd-run --user` as an allowlisted subprocess (agent stays
  stdlib/single-file).
- **THE GATE:** it is UNPROVEN that gamescope's external-overlay atom will composite AND grab/release
  input on current SteamOS/Bazzite gamescope. **Phase 0 = prove it on hardware (both shown and hidden
  states observed) BEFORE any feature code.** If input-grab fails, the fallback is a focus-swap panel
  (the game pauses) — still Decky-free, worse UX. Not zero-maintenance either: a gamescope bump could
  break it (far rarer than Steam CEF, not never) — say so to users.
### SignalBar-style reactive / ambient LED modes (owner ask 2026-09-23)
- **priority:** P2 · **risk:** med (new agent-rendered `led-fx` telemetry source; safety-adjacent
  render thread) · **affects:** agent + app · **depends_on:** LED control depth (Completed 2026-09-23)
- **why:** SignalBar's loved feature isn't manual control (we already have more) — it's the bar
  driving ITSELF from live state. Owner picked, in order: **performance + battery meter**, **playtime
  countdown + event flashes**, **artwork ambient**. Every raw signal already exists in the agent:
  vitals cpu/gpu temp+load (`read_cpu_temp_c` ~1345, `_gpu_sensors` ~20533), pad battery
  (`_pad_battery` ~20938), per-game playtime (`_steam_playtime` ~9687), on-disk cover/hero art
  (librarycache ~10001), screen frames. Gap is architecture, not data.
- **shape:** a new backend-agnostic `led-fx` SOURCE that reads live telemetry each tick instead of a
  static colour, running on the box (configured from the phone, runs with the app closed — the whole
  point). Plumb via **additive `/api/leds` payload fields** (probe-and-appear), NOT a new cap
  (recommended; reversible). SignalBar-depth per-mode config is the point: Responsive/Balanced/Smooth
  smoothing, Cool/Mid/Hot threshold colours (45/78 °C defaults), low-batt 5–30 %, timer 5–240 min +
  bar-scale.
- **constraints / honesty:** reactive meters need an ADDRESSABLE strip (valve-leds / OpenRGB); mono
  status LEDs degrade to coarse (battery=colour shift, playtime=breathe→strobe). Multi-distro, NOT
  Deck-only → performance/battery work on any box; artwork/playtime are Steam-gated. Achievement
  events have no clean non-Decky hook → punted; screenshot/notification are tractable.
- **also here — remaining effect-shape knobs:** tail/width for the agent-rendered strip sweeps
  (scanner/comet in `_seq_compute_frame`), same additive-param pipeline as attack/duty. Firmware
  strip effects (breathe/pulse/strobe→`breath`) have no per-frame hook — shape can't apply there.

### Windows uiAccess signed-exe build — drive ADMIN windows without an elevated agent (tester report 2026-09-17)
- **DECISION 2026-09-17 — PARKED (owner call): not worth a recurring code-signing cert for a $4.99
  one-time app.** The `install.ps1 -Elevated` opt-in (SHIPPED, agent 0.4.9-win, free) is the accepted
  answer for driving admin windows; uiAccess stays here only if a signing cert is ever bought for
  another reason (e.g. SmartScreen). The manifest + agent TokenUIAccess detection already exist and are
  inert without a cert — no need to rebuild if revived. Note: signing's OTHER benefit (no SmartScreen
  "unknown publisher" warning) is minor here anyway — the mainstream install is the `irm | iex`
  PowerShell + python path, not a prebuilt exe, so most users never hit an unsigned-exe prompt.
- **priority:** 💡 backlog (was P2) · **risk:** medium (build/install pipeline change; gated on a
  code-signing cert) · **affects:** agent/win build.ps1 + install.ps1 + a signed exe · **depends_on:**
  a code-signing cert (PARKED)
- **Origin:** tester on Windows — "the mouse stops when I alt-tab to another window." ROOT CAUSE =
  Windows **UIPI**: a NON-elevated process cannot SendInput into a higher-integrity foreground window
  (elevated app / game+anticheat / admin terminal / installer). The agent runs non-elevated by design
  (a LAN token must not grant admin). The code already flagged this "unavoidable" limit
  ([agent/win/couchsided-win.py](agent/win/couchsided-win.py), the `_input_reachable` comment).
- **SHIPPED already (agent 0.4.9-win, this session):** (a) the agent reports `input_privilege`
  `{elevated, uiaccess}` on /api/status (additive, degrade-closed) so the app can explain the limit +
  the fix; (b) **`install.ps1 -Elevated`** opt-in runs the at-logon task Highest (admin, no UAC prompt
  for an admin account) → reaches every window, at the cost of a bigger blast radius. That is the
  interim fix. This item is the SECURITY-CORRECT one.
- **The build (uiAccess):** a **signed, secure-located, uiAccess=true exe** gets the UIAccess token
  flag and can inject into elevated windows WITHOUT being admin. Three Windows-enforced requirements,
  all mandatory: (1) Authenticode-signed (OV is enough — EV not required); (2) installed under
  `%ProgramFiles%` (NOT %LOCALAPPDATA%); (3) manifest `level="asInvoker" uiAccess="true"` (already
  written: [agent/win/couchside.manifest](agent/win/couchside.manifest)). uiAccess is **exe-only** — a
  `pythonw couchsided-win.py` install can never have it (the manifest lives on the exe, and python.exe
  is Microsoft's), so the signed exe must become the Windows delivery vehicle for this to apply.
- **Pipeline to implement when a cert lands (~2-3 eng days):** build.ps1 → PyInstaller **--onedir**
  (NOT onefile: the onefile bootloader extracts to %TEMP% and re-launches, breaking the secure-location
  rule + flaky with uiAccess) → `mt.exe -manifest agent/win/couchside.manifest
  -outputresource:couchside-agent.exe;#1` → `signtool sign /fd sha256 /tr <timestamp> /td sha256 /a`
  (guarded on a cert thumbprint/eSigner creds, inert without). install.ps1 → place the signed onedir
  under `%ProgramFiles%\Couchside\` (installer already self-elevates), task runs it non-elevated
  (asInvoker). Agent already detects `TokenUIAccess` (`_process_privilege`) → reports `uiaccess:true`.
  VERIFY on hardware: `input_privilege.uiaccess==true` AND actually inject into an elevated window.
- **LIMIT (set expectations):** even uiAccess cannot drive the **UAC consent dialog** (secure desktop).
- **Cost/timeline:** cert is the long pole — **Azure Trusted Signing ~$120/yr** (cloud, no token,
  ~1wk if ets3d LLC qualifies for its org-history requirement) OR **OV cert + hardware token
  ~$200-400/yr** (~1-2wk incl. token shipping). Since 2023 the key must live on a token/HSM. You want
  code-signing anyway (SmartScreen), so uiAccess is a modest add on top.

### Windows GPU + CPU telemetry via HWiNFO/LHM — unlocks the "AMD Link alternative" positioning (customer report 2026-09-16 + demand audit 2026-09-17)
- **priority:** P2, **raised** — this is the single build that turns a validated, low-competition
  search term ("AMD Link alternative") from an over-claim into a fact on Windows · **risk:** low ·
  **affects:** agent (Windows) + app + site + store copy · **depends_on:** nothing
- **Origin:** a paying Windows customer — *"the temps for my cpu aren't showing"* — on an ASRock
  B760I / i7-14700. The Windows agent has ONE temp source: PowerShell
  `Get-CimInstance -Namespace root/wmi MSAcpi_ThermalZoneTemperature`
  ([agent/win/couchsided-win.py:764](agent/win/couchsided-win.py)). Hardware-measured on the test
  rig (EMERY-PC, same board class): that class returns **"Not supported" even as full admin** —
  most modern desktop boards expose no ACPI thermal zone, so the reading is blank forever (re-probed
  every 10 min, same result). The namespace/Kelvin math are correct — this is NOT a code bug, it is a
  missing-source gap. Linux/Deck read `hwmon` directly and always work; this is the concrete thing
  behind *"windows is a bit worse."*
- **What shipped already (2026-09-16, PR #534 + ets3d):** honesty only — the site now caveats CPU
  temp as board-dependent on Windows (couchside.tv homepage table + features page).
- **The fix (build):** add fallback temp sources, in a fixed order, all stdlib / no third-party
  import, degrade-closed: (a) **LibreHardwareMonitor** WMI namespace `root/LibreHardwareMonitor`
  (Sensor class, SensorType=Temperature) when the user runs LHM; (b) **HWiNFO** shared memory
  (`Global\HWiNFO_SENS_SM2`) or its gadget-registry export when HWiNFO runs with Shared Memory
  Support; (c) **MSI Afterburner** `MAHMSharedMemory`. All require the USER to run that (free,
  common-on-gaming-PCs) software — none is a Couchside dependency; when none is present, stay blank.
  Also: **log the probe miss once** (today it is swallowed silently) and add an **additive**
  status field so the app can say *why* the tile is blank instead of a bare em-dash. Both directions
  + a control per §11. NOTE: HWiNFO/LHM read paths were UNMEASURABLE in the report session (test box
  had no interactive login loaded and none of the tools were running) — measure on a box that runs one.
- **The bigger prize — GPU telemetry (this is why the priority went up).** Verified 2026-09-17 by
  grepping [agent/win/couchsided-win.py](agent/win/couchsided-win.py): the Windows agent's status
  payload is `load, cpu_temp_c, mem, disks, net, battery` and reports **ZERO GPU fields** — no GPU
  temp, power, clock or VRAM (the Linux agent reads all of those per-card from amdgpu sysfs,
  couchsided.py:20433). The **same** HWiNFO/LHM sources this item already taps also expose full **GPU
  temp / power / clock / fan** for any vendor (AMD/NVIDIA/Intel) — so one fallback reader gives the
  Windows agent its FIRST GPU telemetry AND fixes CPU temp in one pass. Add `gpu`/`gpus` to the
  Windows status payload (mirror the Linux shape: name, temp_c, power_w, clock_mhz, vram_used/total,
  busy_pct) so the app's existing GPU dashboard just lights up on Windows.
- **Why it matters (demand audit 2026-09-17, [[couchside-seo-marketing]] / the audit memo).** AMD
  discontinued **AMD Link** in Q1 2024 and pointed users only to Steam Link/Moonlight — which STREAM
  but do NOT monitor temps, so "monitor my gaming box from my phone" is a vacated, uncontested job and
  "**AMD Link alternative**" is keyword gold. BUT the term's audience is overwhelmingly **Windows**,
  and today Couchside is a true AMD-Link replacement ONLY on Linux/amdgpu (Steam Deck, Bazzite): it
  has the full GPU HUD there, none on Windows. **Do NOT put "AMD Link alternative" in Windows-facing
  store copy until this ships** — claiming a GPU monitor that shows nothing is the category's #1
  one-star complaint. Until then, scope the claim to Linux/Deck. This build is the unlock.
- **Explicitly OUT of scope for this item (separate backlog note):** **FPS / frametime.** AMD Link
  showed per-game FPS; Couchside reads system sensors, not the frame pipeline. Real per-game FPS on
  Windows means a PresentMon-class hook (or reading an overlay's shared memory) — a much bigger,
  separate feature. The HWiNFO/LHM path gives temps/power/clocks/fans, NOT FPS. Set expectations: the
  AMD-Link-alternative claim rests on the telemetry HUD, not on FPS. Also note the cadence gap — the
  app polls status every 2–5 s (a dashboard), not a sub-second live overlay; fine for "is it hot?",
  not a live frametime graph. If a live HUD is ever wanted, that is its own item (a faster sensor-only
  websocket stream), not this one.

### Windows "let the phone add apps" — a tray toggle for the launcher-create gate (customer report 2026-09-16)
- **priority:** P2 · **risk:** low · **affects:** agent/win tray (`couchside-tray.pyw`) + app · **depends_on:** nothing
- **Origin:** same customer report. PR #534 fixed the two dead ends (the 403 no longer cites a
  Linux-only CLI; the app reads `create_enabled` and stops offering a blind Add; the spaced-path
  split is fixed). What is STILL missing on Windows is a one-tap way to FLIP the gate: Linux has
  `couchside allow-launchers on`, Windows has only a config.json hand-edit. Add a **tray checkbox**
  ("Let the phone add apps") in `couchside-tray.pyw` that writes `allow_app_launchers` into
  `%ProgramData%\Couchside\config.json` and restarts the agent task — the same shape as the existing
  start-at-logon toggle. Parity item; small.
- **Backlog behind it (from the report triage, lower value):** curated Windows media catalog by .exe
  (Kodi/Plex parity with Linux `_MEDIA_CATALOG`); `shortcuts.vdf` non-Steam scan; Start-Menu `.lnk`
  discovery. Each must keep client ids as lookups into an agent-owned table + argv-list launch.

### Android R8 obfuscation below Play's threshold — "fix by Feb 2027" (Play Console warning, seen 2026-09-16)
- **priority:** P3 (deadline is ~16 months out) · **risk:** medium (obfuscation can break RN /
  native-module reflection — needs a real-device smoke after) · **affects:** app Android build only
- **Origin:** Play Console "Take action → DEX code optimization is below our threshold — Obfuscation
  (1%)" on Android bundle 2.9.58, *"fix by Feb 2027."* Confirmed cause: `app/app.json`
  expo-build-properties `android` block sets only `usesCleartextTraffic: true` — **no**
  `enableProguardInReleaseBuilds`, so release AABs ship essentially un-obfuscated (R8 minify at
  Expo's default).
- **Fix:** add `enableProguardInReleaseBuilds: true` (and consider
  `enableShrinkResourcesInReleaseBuilds: true`) to that android block, then a **CLOUD** Android
  build (local Android is broken on Darwin 27 — [[MEMORY]] local-android-build-broken-darwin27) and
  submit. **Verify BOTH ways per §11:** the app still launches + pairs + drives the gamepad on a real
  device (obfuscation famously breaks anything reflection/`keep`-sensitive — add ProGuard `-keep`
  rules if a native module misbehaves), AND the next Play bundle clears the DEX-optimization warning.
  Not urgent; do it on the next Android release cycle, well before Feb 2027.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> SHIPPED end-to-end (P1-P5 + stream ticket): agent TLS default-on, app pins via boxTls.ts — move to Completed.
>
### TLS / on-wire encryption — stop the LAN sniffing the token (public critique 2026-08-13)
- **priority:** P2 · **risk:** medium-high (the RN self-signed-trust wall is real; box side
  is low-risk, app side needs a hand-rolled HTTP/1.1 + RFC6455 client over a raw TLS socket) ·
  **affects:** agent + app + couchside.tv QR producer · **depends_on:** nothing built; box
  side (P1–P4) ships without the app; app flip (P5) is gated on the trust app-track.
- **Origin:** a public critic — *"everything unencrypted, anyone on your home network can
  hijack it"* — a fair hit. Today the bearer token rides cleartext HTTP headers and
  `ws://…?token=` query strings on the LAN. **Full spec: `docs/memory/project_tls-encryption.md`.**
- **Two settled decisions:** (A) TLS is a **transport concern, NOT a capability** — caps are
  read over the transport (auth-gated `/api/status`), so a cap can't select the *first*
  scheme; advertise on the pre-auth surface (`/api/ping` + UDP + pair link). No `protocol.json`
  cap, no six-edit-site drift. (B) **Dual-listen, never flip** — keep 8787 plaintext forever
  (every shipped app hardcodes `http://`/`ws://`); add HTTPS on a 2nd port as a daemon thread
  sharing the same `Handler`/token/CAPS. Wrapping the listener socket gives HTTP + the
  hand-rolled WS upgrade + frame loop WSS for free (all ride `self.connection`).
- **The wall (why non-trivial):** RN `fetch`/`WebSocket`/`<Image>`/`WebView` expose **no**
  trust override — self-signed on a LAN IP fails platform trust with no seam.
  `NSAllowsArbitraryLoads` does NOT trust bad certs; Android needs a build-time trust anchor
  but the cert is per-box. The one self-signed-capable transport already in the app is
  `react-native-tcp-socket` (`^6.4.2`, proven on the TV path, [[rn-tcp-socket-tls-truth]]).
- **Trust model:** route box traffic through rn-tcp-socket TLS, **pin `{ca: box PEM }`**
  anchored to a SHA-256 fingerprint delivered in the pairing **QR/PIN read off the box's own
  screen** (physical-access TOFU, SSH host-key model — resists active MITM, not just passive
  sniffing). Pin on **SPKI** so a subnet-move re-sign (key reused) never breaks the pin.
- **Cert:** mint via the existing `openssl req -x509` precedent (`_atv_generate_cert`, SERVER
  variant: SAN=IP+.local, `serverAuth`), store PEM in `/var/lib/couchside/config.json` (agent
  runs as user, can't write `/etc`) — same cert-in-config pattern the ATV block already uses.
- **The sharp exception:** the H.264 marquee WebView has **no cert-override hook** for its
  in-page `wss://`. P1 = swap the token for a single-use **stream ticket** over the pinned
  control channel (token off the wire; pixels stay cleartext = disclosed residual); P2 =
  optional frame-bridge via `postMessage` (needs a throughput spike to keep "verified smooth").
- **Phases:** P1 agent cert+dual-listen (dark) · P2 additive `/api/ping`+UDP+QR advertisement
  (dark) · P3 app reads/persists pin fields (dark, still http) · P4 installer opt-in enable ·
  **P5 (gated)** app flips to `https`/`wss` + validates the pin, http fallback never removed.
  P1–P4 are backward-compat and shippable today; P5 waits on the app trust-track.
- **✅ P1 BUILT + DARK (2026-08-13, this branch) — agent side, backward-compat, tested.**
  `agent/couchsided.py` now serves an optional self-signed HTTPS/WSS listener beside plaintext
  8787 (`tls.enabled` config, or `--tls` for CI). Cert mint (SERVER variant of `_atv_generate_cert`,
  real SANs), SPKI-stable IP-drift re-sign, persisted to config, pre-auth `GET /api/tls/cert`.
  Tests: `tests/test_tls_cert.py` + `tests/test_tls_smoke.py` (2 CI steps). Locally smoke-verified
  on macOS: HTTPS ping/401/authed triad, `/api/tls/cert`, **advertised fp == live-handshake fp**,
  plaintext still 200, persistence. See BUILD_LOG 2026-08-13.
- **✅ README port-forward warning SHIPPED** (`agent/README.md` security section — threat rationale,
  boxed ⚠ warning, VPN/Tailscale guidance).
- **✅ P2 BUILT + DARK (2026-08-13, `feat/agent-tls-p2`) — additive advertisement, agent side.**
  `/api/ping` + the UDP discovery reply + `build_pair_url` gain `tls_port`/`tls_fp`/`tls_spki`
  (QR carries `tlsport`+`fp`) **only when TLS is enabled**; dark payloads stay byte-identical.
  `TLS_ADVERT` global + `_discovery_reply()` helper. Test `tests/test_tls_advertise.py` (3rd CI
  step): additive-shape control on all 3 surfaces + degrade-closed, proven in-process AND live
  (`--tls` vs not, ping + UDP round-trip both states). No cap → parity unchanged.
- **Next step:** the **device spike** (spike #1) — does `react-native-tcp-socket {ca}` validate
  this self-signed leaf on iOS + Android RN 0.86, and CA:FALSE vs CA:TRUE? Needs hardware; gates
  the whole app track (P3/P5). Box-side P1+P2 now complete — the app track is the only remaining
  box-independent-blocked work.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not built — no native WidgetKit/watchOS surface, App Group plumbing, or even the required spec doc exists.
>
### Apple Watch + desktop widgets — quick actions (owner ask 2026-08-10)
- **priority:** P2 · **risk:** medium-high (NEW native surfaces: WidgetKit + watchOS;
  App Intents; runs OUTSIDE the RN runtime) · **affects:** app + a native config plugin ·
  **depends_on:** nothing new server-side — Restart Session (`/api/actions/restart-session`,
  bearer) and Wake-on-LAN (`app/lib/wol.ts` + `/api/wake`, magic packet) already exist.
- **Owner:** "an Apple Watch and desktop widget with quick actions for restarting a session
  and turning the box on/off via Wake-on-LAN if enabled."
- **What:** home-screen / Watch complications + macOS desktop widget offering 2–3 one-taps:
  **Wake box** (WoL magic packet, LAN — works while the box is OFF, the whole point), **Restart
  Session**, and possibly **Power off** (a session-ending action → MUST reuse the cancellable
  countdown safeguard, [[shipped-2.9.43-testflight]] #429, not a bare one-tap).
- **Hard feasibility notes (before any code):**
  - Expo/RN has no widget/Watch runtime. Needs **WidgetKit (SwiftUI)** + a **watchOS target**
    + **App Intents** for the tappable actions, wired via a **config plugin / native module**
    (or a bare workflow). This is real Swift, outside the JS app — a first for this repo.
  - Widgets/Watch run in their **own process** with no access to the RN app's state. They must
    read box host/port/token + WoL MAC from a **shared App Group container**, and the app must
    WRITE those there. Token in an App Group = a new place a bearer token lives — security review
    required (LAN-only model, but still).
  - Actions fire raw HTTP from the extension (bearer for `/api/actions/*`; WoL is a UDP magic
    packet, no auth). LAN-only: the widget does nothing useful off the home network — copy must
    be honest about that.
  - `restart-session`/`poweroff` are `danger:'high'`; a widget one-tap has no room for the 5s
    countdown — gate destructive ones behind the App Intent's confirmation, or scope v1 to
    **Wake only** (safe, additive, off-box) and add restart/poweroff behind confirmation later.
  - Android parity is a separate lift (Glance/App Widgets, no Watch equivalent) — scope iOS
    first, note the gap.
- **Next step:** 3+ phases → write `docs/memory/project_watch-desktop-widgets.md` before code
  (§10). Likely phase 1 = App Group plumbing + **Wake-only** widget (lowest risk, highest
  "box is off" value); phase 2 = Restart Session behind confirmation; phase 3 = Watch + macOS.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> SHIPPED as the Playlog page (P1-P3) with reorder + Now Playing — move to Completed.
>
### Game backlog — "Now playing" + "Up next" queue (owner ask 2026-08-09)
- **priority:** P2 · **risk:** low (app-only, additive; no agent change to start) ·
  **affects:** app only · **depends_on:** nothing (extends the existing Bookmark store)
- **Owner:** "sort games you are currently playing and add games you want to play next, to
  organize what you play next." Two lists: **Now playing** (what you're actively in) and
  **Up next** (an ordered queue of what to play).
- **Build on what exists, don't reinvent:** `components/GameSheet.tsx` already has a
  **Bookmark** ("note-to-self about a game"); "Up next" is a curated, *ordered* view over
  bookmarks. "Now playing" sorts the library by `last_played` / `playtime_min` the sheet
  already shows. Launch is unchanged (`steam://rungameid` already works).
- **Shape (owner-decided 2026-08-09):** a **dedicated "Playlog" page** (`app/app/playlog.tsx`,
  own route like theme-picker/licenses), NOT a Launch-tab section — "a separate page you can
  open to manage backlogs and order games from your library you want to play."
- **Phased (full spec: `docs/memory/project_game-backlog.md`):** P1 the Playlog page + ordered
  queue; P2 add-from-library + reorder; P3 "Now playing" section by recency; P4 (maybe) per-game
  status. App-side state only, like `lib/prefs.ts` / `hooks/useLibraryMarks`.
- **Still open before P1:** is the queue the SAME set as bookmarks (bookmark = backlog) or a
  SEPARATE store? Decides extend-bookmarks vs new store. Spec assumes bookmark==queue pending
  confirm. (UI shape is now settled = the dedicated page.)

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> SHIPPED (agent 2.9.73+): /api/steam/installable + gated install:<appid> + cap steaminstall + installable.tsx — entry already self-annotated BUILT, confirmed in code; move to Completed.
>
### Install a game you own but have not downloaded (owner ask 2026-08-07)
- **priority:** P2 · **risk:** medium-high (needs a NEW client-supplied-appid path that
  the existing installed-game validator cannot gate) · **affects:** agent + app ·
  **depends_on:** nothing built, but see the two problems below
- **Owner:** "list Steam games from my library that aren't downloaded and install them on
  the box from my phone." Natural next step after per-game install size (2.9.72) — the
  disk view answers "what do I delete", this answers "what do I fetch".

**PROBLEM 1 — the agent cannot currently SEE an uninstalled game. SPIKE DONE 2026-08-08 →
ANSWER: doable WITHOUT a Steam API key.** `discover_steam_games()` globs `appmanifest_*.acf`
and Steam only writes a manifest for installed/installing apps, so the owned-but-absent
library is invisible from disk *that way*. But the spike (on bazzite 10.1.1.60, account
92324858, 12 installed) found a keyless on-disk enumeration:
  - **Enumeration = `~/.steam/steam/appcache/librarycache/<appid>/`.** Steam caches library
    art per app in the client's library view — **1117 appids** on the test box vs 12
    installed. **Control held:** all 12 installed appids are present in the cache (installed
    ⊆ cache), so it is a genuine superset → ~1105 owned-but-uninstalled candidates, offline,
    no key, no account.
  - **Art is already on disk** (`<appid>/header.jpg`, library art) → serve over the LAN
    exactly like the existing installed-game cover art. No fetch to show the grid.
  - **It OVERCOUNTS.** librarycache is "client-rendered library art," a good OWNED proxy but
    NOT a cryptographic owned list — it includes tools/DLC/low appids (e.g. `1007`, a Steam
    tool). Filter to `type=game`.
  - **Names/type are NOT fully offline.** `appinfo.vdf` is a PARTIAL cache (only ~44 apps
    carried full `type` detail on the box) — do not rely on it for the whole library. Names
    + type come **app-side from the KEYLESS public store endpoint**
    (`store.steampowered.com/api/appdetails?appids=`), the same "the app fetches metadata,
    never the box, no key" pattern `lib/compat.ts` + library-triage already use.
  - **Ownership authority final gate = `steam://install/<appid>` itself** — Steam refuses to
    install an unowned app, so a slight overcount degrades to a no-op, never a wrong install.
  - NOT needed: Steam Web API key, public profile, account linking. The box only reads its
    own disk (LAN-only posture intact); the single internet touch is the app-side keyless
    metadata fetch that library-triage already established as opt-in.
  - Rejected alternatives confirmed: the Web API needs a key+public profile; `packageinfo.vdf`
    (package→appid) exists but the account's authoritative license list is not a clean disk
    file and is not needed given librarycache + the install gate.

**PROBLEM 2 — the install trigger needs a gate that does not exist yet.**
Installing is mechanically easy (`steam://install/<appid>`, same family as the
`steam://rungameid` path already used). The hard part is the allowlist rule: launching
validates a client-supplied appid with `_steam_game_installed()` (agent/couchsided.py:6205)
— it stats that exact appmanifest and refuses anything absent. An INSTALL by definition
has no manifest, so that validator cannot be reused, and without a replacement the endpoint
would accept any numeric appid from the LAN. The gate has to be "this appid is in the
owned list we just enumerated", which means Problem 1 must be solved FIRST and its output
becomes the allowlist.

- **Also unresolved:** an install is a long, failable, bandwidth-heavy operation started
  from a device that will not be watching. The download watcher (hooks/useDownloadWatch.ts)
  already reports progress and completion, so the payoff is real — but "started an install
  and left" is exactly the case where the app cannot notify (no server, no background).
- **STATUS 2026-08-08: unblocked — Problem 1 answered, Problem 2 now buildable.** The
  allowlist Problem 2 needs = the librarycache-enumerated appid set (type-filtered). Shape:
  a NEW read-only agent endpoint (extend `/api/gaming` or add `/api/steam/library`) lists
  `{appid, hasArt}` for owned-but-uninstalled apps by reading `appcache/librarycache/`; the
  install endpoint validates a client-supplied appid against **that enumerated set** — present
  → `steam://install/<appid>`, absent → 404 (lookup-not-interpolate, same pattern as the
  installed-game launch validator). No client string ever becomes a command.
- **Remaining real risks (NOT blockers):** (a) overcount cleanliness — the `type=game` filter
  quality, since `appinfo.vdf` is a partial offline cache and the clean signal is the app-side
  keyless store lookup; (b) the unchanged "started an install and left" notify gap — an
  install is long/failable/bandwidth-heavy from a device that will not be watching
  (`useDownloadWatch.ts` covers progress only while foregrounded).
- **✅ BUILT & VERIFIED 2026-08-08 (agent 2.9.73 + app) — see the Completed entry below.**
  The design record above is kept for history; the shipped shape matches it (a read-only
  `/api/steam/installable` enumerating `appcache/librarycache/` minus installed minus tools,
  gated `install:<appid>` in `_launcher_argv`, keyless app-side names, cap `steaminstall`).

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> SHIPPED: Apps grid on Remote tab (Roku full + webOS, Google TV hidden) — LG device-verification is a QA caveat, not a code gap. Move to Completed.
>
### Remote-only mode: an "Apps" launcher grid (the TV's installed apps)
- **priority:** P2 · **risk:** low · **affects:** app only (lib/tvdirect + the Remote tab) ·
  **depends_on:** Roku direct (shipped); LG direct (device-verify first)
- **Requested by owner 2026-08-05**, inspired by "Remo — Smart TV Remote"
  (apps.apple.com/us/app/remo-smart-tv-remote/id6775416470): a grid of the TV's own
  installed apps (Netflix/YouTube/…) launched in one tap, like the box's Watch tab but
  app-direct.
- **Feasibility splits HARD by brand — and it splits against exactly the brand we're
  device-testing:**
  - **Roku ✅ full.** ECP `GET /query/apps` (installed channels), `POST /launch/<id>`,
    `GET /query/icon/<id>` (icon PNG). Plain HTTP, no auth; we already speak ECP. The easy,
    fully app-direct win — a real "your TV's apps" grid with art.
  - **LG webOS ✅ full.** SSAP `ssap://com.webos.applicationManager/listLaunchPoints`
    (installed apps WITH icon URLs) + `ssap://system.launcher/launch` {id}. Small addition
    on the SSAP session just built; the webOS spike already enumerated 126 apps. Gate: LG
    app-direct itself is device-unverified.
  - **Google TV ❌ NO real list.** The Remote v2 protocol has no app-enumeration message —
    you cannot list a Google TV's installed apps over it. Best is a CURATED deep-link
    catalog (the box Player's approach), which is NOT "the TV's downloaded apps". Be honest
    in the UI: Roku/LG show the real grid; Google TV shows a fixed catalog or nothing.
  - **Samsung/Hisense** — box-only until they go app-direct.
- **CORRECTION banked:** the shipped AGENT does not do TV app-launching either (keys/power/
  volume only). The "126 apps" was a webOS dev spike, never shipped — so this is net-new for
  both box and app, not a port of shipped code.
- **Shape:** an `Apps` segment on the Remote tab (remote-only), per-brand: Roku/LG fetch the
  live list + icons; Google TV either hidden or a small curated catalog. Icons inlined as
  data URIs (same LAN-only, no-CDN rule as the box cover art). Launch ids come from the TV's
  own list — no client-supplied launch string (the allowlist rule, app-side).
- **Verify:** Roku slice is unit-testable against a stub ECP `/query/apps`; the real grid
  needs Roku/LG hardware. No store copy claims it until a real TV lists apps on a device.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> SHIPPED beyond phase 1: filter + live count + ProtonDB/Deck compat, wired into launch tab — move to Completed.
>
### Library triage — filter your games by what runs here and how long it takes

**priority:** medium
**risk:** medium (one phase depends on a third-party ToS review)
**affects:** app/(tabs)/launch.tsx, a new app-side metadata cache
**depends_on:** nothing — phase 1 needs no network at all
**spec:** docs/memory/project_library-triage.md

Inspired by DeckFilter (deckfilter.app), driven on hardware 2026-08-06. It is a
Steam Deck triage tool: filter a library you already own by Deck Verified
status, ProtonDB tier, HowLongToBeat hours, unplayed/unfinished — with a live
count on the confirm button ("SHOW 272 GAMES") that makes narrowing the
interaction itself.

**Why it fits here:** Couchside already targets SteamOS/Bazzite/Steam Deck, and
can do the thing DeckFilter structurally cannot — LAUNCH the result. Filter to
"runs great here, under 20 hours, never played", then tap and it starts on the
TV.

**Constraint that shapes it:** the APP fetches metadata, never the box. The agent
gains no outbound network path and stays LAN-only. Opt-in, cached hard,
revocable. A box owner's library comes from their own machine, so the core case
needs no Steam API key at all — which is what makes this viable where a generic
"sync your Steam account" dashboard would not be.

Phase 1 (filter what the box already knows, live count, saved presets) needs no
network and is useful alone.

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Core hole closed (launchers now in windowsOnlyCapabilities, gated both ways); still missing macOnlyCapabilities group, macOS agent in parity AGENTS map, and the exactly-one-group guard the entry prescribes.
>
### protocol.json has no home for a platform-only capability (KI-055)
- **priority:** P2 · **risk:** low · **affects:** `protocol/protocol.json` +
  `tests/test_protocol_parity.py` · **depends_on:** none
- `protocol.json` models exactly two groups: `capabilities.keys` (every agent must declare)
  and `linuxOnlyCapabilities.keys`. There is **no group for a Windows-only or macOS-only
  cap**, so `launchers` (Windows, agent 0.4.1-win) is absent from the canonical list
  entirely and `test_protocol_parity.py` gates it in **neither direction** — not required
  of the other agents, not recorded as deliberately Windows-only either. Until 2026-08-01
  `test_win_launchers.py` claimed the cap was "wired at all five edit sites", which read as
  complete.
- The same hole opens for macOS the moment that agent grows a mac-only capability. The
  macOS agent is also still absent from the parity test's `AGENTS` map.
- **Do:** add `windowsOnlyCapabilities` (and `macOnlyCapabilities`), put `launchers` in it,
  and teach the parity test to assert every declared cap appears in **exactly one** group —
  that last part is what makes it a guard rather than a list, because it catches the next
  cap that belongs nowhere.
- **Do NOT** solve it by moving `launchers` into `capabilities.keys`: that would demand the
  Linux and macOS agents declare a cap they have no implementation for, which is the
  "omitted reads as unknown" trap inverted.
- Found by the 2026-08-01 polish sweep while correcting the five-vs-six edit-site count.

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Helper mechanism built, wired, tested and preferred-when-present; sudoers grants still installed by install.sh (kept for a release cycle per spec) so the surface is not yet retired — PARTIAL/in-progress, not Complete.
>
### The privileged helper — retire the sudoers surface
- **priority:** P1 · **risk:** high (new root-side code) · **affects:** agent + install.sh +
  new helper binary · **depends_on:** none
- **Full spec: `docs/memory/project_privileged-helper.md`.** Read it first.
- Eight verbs over a root-owned unix socket (`SO_PEERCRED` uid check, frozen verb table) replace
  all eleven NOPASSWD rules. The agent stays `User=__USER__` — uinput, Wayland capture, PipeWire,
  KWin DBus and launching Steam all need the user session bus, so running it as root is rejected
  outright and the spec records why.
- **Closes KI-049** (the greetd grants are never written by install.sh, so that path has never
  worked on any box) and **KI-050**. Also ends the DM-name-in-the-grant problem: a box whose
  display manager changes repairs itself instead of needing install.sh re-run.
- **Two traps the spec calls out:** the `ExecStop=--arm-boot-session` hook will need the helper
  at shutdown, so unit ordering must be explicit or KI-051 silently regresses; and because quick
  updates ship the agent binary WITHOUT the installer, the helper must be detected and optional
  with the sudo path kept for a full release cycle.

> ✅ **RELEASED + HARDWARE-VERIFIED (agent 2.9.110 desktop-gate #529, agent 2.9.112 Game-Mode relay #532).** GET/POST
> /api/player/media + cap `medialaunch` (six sites) + a curated `.desktop` scanner
> (kodi/plex/jellyfin/moonlight/vlc/spotify) reading SYSTEM dirs only (~/.local excluded);
> section-aware parse, token-level field-code strip + `%%` unescape + shlex quoting, argv-list
> launch via real_launch; Kodi's Fullscreen action exposed. App: WatchPanel "APPS ON THE BOX"
> grid, Watch shows on player OR medialaunch. Security is fully unit-tested (allowlist refusal on
> a spy, planted-user-dir exclusion, verbatim fixtures) + harness-pressed (correct argv POSTed).
> **HARDWARE FINDING (2026-09-15, Steam Machine, #529):** a direct .desktop launch SPAWNS the app
> (kate ran) but does NOT surface on the TV in Game Mode — gamescope shows only what Steam focuses
> (§2). So `medialaunch` now GATES on a desktop session (`desktop_available()`), verified False in
> Game Mode even with an app present. Desktop-session boxes (Nobara HTPC etc.) get working tiles;
> Deck/Steam Machine in Game Mode hide them (no dead control). **Agent 2.9.110 ready to release**
> once #529 merges (media desktop-gated + Steam slugs). **Phase 7b BUILT + HELD (#532, agent
> 2.9.112):** Game-Mode support via the player-tile RELAY — media_launch writes `mediaapp=<id>`
> into the player conf + reuses _pl_relaunch (stop→register→rungameid); the tile has a frozen
> flatpak media catalog (allowlist in the tile) and an additive branch before the browser path.
> medialaunch now = has-app AND (desktop OR _media_relay_ok). Unit-tested (path-by-session; tile
> --media-cmd catalog). **RELEASED + HARDWARE-VERIFIED (2026-09-15, Steam Machine, agent 2.9.112 +
> Decky v0.2.84):** installed Kodi (flatpak --user), swapped in the 2.9.112 tile, POST
> /api/player/media {kodi} → relay {"ok":true,"relay":"steam"} → tile fired the registered player
> shortcut's rungameid → **Kodi SURFACED on the TV in Game Mode** (screen-captured). The box already
> had the player tile registered, so the relay reused ONE shortcut — no new library entry, the whole
> point of the design. Tile catalog is flatpak-only (native-package installs fall closed in Game
> Mode). **REAL PRODUCT GAP found:** a --user flatpak (Deck Discover installs) exports to
> ~/.local/share/flatpak/exports/share/applications, which the SYSTEM-dirs-only scan does NOT cover —
> the test agent needed that dir added to find Kodi. Follow-up KI: add the user flatpak exports dir to
> _MEDIA_APP_DIRS (flatpak-managed, less plantable than ~/.local/share/applications). STILL OPEN: the
> desktop-session direct-launch surface (never eyeballed) and the screensaver-inhibit-while-playing
> measurement (§Phase 7).
>
### Couchside Player Phase 7 — native media apps via `.desktop` + Actions
- **priority:** P2 · **risk:** medium · **affects:** tile + agent + app · **depends_on:**
  Player Phases 0–6 (shipped)
- **Full spec: `docs/memory/project_media-player.md` §1c, §5b, Phase 7.** Read those first.
- Every service the Player reaches today is a web URL. Kodi, Plex HTPC, Jellyfin, Moonlight, VLC
  and Spotify are installed natively on plenty of boxes and cannot be launched at all. XDG
  Desktop **Actions** are the mechanism — and the thing that opens a native app in TV mode
  rather than a desktop window.
- Design taken from flex-launcher's entry syntax; its launch path (`sh -c` for every entry,
  `.desktop` files included) is explicitly rejected. Curated ids, argv-split `Exec`, no globs.
- Two cheap unknowns to measure first: whether Chrome already inhibits the box's idle timer
  under gamescope (a TV that blanks mid-movie is a bug we have never tested for), and which of
  those apps ship usable Actions.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped (agent 2.9.70) — bigpicture cap + open/close on /api/couchmode, app RemotePowerBar renders the Big Picture backend, all six edit sites wired. Move to Completed.
>
### Couch Mode fallback: Big Picture on gamescope-less boxes
- **priority:** P2 · **risk:** medium · **affects:** agent + app · **depends_on:** nothing
  (measured feasible 2026-08-01)
- **Owner ask:** "if gamescope isn't installed could the couchmode button just launch
  Steam Big Picture mode?" On a desktop-only box (Nobara, generic distros) Big Picture IS
  the couch experience, and it slots in as a degraded couchmode backend — the ceremony
  keeps its TV stages (power, input, audio); only the session stage changes.
- **MEASURED on Nobara hardware (nobara-xps, 2026-08-01), screen-captured both ways:**
  `steam steam://open/bigpicture` with Steam running brought BPM up FULLSCREEN, and
  `steam://close/bigpicture` returned cleanly to the desktop — the exit URL is real, not
  folklore. Fired from a bare env with only XDG_RUNTIME_DIR set (IPC to the running
  client; no display env needed warm).
- **Unmeasured, owned by the build:** the COLD path (`steam -gamepadui` with Steam down)
  — over ssh it dies on session env, and the agent's own launch path is the correct test
  environment, not an ssh reconstruction. Multi-monitor placement also unmeasured (the
  test box has one display); a monitor+TV desktop needs kscreen-doctor thought.
- **Shape:** extend couchmode with a `bigpicture` backend (additive field, no shape
  change; couchmode cap already exists so no five-site dance). App toggle labels
  honestly — "Big Picture", not "Game Mode". Gate: steam root present AND no gamescope
  session. Allowlist: fixed argv, zero new privileges, zero client input.
- Both-directions rule applies to the build: the toggle must be proven to ENTER and
  EXIT on hardware before it ships, cold and warm.

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Alpha agent/mac/couchsided-mac.py (v0.1.0-mac) on main with pair/ping/status/power/media; screen-capture, trackpad/keyboard input, and Homebrew packaging not yet built.
>
### macOS agent — alpha, Homebrew-installed (owner request 2026-08-01)
- **priority:** P3 · **risk:** medium · **affects:** a NEW agent variant + app caps ·
  **depends_on:** nothing; deliberately scoped small like the Windows alpha was
- **Owner ask:** "a mac os version for controling a mac ... separate install method and
  very much alpha like windows with limited functionality to start with. homebrew install
  it or maybe app store."
- **Homebrew, NOT the App Store — and this is not a preference, it is structural.** The
  agent is a background daemon that synthesises input, reads the screen and reboots the
  machine. The App Store requires sandboxing, which forbids every one of those; a
  sandboxed build could not do the product. Homebrew (a tap + a `launchd` LaunchAgent) is
  the macOS analogue of `install.sh` + systemd and matches how the Linux/Windows agents
  already ship. The same reasoning already ruled out Flathub for Linux — see the Bazaar
  question, 2026-08-01.
- **THE THING THAT DECIDES THE SCOPE: TCC permissions.** macOS gates the interesting
  capabilities behind per-app user consent that CANNOT be granted programmatically:
  - **Accessibility** — required for `CGEvent` input synthesis (trackpad, keyboard). No
    grant, no input, and the grant is a manual trip through System Settings.
  - **Screen Recording** — required for any capture (`CGDisplayStream`/ScreenCaptureKit).
  - Both are per-binary and reset on update, which is a real support burden and needs an
    honest first-run flow rather than a silent failure.
- **Likely v1 caps (measure before promising any of them):** `media` (now-playing +
  transport via MediaRemote), `power` (sleep/wake/`pmset`, `caffeinate`), app launching,
  volume, `screen` (with the grant), and possibly `trackpad`/keyboard (with Accessibility).
- **Likely NOT in v1:** the virtual GAMEPAD. There is no `uinput` equivalent; a real
  virtual controller needs a DriverKit system extension, which needs an Apple developer
  entitlement and notarisation — a project of its own. The Pad tab should gate off, the
  same way it already gates on `caps.gamepad`.
- **Couch Mode / Big Picture:** the Big Picture tier could apply (`open`/`close` URLs on a
  Mac Steam client) — MEASURE it, do not assume; the Windows measurement showed the same
  URLs behaving differently per platform and per session.
- **Architecture:** a `agent/mac/couchsided-mac.py` sibling, pure python3 stdlib like the
  others, `launchd` plist instead of a systemd unit, same HTTP + token + allowlist
  contract so the app needs no protocol change — only caps gating, which already exists.
- **First slice, in order:** pair + `/api/ping` + `/api/status` with honest caps; then
  power; then media. Ship nothing that has not run on a real Mac.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped (PR #431) — NOTE PadMode segment, NotePad.tsx surface, lib/note.ts persistence, hideNoteMode Setup pref. Move to Completed.
>
### Note mode — jot a clue on the phone while the game runs
- **priority:** P2 · **risk:** low · **affects:** app only · **depends_on:** the drag stroke (shipped)
- **Full spec: `docs/memory/project_note-mode.md`.** Read it first.
- A toggle in the Pad's swipe menu switches the surface into note mode, so you can write down
  a clue without leaving the game. The toggle is itself hideable via a Pref. Leaving note mode
  CLEARS the note from view but does not delete it; clearing on exit is a separate preference.
- Cheap because `app/lib/touchTrail.ts` + `TouchIndicatorLayer` already turn touch coordinates
  into contiguous glowing runs of line — note mode is that with the fade removed.
- **Open questions, deliberately not assumed:** where the ink persists (memory / prefs blob /
  its own key), whether it survives an app restart, whether it is per-box, and what bounds it
  (48 Views is fine for a fading trail, 2000 is not for a drawing).
- **Cannot be verified in the web harness** — RN Web emits mouse events, never touch events.
  Device only, via `adb shell input swipe` + `screencap` mid-gesture.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — /api/update/flatpak + /api/update/os with the 'Update everything' button (flatpak then OS, staged-reboot prompt). Covers flatpak+OS; Steam and Decky-plugin updaters are not in the sequence. Move to Completed with that scope note.
>
> **Decky slice (2026-09-06, agent 2.9.105, branch `feat/decky-manager`):** the Decky manager
> ships the *primitives* this entry needs — a per-plugin update job (`POST /api/decky/plugins/install`
> with `install_type:"update"`, store hash verified by Decky Loader itself) and a loader Repair/update
> (`POST /api/utilities/decky/run?op=install`, the pinned root wrapper) — but does NOT wire them
> into the "Update everything" sequence. "Update all plugins" and the Decky slice of this button are
> follow-up F3 in `docs/memory/project_decky-manager.md` §17 (shared sequencing/honesty rules:
> a loader Repair restarts every plugin, KI-037, so it must never run silently inside the sequence).
>
### One-button "update everything" from the phone
- **priority:** P1 · **risk:** MEDIUM — allowlist-sensitive · **affects:** agent + app · **depends_on:** the sudo/NOPASSWD problem below
- **Requested by likwidtek (Discord, 2026-07-22):** actions to update Bazzite (`ujust update`),
  Couchside, Decky + plugins, Steam, flatpaks — "all from your phone, one button".
- **The allowlist shape is the whole design.** Each updater is its OWN explicit entry in the
  agent's frozen action table with a FIXED argv list. "Update everything" is then a fixed
  SEQUENCE of those entries — never a loop over names the client supplies, and never a
  generic "run updater X" route. Today `DEFAULT_ACTIONS` has exactly three ids
  (restart-session, reboot, poweroff); this would be the largest widening the table has ever
  had, so each entry gets the §6 treatment: happy path, auth failure, non-allowlisted id
  refused with nothing run.
- **The real blocker is privilege, not plumbing.** `rpm-ostree` / `ujust update` need root,
  and the agent runs as the desktop user. This hits the SAME wall that already breaks the
  in-app agent update on a stock Deck (`sudo: a password is required`). Solve that first or
  the button exists and fails.
- **Atomic OS caveat, owner's own point:** on Bazzite an update is staged and needs a reboot,
  and layered packages are re-applied. The UI must report "staged, reboot to apply" rather
  than "done" — reporting success for something that has not happened yet is the exact
  failure this project keeps paying for.
- Flatpak (`flatpak update`) is per-user and needs no root — cheapest first slice, and the one
  that proves the pattern end to end.

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Partial — existing media tiles are enumerated and launchable (adopt-launch), but phone-driven install/packaging of per-service media shortcuts with cover art (and removal) is not built.
>
### Packaged media shortcuts, installable from the phone
- **priority:** P2 · **risk:** medium · **affects:** agent + app · **depends_on:** shortcut
  launching (shipped 2026-07-26)
- **Requested by owner 2026-07-26:** "these media shortcuts also need to be packagable and
  option to download with couchside agent so users can have quick configured media
  shortcuts on their own boxes."
- Goal: a fresh box gets Netflix/Hulu/Disney+/Max/Prime/YouTube tiles — with cover art —
  without the owner hand-running `ujust get-media-app` six times or knowing what
  shortcuts.vdf is.

#### THE OPEN QUESTION: adopt vs install (decide before writing code)
- **A canned pack that blindly installs its own tiles WILL collide with what the user
  already has, and the collision is worse than it sounds.** MEASURED on the maintainer's
  box 2026-07-26: it already had Netflix/Hulu/Disney+/Prime/Max as Chrome `--app=`
  shortcuts, logged in (`NetflixId`/`SecureNetflixId` persistent to 2027, `_hulu_session`,
  23 Disney+ cookies). Running Bazzite's own `ujust get-media-app` added a SECOND set
  backed by StreamingServiceLauncher, which keeps a separate cookie jar at
  `~/.config/streaming-service-launcher/sessionData`. The new tiles were empty, so the
  owner hit **"it makes me login every time"** — and the duplicates had no cover art
  either, because grid art is keyed by appid (`grid/<appid>p.png`) and the new appids had
  none.
- So the default must be **ADOPT, NOT INSTALL**: enumerate shortcuts.vdf first, match
  known services by URL/exe, offer to launch what exists, and only create a tile where the
  service is genuinely absent. "Install everything" should be an explicit, per-service
  choice, never the default.
- Corollary: whatever creates a tile must also be able to REMOVE it, or we hand users the
  same mess we just cleaned up by hand.

#### Backend choice (also unresolved)
- **Chrome `--app=<url>`** — what the owner's working tiles use. Shares the Chrome flatpak
  profile, so a login done anywhere carries over; Widevine already present (CDM
  4.10.3050.0 on that box). Downside: no TV-tuned UA/zoom.
- **StreamingServiceLauncher** (castlabs Widevine Electron, what Bazzite ships) — purpose
  built, per-service UA and zoom, but a SEPARATE profile from the user's browser, and its
  tracker has open Netflix "unsupported browser" breakage **specifically on Bazzite**
  (aarron-lee/StreamingServiceLauncher#8).
- Leaning Chrome for adoption-friendliness; needs a decision, not a coin flip.

#### Hard constraints already measured
- **File-level edits to shortcuts.vdf DO NOT STICK — not even with Steam down.**
  CORRECTED 2026-07-26 after testing: a prune (32 -> 27 entries) and a separate
  LaunchOptions edit were both applied with Steam shut down, verified on disk, and both
  were REVERTED after Steam restarted — the deleted tiles came back and the added flag
  was gone. Steam holds an authoritative copy (cloud sync is the likely mechanism) and
  rewrites the file from it. So any shortcut management must go through Steam's own
  mechanism (`steamos-add-to-steam`), and REMOVAL may not be reachable from the agent at
  all — it may have to be a "do this in Steam's UI" instruction.
- Cover art is a separate artifact: `~/.steam/steam/userdata/<id>/config/grid/<appid>p.png`.
  A pack without art produces the grey placeholder tile, which is exactly what made the
  duplicates look wrong at a glance.
- **ALLOWLIST — the service table must be FROZEN IN AGENT SOURCE.** A route that accepts a
  client-supplied URL and registers it as a Steam shortcut is an arbitrary-navigation
  primitive: it would let any LAN peer holding the token make the box open anything, with
  a tile that persists across reboots. The client may select `service_id` from a closed
  table only; the URL, exe and argv come from the agent. This is the same rule as
  LAUNCHERS/ACTIONS and is the single thing most likely to be got wrong here.
- Creating/removing tiles is state-changing, so it needs the bearer token, a capability
  key (all six edit sites — the sixth is `protocol/protocol.json`), and tests proving a
  non-allowlisted service_id registers nothing.

> 🟡 **PARTIAL (2026-09-14, #526).** The box->phone READ half shipped: GET /api/clipboard
> (cap `wlclipboard`, all six sites), read-only via wl-paste, and a "Paste from box" pull on
> the note pad that appends the box clipboard. Harness-pressed. STILL NOT built: the
> consent-gated phone->box "put this on the box clipboard" write (the other direction beyond
> the existing non-ASCII paste path). Ships with agent 2.9.109.
>
### Two-way clipboard (box <-> phone)
- **priority:** P2 · **risk:** low · **affects:** agent + app · **depends_on:** none
- **Requested by likwidtek (Discord, 2026-07-22).** **Half of this does NOT exist**, contrary
  to what was said in that thread: the agent only ever WRITES the box clipboard, as part of
  delivering non-ASCII text (`clipboard_paste`, agent ~8908). `wl-paste` appears solely as a
  read-back check that `wl-copy` landed, plus restoring what was there. There is no
  `/api/clipboard` route and no clipboard call in `app/lib/api.ts`.
- So: phone -> box TEXT ENTRY works. **Copy on the box, paste on the phone does not exist.**
  Neither does "put this on the box's clipboard without typing it somewhere".
- A read route returns whatever the user last copied on their desktop — passwords included —
  to any LAN peer holding the token. It needs the same deliberate treatment as `/pair`, not a
  casual GET.
- **Candidate mechanism for exactly that (added 2026-08-05):** consent-gated retrieval, per
  the design in likwidtek's own Homer docs (github.com/likwidtek/Homer — design-only, GPL;
  adopt the idea, implement independently). Shape: the read is a REQUEST the box must
  acknowledge — a short-lived on-box prompt (KWin-raise path exists from pairing) or a
  physical-presence rule ("only within N seconds of a copy"), rather than a silent GET.
  Degrade closed: no acknowledgement, no content. If a `wlclipboard` capability gates the
  app button, that is all SIX edit sites + the parity test.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — actions.tsx one-confirm-then-cancellable-5s-countdown with CANCEL, box-switch aborts pending. Move to Completed.
>
### Cancellable countdown on destructive actions
- **priority:** P3 · **risk:** low · **affects:** app only ·
  **depends_on:** none
- **Idea from Homer's design docs (likwidtek); intake 2026-08-05.** Today high-danger
  actions are DOUBLE-confirmed in `app/(tabs)/actions.tsx` (`onTap` -> generic confirm ->
  "Are you sure?" for `danger === 'high'`), and suspend has its own confirm in
  RemotePowerBar. Nothing is unprotected — but two blind pre-commit dialogs train
  click-through. A countdown replaces the SECOND confirm with a post-commit cancel window:
  one confirm, then a 5s "Rebooting the box — Undo" toast before the request fires. Catches
  the fleet-era mistake the dialogs cannot: confirming with the WRONG BOX selected.
- App-only v1: the request simply is not sent until the window closes (reuses the existing
  toast pattern; no agent change, no API change). An agent-side scheduled/cancellable
  variant (survives app kill) is explicitly out of scope until someone hits that edge.
- Harness test per §6: press, cancel, assert NO request was fired; press, wait out the
  countdown, assert exactly one request fired. Both states, or the test proves nothing.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not built — only the Steam-UI redirect (pair-controller) ships; agent-driven bluetoothctl pairing with an in-app discovered-device list does not exist.
>
### In-app Bluetooth pairing
- **priority:** P2 · **risk:** medium · **affects:** agent + app · **depends_on:** none
- Agent drives `bluetoothctl`; app renders discovered devices and pairs on tap. Removes the
  TV round-trip and works on non-Steam boxes.
- **Research done:** one-shot `bluetoothctl pair` does NOT work — `--agent` registration is
  async and loses the race ("No agent is registered"); the same command over stdin succeeds.
  So it needs a **persistent stdin-fed session**, not a one-shot. Scan output carries
  hard-coded ANSI even when piped; bare `devices` mixes scan leftovers with real pairings
  (use `devices Paired`); Battery Percentage only appears on a *connected* device.
- **Value is narrower than it looks:** the shipped Bluetooth button already reaches Steam's
  own pairing UI, which handles agents and PINs correctly.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not built — no active-streaming-client detection, no 'Streaming <game> from <host>' NowPlayingCard variant, and no stop/leave-stream action; only host-side (streamhost) and launcher (steamlink) exist.
>
### "Now streaming" card + stop-stream, for games streamed from a PC
- **priority:** P2 · **risk:** low · **affects:** agent + app · **depends_on:** none
- **Reported by owner 2026-07-22.** A LOCAL running game shows a "now playing" card with the
  red **Close Game** button (NowPlayingCard, agent `stop_running_game`). A game **streamed**
  from the main gaming PC (Steam Remote Play / in-home streaming) shows **nothing** in those
  spots.
- **Why:** `_running_game()` (agent ~9923) scans `/proc/*/cmdline` for the Steam **reaper**
  wrapper of a game running ON THE BOX. A streamed game runs on the **host PC**; the box only
  runs Steam's **streaming client**, so there is no local reaper process to find — the card
  and Close button never appear.
- **The action is DIFFERENT, do not reuse Close Game.** `stop_running_game` kills a local
  process group; the streamed game is on the host and can't be killed from the box that way.
  The right action is **stop/disconnect the stream** (leave the streaming client), which the
  box CAN do locally. Label it "Stop streaming", not "Close Game".
- **Detection:** the box already knows about streaming — `steamlink` / `streamhost` caps,
  `stream_host_online()`, and the `streaming_log.txt` start/stop markers (see [[steam-detection-traps]]
  and **KI-005**). A "streaming now" signal wants the same cross-checks that KI-005 is about
  (a dirty-ended session can advertise live for up to 12h) — reuse them, don't re-derive.
- **App:** the compact NowPlayingCard gains a streaming variant — "Streaming <game> from
  <host>" + a Stop-streaming button — shown above Downloads in Launch and on Console, same
  slots as the local card.
- **Verify on hardware** (a real Remote Play session from the PC to the box); the harness
  can't produce a stream.

> ✅ **DONE — shipped in agent 2.9.107 (PR #523, 2026-09-10). Move to Completed.**
> Built: battery `health_pct`/`cycle_count`/`capacity_level` on read_box_battery; new
> `read_cpu_freq()` → `cpu` block (governor/cur_mhz peak-core/max_mhz/epp) on /api/status;
> GPU `power_w`/`clock_mhz` on _gpu_sensors_all (rides /api/gaming). App: 5th VITALS CLOCK
> tile, battery detail line "health N% · N cycles", GamingCard "W · GHz". All additive/
> omit-when-absent, no cap. Fan RPM deliberately NOT built (no box exposes fan1_input).
> NOT hardware-verified: cpufreq + amdgpu power/clock sysfs reads (no box on LAN at build
> time) — test fixtures synthetic, values anchored to the Legion Go S measurement below.
### More Console sensors (battery health, CPU governor, GPU power)
- **priority:** P3 · **risk:** low · **affects:** agent + app · **depends_on:** none
- All read-only sysfs, no new capability, no client input. **PROBED on a Legion Go S,
  2026-07-22** — every value below was actually read off that box, not assumed available.
- **Battery health** — `energy_full` 55500000 vs `energy_full_design` 55500000 = **100%**,
  `cycle_count` **54**. Answers "is my battery dying", which nothing else in the app can, and
  it is two file reads. Highest value of the set.
- **CPU governor + current frequency** — `scaling_governor` = `powersave`,
  `scaling_cur_freq` = 2160 MHz. On a handheld this explains "why is it slow" more often than
  temperature does.
- **GPU power draw** — `hwmon/power1_average` = **5.07 W**. Next to the box battery draw it
  shows where the watts are going. Note `power1_cap` was NOT present on this box, so a
  TDP-limit readout cannot be assumed.
- **GPU clock** — `hwmon/freq1_input` = 800 MHz. Cheap, but the least informative of the set
  on its own.
- **Fan RPM** — **NOT available here**: no `fan1_input` under any hwmon. Probe-and-appear only,
  and do not promise it in copy until a box is found that has one.
- Every one of these is absent on some hardware, so each is independently optional and must
  degrade to "not shown" rather than to zero — the same rule that made PSI return `{}` instead
  of `0.00`.
- **Unverified:** none of these have been read on a DISCRETE-GPU box or a desktop; the
  hwmon paths in particular vary by driver.

> ✅ **DONE (2026-09-14, #526).** read_net_rate() samples /proc/net/dev across status polls
> (lock-guarded last-sample; lo excluded; first-poll/reset omit; idle reports 0), spliced as
> additive net_rx_bps/net_tx_bps. App shows a "↓/↑ rate" subline under the VITALS strip (not a
> 6th tile — the strip is at the 375pt wrap limit). Harness-pressed. Ships with agent 2.9.109.
> KI-085: the /proc/net/dev fixture is synthetic (boxes offline); capture a real one before
> trusting an absolute rate.
>
### Live network throughput on Console
- **priority:** P3 · **risk:** low · **affects:** agent + app · **depends_on:** none
- The box IP half of this SHIPPED in 2.9.21 — Console renders `status.ip` under uptime.
  Throughput is what remains.
- `/proc/net/dev` exposes cumulative byte counters, so a RATE needs two samples and a delta:
  the agent has to hold the previous sample and its timestamp. One read can only ever report
  totals, never speed.
- Choose the interface the way `net_info_cached()` already does, or the two cards will disagree
  about which NIC the box is on.
- **Unverified:** what the counters do across suspend/resume or a NIC reset. A counter that
  resets produces a large negative delta — clamp at zero and show nothing rather than a
  nonsense spike.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped — FINALIZING/unsized/tiny-patch download rows fixed in launch.tsx + downloadSize.ts (KI-056).
>
### ~~Downloads that show "0.0 / 0.0 GB · 0%" read as broken (Launch tab)~~ — FIXED (KI-056)
- **priority:** P2 · **risk:** low · **affects:** app only · **depends_on:** none
- **Entry recovered:** originally captured 2026-07-22 in commit 63b353b, which was STRANDED
  on the never-merged branch `docs/roadmap-community-captures-0722b` — the roadmap entry
  everyone remembered was not actually in the roadmap, which is half of how the fix
  "everyone remembers shipping" never shipped (KI-056; likwidtek reported on 2.9.21, was
  told 2.9.35 fixed it, re-reported on 2.9.35 with a screenshot).
- **The agent was always truthful** — Steam's own `.acf` `BytesToDownload=0` is legitimate
  for finalizing rows, content-only patches, and pre-manifest fetches. Two app-side causes:
  the `bytes_total > 0` gate never helped because `fmtGB`'s `toFixed(1)` rounds anything
  under ~50 MB to `"0.0"`, and finalizing/unsized rows printed a size line at all.
- **FIXED app-side in launch.tsx:** FINALIZING rows drop the size line (the state label
  carries it); active rows with `bytes_total === 0` say "starting…"; totals under 100 MB
  render as whole MB ("28 / 31 MB") in DownloadRow AND QueuedRow. Percent untouched —
  always exactly what the agent reports. Totals are never faked.
- **Verified in the harness against extended mock rows** (mock_downloads gained the
  finalizing / unsized / tiny-patch shapes): row-level text asserted — TRON `100% ·
  FINALIZING` with NO size line, `starting…` on the unsized row, `28 / 31 MB`, queued
  `45 MB` (queue expanded by pressing), and the multi-GB control row still `26.5 / 42.0 GB`;
  the string `0.0 GB` renders nowhere. Screenshot taken. NOT verified: a live box with a
  real tiny patch (none queued today) — the mock shapes mirror the tester's screenshot.

> ✅ **DONE (2026-09-13, #525).** Filter shipped in #224; collapsible sections
> (`PrefSection`, fold set persisted as `prefsCollapsed`, a live query overrides every fold)
> and the PAD LAYOUT → PAD LAYOUT + PAD BEHAVIOR split landed in #525. Harness-pressed both
> directions (fold/expand, query/clear, reload persistence). Ships in the next app cut.
>
### Make Preferences findable (filter + collapse + re-split PAD LAYOUT)
- **priority:** P2 · **risk:** low · **affects:** app only · **depends_on:** none
- **FILTER SHIPPED in #224 (2026-07-22).** Find-as-you-type over label+sub, card chrome
  dissolves under a query, empty-state on no match. Remaining: the collapse/fold of whole
  sections, and re-splitting the overloaded PAD LAYOUT card. See [[shipped-2.9.21]] follow-ons.- **COUNTED on main 2026-07-22: ~25-28 controls, and PAD LAYOUT holds 12 of them.** The
  problem is the DISTRIBUTION, not the total:
  PAD LAYOUT 12 · INPUT & PAD 5 · GENERAL 3 · TOUCH ANIMATIONS 2 · STREAM FROM PC 2 ·
  APPEARANCE 1.
- **PAD LAYOUT is doing two unrelated jobs**, which is why scanning it fails:
  - *what appears on screen* — Mouse buttons, Steam buttons, Desktop navigation, Windows
    shortcuts, Keyboard bar, Gesture hints
  - *how input behaves* — Steam search button, Send keys instead of a controller, Ask before
    switching control, Open keyboard with the box, Hardware volume buttons, Hide the TV volume
    target
  Splitting along that seam is most of the win on its own.
- **Plan:** (1) a filter box at the top, same pattern as the Launch grid search so it is
  consistent rather than novel — typing "keyboard" should surface the four matching rows;
  (2) collapsible sections with the state remembered, same mechanism as the Stream from PC
  card; (3) the PAD LAYOUT split above.

**SUPERSEDES the earlier "category sub-tabs" proposal in this file — do not build that.**
Sub-tabs add a navigation layer and HIDE options behind a tab the user has to guess, which is
worse for discovery, not better. The earlier entry also flagged that five tabs was untested at
375pt; filter + collapse avoids that risk entirely and costs less. Recorded because the old
recommendation was wrong, not merely superseded.

- **Unverified:** whether a filter over ~25 rows actually feels better than scrolling them.
  Worth building behind the existing web harness and pressing, rather than assuming — the
  harness CAN exercise this one, unlike row-overflow or cover art.

> ✅ **DONE (2026-09-14, #527).** Rotating the Pad tab to landscape turns the non-gamepad
> surfaces (not gamepad/move/note) into a trackpad + mini-QWERTY laptop layout for the desktop.
> Reuses `useTrackpad` + `DesktopKeys` over the Pad's own GamepadClient (no new socket); the
> orientation policy grants `allow-landscape` for those modes when the pref is on. Gated by the
> `landscapeLaptop` pref (default ON, opt-out in Preferences → INPUT & PAD) per the owner
> requirement below — rotating by accident can't silently change the UI. Harness-verified
> (pref on = laptop renders + buttons register; pref off = portrait stays). NOT verified: send
> over a live gamepad socket (mock leaves it "connecting"; path reused verbatim) or a real
> rotated device.
>
### Landscape "laptop mode" — mini QWERTY + trackpad
- **priority:** P2 · **risk:** low · **affects:** app only · **depends_on:** none
- Rotating the phone to landscape shows a full soft QWERTY plus a trackpad on one screen,
  laid out like a laptop, for driving the box's DESKTOP. Portrait is unchanged.
- Landscape is free real estate: `app.json` is `"orientation": "default"` and no screen
  uses landscape for anything today, so the rotation is an unused gesture rather than a
  new control to find.
- **Distinct from keyboard mode** (arrows/enter/esc instead of a virtual gamepad, agent
  asked for `?nopad=1`). That one is about NOT creating a controller in Game Mode. This one
  is about typing and pointing at a desktop. They can ship independently; a later pass can
  decide whether rotating should also imply no-pad.
- Both halves already exist as portrait components (`Trackpad`, the keyboard bar) — the work
  is the landscape layout and the key set, not new input plumbing.
- **Owner requirement: gate it behind a preference toggle.** Rotation must not silently change
  the interface for people who rotate by accident or who read in bed; the pref is what makes
  the gesture opt-in.
- **Unverified:** whether the existing surfaces survive a landscape re-layout at all; no
  screen has ever been rendered rotated.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not built — only the manual 'Send keys instead of a controller' toggle exists; nothing auto-flips it on Steam game launch/exit.
>
### Auto-drop the phone's pad while a real game runs (opt-in input-mode switch)
- **priority:** P2 · **risk:** medium (churn if debounce is wrong) · **affects:** app only ·
  **depends_on:** none
- **What:** an opt-in pref that flips the phone into keyboard mode (`n` / `?nopad=1`,
  "Send keys instead of a controller") automatically when a Steam game launches, and restores
  the prior mode when the game exits. Off by default.
- **The whole point: stop stealing controller 1 from the game.** When the phone connects mid-
  session, Couchside's uinput pad appears and can grab the Player-1 slot, bumping the real
  controller the player is actually holding. That is the core bug this fixes — the phone should
  never displace the game's real pad. Secondary wins fall out of the same move: no Steam Input
  double-wrap of our pad (`28de:11ff`), and no pad create/destroy churn (which has corrupted
  Steam's desktop config before). Dropping the pad for the duration of the game removes all of
  it; the phone returns to a pad for menu/couch nav after the game exits. Grew out of the "does
  Couchside interfere with a gaming session" thread.
- **Where it lives — APP, not agent.** `n` is a per-client app pref applied at WS handshake;
  the agent only obeys per-connection (create a pad or not). The app already polls
  `/api/gaming` (backed by `_running_game()`, a `/proc/*/cmdline` reaper scan returning
  `{appid, label, running_s}`), and toggling `n` already forces the pad re-handshake. So: watch
  the game-running edge, flip `n`, re-handshake. **Zero agent change, zero new allowlist
  surface.** Agent-side auto would be worse — it would override the mode the client asked for.
- **Traps that ARE the work (not the wiring):**
  - Re-handshake = a brief input gap + churn risk. Debounce on `running_s`, edge-trigger ONCE
    per transition, never level-set every poll — a flickery detector would thrash the pad.
  - Detector is a reaper scan: stable *during* a game, but has a launch window (reaper not up
    yet) and a 2s cache. Edge-detect transitions.
  - Auto must not clobber the user's manual toggle: restore the manual baseline on game-exit,
    don't overwrite the stored pref.
  - Blanket "any game" is probably wrong for pad-driven titles; v1 = global opt-in, a later
    pass can make it per-game remembered.
- **Unverified:** detector not yet observed firing AND not-firing on a real launch/exit; the
  re-handshake input gap is unmeasured. The web harness can't exercise this (needs a real Steam
  game on a box) — verify on the AMD Zephyrus G14 testbed once Bazzite is on it.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not done — measurement task, no numbers captured; still gated on the Bazzite-on-Zephyrus testbed.
>
### Measure Couchside's perf impact on a live gaming session (validation task)
- **priority:** P2 · **risk:** none (measurement, ships nothing) · **affects:** validation only ·
  **depends_on:** none
- **Why:** the "does the agent hurt gaming performance" question is currently answered entirely
  from architecture — NOTHING is measured. No fixture, no frametime capture, no control run.
  This task produces the missing numbers before any claim gets made (house evidence rule: test
  the thing, don't reason about it).
- **Conditions to compare (same scene, same run length):**
  - baseline — `couchside.service` stopped
  - agent running, no phone connected (idle listener)
  - phone connected, NOT streaming screen (input WS only)
  - phone actively streaming `/api/screen/frame` during play (suspected the real cost: GPU
    readback + encode competing with the game for the GPU)
- **Method:** run a game with mangohud (or gamescope frame stats) on the AMD Zephyrus G14
  testbed once Bazzite is on it. Report **1% lows + the frametime graph**, not average FPS.
  Include a control run whose number you already know, per the house "control in every
  measurement" rule.
- **If a cost shows, mitigations to evaluate:** `nice`/`SCHED_IDLE` the capture-encode path;
  don't hold a gamescope grab when no viewer is attached; guarantee the virtual pad is torn
  down when the controller role is released (overlaps the auto-drop-pad feature above).
- **Output:** the numbers, plus a KNOWN_ISSUES entry only if a real regression is found.

> 🟢 **2 of 3 DONE (2026-09-15, #529).** Fired candidates live on the Steam Machine (SteamOS Game
> Mode) + screen-captured: `notifications` and `ingame` NOW land on their pages (reproduced twice,
> with an invalid-anchor control on the default System page) — they had been measured-absent;
> Steam changed the routing, which is exactly why this is measured not grepped. Both shipped in
> STEAM_MENUS (agent 2.9.110) and removed from MEASURED_ABSENT. **Remote Play still unfound:**
> seven variants (remoteplay, remote_play, remote-play, remoteplaysettings, remoteplayclient,
> streaming, streamingclient) all fell to the default System page. The SteamUI bundle only
> literals audio/friends/ingame/voice, so Remote Play may have no direct open/settings slug in
> Game Mode. Leave it open; re-fire if Steam changes again.
>
### Find the missing Steam settings slugs
- **priority:** P3 · **risk:** none · **affects:** agent only
- Notifications, In Game and Remote Play are visible in Steam's sidebar but their slugs are
  unknown; ~25 guesses measured absent. Any find ships agent-side with no app release.

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Core Nobara 43 KDE verified on real hardware (couchmode + os header); GNOME/Steam-HTPC/NVIDIA editions and SELinux-elsewhere still unverified.
>
### First-class Nobara support
- **priority:** P2 · **risk:** medium · **affects:** installer + agent · **depends_on:** a Nobara
  box or VM (none exists yet — this is the blocker, not the code)
- Full spec: `docs/memory/project_nobara-support.md`. Estimate: **1–2 sessions once a box exists**
  for core support, +1 for the Couch Mode family.
- **The installer needs far less than assumed.** `install.sh` has no distro detection, installs no
  packages, never touches rpm-ostree, and writes nothing to `/usr` (`:351-358`); its firewall step
  is already `firewall-cmd` (`:898-905`), which is Nobara's. No package-manager or firewall
  abstraction is required. Sudoers, groups, udev, WoL and the Ed25519 verify flow are already
  distro-agnostic.
- **The agent already degrades honestly.** `_is_steamos_like()` (`agent/couchsided.py:1903`) is the
  only distro detector in the file and cleanly hides Couch Mode, the `desktop` cap and guide-hold;
  every Steam feature gates on `_steam_root()` instead, so library, launch, menus, gaming card and
  stream host/client all work. Nothing crashes and no capability wrongly probes true.
- **The one real risk is SELinux**, and it is UNVERIFIED: the system unit exec's the daemon out of
  `$HOME` (`install.sh:859`, `agent/couchside.service:20`), which Fedora targeted policy normally
  denies from an init domain, and the repo has zero SELinux handling. Could be a failed start or a
  non-issue depending on whether Nobara ships enforcing. Phase 0 exists to find out.
- **Free win available:** `guide_hold_available()` (`:8771`) requires `couchmode_available()`, but
  its evdev machinery needs only group `input` — decoupling it gives Nobara the guide-button
  trigger with no new mechanism.
- Any fix must live inside `install.sh` / the signed service template, because `couchside update`
  re-runs the installer and would undo anything applied out-of-band.
- **The edition matters for the optional half only.** Nobara ships five (Official/custom-KDE, KDE,
  GNOME, Steam-HTPC, Steam-Handheld), each with an NVIDIA variant. Core Couchside is
  desktop-agnostic across all of them; what splits is that **`kscreen-doctor` (in
  `_COUCHMODE_TOOLS`) and `spectacle` (screen capture) are Plasma-only** — so GNOME can never run
  Couch Mode and has no desktop-capture backend, while **Steam-HTPC** is the flagship target and
  the only place the Couch Mode question can be answered. Test Official/KDE first (one variable at
  a time), NVIDIA never as the first box.
- **Unverified:** SELinux mode on Nobara, whether Steam-HTPC provides a `steamos-session-select`
  equivalent, gdm-variant behaviour, and every row of the flavor table (derived from what each
  desktop ships, not from running the agent). CachyOS was researched separately on real
  hardware 2026-07-30 — see `docs/memory/project_cachyos-support.md` and the CachyOS entry
  below.

> 📋 **OPEN — still not built (reconciled 2026-08-27).**
> Not first-class — ufw/os-reader generic support exists, but the gating non-AMD GPU reader and cosmic-greeter DM support are missing and no Pop box is verified.
>
### Pop!_OS support — requested by owner 2026-07-31
- **priority:** P3 (after Nobara) · **risk:** medium · **affects:** installer + agent +
  the non-AMD GPU work · **depends_on:** a Pop box or VM; the non-AMD GPU reader
- Ubuntu/apt family, systemd, NOT immutable. Two Pop-specific realities shape the work:
  - **COSMIC changes the display manager.** Pop 22.04 runs gdm (detected, not written —
    same stance as Nobara's GNOME variant). Pop 24.04+ ships COSMIC with
    **cosmic-greeter, a DM family the agent does not know** — today that fails CLOSED
    (correct: "Boots into" simply hides). First-class support means either a
    cosmic-greeter backend or an honest permanent "not on this DM".
  - **This is THE NVIDIA distro** (System76 ships an NVIDIA ISO), so the GPU card being
    silently absent on non-AMD boxes stops being an edge case and becomes the default
    experience. Pop support is gated on that work more than on anything apt-specific.
- **Already covered by tonight's shipped work, needs only verification:** the ufw
  branch (Pop is Ubuntu-family; the `Status: active` gate shipped 2026-07-31), the
  no-distro-branching installer (pinned by test), and the `os` reader (Pop has a normal
  `VERSION_ID`, the easy shape).
- Couch Mode: correctly hidden by the capability gate unless the user installs
  gamescope-session; not a goal for this entry.
- Same rule as Nobara: nothing gets claimed until the smoke set runs on a real box —
  install, pair, pad, session-default state, `os` line. Garuda question (owner,
  2026-07-31) answered the same way: expected-compatible-unverified is the strongest
  claim any untested distro gets.

> ✅ **DONE — shipped, verified on `main` (reconciled 2026-08-27). Move to Completed.**
> Shipped (#318) — CachyOS ufw branch + pacman hint + _couchmode_platform_ok gate all on main.
>
### ~~CachyOS: remaining installer pass~~ — DONE 2026-07-31 (#318)
- **priority:** P2 · **risk:** low · **affects:** installer only · **depends_on:** the
  10.7.1.92 test box (temporary — owner will tear it down)
- The hard part shipped with the display-manager detection fix (agent 2.9.66): caps,
  Couch Mode's polkit-granted session switch, gamepad, steam, media, tv, screen and the
  boot-session feature all verified on hardware — see
  `docs/memory/project_cachyos-support.md`.
- SHIPPED via #318: ufw branch (gated on ACTIVE, mirroring firewalld's running-only
  rule), honest no-firewall message, package-manager-aware python3 hint chosen by
  command presence (never distro name — the installer still reads os-release nowhere).
  The pacman OS-update path is DELIBERATELY absent, now documented inline in
  install.sh. Verified: CachyOS honest-skip + pacman hint live; Bazzite firewalld
  branch full-run (its zone already allowed 1025-65535/tcp — why it always worked);
  ufw branch textually pinned only, no ufw box exists here.
- ~~Couch Mode toggle hidden on CachyOS by one string check~~ **FIXED 2026-07-30**
  (same release): `_is_steamos_like()` grepped os-release for "steamos"/"bazzite" and
  gated `couchmode_available()`, the `desktop` cap and guide-hold. Now
  `_couchmode_platform_ok()` — the four tools plus both switch targets installed.
  Live-proven on the box: real `/api/desktop-mode` landed it in Plasma, real
  `/api/couch-mode` ceremony flung it back to Game Mode. Same disease the
  display-manager fix cured, one function over.
- **Pressing that newly visible button exposed KI-051** (see KNOWN_ISSUES): the
  persistent "Boots into" drop-in defeats one-shot session switches — a one-shot
  switch is a re-autologin, and our `zzz-` file sorts last by design — and
  `couchmode_exit()` fake-greens because it trusts exit 0 instead of verifying like
  the ceremony does. Proven both directions on the CachyOS box and REPRODUCED on the
  living-room Bazzite box — it is the 2.9.64 `zzz-` rename's twin (that rename fixed
  "Boots into" and created this), so the fleet splits by install age. **Fix before
  releasing 2.9.66.**

> 🟡 **PARTIAL (reconciled 2026-08-27, verified on `main`).**
> Early skeleton on main (status/media/power/os only); input injection, steam, screen capture, WS and the install/release pipeline are all missing.
>
### macOS agent (beta) — Macs as a supported box
- **priority:** P2 · **risk:** MEDIUM — new OS surface, TCC unknowns · **affects:** new agent
  variant + installer + release pipeline + couchside.tv · **depends_on:** none (dev Mac = test box)
- **Ship as an explicit beta: works-for-some, no guarantee.** Positioning is
  **console/dashboard/remote — NOT controller** (see the gamepad ceiling below); the beta page
  must say so up front.
- **The playbook is the Windows port.** Third variant file `agent/mac/couchsided-mac.py`,
  skeleton copied from `agent/win/couchsided-win.py` (~6.2k lines, already restructured for
  non-Linux: caps subset + `False` for platform features, same allowlist tables, same auth/WS
  core). The app is capability-adaptive and every Phase-1 cap reuses an EXISTING key, so
  **zero app edits and no five-edit-site work** — Windows already ships
  `couchmode/desktop/screensaver: False` and the app hides them.
- **Phase 1 (core beta):** pair/status/discovery (HTTP sweep, unchanged) · trackpad + keyboard
  via `ctypes` on CoreGraphics (`CGEventCreateMouseEvent`/`CGEventPost` — same trick as the win
  agent's ctypes `SendInput`) · `steam` cap (library VDF under
  `~/Library/Application Support/Steam`, launch via `open steam://rungameid/...` argv) · screen
  frame via `screencapture -x -t jpg` (subprocess argv, ships with macOS) · power: sleep
  (`pmset sleepnow`), restart/shutdown via System Events AppleScript (no sudo) ·
  `boxbattery` (`pmset -g batt` parse) · `file_upload` (drop-dir code ports as-is) · launchd
  LaunchAgent + `install-mac.sh` through the same Ed25519 signing flow. Temp/`power_schedule`
  need root — omit until a sudoers.d slice (macOS has `/etc/sudoers.d`, same zz-couchside
  pattern).
- **Phase 2 (parity extras):** media keys (HID `NSSystemDefined` events) · Roku ECP TV backend
  (pure HTTP, OS-agnostic) · `launchers` (Epic/GOG exist on macOS) · Big Picture / steammenus
  (`steam://` deep links) · in-app agent-update mac branch · `release-agent.sh` mac asset +
  `agent-version-mac.txt` · couchside.tv `/mac` page.
- **Hard ceiling — virtual gamepad is OFF, likely forever:** macOS has no uinput/ViGEm
  equivalent; foohid kext is dead on modern macOS; DriverKit HID needs an Apple-approved
  entitlement + notarized app bundle (not happening for a stdlib Python script); Karabiner's
  dext does keyboard/pointer only. Ship `gamepad: False`.
- **Known friction, beta-acceptable:** (1) TCC — Accessibility (input inject) + Screen
  Recording (`screencapture`) grants attributed to `python3` under launchd; one prompt each,
  may need re-grant after a CLT update; needs one good doc page. (2) `/usr/bin/python3` is a
  shim until Command Line Tools is installed — installer detects and walks the user through
  the CLT dialog; do NOT bundle Python (notarization hell). (3) Macs sleep aggressively and
  iOS cannot send UDP, so no WoL from the phone — doc "Wake for network access". (4) media
  metadata needs the private MediaRemote framework, locked down since macOS 15.4 — `media`
  ships `False` or keys-only. (5) No CEC on Macs — TV is network backends only, same as
  Windows.
- **Unverified (assessment was read-from-source + platform knowledge, nothing executed):**
  CGEvent injection from a launchd agent + the exact TCC prompt flow; `steam://` launch
  behaviour on macOS Steam (fire the URL, don't grep — house rule); `screencapture` latency as
  a frame source; System Events restart without prompts. All live-testable same-day on the dev
  MacBook Pro M2 before any code is committed.
- **Estimate:** Phase 1 in a few focused sessions; the win port took 0.3.x→0.4.3 to reach
  parity, but it also invented the non-Linux skeleton this port inherits.

> ✅ **DONE + RELEASED + HARDWARE-VERIFIED (2026-09-15, #530).** agent 2.9.111 + helper 1.2.0 +
> Decky v0.2.83 shipped. On the Steam Machine (helper 1.2.0): POST /api/usb-wake/arm {id:"1-3",
> on:false} → sysfs power/wakeup=disabled; {on:true} → enabled (restored). Interface node
> `1-3:1.0` and traversal `../../etc/passwd` → 404, NOTHING written. `usbwake` cap flips True with
> helper 1.2.0, dark without. A literal sleep→wake wasn't eyeballed, but writing `enabled` to
> power/wakeup IS the kernel wake mechanism. REACH: ssh `couchside update` is agent-only and does
> NOT refresh the helper — the helper updates via the FULL install.sh run as the normal user (NOT
> sudo; install.sh refuses root) or a Decky-plugin box's root plugin_loader. Original design notes
> below.
>
> 🟡 **(superseded by the DONE banner above)** BUILT (2026-09-15, #530); Helper
> verb `usb.wake-arm` (helper 1.2.0, id validated by os.listdir MEMBERSHIP, fixed enabled/disabled
> value); agent POST /api/usb-wake/arm (membership refusal, helper-call); cap `usbwake` six sites,
> `usbwake_available()` = enumerable devices AND the helper KNOWS the verb (probed via dispatch's
> unknown-verb-vs-invalid-arg reply — so an old-helper box never shows a dead toggle, which
> ALSO solves the "ships dark" concern without a new install marker). App: ControllerWakeSheet off
> RemotePowerBar. Security fully unit-tested (temp-sysfs-tree write, traversal/interface refusal
> with nothing written, helper spy) + harness-pressed (menu → sheet → toggle → POST → re-read);
> enumeration + helper-socket-present verified on the Steam Machine. **Cross-file:** verb count
> 9→10 lives only in the helper header + test_privileged_helper (the .service/install.sh/README
> did NOT carry a literal count — grep-confirmed).
> **NOT verified — the arm write on real hardware.** It needs helper 1.2.0 installed as root on
> the box; `deck` sudo is password-gated over ssh, so I can't deploy it. Arm a device + watch the
> box wake once a box has the new helper, THEN release 2.9.111. Also unresolved: whether
> `couchside update` actually refreshes the HELPER on boxes (if it only fetches couchsided.py, the
> cap stays dark everywhere until a box re-runs install.sh — confirm before relying on reach).
>
### Controller-wake arming — light up /api/usb-wake + opt-in root arming
- **priority:** P2 · **risk:** medium (root write via helper; spurious-wake support burden if
  the warning copy fails) · **affects:** app + agent + helper + docs ·
  **depends_on:** privileged-helper channel (shipped, agent 2.9.69)
- Full spec: `docs/memory/project_usb-wake-arming.md` (intake 2026-08-05, prompted by
  contributing to Solaris17/SteamOS-USB-Wake).
- **Most of the wake stack already ships:** installer arms wired-NIC WoL (f3), the app sends
  magic packets with an `/api/wol` sibling-relay fallback, suspend is a sudoers-gated action,
  and `/api/usb-wake` already enumerates wake sources with the transient heuristic — but **no
  app screen calls it** (shipped dark), and arming is deliberately absent (root).
- Phases: render the read half (harness-driven, press it) → docs cross-link (zero code) →
  per-device opt-in arming via helper-written udev rule (client id looked up, never
  interpolated; new `usbwake` cap = all six edit sites) → hardware proof BOTH states on the
  bazzite box (arm → controller wakes it; disarm → it does not).
- **Never arm-everything:** the field data in `usb_wake_devices()`'s own doc comment (leaf
  auto-off counts as a disconnect and wakes the box back up) is the reason this is per-device
  and warning-copy-first.

---

## 💡 Backlog

- **Cloud iOS build to clear 2.9.10's `INVALID_BINARY`** — the App Store record is still
  editable; local builds are TestFlight-only on this beta-macOS Mac. Moot if a later version
  supersedes it. **priority:** P2 · costs EAS overage.
- **Windows agent CI** — `couchsided-win.py` is only syntax-checked; no real `windows-latest`
  build/import gate. See KI registry.
- **AMD / NVIDIA hardware coverage** — the amdgpu GPU block and NVIDIA boxes are unverified;
  no such box has been reachable.
- **Owner-side:** Legion Go Decky crash-loop + right-stick drift.

---

## ✅ Completed

### LED control depth — SignalBar parity pass 1 (timing + colour + effect shape) — 2026-09-23
- **why:** owner compared us to SignalBar (Decky light-bar plugin) — "the timing controls and
  ability to more in-depth customize the LEDs is what puts SignalBar ahead." Mapped both surfaces:
  the gap was mostly UI truncation, not a protocol limit. · **affects:** agent + app · **risk:** low
  (additive; rides the existing `ledcontrol` cap, no new cap, no firmware path touched)
- **P1 (app-only, no agent change): continuous timing + full colour.**
  - Speed: the 3-chip Slow/Med/Fast (25/55/90) → a **continuous 1–100 slider** with a live readout,
    on all three cards (LIGHT / STRIP / SYSTEM RGB). The agent had always validated speed 1–100
    (`_validate_effect_body`); the UI was discarding ~97 steps.
  - Colour: hue-only → **hue + saturation** (`hsToRgb`/`rgbToHs` in `lib/ledColor.ts`) with a hex
    readout. Saturation 0 = white, so pastels/whites are finally reachable — the agent always
    accepted any {r,g,b}; the picker never sent them. Value stays owned by the brightness slider.
  - Strip `reapply()` now takes an explicit colour override so a hue/sat commit can't send the
    previous tick's colour on a tap.
- **P2 (additive agent params + app SHAPE controls): effect envelope shape.**
  - New optional body params on POST /api/leds/effect — `attack` (0–100, breathe/pulse rise
    fraction) and `duty` (1–99, strobe on-time %). Consumed by the single-LED software renderer
    (`_fx_frame`, new `_fx_env`); firmware strip effects and OpenRGB have no per-frame hook and
    ignore them. Both default to the former fixed behaviour when absent (purely additive).
  - Threaded end-to-end: validator (now a 7-tuple; both unpack sites updated) → `apply_led_effect`
    (folds shape into `params`, so it auto-persists + auto-surfaces in `active`) → `_fx_frame` →
    `_led_restore` (re-validates, junk dropped) → mock echo. New GET /api/leds `shape:true` flag =
    probe-and-appear so the app shows the SHAPE control only where the box supports it.
  - App: `RgbLedCard` grows a `SHAPE · ATTACK` / `SHAPE · DUTY` slider (single-LED card only —
    where the params actually act, never a dead control). `LedActive`/`LedsState`/`setLedEffect`
    gained the additive fields.
- **allowlist verification:** effect ids stay a frozen `_LED_EFFECTS` lookup; new params are
  range-checked-and-rejected (`_is_pct` / explicit 1–99), never sanitised; no new route, no
  `shell=True`, no path from client input; additive payload only (old app ↔ new agent verified via
  `test_protocol_parity`); no new cap (six-site rule not triggered — `ledcontrol` gates it).
- **verified how:** whole test suite (100 files) green incl. new `test_led_effects` cases
  (validator reject of bad attack/duty, `_fx_frame` observe-BOTH-states — strobe duty 90 ON vs 10
  OFF, breathe fast-attack brighter early than slow — and shape persist + junk-drop on restore).
  Web harness (`scripts/web-dev.sh`, mock box), controls PRESSED not just rendered: saturation →
  box stored `{182,239,255}` (a pastel the old picker couldn't make); continuous speed → box 85;
  strobe duty slider → box `duty:21`; breathe attack slider → box `attack:12`; all confirmed by
  re-reading GET /api/leds, not the echo. Ships in the next agent release after 2.9.116 (unreleased as of this entry).
- **NOT verified:** real hardware (harness-only, like the LED Studio ship); SYSTEM RGB (OpenRGB)
  card's new sliders not independently pressed in-harness (code-identical to the proven LIGHT card
  + tap flakiness) — eyeball on device.
- **follow-ons (see `📋 Planned` → SignalBar-style reactive LED modes):** reactive/ambient modes
  (perf+battery meter, playtime countdown, artwork ambient) and more shape knobs (tail/width for
  scanner/comet on the agent-rendered strip sweeps).

### LED strip stand-down — stop fighting Steam for the light bar — 2026-09-08
- **was:** owner-reported "light bar spazzing on the Steam machine" while a game ran and a
  download was in flight, LED set to rainbow · **affects:** agent (`agent/couchsided.py`)
- **Root cause (hardware-confirmed on `steam-machine`):** the rainbow was an agent-rendered
  `sequence` (not the firmware `rainbow` effect). Steam grabs the valve-leds bar for its own
  use during downloads, writing `multi_intensity` in the SAME `manual` mode we paint in; our
  ~30fps repaint fought it → the strip flickered rainbow↔black (a fast sysfs sample read
  all-black on ~half the ticks; `effect` stayed `manual` throughout).
- **Fix:** `_seq_render` reads back a canary node and STANDS DOWN when its paint stops
  surviving the inter-frame gap — stops writing, lets Steam own the bar, probes one node
  every `_SEQ_PROBE_INTERVAL`, resumes on a clean-probe streak. Hysteresis both ways;
  `None` readback degrades closed. No new client surface (fixed-literal attr on an
  allowlisted node). New pattern recorded in CONVENTIONS §1.
- **Verified:** `tests/test_led_standdown.py` (8 checks, both states) + a CI step; all four
  existing LED suites still green. In-vivo on `steam-machine`: journal shows
  `standing down` ↔ `resuming (strip free again)` tracking the download, flicker gone
  (~50% black → 24/24 clean). Ships in agent 2.9.106.

### Repo-wide audit — bugs fixed + dead code removed — 2026-08-16
- **was:** owner-directed "analyze the repo for simplification/optimization" ·
  **affects:** agent, installer, release scripts, tests, app
- **Four correctness bugs, all shipped:** `couchside allow-launchers` was a DEAD
  SWITCH writing a config nothing reads (#476); pre-auth `/api/pair/finish` 500'd
  on a non-object body, two edit sites, closes KI-020 (#475, agent 2.9.92);
  `test_steam_menus.py` asserted nothing via `or True` + an AST guard for the
  class (#474); release self-verification checked the key it had just signed
  with, so a wrong/rotated key would ship and fail on every box (#477).
- **−750 lines** of re-verified dead code (#478). The first pass at that list was
  mostly WRONG — it measured refs over agent source only and flagged three live
  test entrypoints; see the audit doc's methodology note.
- **Full findings + the deferred program** (~2,200 more lines identified, none
  executed): `docs/memory/project_repo-audit-2026-08.md`. Next up there, in order:
  the test harness killing the four-incompatible-`check()`-signatures trap
  (~−970), the CI shard matrix (~−450), app mechanical dedupe (~−490).


### Comms audit → installer security fixes + public Security & Privacy page — 2026-08-15
- **was:** owner-directed audit · **affects:** install.sh (CLI, banner, firewall), couchside.tv
- **Merged #469:** `couchside new-token` (token rotation = the only revocation; one shared
  token per box, no per-device identity), `couchside tls on|off|status` (status reads the live
  /api/ping advert), KI-022 closed (banner QR-only by default, `--show-token` for the literal),
  firewall opens the TLS port (ufw box + agent ≥ 2.9.88 otherwise advertises a blocked 8788 and
  the auto-pinned app fails closed into "box offline"). Pins mutation-checked in
  tests/test_installer_cli.sh.
- **Site (ets3d e201cc6):** /security/ rewritten as the technical page — transport + pin model
  incl. the TOFU auto-upgrade caveat, pairing, revocation, discovery disclosure, the exact
  outbound-connection table, "what the token actually grants" (virtual keyboard honesty), an
  explicit "what this does NOT protect against" section, verify-yourself commands. Dismissible
  landing banner links to it. Deploy pending the signed installer republish (release-agent.sh).
- **Backlog spawned:** per-device tokens (revoke one phone without rotating all).

### Update-completion false-negative fixed — browser-verified 2026-08-13 (SteamOS Steam Machine)
- **was:** P2 (owner-reported 2026-08-13) · **affects:** agent on-box `/update` page + app
  `AgentUpdateBanner` · **branch:** `claude/bold-kilby-b2a611`
- **The bug:** on a slow-restarting box (steamdeck@10.1.1.34) the agent updated 2.9.83 → 2.9.86
  successfully, but the on-box progress page said "Update didn't finish. The box is still running
  2.9.83." The poller declared a HARD FAILURE at `same>=STALL` (90 ticks ≈ 3 min of the old agent
  still answering) and then STOPPED polling — so a slow restart (real-mode ~6s CEC probe + Steam
  log watchers + the install phase) tripped it and the page never saw the new version arrive.
- **The fix:** success (version changed) is now the ONLY terminal state; restarting + installing
  are non-terminal and NEVER declare failure. Extracted pure `updDecide()`; `STUCK` 90→300 ticks
  (~10 min) and its hint is a SOFT recovery message while polling continues, so a late success
  flips to "Updated". App banner confirm loop 40→120 iters (~6 min). No VERSION bump (page-only).
- **Verified:** node-exec unit test of both states + LIVE browser repro of the exact sequence
  (same-version → restarting → success), screenshot of green "Updated / Now running 2.9.86.".
  NOT re-run on the real steamdeck yet — owner to confirm at next agent bump.

### Direct-edition licensing — off-store unlock via signed key (2026-09-22)
- **was:** owner ask (de-Googled-Android fan can't use Play/App Store, wants to pay; leak fear
  about handing out an unlocked APK) · **affects:** app, tooling · **branch/PR:**
  `claude/direct-edition-licensing`
- **What:** a `direct` build (`EXPO_PUBLIC_DIRECT=1`, EAS `direct` profile, Android APK) ships
  **locked** and unlocks only against an **offline-verified Ed25519 license key** the maintainer
  signs. A leaked direct APK grants nothing; only a valid, buyer-stamped key does. Store builds
  are untouched (redeem UI gated on `IS_DIRECT_BUILD`, so App/Play stay IAP-only — no
  anti-steering surface).
- **The load-bearing gotcha:** `revalidateWithStore()` fail-opens to `purchased` when the store
  is unreachable (so self-compiled builds aren't locked out). An off-store APK has no reachable
  store *by definition*, so a guard `if (IS_DIRECT_BUILD) return local;` runs BEFORE any fail-open
  — otherwise the sideloaded APK would unlock for anyone. Pinned by
  `app/lib/__tests__/entitlementDirect.test.ts` (source-scan, since `entitlement.ts` imports RN).
- **Code:** `app/lib/license.ts` (pure, node-forge Ed25519 verify, baked-in public key) ·
  `entitlement.ts` (`IS_DIRECT_BUILD`, `redeemLicenseKey`, `getLicenseeName`, license checked
  before the trial clock, re-verified every read) · `EntitlementContext.redeemLicense` ·
  `components/LicenseRedeemCard.tsx` · `setup.tsx` + `Paywall.tsx` swap Buy/Restore for the card ·
  `eas.json` `direct` profile. The offline signing CLI + issuer webhook live in the PRIVATE
  `couchside-licensing` repo (kept out of this public repo).
- **Keys:** private key OFFLINE at `~/.config/couchside/license-ed25519.key`; public key baked in
  `license.ts`. Full reference + license-manager (Polar/Lemon Squeezy webhook) wiring live in
  the PRIVATE `couchside-licensing` repo.
- **Verified:** `license.test.ts` (8) proves node-`crypto` sign ↔ node-forge verify interop,
  tamper/wrong-key/malformed all rejected, production key rejects throwaway tokens. A real
  production-signed token verifies through the app's own code path. Web harness (direct build,
  BOTH directions **pressed, not just rendered**): valid key → "Unlocked / Licensed to Harness
  Test", persists across reload; tampered key → "This key isn't valid", stays on trial.
  **NOT yet verified:** node-forge Ed25519 in Hermes on-device; full redeem on a real `direct`
  APK across a cold start (both flagged in the doc §9).

### Couch Mode gamescope-session filename fix — VERIFIED on hardware 2026-08-10 (Legion Go S)
- **was:** P2 (owner-reported 2026-08-10) · **affects:** agent · **branch/PR:**
  `claude/couchmode-gamescope-session-detect` → #432
- **The bug:** the agent hardcoded `GAMESCOPE_SESSION_FILE = "gamescope-session.desktop"`; a
  Legion Go S (SteamOS 3.8.16, 10.1.1.195) ships the Game Mode session as
  `gamescope-wayland.desktop`, so `_couchmode_platform_ok()` refused a box literally in Game
  Mode → `couchmode:false` → `bigpicture:true` → the app showed a Big Picture button instead of
  the Game Mode couch control. Diagnosed live: `/api/displays` 404, caps
  `couchmode:false`/`bigpicture:true`, session files carried the wayland name; tools + outputs
  passed. (Also surfaced that caps are a boot-time snapshot — a restart re-runs `set_caps`.)
- **Detection:** `_GAMESCOPE_SESSION_FILES` set the gate accepts (Legion Go S fixture + control
  in `tests/test_couchmode_gate.py`).
- **Write path:** new `_gamescope_session_for_autologin()` (mirror of
  `_desktop_session_for_autologin()`) resolves the box's real gamescope session name, threaded
  through `session_default_arm`/`set`/`get`/`_migrate_dropin_into_config`; the steamosctl arg
  derives from `mode`, not `target`, so a resolved wayland name can't mislabel a request.
  Degrades closed. Coverage in `tests/test_session_default.py`.
- **HARDWARE-VERIFIED (owner, 2026-08-10):** on the real Legion Go S the Game Mode button now
  shows correctly and session switching works.

### Install a game you own but have not downloaded — BUILT 2026-08-08 (agent 2.9.73 + app)
- **was:** P2 Planned (owner ask 2026-08-07) · **affects:** agent + app · the design record
  and the Problem-1 spike are under the Planned section above (kept for history)
- **The owned-but-uninstalled library is enumerable with NO Steam API key** — the agent lists
  digit-named subdirs of `appcache/librarycache/` MINUS installed MINUS tools
  (`_installable_appids`, degrades closed). Hardware-verified on bazzite: 1104 owned-uninstalled
  vs 12 installed, installed ∩ installable = 0.
- **The install is gated on that set.** `install:<appid>` in `_launcher_argv` (mirrors
  `stream:<appid>`) validates the appid against `_installable_appids()` then hands the fixed
  `steam://install/<appid>` to Steam — reuses the existing launch fire path, no new POST route,
  no client string on the command line. A non-owned/non-digit appid is 404, nothing runs.
- **App:** a cap-gated ("Not installed") Launch section; appids from `/api/steam/installable`,
  art from the box's existing cover endpoint, name + type from Valve's KEYLESS store appdetails
  app-side (same opt-in + host as compat lookups, `type=game` drops the tools/DLC the art cache
  overcounts). New cap `steaminstall` (six sites). Verified end-to-end in the harness: tile
  press → `POST /api/launchers/install:400 → 200`.
- **Phase 3 — behavior verified on hardware + honest feedback (2026-08-08):** fired real
  installs on bazzite — `steam://install/<appid>` pops Steam's install PROMPT on the box's
  screen; the download only starts once someone APPROVES it there (a controller, or the phone's
  own Pad), then it flows to `/api/downloads` → the Downloads list. So it is NOT one-tap-to-
  download; the app copy now says "approve on your box's screen", a tapped tile shows
  "Approve on box…", and a game the box is downloading drops out of "Not installed".
- **Not verified:** completing a real `steam://install` to 100% on the box (test cancelled to
  save bandwidth) and in-browser store name-resolution (browser CORS; native fetch on device is
  fine, like compat lookups). Ledger [[steam-owned-library-enumeration]].

### Per-game controller themes + in-controller switcher — SHIPPED 2.9.40 → 2.9.42
- **was:** P3 Planned (owner ask 2026-08-07) · **affects:** app only (agent already
  reports the running appid — no new telemetry)
- **Shipped both stores as 2.9.42** (iOS build 150 / Play vc 89, 2026-08-08): 35 themes,
  each a frozen app-internal accent+backdrop keyed by `ThemeKey`; Off/Auto/<theme> picker
  in Setup; **Auto** maps the running appid → theme (Vampire Survivors → dark-gothic,
  Megabonk → bonk). An in-controller 🎨 switcher (a `padLayout` chrome node + dropdown)
  re-skins mid-play. Contract that keeps WCAG: a theme moves ONLY accent/face-tint/backdrop,
  never text/card/bg tokens; `gameTheme.test.ts` GUARD asserts it.
- **The one that bit:** `GameBackdrop` used `<ImageBackground>` → on native the art filled
  only a top band (harness showed it full-screen — the harness lied). Fix = bare
  `<Image absoluteFill cover>`. Held the release (pulled iOS from review, halted Play),
  rebuilt, **device-verified** on the owner's iPhone 2026-08-08. Full spec:
  `docs/memory/project_game-themes.md`; ledger [[game-themes-shipped]].

### Vertical MOVE: one-handed portrait movement mode — SHIPPED 2.9.39
- **was:** P2 Planned (owner ask 2026-08-07) · **affects:** app only
- One-handed portrait movement layout: a giant left-thumb `FloatingStick` zone + a small
  right cluster, immersive with 🔒 LOCK / EXIT, gated to appear only while a game runs on
  the box. Extended the immersive gate to portrait for the first time. Shipped in 2.9.39,
  verified on the owner's Razr. Full spec: `docs/memory/project_vertical-move-mode.md`.

### Movement mode: landscape one-big-thumb-zone for Vampire-Survivors-likes — SHIPPED 2.9.38
- **was:** P2 Planned (owner ask 2026-08-07) · **affects:** app only · reused `FloatingStick`
  + `lib/padLayout.ts` wholesale
- A second `padLayout` table where the d-pad is unused during play, so the left stick can be
  huge — a SEPARATE MODE, not a change to the default pad. Toggled from the landscape chrome
  row (swaps the table in place; WS/uinput untouched). Analog stick output (`{t:'s'}`), NOT
  the discrete swipe surface. Shipped 2.9.38 alongside the iOS back-swipe fix. Full spec:
  `docs/memory/project_movement-mode.md`.

### Landscape Pad = full-screen controller — BUILT 2026-08-07, awaiting device pass
- **was:** P1 (clipped + overlapping, owner screenshot 2026-08-07) · **affects:** app only
- Built to `docs/memory/project_landscape-pad.md`: pure `lib/padLayout.ts` (absolute
  table, U = 1% of usable short axis, computed hit-rect expansion, refuse-below-floor),
  `components/LandscapePad.tsx` (floating-origin sticks, angular d-pad, slide-within-layer
  face cluster, LOCK + EXIT), `lib/immersive.ts` store hiding tab bar / BoxSwitcher /
  pill / mode row. Same PadScreen, no route change — WS/uinput untouched by rotation.
- **Open-questions answered:** tab bar hides via tabBarStyle from a store (not a separate
  route — that churns the uinput device, KI-053); lock is session-only, released on
  blur/unmount by the fixed useLockOrientation cleanup.
- **Spec deviations (arithmetic, documented at the constants):** short-axis floor 326
  not 340 (binding control is the d-pad sector on HIT rects; 340 would refuse a Galaxy
  S21); EXIT moat 26U (= >=100dp on every real device, asserted separately; flat 100dp
  is unsatisfiable at the 16:9 floor).
- Proven: 24 layout tests x 12 devices x notch left/right; wire-level press-through in
  the harness via a pong-answering fake WebSocket (all PanResponder surfaces + lock/exit
  + rotate round-trip). NOT yet: the eight Pressable buttons on a device (onPressIn is
  mouse-dead on RNW — same as shipped portrait), real rotation, Android nav bar
  (expo-navigation-bar deliberately not added; layout is inset-correct without it).


### Steam Deck install fix + Windows units fix — SHIPPED in agent 2.9.71 / 0.4.5-win

**shipped:** 2026-08-06
**verified:** end to end, at the thing users actually download

Both fixes were written, merged, and still reached NOBODY until a signed agent
release was cut — the whole point of this entry. Now published:

- `agent-version.txt` 2.9.70 -> **2.9.71**, `agent-version-win.txt` 0.4.4-win ->
  **0.4.5-win**, asset `updated_at` moved off 2026-08-01, proving a real upload.
- `https://couchside.tv/install.sh` now contains the SteamOS fallback (6 hits,
  was 0). A fresh Steam Deck install no longer dies partway through.
- The published Windows agent carries `log_only`, so the phantom yellow
  `couchside-agent inactive/not-found` is gone.

**Three traps this cost time on, all banked to memory (shipped-2.9.71):**
1. **A same-version republish reaches nobody.** The Windows fix was about to ship
   as 0.4.4-win — already published — so every install would have compared
   versions, seen no change, and never updated. Diff the published asset's
   CONTENT, not its version string. Bumped to 0.4.5-win.
2. **`browser_download_url` serves stale bytes.** Verify through the API and
   check `updated_at` moved.
3. **The changelog gate is `agent/CHANGELOG.md`**, not the repo root, and it
   fires AFTER signing — so the failure looks late.

Ordering rule: `sync-installer.mjs` fetches install.sh FROM THE SIGNED RELEASE,
so running it before `release-agent.sh` re-copies the old installer, reports
"verified", and changes nothing. That happened on the first attempt.

Website updates page carries the 2.9.71 / 0.4.5-win entries.

### Display-manager detection: plasmalogin + fail-closed session backend — agent 2.9.66 (PR pending)
- **priority:** P1 (blocked the queued "Boots into" release on plasmalogin boxes) · **risk:**
  medium · **affects:** agent + install.sh · **depends_on:** none
- The agent proved "SDDM is in charge" by probing for a sudoers grant `install.sh` wrote
  unconditionally — a plasmalogin box (CachyOS deckify today; Bazzite as KDE migrates)
  advertised `{"available": true, "backend": "sddm", "mode": "unknown"}` and wrote into
  `/etc/sddm.conf.d`, which does not exist there. Verified on real hardware (ASUS G14,
  CachyOS, 10.7.1.92) before and after.
- Backend now requires a DETECTED manager (display-manager.service symlink); the
  dm-is-None → sddm-grant fallback is gone. plasmalogin joins `_KNOWN_DMS`; conf dir,
  drop-in and restart unit derive from the frozen `_DM_CONF_DIRS` table. Mode read
  reproduces the manager's own merge order (conf.d alphabetical, last `Session=` wins) —
  fixes mode:"unknown" on boxes never configured through Couchside. greetd dispatch in
  `session_default_set` RESTORED (lost in the 2.9.65 getter fix). `restart-session`
  retargets to the detected manager at startup and is removed without a matching grant.
  `install.sh` allowlists the detected manager (sddm|plasmalogin) before it touches
  config.json or sudoers.
- Both directions verified live: CachyOS (old grants) now fails closed end-to-end over
  HTTP; Bazzite/SDDM unchanged (`backend "sddm", mode "desktop"`, stock action kept).
  Fixtures in tests are verbatim from both boxes.

### Couchside Player — a media-player tile, phone-driven — SHIPPED 2026-07-28 (agent 2.9.64)
- **priority:** P1 · **risk:** medium · **affects:** new box program + agent + app ·
  **depends_on:** none
- **Full spec: `docs/memory/project_media-player.md`.** Read it first — the measured Phase 0
  results, the allowlist tiers and the screensaver-pattern lessons are all there.
- **Requested by owner 2026-07-27**, with the shape called explicitly: a custom Linux program
  registered as a non-Steam app, "to make sure we are not just patching something quickly
  together". That instinct matches the pattern the repo already ships for
  `Couchside Screensaver` (`agent/couchsided.py:2028`).
- **Why it is worth building, in one line:** TV pad mode already proved a website will never
  draw a focus ring for us. Friendly's real trick is that the *app* is the navigation layer
  and the browser is only a video surface — the phone sends a deep link and the box opens at
  the title, so the tile grid is never navigated at all.
- **Shape:** a `Couchside` tile (python3 stdlib) that spawns Chrome as a child and drives it
  over CDP — real `<video>` state, real seek, its own hub page with a focus model we control.
  Not a browser engine: Widevine decides that, and Electron/castlabs has open Netflix
  breakage on Bazzite while Chrome plays these services on the owner's box today.
- **Phase 0 spike PASSED on hardware 2026-07-27** (bazzite 10.1.1.60, agent 2.9.60):
  CDP reachable through the flatpak sandbox (`Chrome/150.0.7871.186`); Widevine
  **GRANTED**, `HW_SECURE_ALL` **DENIED** so the **720p L3 ceiling is confirmed, not assumed**;
  a control Widevine stream **played with CDP attached** (`currentTime 1.224/60`);
  `navigator.webdriver` false and no browser-wall on max/netflix/hulu.
- **Two traps banked:** `--ozone-platform=wayland` is REQUIRED when spawning from a
  non-graphical parent (else `Missing X server or $DISPLAY` and Chrome dies before binding the
  debug port); and Chrome's DevTools HTTP endpoint ignores `Connection: close`, so reading to
  EOF times out *after* the body arrived and reads as "CDP unreachable".
- **ALLOWLIST — three tiers, only two ship on by default.** (1) frozen service table, client
  sends `service_id` only; (2) deep links where the *path* is checked against that service's
  own regex and the host is never client-supplied; (3) a free URL bar behind a box-side flag
  that ships OFF. CDP is an RCE primitive — random loopback port, never proxied through a LAN
  route, and the phone sends op ids that the player maps to CDP calls it constructs itself.
- **Phase 0b ALSO PASSED, in Game Mode, same day.** A wrapper tile that Steam launches and
  which spawns Chrome as a child **does** surface under gamescope — **screen-capture proven**,
  Widevine playing fullscreen 1920x1080 with our own page's banner over it. And Steam's
  process-group kill **reaps the flatpak Chrome cleanly**: 0 chrome processes, 0 flatpak
  instances, 0 wrapper, CDP port closed.
- **THE BACKEND TRAP (the finding that would have sunk Phase 1):** the Chrome ozone backend is
  the exact inverse between sessions and cannot be hardcoded. Game Mode gives `DISPLAY=:1` with
  **no** `WAYLAND_DISPLAY` (needs `--ozone-platform=x11`); the desktop, spawned from a
  non-graphical parent, gives Wayland with no xauth (needs `--ozone-platform=wayland`). Wrong
  either way and Chrome exits rc=1 before binding the debug port. Both were hit for real.
- **CORRECTED:** the tile is **NOT** picked up by the agent's running-game detection, so
  `NowPlayingCard` / `stop_running_game` do **not** come for free — matches the ROADMAP's own
  prior "no running app for a Steam-launched shortcut" measurement. The player reports its own
  state and ships its own stop. Budget it in Phase 2.
- **LANDMINE:** `_ss_appid()` anchors on the literal `couchside/Couchside`, which a tile at
  `~/.local/opt/couchside/Couchside Player` would also match — silently breaking the
  screensaver's launch. Keep a distinct directory or tighten that anchor first.
- **Prior art surveyed, nothing does this:** StreamingServiceLauncher (MIT), ElectronPlayer
  (MIT but archived — its maintainer hit exactly the Electron+Widevine treadmill we avoid),
  Igalia Cog (MIT, no Widevine), Aura browser (GPL, cannot ingest), ValvePython/vdf + BoilR
  (MIT, the `shortcuts.vdf` and cover-art references). All of them put the catalog on the box;
  none makes the phone the navigation layer. Details in the spec's §6b.
- **Reconciled against the real product 2026-07-27** (the Mac App Store listing was read, not
  just the owner's screenshots — see the spec's §1b). Two changes: **cross-service search is
  promoted** out of "later" to its own phase, because it is what makes a hub beat six tiles and
  it is genuinely better on a phone than on a TV (you type on a phone); and **visual controls**
  (brightness/contrast/saturation) join Phase 4, being one injected CSS filter once CDP exists.
  **Explicitly NOT copied:** Picture-in-Picture and window transparency (they exist because
  Friendly's premise is multitasking on a Mac you are sitting at — irrelevant ten feet from a
  TV) and the bundled VPN. **The ad blocker is DECIDED — NO** (owner, 2026-07-27, see
  `DECISIONS.md`): not for YouTube, not as a toggle, not as a user-supplied list. Written down
  as a refusal precisely because CDP makes it trivial — injection capability is not a licence
  to inject.
- **Phase 1 SHIPPED on the branch 2026-07-27** — `agent/couchside-player.sh`, branded grid art,
  and `tests/test_player_tile.py` (20 checks in CI). **Live-verified in Game Mode:** registered
  via `steamos-add-to-steam` (appid 3442312991), launched by `steam://rungameid`, auto-picked
  `--ozone-platform=x11` from the session, Hulu fullscreen and chromeless (screen-captured),
  CDP live on loopback; `SIGTERM` to the pidfile pid left 0 chrome / 0 flatpak / 0 tile and
  cleaned both runtime files. Deep-link patterns ship **empty except `max`** — the only shape
  actually observed — so an unverified guess can never become a live link.
- **Phase 2 SHIPPED on the branch 2026-07-27** — `player` cap at all five edit sites,
  `GET /api/player` (probe-and-appear) + `POST /api/player` (`op: open|close`), and
  `tests/test_player_api.py` (44 checks in CI, driving a real Handler with stub `steam` /
  `steamos-add-to-steam` binaries that log, so "refused" and "nothing ran" are separate
  observations). **The service table stays in the tile** — the agent validates by asking it, so
  there is one copy and the validator is the code that runs. **Live-verified:** `caps.player`
  true, unauth 401, unknown service and bad path both 404 with nothing written or launched,
  `open netflix` → Netflix on the TV (screen-captured), `close` → 15 Chrome processes → 0.
- **Two corrections banked.** (1) The "0 Chrome" checks in Phases 0b/1 used
  `/app/bin/chrome`, which never matches — the real argv is `/app/extra/chrome`. Re-measured
  with a control (15 → 0). (2) **Steam relaunches the tile by itself** after a return to Game
  Mode, so `running` can be true with no API call behind it; the app must treat tile state as
  observed, not as what was last commanded.
- **Phase 3 SHIPPED on the branch 2026-07-27** — Watch tab (`app/app/(tabs)/watch.tsx`),
  cap-gated on `player === true` (opt-in, unlike the other tabs: undefined means an agent with
  no player routes at all, so the tab would lead nowhere). Service grid, now-playing + Stop,
  and a paste-a-link field that splits a URL into (service, path) using the **box's** host
  table — the app carries no copy of the service list, only a display-name map with a
  title-cased fallback so a newer agent's services still render. `service_urls` was ADDED to
  `/api/player` for this (new field; the existing `services` shape is untouched).
  **Harness-verified by pressing every control:** tile tap opens and highlights; a bad link
  shows the hint and leaves Send disabled; a good link reads "Opens on Max at that title" and
  sends with the path; Stop clears the strip and the box reports `running=false`. No console
  errors; 375px layout clean.
- **Share-sheet intake DEFERRED to its own slice** — it needs an iOS share extension (native
  target + config plugin) and Android intent filters, which the web harness cannot exercise, so
  it would ship unverified. The paste field covers the need meanwhile. Note for that slice:
  `useURL()` is deprecated in Expo SDK 57; use `useLinkingURL()`.
- **Phase 4 BUILT but NOT live-verified 2026-07-27.** Agent CDP client + transport ops
  (play/pause/playpause/mute/seek/picture), `playback` added to `GET /api/player`, transport UI
  in the Watch panel. 81 unit checks, mutation-checked (replacing the frozen seek constant with
  an interpolated one fails the suite), UI exercised in the harness by pressing.
- **Phase 4 LIVE-VERIFIED in Game Mode 2026-07-27.** Against Twitch's autoplaying stream:
  state read `{"playing": true, "position": 35.38, "title": "Twitch"}`; `pause` → playing
  false; `play` → playing true; `seek +10` moved position `0 → 10` (delta exactly 10.0s);
  `picture brightness=1.5` produced `brightness(1.5) contrast(1) saturate(1)` on the element.
  Screen-captured. Both directions of play/pause observed.
- **The blocker was the SESSION, and my first diagnosis of it was WRONG.** It was recorded as
  "CDP evaluates in the wrong context"; a ten-experiment pass falsified that, and the Game Mode
  re-run settled it. Chrome under that particular Plasma desktop session would not navigate
  **anywhere** — ruled out: our client, `Runtime.enable`, target selection, the profile, the
  tile/agent (plain `flatpak run` failed identically), network (a loopback URL also blanked),
  and app-mode (a normal window failed too). Nothing in our code was wrong. **Consequence: the
  desktop session is an unreliable place to test the player — do live checks in Game Mode.**
- **Probe note:** YouTube's home page is autoplay-gated (`duration: 0`, ops return ok while
  `playing` stays false) and Pluto TV's landing page has no `<video>` until a channel is picked.
  Twitch's front page autoplays; use it.
- **Phase 5 SHIPPED 2026-07-27 as ON-BOX SEARCH ONLY** (owner decision: no metadata source, no
  API key, no cloud). The phone sends text; the box opens that service's own search results, so
  nobody types a title on a TV. The "LAN-only, no accounts" promise is untouched. TMDB-style
  "who has this title" was declined — bundled key is extractable, a couchside.tv proxy makes
  search depend on a server, bring-your-own-key ships unused.
- **The query is free text, so it gets deep-link-tier care.** The tile owns the table and the
  encoder: structure is REJECTED (empty, whitespace-only, >80 bytes, control bytes), the rest is
  percent-encoded byte-wise. Round-trip tested: `Amélie`, `千と千尋`, `rick & morty`, `a+b`,
  `100% cotton` all decode back exactly, and `& # ? / " '` cannot survive unencoded.
- **Two silent encoder bugs caught by that test:** `[:print:]` rejects every byte ≥ 0x80 under
  `LC_ALL=C` (so no non-English title could be searched), and `printf "'$c"` sign-extends those
  bytes (`Amélie` → `%FFFFFFFFFFFFFFC3`). Neither is visible by eyeballing a URL.
- **Only VERIFIED search URLs ship** — youtube/netflix/twitch/crunchyroll; everything else
  refuses a query. Live in Game Mode: YouTube and Twitch titled `"the bear - …"`, Crunchyroll
  **41 query hits in the page text** (a generic title was not accepted as proof). **Netflix
  redirects to `/login` when signed out** — normal Netflix behaviour for any of its URLs, not a
  bad search URL; re-check on a signed-in profile.
- **Real fix banked meanwhile:** switching services while the tile ran relaunched Chrome against
  a profile the dying instance still owned, so `flatpak run` deferred to it and the new
  debugging port never bound. The tile now waits for `SingletonLock` to clear.
- **Also fixed:** `player_info()`'s mock branch returned a narrower shape than the real one, so
  the harness rendered no transport at all. A test now asserts both branches return the SAME
  keys — a narrow mock is how a UI gets built against a payload the box never sends.
- **Phase 6 SHIPPED 2026-07-27 — the hub page closes the loop on TV pad mode.** That mode was
  demoted to opt-in because a browser tile grid has no focus model for a d-pad step to land on.
  The tile now writes its OWN page (a `file://` grid inside the browser profile, every href from
  the frozen table, display names via a label map that is explicitly not an allowlist). Live in
  Game Mode: 14 tiles, first focused on load, arrow keys walked the grid to `Apple TV+` with the
  ring in brand green — screen-captured. It covers the case the phone does not: opening the tile
  from the Steam library with a controller in hand.
- **Recents are phone-side** (`app/lib/watchRecents.ts`), never box state — `shortcuts.vdf` is
  rewritten by Steam, and history is per-person, not per-box. Harness-verified.
- **Hidden end-to-end on a box without the player — measured, not assumed.** With the box forced
  to report `caps.player: false`, the whole `GAMES | WATCH` row vanished along with every Watch
  element, and Launch reverted to the plain games list. (`GET /api/player` 404s and the cap is
  false when the tile is absent — both already covered by tests.) First sample was taken
  mid-render and still showed the row; one sample of a React tree is not a measurement.
- **PLAYER PROJECT COMPLETE — phases 0–6.** Remaining follow-ups are small and listed in the
  spec: Netflix search on a signed-in profile, search URLs for the other ten services, and
  share-sheet intake (deferred, needs a device build).

- **SHIPPED 2026-07-28 in agent 2.9.64 (#309)**, explicitly as an early, opt-in add-on.
  Installed only when asked for (`--player` or the installer prompt); a box that never asks
  is unchanged and the app hides the feature entirely. Known rough edges shipped WITH it in
  the release notes rather than discovered by users: streaming sites still need the trackpad
  because they do not let a remote move a highlight, and switching services can leave the TV
  on the previous screen.

### On-box pairing tutorial (auto-plays after install) — SHIPPED
- **priority:** P1 · **risk:** low · **affects:** agent + installer · **depends_on:** none
- **Full spec: `docs/memory/project_pairing-tutorial.md`.** Read it first — the mechanisms and
  the file:line anchors are already recorded, do not re-derive them.
- The installer's last act on a **fresh** install is to open the box's own screen full-screen
  with a short animated tutorial (open the app → Setup → Scan → tap this box), which then
  swaps itself into the live 6-digit PIN the moment the phone starts pairing. Targets the
  measured funnel gap: ~9–15 app downloads in the first six days after launch, ~0 boxes paired.
- **Cheap because it is mostly assembly.** `/pair` already renders two states and is already
  double-gated (loopback peer + Host header); `render_pin_page` already polls
  `/api/pair/status`; `couchside-pair` already opens the page full-screen in Game Mode and on
  desktop; `install.sh` already runs as the desktop user and already has a fresh-token signal
  at `:602-609` to gate the auto-open so update runs stay quiet. **No new route, no new
  network surface, no app release.**
- Scope fixed with the owner: **box TV only**, **inline CSS/SVG animation — not a GIF** (the
  repo's GIFs are 3.9–5.9 MB; the whole agent is 539 KB of stdlib Python), **PIN flow only**.
  The QR is **kept** alongside the steps — the Steam tile's documented job is re-showing it.
- **The one unproven thing:** whether Steam's built-in CEF browser renders CSS `@keyframes` and
  inline `<svg>`. Probe that with a throwaway page before writing the real one. Everything else
  in the design was read from source; this was not.
- Verify on the real box via `/api/screen/frame` in **both** Game Mode and desktop, observing
  **both** states (idle tutorial and the reload-into-PIN handoff), plus a re-run on an
  already-paired box that must pop nothing.

- **ALREADY BUILT** — discovered 2026-07-27 while planning it: the step strip with inline
  CSS `@keyframes`, the `/api/pair/status` poll-and-reload handoff, and install.sh's
  `FRESH_TOKEN` gate plus `--no-open` all exist, with `tests/test_pair_page.py` covering them.
  The spec had gone stale against the code. Lesson worth keeping: check the source before
  planning a build, not just the roadmap.

### "Check for app update" in Setup > Account — SHIPPED
- **priority:** P3 · **risk:** low · **affects:** app + website · **depends_on:** none
- **Requested by owner 2026-07-22.** Next to the existing agent-update banner in
  Setup > Account, a control that tells the user whether a newer MOBILE CLIENT exists and
  links to the store listing. Today only the box agent has an update check; the app can't
  tell you it's stale.
- **No agent involvement.** Simplest cross-platform source: a tiny signed-ish JSON on
  couchside.tv (e.g. `app-version.json` = `{"ios":"2.9.21","android_vc":55,"min_ios":...}`),
  written by the release process which already knows these numbers. App fetches it, compares
  to `expo-application` nativeApplicationVersion / nativeBuildVersion, shows
  "Update available" + a deep link to the App Store / Play listing.
  - iOS alternative: `https://itunes.apple.com/lookup?bundleId=...` returns the live App
    Store version with no infra, but it is Apple-hosted and only covers iOS. Play has no
    public version endpoint, so the couchside.tv JSON is the portable answer and keeps both
    platforms on one code path.
- **Privacy:** the check is an anonymous GET of a public version file — no box, no token, no
  user data — matching the agent-update check's privacy stance. Keep it that way; never
  send anything identifying.
- **Traps:** `Constants.nativeBuildVersion` typechecks but does not exist — use
  `expo-application` ([[expo-sdk57-api-traps]]). Read the store version BACK / test the
  compare in both directions (newer AND same) before trusting the banner.

- **SHIPPED** as `app/lib/appUpdate.ts` + `components/AppUpdateRow.tsx` — the
  "App update available — 2.9.30" row in Setup > Account. Android reads
  couchside.tv/app-version.json (Google has no public version API); iOS queries Apple's
  lookup directly. Manual only, and the copy says so: nothing about the user or their box
  is sent.


### App Store listing revamp + fresh screenshots — SHIPPED 2026-07-24 (app 2.9.23)
- **priority:** P1 · **risk:** medium (public listing; App Review 2.3.1 + licensing) · **affects:**
  store metadata + assets only · **depends_on:** build-target decision
- **Recon + plan done 2026-07-23.** Live listing (id 6786884115, v2.9.21) fetched for real: copy +
  screenshots are **build-65 / 2.9.12-era** and show none of the reactor skin, TV control, gaming/
  battery cards, Fleet, or PIN pairing. Also found a **live licensing violation** ("The whole
  project — app and agent — is open source" — app is source-available, not open source).
- Full plan (shot-list, copy draft, Apple 2026 spec, iOS-Simulator capture method, open decisions)
  in `docs/memory/project_appstore-revamp.md`.
- **Gating decisions before generating:** (1) does the copy cross the TV-marketing lockstep line
  now; (2) shoot against live 2.9.21 vs cut a fresh release off main first; (3) stage a real box for
  the Launch cover-art hero. Nothing published without maintainer go-ahead (public content).
- **DONE 2026-07-24 with app 2.9.23.** Both store descriptions rewritten (TV control,
  Fleet, battery, PIN pairing added), the **licensing violation FIXED** ("open-source
  agent, source-available app"), and iOS + iPad screenshots pushed to BOTH stores
  (7 phone + 5 tablet), verified by reading the listings back rather than trusting the
  upload's exit code. Capture method that produced them: iPhone 17 Pro Max / iPad Pro
  13" Simulator + deep-link pair + simctl + PIL bezel/caption, BETA badge painted out.


### 2026-07-27 — Release 2.9.30 (app 2.9.30 / agent 2.9.60) + three security fixes
- **Shipped:** iOS build 99 submitted to App Store review; Android versionCode 66 LIVE on
  Play production; agent 2.9.60 published as signed release assets. Tag `v2.9.30`.
- **App:** in-app QR pairing scanner (hardware-verified); "Boots into" card (Game Mode /
  Desktop / Last used); non-Steam shortcuts in Launch; one-flick-one-step swipe; TV mode
  demoted to off-by-default beta; Display / Audio readout card on Console.
- **Agent:** boot session default; display + audio probes (gamescopectl / kscreen-doctor /
  DRM+EDID, HDR and VRR reported as STATE not capability); flatpak update completion via
  the update PROCESS rather than a count an EOL runtime pins above zero (KI-036).
- **Security, all found by adversarial review rather than by failure:**
  - **KI-033** — `isValidLanIp` accepted `010.1.1.5` as private while `inet_aton` resolves
    it to the PUBLIC 8.1.1.5. Guarded an unauthenticated ping response that becomes a
    bearer-token destination. Rule moved to import-free `lib/lanIp.ts` with a corpus.
  - **KI-034** — `DeepLink` accepted ANY host, so `couchside://setup?host=evil.com` added a
    public box and the app beaconed the token to it. Now behind `parsePairLink`, plus a
    choke-point gate inside `addBox` so future callers start closed.
  - **KI-035** — `arrayBuffer()` with no cap on screen frames and album art; a huge body
    was buffered whole then base64-amplified. Capped both sides.
  - **KI-037** — every agent update restarted Decky Loader, reloading every OTHER plugin
    the user has. Now skipped unless our panel actually changed. Surfaced by a user report
    of an unrelated plugin at 27 GiB "right after updating your app" — not our leak, but
    our restart is what made another plugin's growth look like ours.
- **Process:** `release-agent.sh` now states which AGENT version it publishes onto which
  APP release tag, and warns on a same-version republish — the tag/version mismatch had
  caused a stale publish. Store notes for both stores were stale ("New in 2.9.29") and
  were rewritten; Play gets its own 500-char file.


### Launch non-Steam shortcuts from the phone (Netflix, Hulu, EmuDeck, …)
- **priority:** P1 · **risk:** low · **affects:** agent + app · **depends_on:** none
- **SHIPPED 2026-07-26** — kept here as the record of what it fixed.
- On SteamOS/Bazzite, `shortcuts.vdf` is how EVERYTHING that is not a Steam game
  reaches the TV: Bazzite's own `ujust get-media-app` registers Netflix/Hulu/Disney+/
  Max/Prime Video there, EmuDeck registers its launchers there, and this agent
  registers its own pairing and screensaver tiles there.
- **MEASURED on the maintainer's Bazzite box:** `/api/launchers` returned **5** entries
  (all installed Steam games) while `shortcuts.vdf` held **32**. Every streaming service
  on the machine was unlaunchable from the phone. After the change: **36 launchers,
  5 steam + 31 shortcut**, and a live `POST /api/launchers/shortcut:<appid>` put Netflix
  on the TV.
- **Allowlist shape:** `shortcut:<appid>` must be all digits AND still present in
  shortcuts.vdf; argv is rebuilt as `["steam", "steam://rungameid/<gameid>"]` from the
  agent's own constants plus the validated integer, using the non-Steam encoding
  `(appid << 32) | 0x02000000`. The shortcut's stored Exe — an arbitrary path Steam
  holds — is NEVER executed directly; Steam runs it, exactly as pressing the tile would.
- The agent's own tiles are filtered out, and proven unlaunchable rather than merely
  unlisted.

### TV pad mode — swipe drives the cursor in tile-sized jumps
- **priority:** P1 · **risk:** low · **affects:** app only · **depends_on:** none
- **SHIPPED 2026-07-26.** Kept as the record of why it exists.
- **The problem, measured:** on SteamOS the streaming services people actually watch are
  web pages. Arrow keys do NOT navigate them — Chromium has no spatial navigation by
  default, its `--enable-spatial-navigation` flag is documented to break on any page
  calling `Element.focus()` (Netflix does), and Firefox removed the feature entirely.
  Verified on the box: uinput arrow keys moved Steam's own selection (0 px idle vs
  155,515 px, selection moved exactly two tiles) but a browser tile grid only scrolls.
- Every shipping Linux TV product converged on driving a CURSOR instead of a focus ring —
  KDE's purpose-built Aura browser ships `navMode: "vMouse"`. This mode does that, but in
  tile-sized jumps with a haptic per step, so it FEELS like a d-pad while being a pointer.
  It therefore works on every service, including the ones with no TV UI at all.
- **Not a tab.** Revised 2026-07-26 on owner feedback: it is a chip in the surface's top-left
  corner that flips what a swipe step SENDS (arrow keys for Steam vs pointer jumps for
  browser apps). The mode row was already full at phone width, and TV is a property of the
  swipe rather than a separate input device — the segmented control still reads SWIPE.
- **Auto-switching was investigated and is NOT possible today.** `/api/gaming` reports only
  session and output — no running app for a Steam-launched shortcut (measured with Netflix
  up). `/api/media` shows ZERO MPRIS players while Netflix is open but idle; a player only
  appears once something plays, which is exactly when tile navigation is no longer needed.
  There is no focused-window endpoint. Auto-switch would need a NEW agent capability
  reporting the focused window under gamescope.
- **App-only.** Reuses `SwipeSurface` verbatim — same discrete stepping, same haptic
  rate-limit, same gesture-termination safety — and only changes what a step SENDS.
  Nothing is held between steps, so there is no latched axis to release.
- Step size is a preference (Small/Medium/Large = 160/260/380 px) because "one tile" is
  not a fixed distance: it depends on the service's grid density and the screen.
- **The open question got answered, and the answer was no.** Tested from the couch
  2026-07-26: "it just moves the mouse cursor a bit and you can see the cursor." So uinput
  pointer motion DOES reach the browser under gamescope — the thing this entry listed as
  unproven is now proven — but the premise the mode was built on does not hold. The claim
  above ("it FEELS like a d-pad while being a pointer") assumed the jump would land ON
  something. A d-pad moves a focus ring the app draws; this moves a visible cursor, and a
  browser tile grid has no focus model for a jump to land on, so nothing highlights and the
  step size is just a distance. Hiding the cursor would be worse, not better: with no focus
  ring, the cursor is the only feedback there is. Bigger steps overshoot different things.
- **Demoted to opt-in 2026-07-26 (`tvNavEnabled`, default OFF)** rather than removed. It is
  still the right shape on any surface that DOES draw focus, and the machinery is shared
  with SWIPE so it costs nothing to keep. Labelled UNPOLISHED in Preferences, in the copy,
  so nobody turns it on expecting a TV remote. Do not promote it back to default-on without
  a focused-window capability to snap against — that is the missing piece, not step tuning.

### Media seek buttons (-10s / +10s) on the now-playing card
- **priority:** P2 · **risk:** low · **affects:** app only · **depends_on:** none
- **Requested by u/Most-Bet2021 (r/SteamOS, 2026-07-26):** "a button that fast forwards media
  or goes back like 10+ seconds".
- **The agent side already exists in full — this is an app-only change.** Verified by reading
  the source, not grepping for absence: `POST /api/media/<player>/seek` with
  `{"position_ms": int}` is live (agent ~13034), `"seek"` is already in `MPRIS_OPS`
  (agent 7672), and `_mpris_seek` (agent 7888) prefers `SetPosition` with the current trackid
  and falls back to a relative `Seek` delta for players that reject it. The GET snapshot
  already returns `position_ms`, `length_ms` and `can_seek` (agent 7850-7853), which is
  everything the app needs to compute an offset. The app's `MediaOp` union already includes
  `'seek'` (api.ts:517).
- **So the work is:** two buttons in the transport row of `NowPlayingCard.tsx`, reusing the
  `send('seek', { position_ms })` path the scrub bar already uses (NowPlayingCard.tsx:105-108).
  Clamp to `[0, length_ms]`, gate on `can_seek` exactly as the bar does.
- **Why it is worth doing even though the scrub bar exists:** the bar needs a precise tap on a
  thin target from the couch. Discrete ±10s is the "what did they just say" / "skip the intro"
  gesture, and it is the one the request actually named.
- **No allowlist, capability, or endpoint work.** Nothing new reaches D-Bus: the op is still
  looked up in the closed `MPRIS_OPS` table and the player name is re-validated against a
  fresh `ListNames` before use.
- **Unverified:** whether a seek actually lands on the players people use in Game Mode. On
  bazzite.local `playerctl` is NOT installed (only `mpris-proxy`, which is BlueZ's AVRCP
  bridge, not a player) — the agent shells `busctl` instead, which IS present. Needs a live
  test with Chrome/Firefox/Plex/Kodi flatpaks actually playing, and `can_seek` observed both
  true and false.


### In-app QR pairing scanner (Netflix-style) — SHIPPED 2026-07-27
- **priority:** P1 · **risk:** med (new bearer-token ingress) · **affects:** app only
- Full-bleed camera in a modal off Setup > ADD/PAIR: corner-bracket reticle, translucent
  bottom card, back chevron — the Netflix look the owner asked for, minus Netflix's
  auto-apply trust model (their QR resolves to their infrastructure; ours hands over a
  bearer-token destination).
- **One validator, both callers** (`lib/pairLink.ts`, 26 bare-Node tests): byte-exact
  origin binding, LAN-only host allowlist (private IPv4 via lib/lanIp.ts, single
  non-address labels, `.local`), duplicate-param + octal-octet + hex-literal rejection
  (`0x08080808` getaddrinfo's to 8.8.8.8 — measured), reject-rather-than-sanitise.
  DeepLink.tsx now routes through it too (closes KI-034: it accepted ANY host before).
  `addBox` gained a choke-point gate; only the hand-typed form is exempt.
- Token-change collisions confirm before overwriting (a hostile QR for a box you own
  would otherwise silently swap your working credential); success haptic fires AFTER the
  gate, not on decode.
- **Requires a new native build** (expo-camera). Camera path untestable in the harness;
  everything else verified there by pressing the controls.

### 2026-07-24 — Phone→box file drop (agent 2.9.54 + app FileDropCard)
Send any file from the phone to the box. Agent gains a Bearer-gated `POST /api/upload?name=`
that STREAMS the request body to `~/Downloads/Couchside` in 1 MiB chunks (before the 8 MiB
in-memory body cap, so GB games/videos work), filename rejected-not-sanitised + realpath
contained to the drop root, atomic `.part`→rename. New `file_upload` capability (all 5 sites).
App: `lib/api.ts uploadFile()` (SDK-57 `File.createUploadTask` binary streaming, lazy-imported),
`FileDropCard` on the Console tab (probe-and-appear on the cap), deps `expo-document-picker` +
`expo-file-system`. Tested: `tests/test_upload.py` (happy / auth-fail / traversal+subdir+empty
reject / cap wired) + tsc clean. **Versioned 2.9.54 to stack on top of the un-merged gamepad
keepalive 2.9.53 (`866e3df`, currently deployed to the box) — NOT merged/deployed here.** NOT
yet exercised device→box end-to-end. On `feat/file-drop`; pick up in the session that owns the
gamepad 2.9.53: merge that first, rebase this on top (expect a one-line VERSION conflict → 2.9.54),
run the full agent suite, deploy, then drive FileDropCard on a device.

### 2026-07-24 — Trackpad tester-feedback triage: large-pad, WS zombie, pill, gestures (app)
Root-caused via a 4-agent workflow; shipped as four PRs, all merged to main.
- **Large-pad mode + one-tap corner toggle (#239).** `padTrackpadLarge` collapses the
  pill + mode tabs + button rows + keyboard bar so the drag surface fills the pane, on
  BOTH the MOUSE and SWIPE surfaces; a bidirectional corner chip (expand/contract, gated
  by `padLargeToggle`) toggles it in one tap. Not OS-fullscreen — the tab bar stays.
- **WS "green pill but dead" zombie (#240).** `connect()`'s guard now requires a live
  socket (`wsAlive`); new `ensureLive()` reconnects on foreground when the socket isn't
  provably live. Ends the "force-quit to recover" bug (`teardownSocket(false)` left status
  latched 'connected' over a null socket).
- **Pill tells the truth (#241).** `isStale()` + a 1s poll turn the pill amber
  ("no response · tap to retry") over a half-dead socket; the tap force-`reconnect()`s.
- **Gesture misfires (#242).** `onPanResponderStart` fixes the flaky two-finger right-click
  (a motionless tap now records 2 touches); a `scrolled` flag stops a short two-finger
  stroke leaking a click. Decision logic extracted to a pure module.
- **New capability:** the app's input path now has JS unit tests (19), run in CI via Node's
  `--experimental-strip-types --test` — first JS tests in the app, **no new dependency**.
  Control-verified (each bug test fails without its fix). Convention in CONVENTIONS.md.
- **Verified:** 19/19 unit tests + tsc + web-harness mount checks. Touch gestures (RN-Web
  is mouse-only) and the connected-WS path (harness proxy can't route `/ws/gamepad`) can't
  run in the harness — those are the pure-module + mock-WebSocket tests, by design.

### 2026-07-23 — Pairing popup: raise it in front + one store QR, not two (agent 2.9.52)
Two fixes to the on-box pairing tutorial, both VERIFIED LIVE on a real Bazzite box (Plasma
**Wayland**, desktop mode), screenshot before/after. **Popup was behind the terminal:** on a fresh
desktop install `couchside-pair` is launched detached (`setsid`), so KWin's focus-stealing
prevention drops the new full-screen browser to the BOTTOM of the stack — behind (even below) the
Konsole the install ran in. On Wayland a client cannot reorder itself; only the compositor can.
`couchside-pair` now runs a background KWin-scripting raiser (`qdbus org.kde.KWin /Scripting`,
`loadScript`/`run`/`unloadScript`) that finds our own page by title ("Couchside" in every `/pair`
`<title>`, never by browser name, so an unrelated browser is never yanked) and pulls it to the
front, retrying ~18s while the browser cold-starts. Best-effort + KDE-only: no KWin (Game Mode →
`steam://openurl`, another WM, or SSH-no-display) and every step no-ops. **MEASURED:** `keepAbove`
alone does NOT reliably raise a full-screen window here; `minimized=true→false` (un-minimize forces
a restack) + `keepAbove` + `activeWindow` does — the raiser uses all three. **Two store QRs → one:**
step 1 now carries a single QR to `https://couchside.tv/#get` (whose hero already holds both store
badges) instead of separate App Store + Google Play codes — the phone picks its own store, one less
code to aim a camera at, roomier one-screen layout. New-page render proven on the box's own browser
at 4K. `tests/test_pair_page.py` updated. See [[pairing-tutorial-on-box]].

### 2026-07-23 — Pairing page: store QR codes + reliable desktop-mode open (agent 2.9.48)
Two follow-ups to the on-box pairing tutorial. **Store QR codes on `/pair`:** a fresh installer
standing at the box can now scan an App Store or Google Play code to DOWNLOAD the app, not just
pair — two compact QRs under step 1, drawn by the same offline `PAIR_QR_JS` canvas generator (no
new asset, no network, static public URLs). Encoding of both store URLs proven through the real
generator (iOS 29 modules, Play 37 — the longer Play URL still fits). **Desktop-mode open fixed:**
`couchside-pair`'s desktop chain fell to `xdg-open`, which on SteamOS/KDE routes through
`kfmclient` (not shipped) and fails silently — MEASURED LIVE on a Deck OLED in Desktop Mode
2026-07-23. The chain now launches a real browser DIRECTLY with its own full-screen flag
(Chrome/Chromium/Brave/Edge `--app --start-fullscreen`, Firefox `--kiosk`), Flatpak first then
native, and only falls to kde-open5/gio (xdg-open LAST) then Steam CEF. **Rejected** auto-switching
to Game Mode (owner floated it): a session switch tears down the desktop + install terminal.
**NOT a bug:** the auto-open staying quiet on `couchside update` — it's `FRESH_TOKEN`-gated by
design. Owner's live check still owed: on-box CEF render of the store QRs + a real-phone scan.
See [[pairing-tutorial-on-box]].

### 2026-07-22 — Drag trail is a real stroke, verified on a device (#224)
The 2.9.17 "Trace drags" pref drew a fading DOT every 20px; each shrank on appearance, so a
fast drag pulled apart into beads. #224 replaced it with abutting rotated-View segments
(square ends, length == true distance — no gap to bead), added a `boxShadow` glow, and
staggered the per-batch fade. **Driven on a physical Razr 2023** with `adb shell input swipe`
+ `screencap` mid-gesture — the exact device check this item was blocked on. Stroke confirmed
continuous at 3x; glow confirmed rendering on Android on rotated Views. Geometry extracted to
`app/lib/touchTrail.ts`, tested in CI (mutation-checked). Also fixed an 80px undrawn hole on
capped fast flicks, found by driving it on hardware. Tap-ring "Show taps" was already proven.


### 2026-07-22 — Release 2.9.21 (app 2.9.21 / agent 2.9.43)
Play **vc 55 LIVE**; App Store **2.9.21 submitted for review** (build 75, first store
submission since 2.9.17); TestFlight **public link submitted for Beta App Review**; Decky
**v0.2.40** bundling the agent, signed.

Shipped in this release, each verified on hardware rather than in the harness:
- **Android cover art** — had NEVER worked. RN's `<Image>` `source.headers` are dropped by
  Android's loader; instrumenting the agent showed every request arriving as
  `auth_header='' ua='okhttp/4.9.2'`. The cover route now also accepts `?token=`, scoped to
  image GETs only and proven not to be a general bypass.
- **Steam search button** — no deep link exists (four candidates ruled out against a control);
  it anchors the UI with `steam://open/games` then walks focus with arrows. LEFT/RIGHT/OFF pref.
- **Close the running game** — `POST /api/game/stop` takes NO argument by design; the agent
  re-resolves the target itself. NOT yet verified against a real running game.
- **Launch search + collapsible Stream from PC.**
- **Disk percent** — was dividing by total blocks including root-reserved, so /home read 91%
  where df said 97%. Now matches df. Game drives (SD cards) appear, via Steam's own library list.
- **Battery** — draw, ACPI power profile, and time-to-full while charging.
- **Memory pressure (PSI) and swap**; **GPU shared memory** (a 512 MB APU carve-out was being
  reported as the whole GPU).
- **Update progress** in the app and on the box's own screen.
- **Scan failure now explains itself** — it only covers the device's own /24.

### 2026-07-21 — Release 2.9.17 (app 2.9.17 / agent 2.9.36 unchanged)
Play **vc53 LIVE**; iOS **build 71 submitted for review** (App Store live was still 2.9.9 at
release time). Carries touch animations (#179) and the unlock copy pass (#180). 2.9.16's
queued review submission was cancelled so 2.9.17 could carry everything in one submission —
its version record was **renamed**, not replaced, because App Store allows only one editable
version at a time. Builds were confirmed VALID *before* cancelling, so the unqueued window
was ~1 minute.

### 2026-07-20 — Release 2.9.12 (app 2.9.12 / agent 2.9.32)
Play vc49 / iOS build 65. Carries the redesign, host-online, the screen-capture
re-detect (#142) and the fixture time-bomb fix (#141).

### 2026-07-20 — Cyberpunk Console + Fleet, via a swappable skin seam (#140)
Owner picked **Reactor** from three directions built and compared live. Landed as a
seam (`app/lib/skin/`) rather than a restyle: `kit.ts` defines the surface screens
compose against, `motion.ts` owns ONE breath clock per screen (N cards must not mean N
oscillators) and drives motion RATE from vitality but **never colour**. `classic.tsx`
is retained as a live A/B control — `?skin=classic` is the real shipped 2.9.11
dashboard, which is what makes "is this a regression?" answerable in seconds. Don't
delete it. `vitals.tsx` and `hud.tsx` were built, compared and deleted; recover from
git history if revisited.
**Known gap:** `ScreenPreview`, the BOX UNREACHABLE banner and the "No box configured"
empty card still use bespoke local styles rather than the kit.

**2026-09-06 update — four more skins on `design/console-polish` (not shipped):** the seam
now carries three added directions beyond classic/reactor — **studio** (quiet/product), and
seeded from awesome-components refs via a design+judge workflow, **slate** (dense SaaS, hairline
panels + accent rail + mono numerals + trend chip), **paper** (editorial, light-first: serif
headings, ink metrics under an accent tick), **panel** (Braun/TE hardware faceplate: silkscreen
mono legends, recessed windows, LED-segment VU meter). All read only Palette tokens, so they
compose with the seven colour packs automatically; all provide the optional `text/radius/quiet`
kit tokens so card-owned chrome inherits their type. Verified in the web harness (Playwright),
dark + light, six skins distinct; native rendering unverified (panel uses `inset` boxShadow).
**Blocking ship:** there is no user-facing skin picker yet — mirror the Setup "Look" row that
selects colour packs, add a skin selector, and decide the default (native `DEFAULT_SKIN` is
still `reactor`). Then per-skin device QA.

### 2026-07-20 — Stream hosts show whether they are actually online (#143)
Offline hosts dim with a reason; Setup › Prefs can hide them entirely. Detection reads
**Steam's own remote-connection log** for when each client was last seen — no hostname
resolution, no port probing, no network sweep. That sidesteps the dead end this was
stuck on (`remoteclients.vdf` has only a hostname and a WAN `ippublic` identical across
hosts). `stream_host_online()` is deliberately conservative: ambiguity resolves to
**offline**, because a false "online" is exactly what makes Steam offer a multi-gigabyte
install instead of a stream.

### 2026-07-19 — Steam settings shortcuts (app 2.9.11 / agent 2.9.31)
19 hardware-verified deep links behind `/api/steam/menus`, surfaced as an Actions sub-tab.
Shipped Play production vc48 + TestFlight 64.

### 2026-07-19 — Steam Controller detection (agent 2.9.28)
`max(len(real), phantoms − our_pads)`. Proven on device.

### 2026-07-19 — Stream-host dirty-end recovery (agent 2.9.29)
Data-port cross-check; sessions clear in a poll instead of 12 hours.

### 2026-07-19 — "Pair a controller" action (agent 2.9.30)
Screen-capture verified end to end through the agent's own runner.

### 2026-07-19 — Web target + dev harness
`scripts/web-dev.sh` renders the real app UI against mock or the real box.

_(Earlier releases 2.8.x–2.9.10 predate this roadmap; see `docs/BUILD_LOG.md` and the
release tags.)_

### In progress — Optional TV appearance packs (2026-10-30)
- Priority: normal. Risk: medium. Affects: Linux agent, phone Steam appearance/Theme Studio, Decky TV renderer.
- Depends on: matching companion appearance capability and a working Decky frontend.
- Validated data packs, local import subset, saved PC library, reversible selection and original defaults. See TV_APPEARANCE_PACKS.md.
- Local/browser/API and SteamOS/Bazzite TV checks complete, including native picker focus fixes. Private iPhone 281 verified literal CSS Paste/Preview/Cancel/Apply to Bazzite, restart persistence, default restoration, and clean launches. Original TV installations restored. Earlier unexpected-close entry predates the previews; its cause remains unconfirmed. Release packaging/review remain pending. Not released.
