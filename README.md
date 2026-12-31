# Couchside

**Your phone is the dashboard, remote console, and game controller for your living-room Linux box.**

Couchside pairs a native iOS & Android app with a tiny, dependency-free Python service that runs on a SteamOS / Bazzite HTPC, a Steam Deck, or any systemd Linux machine. When gamescope wedges into a black screen and the TV shows nothing, Couchside is the screen: see live vitals, read the logs, restart the display session, or become an Xbox 360 controller, all from the couch and entirely on your own LAN. No cloud, no accounts, no analytics.

## Release versions

The phone app and the service on your gaming box have separate version numbers. Build numbers identify a specific app package and are counted separately for each distribution.

| Component | Version | Build | Release information |
| --- | --- | --- | --- |
| iOS app | 2.9.78 | 261 | [Store review and rollout status](https://couchside.tv/updates/) |
| Google Play app | 2.9.78 | 126 | [Store review and rollout status](https://couchside.tv/updates/) |
| Android Direct app | 2.9.78 | 41 | [Download APK](https://couchside.tv/direct/) |
| Linux service (gaming box) | 2.9.143 | — | [Service release](https://github.com/emerytech/couchside/releases/latest) |

Store availability depends on review and rollout. See [release notes](https://couchside.tv/updates/) for details. The [signed service version](https://github.com/emerytech/couchside/releases/latest/download/agent-version.txt) is independent of the phone version. The installers and updater use the stable latest-release URL. Historical releases remain available, and Direct downloads retain their stable `couchside-direct` tag.

## See it in action

Real footage — a phone driving Steam Big Picture on the TV over the LAN, nothing staged.

| Navigate & switch input modes | Browse and launch the library |
| --- | --- |
| ![Driving the Steam sidebar from the phone, then switching input modes](docs/media/couchside-remote-nav.gif) | ![Browsing the Steam cover-art library from the phone](docs/media/couchside-launcher.gif) |

| Type from the phone | Big Picture & Quick Access Menu |
| --- | --- |
| ![Typing into the Steam search box on the TV from the phone's keyboard bar](docs/media/couchside-keyboard.gif) | ![Steam Big Picture and the Quick Access Menu, controlled from the phone](docs/media/couchside-bigpicture.gif) |

The full install — one command, scan the QR, drive the box — is on the site: [couchside.tv](https://couchside.tv/#how) (terminal sped up, nothing else). Every release since launch is written up at [couchside.tv/updates](https://couchside.tv/updates/).

The gamepad UI on the phone and the Steam sidebar responding on the TV, at the same time:

![Phone showing the Couchside gamepad while the TV shows the Steam menu it is driving](docs/media/couchside-hero-real.jpg)

### Utilities: flash an OpenPuck receiver from the couch

Plug a cheap nRF52840 board into the box, open **Setup → Utilities**, and tap
**Flash receiver** — Couchside writes the [OpenPuck](https://github.com/safijari/openpuck)
firmware and the board reboots as a Steam Controller 2 wireless receiver. No cable
juggling, no `cp` to a mystery mount, no terminal. Below is real footage, end to end:
a bare nRF52840 hanging off a USB cable, the flash driven from the phone, and then
Steam's own controller list showing a **Steam Controller Puck** attached — the same
board, one tap later (the wait during flashing is sped up slightly).

![A bare nRF52840 board, then flashing it from the Couchside app, then Steam's controller settings listing a Steam Controller Puck](docs/media/couchside-openpuck.gif)

OpenPuck is a separate AGPL-3.0 project by [safijari](https://github.com/safijari/openpuck),
flashed here from the [EmeryTech fork](https://github.com/emerytech/openpuck). Couchside
does **not** embed or compile it: the box downloads the released firmware binary from the
fork at flash time and writes it to the board you plugged in. Because Couchside distributes
that binary, the corresponding source is offered at the exact shipped tag
([0.9.40](https://github.com/emerytech/openpuck/tree/0.9.40)) — see the app's
**Setup → Open source licenses** screen and `agent/openpuck/OPENPUCK-NOTICE.txt`.

## Features

- **SteamOS Themes (Beta, optional):** choose seven home layouts or make a draft in Theme Studio from **Settings → Boxes → Steam appearance**. Requires Decky Loader and an updated Couchside companion. Themes start off until you apply one; restore **Steam default** from the app or Decky panel at any time. Custom themes use a bounded settings format, not executable theme code.
- **Live console:** hostname, uptime, CPU temperature, load averages, memory and per-disk usage with color-coded bars, refreshed every few seconds. A big red BOX UNREACHABLE banner (with last-seen time) when the box drops off the network, which is exactly when you need it.
- **systemd unit health:** a watchlist of system and user units (display manager, the Couchside service itself, your own services) with active/failed state at a glance.
- **One-tap runbook actions:** grouped by what they interrupt, every action confirmed before it runs and *double*-confirmed when it ends your session:
  - **Restart display session** fixes the classic wedged-gamescope black screen without touching anything else.
  - **Reboot** / **Power off** are clean and fire-and-forget.
- **Journal viewer:** the last journald lines for any watchlist unit, newest first, straight from the phone.
- **Virtual game controller:** the service creates a real virtual **Xbox 360 pad** via `/dev/uinput`; games and Steam Big Picture see genuine wired-360 input. Four input modes, switchable with one tap:
  - **Gamepad:** full layout with dual analog sticks, D-pad, ABXY, bumpers, analog triggers, Start/Select/Guide, and haptic feedback.
  - **Swipe:** an Apple-TV-remote-style surface. Swipe to move through menus, tap to select, plus Back / Guide / Menu buttons. Perfect for Kodi and Big Picture navigation.
  - **Trackpad:** a relative-mouse trackpad with tap-to-click, two-finger right-click and scroll, for desktop sessions.
  - **Remote:** a classic TV-remote layout — a big circular D-pad with OK, Back/Menu/Home/Settings keys, volume and brightness rockers, and Steam/QAM shortcuts. On an RS-232 panel it adds input-source buttons and a BOX/TV toggle that drives either the box (as the virtual gamepad) or the TV's own factory remote over serial.
- **Pairing without typing:** tap **Scan for boxes** and Couchside finds them on your network; the one you pick shows a **PIN on its own screen** and you type that in. The installer's QR code still works, and host/port/token lives behind *Add by IP (advanced)* for anyone who wants it.
- **Multi-box Fleet:** pair as many machines as you like and switch between them from the Fleet tab — each remembers its own input mode and volume target.
- **Couch Mode:** hand a desktop session off to the TV and into Steam Game Mode from the phone, then back again.
- **Media keys and now-playing:** MPRIS transport control (play/pause/next/previous) with the current track surfaced in the app.
- **Stream from PC:** games another gaming PC offers over Steam Remote Play show up as tiles you can launch from the couch — they don't have to be installed on the box you're sitting in front of. A host that's switched off dims and says so (and can be hidden entirely), because a wrong "online" is exactly what makes Steam offer a multi-gigabyte install when you meant to stream.
- **What's running now:** a live card on Console for the game actually playing on the box, and a companion card for when the box is *serving* a stream to something else. Both read the machine's own state instead of asking you to remember what you started.
- **Steam's settings, one tap deep:** nineteen hardware-verified deep links into Steam's own settings panels — controller, display, audio, Wi-Fi and more — one swipe past the Remote on the Pad. Game Mode only, because that's the only place they do anything.
- **Hold the guide button to come to the couch:** a controller can start Couch Mode by itself, without picking up the phone.
- **Type and paste:** the keyboard bar has a **PASTE** button that sends your phone's clipboard straight to the box, and when the box raises its own on-screen keyboard your phone raises yours to match, so you can just start typing.
- **Steam download progress**, **live screen preview**, and an **aerial screensaver** you can start from the couch.
- **Controller handoff:** when a second phone joins a box you're already driving, it asks and you tap Pass — instead of silently stealing input.
- **Stay current from the couch:** the app can ask the box whether a newer signed release exists and — if you opted in at the box — install it, verifying the maintainer signature first.
- **Decky Loader, from the couch (opt-in):** install, repair or remove Decky Loader on the box, see your installed plugins with their updates, reload or remove one at a time, and install new ones from the official Decky store — all from a Decky screen in the app. It needs a one-time `couchside allow-decky on` on the box, because it lets the phone manage a root-level service; the command spells out what that means before it does anything (see **Security model**).
- **Wake a sleeping box:** send a Wake-on-LAN magic packet directly from Android or iPhone (iOS app 2.9.75 and later, with Local Network permission). Apple's approved multicast capability enables direct iPhone broadcast; an **already-awake box can relay the wake request** as a fallback. Wake support depends on the box and network configuration.
- **Volume, mute, and box power.** A control next to the device picker adjusts the box's own OS volume and mute (a real drag-to-set 0–100 slider on SteamOS/Bazzite). On an HDMI-CEC or RS-232 setup you can switch it to drive the TV/panel instead — and on an RS-232 panel, also switch the display's input source, blank the screen without cutting power to an OPS box, and pass factory-remote keys. The same control suspends the box and, once it is offline, wakes it back up with a Wake-on-LAN magic packet.

## Control your TV

Couchside can also drive a **networked smart TV directly** — no HDMI-CEC and no serial cable. Add one under **Setup → Boxes → Smart TV remote**: tap **Scan for TVs** and Couchside finds the sets on your network, so you don't have to hunt for an IP (you can still type one). Couchside identifies what is actually at an address *before* you try to pair with it, so aiming at the wrong device explains itself instead of just failing — and with more than one set on the network you choose which one the Pad drives, rather than getting whichever brand happens to rank highest. Once it's connected the Pad tab lights up with the D-pad, **power, volume, the input/SOURCE key**, and an on-screen keyboard — and your phone's own **volume buttons** drive the TV too.

- **LG webOS** — enter the TV's IP, then accept the pairing prompt that appears on the TV (once). An optional MAC address enables Wake-on-LAN power-on.
- **Samsung (Tizen)** _(beta — not yet validated on real hardware)_ — enter the IP, then approve the "Allow" prompt on the TV. Optional MAC for Wake-on-LAN.
- **Roku** — enter the IP; no pairing. **If the D-pad doesn't respond after adding, the Roku is blocking app control:** on the Roku, set _Settings → System → Advanced system settings → Control by mobile apps → Network access_ to **Permissive**.
- **Android / Google TV** — enter the IP, then type the 6-digit code the TV shows. Optional MAC for Wake-on-LAN.
- **Hisense (VIDAA)** — enter the IP, then approve the pairing code the TV displays. Note that Hisense sets running **Google TV** pair as Android / Google TV above, not as VIDAA.
- **LG commercial / signage panels** — the boardroom-and-hotel LG sets speak their own control protocol on a different port from consumer webOS, and are supported separately. No pairing prompt.

These network backends run on the Linux service. The Windows service supports **Roku** (from `0.3.6-win`); LG / Samsung / Google TV / Hisense are Linux-only for now. TV control also works **through the box** when it has an HDMI-CEC link or an RS-232 serial panel (power, volume, input source, on-screen remote) — see the volume/power control above.

## Requirements

- A **SteamOS, Bazzite, or other systemd-based Linux** machine on your home network (HTPC, Steam Deck in desktop/docked use, mini PC…). The service is pure Python 3 stdlib: no pip, and it works on immutable/ostree systems.
  - **Windows HTPC?** There's a Windows service with the same API ([`agent/win/`](agent/win/README.md)) — services, Event Log, Steam launching + Big Picture, volume, and a ViGEm virtual gamepad. Install it in one line from PowerShell: `irm https://couchside.tv/install.ps1 | iex`.
- An **iPhone or Android phone** on the same LAN.

## Install the service

On the box (or over SSH):

```sh
curl -fsSL https://couchside.tv/install.sh | bash
```

The installer copies the service to `~/.local/opt/couchside/`, generates a token at `/etc/couchside/token`, installs a scoped sudoers rule, enables `couchside.service`, opens `8787/tcp` in the local firewall, and finishes by printing a pairing QR code.

**Steam Deck / SteamOS:** a SteamOS update throws away every change in `/etc` that is not on its keep-list, so on SteamOS the installer also writes `/etc/atomic-update.conf.d/couchside.conf`, which lists only Couchside's own files there. If a box was installed before that and an update already took them, the app shows **"Box installation is damaged"**. Re-running the installer command above in a terminal on the box (Desktop Mode on a Deck) puts them back. It keeps your existing pairing when the box still has its backup copy of the token, which Couchside 2.9.114 and later keep. An update started from the phone can't do this, because it has no password to write system files.

**Decky Loader box?** The installer also adds the Couchside Game Mode panel to Decky and lets it run the service. Don't want the panel? Remove Couchside in Decky's **Settings → Plugins**. The service keeps running, and the next update notices the panel is gone, remembers that (`/var/lib/couchside/no-decky-panel`) and runs `couchside.service` on its own from then on instead of putting the panel back. `curl -fsSL https://couchside.tv/install.sh | bash -s -- --no-decky` does the same up front; `... | bash -s -- --decky` brings the panel back.

Running **Bazzite**? The same steps are in the official [Bazzite documentation](https://docs.bazzite.gg/Advanced/couchside/). On **Windows**, download [`CouchsideSetup.exe`](https://couchside.tv/windows) instead and double-click it.

### Update the Linux service from your phone

On a paired device with phone updates enabled, open **Setup → Account**. Tap **Check for updates** if you don’t already see an update, then choose **Update now**. Leave Couchside open while the service restarts. The app checks the running version before reporting success. Your gaming session can stay open.

Couchside uses the installed helper to restart only `couchside.service`. On older systems without the helper, it tries the existing permission for that same restart. If the download finishes but the old version is still running, open **Quick Access → Decky → Couchside → Restart service** if available. Do not retry the installation until you have checked the running version.

### Update the Couchside plugin from Game Mode

Choose the device in the phone app, then open **Setup → Account → Couchside plugin for Decky → Check for plugin updates**. If an update is available, review the version and confirm. Enter the six-digit code shown on the device if prompted. After the files and loaded version are verified, use **Restart Decky** to refresh Quick Access. This reloads all Decky plugins. Save any work in other plugins first.

If your service predates this feature, update it from **Setup → Account** when available. On older devices with a certificate error and a plugin below 0.2.111, use **Game Mode fallback** or the [manual recovery instructions for 0.2.111](https://github.com/emerytech/couchside-decky/releases/tag/v0.2.111). The manual ZIP uses HTTPS and skips Couchside’s automatic signature check. Skip this fallback if you have 0.2.111 or newer.

## Couchside Portal (optional beta)

Portal is free for everyone during beta. After beta, Portal will require Couchside Forever Unlock. If you already own it, Portal is included at no extra cost. In the phone app, open **Setup → Prefs → General → Couchside Portal**. On Couchside 2.9.92, use **Setup → Add-ons** instead. Install Linux service 2.9.152 or later on both devices and approve each Portal installation separately, starting with the handheld. [See supported hardware, headless setup, pairing and recovery](docs/portal.md).

## Virtual Controller (Beta) for SteamOS and Bazzite

Use a handheld as a virtual Steam Controller on a Steam Machine over Wi-Fi or paired Bluetooth. The **Legion Go 2** has been tested on hardware. Legion Go, Go S, ROG Ally, Ally X and Steam Deck LCD/OLED support is experimental. You can use it without Decky Loader or a physical receiver.

On each device, install or update Couchside. For a double-click install, download [Install-Couchside.desktop](https://github.com/emerytech/couchside/releases/latest/download/Install-Couchside.desktop) in Desktop Mode and open it. On a supported handheld, accept the installer’s offer to add **Couchside Virtual Controller** to Steam. Open the shortcut and choose a nearby PC. Compare the check codes on the handheld and TV, then enter the TV’s six-digit PIN on the handheld. Tap **Connect** when you’re ready. See [pairing without a phone](virtual-controller/README.md#pair-from-the-handheld) for existing installations and network requirements.

For phone setup, pair each device securely with Couchside on your phone. In **Actions → Virtual Controller**, choose the handheld and living-room PC, then tap **Check both devices → Enable controller**. Tap **Open on handheld** and then **Connect** on the handheld. Setup works from Game Mode without SSH or terminal commands.

Bazzite support is experimental and requires the updated agent and add-on. Update the mobile app as well if you use phone setup. On supported Bazzite PCs, Couchside automatically loads the UHID driver and checks access for Steam Controller 2. If the PC only supports standard gamepad access, you can use Xbox-style controls. See [Bazzite setup](virtual-controller/README.md#steam-controller-2-on-bazzite) for requirements and upgrades.

For agent 2.9.143 or older phone apps, see the [command-line setup](virtual-controller/README.md#command-line-setup). This separate route requires Desktop Mode, SSH and local approval for Steam Controller 2 permissions.

Open **Library → Non-Steam → Couchside Virtual Controller** on the handheld or select it in the phone's **Launch** tab. Tap **Disconnect** to get local controls back. Read the [setup, permissions and removal guide](virtual-controller/README.md) before enabling the beta.

## Get the app

- **Android → [Google Play](https://play.google.com/store/apps/details?id=com.ets3d.rescueremote)** — available now.
- **iPhone / iPad → [App Store](https://apps.apple.com/app/id6786884115)** — available now.

The official app includes a seven-day full trial, then free Basic controls or a one-time Forever Unlock. Prefer to build it yourself? The app's full source is here for [personal, noncommercial use](app/LICENSE).

### Personal Android build

To keep the full gamepad after seven days, build **Couchside Personal** from the repository root with Node 22, JDK 21 and the Android SDK installed. Set `JAVA_HOME` and `ANDROID_HOME` first.

```sh
scripts/android-local-build.sh --personal --out "$HOME/couchside-personal-$(date +%Y%m%d-%H%M%S)"
```

Install the printed `couchside-personal-*.apk` file and open **Couchside Personal**. Check **Setup → Account** for **Unlocked · personal build**. Pair in this copy using **Scan for boxes** or the in-app QR scanner. It has its own storage and leaves the Play and Direct apps, their pairings and their links alone.

An ordinary release build can still show the trial and paywall. Clearing app data can lose pairings and won't change the build type. If you see a trial, check which app you opened and rebuild with `--personal`.

## Pairing

**Scan + PIN (recommended):** on the Setup tab tap **Scan for boxes**. Couchside finds the boxes on your network, and the one you pick shows a **PIN on its own screen** — type that PIN into the app and it pairs itself. No IP, no port, no token to copy. The PIN appearing on the box's own display is the proof that you're the person sitting in front of it.

**QR:** point the phone camera at the QR code the installer prints. It's a `couchside://setup?host=…&port=…&token=…` deep link, so the app opens on the Setup tab with everything prefilled and runs a connection test automatically. Nothing is saved until you tap **SAVE**.

**Manual (advanced):** under **Add by IP (advanced)** enter the host (e.g. `mybox.local`), port (`8787`), and the contents of `/etc/couchside/token`, tap **TEST**, then **SAVE**.

## Security model

Couchside separates local control, pairing and optional privileged operations:

- **Bearer token auth.** Control APIs require `Authorization: Bearer <token>`; discovery and PIN pairing have separate gates. Native image reads and file uploads can instead use short-lived, scoped tickets. The gamepad WebSocket authenticates before the handshake completes. Comparisons are constant-time (`hmac.compare_digest`). The token file is `chmod 600`; on the phone it lives in the iOS Keychain / Android Keystore.
- **Scoped sudo, nothing more.** The installer writes a `visudo`-validated sudoers file granting the service user passwordless sudo for a fixed set of **exactly-argument** commands — no wildcards, no globs, no directories. Six are always granted:

  | grant | why |
  |---|---|
  | `systemctl reboot` | |
  | `systemctl poweroff` | |
  | `systemctl suspend` | |
  | `systemctl restart plugin_loader` | revives Decky Loader's panel, which dies whenever Steam's CEF restarts and never comes back on its own |
  | `systemctl restart --no-block couchside.service` | lets an app-triggered update reload the new agent. Adds **no** privilege: that unit already runs the service user's own code as the service user |
  | *(root-owned journal wrapper)* | see below |

  Three more depend on what the box has. If a supported display manager is detected, the installer also grants `systemctl restart <that manager>` (the fix-a-black-screen rescue action) and a `tee` of **one fixed file path**, `/etc/<manager>.conf.d/zzz-couchside-session.conf`, which is how "boots into Game Mode / Desktop" is stored. On SDDM boxes a second `tee`, of the legacy `zz-` path, is granted so an updating box can blank its own stale pre-2.9.64 file. **Both `tee` grants are root-owned file writes**, and each names one exact path in the rule — this is not a grant of `tee` in general, and it cannot write anywhere else. A box with no supported manager gets **none** of the three: the agent degrades closed and the button never renders.

  Note the journal grant carefully: it is for the **wrapper**, never for `journalctl` itself. The wrapper validates the unit and the line count and calls `journalctl` with a locked-down option set, because *any* wildcard rule on `journalctl` would also permit `--file` / `--directory` — turning "read the journal" into arbitrary file reads as root.

  The **privileged** actions are a fixed table; there is no route that runs an arbitrary command **as root**. Updating Flatpak apps or the OS from the app is an explicit **opt-in** (`couchside allow-system-updates on`, see the command table below) that adds a *separate* sudoers file granting **one fixed root-owned wrapper each** — never `flatpak` or `rpm-ostree` themselves, whose subcommands (install, run, override, rebase) would be arbitrary root. Off by default.

- **The privileged helper (agent 2.9.69+).** Newer installs also place a small root process, `couchside-helper.py`, socket-activated by systemd. It exists to shrink the sudoers surface above, not to widen it: the same privileged operations are reached through a **frozen verb table** of eleven entries (`session.set-boot`, `session.clear-boot`, `dm.restart`, `power`, `unit.restart`, `logs.journal`, `update.flatpak`, `update.os`, — helper 1.1.0+ — `decky.loader`, which only starts the pinned Decky Loader unit described below and refuses without the opt-in marker, and — helper 1.2.0+ — `usb.wake-arm`, which writes `enabled`/`disabled` to a USB device's `power/wakeup` after validating the device id by membership in the kernel's own device listing, never interpolating it into the path, plus — helper 1.3.0+ — `usb.wake-save`, which persists that setting in a root-owned udev rule scoped to a validated physical USB port and device model, reloads the rules, verifies the live value and rolls back on failure), and an unknown verb runs nothing. It never sees a command, a path, or a shell string from a client — a verb selects a handler, and any argument is validated against a closed set before use.

  Two independent auth layers, both fail-closed: the socket is `0660`, owned by the install user's group, so nothing else can connect; and the helper re-checks the caller's uid with `SO_PEERCRED` and refuses anything that is not exactly the install user — including when the uid cannot be read at all. It listens on a **local unix socket only** and is not reachable from the network. It lives in root-owned `/usr/local/libexec`, never a user-writable directory, and `couchside uninstall` removes it along with both units.
- **Managing Decky Loader from the phone is a separate opt-in (agent 2.9.105+), and here is the thing to know before you turn it on.** Decky Loader runs as root from your home directory. On a Decky box, anyone who can act as your desktop user — including a paired phone, through the gamepad — can become root. That is Decky's design, not something Couchside can wall off; it is true with or without Couchside, and it makes the standing `systemctl restart plugin_loader` grant above a root-exec primitive on such a box. Couchside refuses to make it worse, and says so plainly instead of hiding it.

  Off by default. `couchside allow-decky on` (run on the box; it prints exactly this before asking) writes a *separate* sudoers file, `zz-couchside-decky`, granting **two exact `systemctl start` argvs** — `couchside-decky-loader@install.service` and `couchside-decky-loader@uninstall.service` — plus a marker file, `/etc/couchside/allow-decky`, that the privileged helper, the unit's `ConditionPathExists=` and the root wrapper all check independently. The only new root logic is one fixed-procedure wrapper, `/etc/couchside/couchside-decky-loader`, which gets **no grant of its own** and can only be reached through those pinned oneshot units, so nothing can run it with other arguments. Step by step it: refuses if `~/homebrew` or `~/.steam/steam` is a symlink (root never follows a path under your home); downloads the latest **stable** `PluginLoader` from Decky's GitHub release over TLS with bounded, HTTPS-only `curl`; stages it beside the old copy in a root-owned `services/` directory (never `chmod 777`, and nothing under your home is ever `chown`ed to you); writes and pins Decky's own service file; restarts the loader and verifies it actually answers; and rolls back to the previous loader on any failure. Uninstall mirrors Decky's own uninstaller and keeps your plugins and settings. Decky publishes **no checksum or signature** for `PluginLoader`, so the download is protected by TLS and a host pin only — Couchside cannot verify what Decky does not sign, and does not pretend to.

  For store plugins, Decky Loader downloads the ZIP from its own CDN, checks the SHA-256 supplied by the store and passed by Couchside, extracts the plugin and starts it. The agent only talks to the loader over its loopback API, after confirming that what listens on port 1337 really is a root-owned Decky process. Plugins run as your desktop user, or — if a plugin is **flagged for it** in the store — **as root**; the confirmation on the phone says which. Decky's own in-app updater is not exposed (it un-pins the service file and follows whatever pre-release channel the box picked); the one loader-update path is Repair, which re-runs the same wrapper. `couchside allow-decky off` removes the grant and the marker; `couchside uninstall` removes all of it and leaves your Decky install alone.
- **Couchside’s own panel stays protected from store operations.** A separate authenticated update can replace an existing, enabled, unfrozen Couchside panel with a newer signed version. The agent selects the release, verifies the signed checksum and contents, and submits a hash-checked local ZIP to Decky. A newer bundled service may also update. Unless both agent updates and Decky management are enabled, the device displays a single-use code that expires after two minutes. This approval leaves both permissions unchanged.
- **Launchers run as you, and creating them remotely is opt-in.** Beyond the fixed privileged actions, the app can *trigger* launchers — auto-discovered Steam games plus any custom commands the box owner defined. A launcher's command runs as the **desktop user, never root**. Because a custom launcher is an arbitrary command, *creating* one over the network is **off by default**: run `couchside allow-launchers on` to enable it, otherwise a bearer token can only trigger launchers you set up on the box, not mint new ones. (The same token can already synthesize keystrokes through the virtual gamepad, so treat the token as user-level trust on a machine you control — which is why it stays on your LAN.)
- **Journal access is allowlisted.** Only units on the configured watchlist can be read, with line counts clamped server-side, so a leaked token can't be used to trawl the whole system journal.
- **Local control, optional internet integrations.** Box control does not require a cloud relay. Updates, app-store purchases and optional integrations use internet services; the app is not entirely offline. Check the relevant integration before making privacy or network claims.
- **Transport protection.** Paired clients use pinned TLS for supported API/WebSocket connections, normally on port 8788. The native file uploader in this source also streams over pinned HTTPS for secure pairings, without falling back to HTTP. This requires a new native app build; previously published apps still use scoped HTTP upload tickets. Legacy unencrypted pairings and native cover-art image loaders still use HTTP; scoped tickets limit authority but **do not encrypt those payloads**. Keep service ports on your trusted local network; **do not port-forward them**.
- No client-addressable file routes. The service serves image bytes on four routes only: the album-art image a running media player advertises (realpath-allowlisted, image-sniffed, 2 MiB cap; client passes a player id, never a path); an on-demand screen-preview frame captured to a tmpfs file that's deleted right after (rate-clamped, off by default in the app); Steam cover art from the box's own library cache (client passes an app id); and the Decky store icon proxy (client passes a store id looked up in the box's own cached store list — the box fetches the icon from Decky's CDN with the host pinned and **no redirects followed**, caps it at 1 MiB, sniffs it as an image, and serves it from cache; the phone never talks to the CDN). Subprocesses run with `shell=False`, errors return brief JSON, never tracebacks.

## The `couchside` command — enabling extra features

The installer adds a `couchside` command to manage the box. Most of it is
everyday (`couchside update`, `couchside status`, `couchside pair`), but four
subcommands are **opt-ins that are OFF by default** — they widen what a paired
phone is allowed to do, so you turn them on **only on the box**, never from the
app. Each prints exactly what it grants before it does anything.

| Command | What it lets the app do | Privilege it grants |
|---|---|---|
| `couchside allow-updates on` | Trigger a **Couchside agent** update from the app | none new — runs the signed installer the box already trusts |
| `couchside allow-system-updates on` | Update your box's **Flatpak apps and OS** (SteamOS/Bazzite) from the app | passwordless sudo for **one fixed command each** — a root-owned wrapper that runs `flatpak update --system` / stages an `rpm-ostree`/`steamos-update`, and accepts no other arguments. Never a grant on `flatpak`/`rpm-ostree` themselves. |
| `couchside allow-launchers on` | **Create** custom launchers from the app (not just trigger ones you defined) | none new — a launcher runs as your desktop user, never root |
| `couchside allow-decky on` | **Install, repair or remove Decky Loader** on the box and **install Decky store plugins** from the app | passwordless sudo for **two exact `systemctl start` argvs** (the pinned `couchside-decky-loader@install` / `@uninstall` oneshot units) plus the `/etc/couchside/allow-decky` marker. The root wrapper those units run gets no grant of its own. This one *does* install software as root — Decky Loader runs as root from your home by design — which is why it is its own switch and prints the full story first. See **Security model**. |

Turn any of them off again with `... off`, or check state with `... status`.
An OS update **stages for the next boot** — the app shows "reboot to apply"
rather than pretending it finished. Nothing here can run an arbitrary command as
root: each grant is on a single fixed wrapper or an exact argv, validated with
`visudo`, and sorted last (`zz-couchside-updates`, `zz-couchside-decky`) so a
distro's `wheel` rule can't shadow it. Only `allow-decky` can install new
software, and only the one thing it names. An interactive install offers the
Decky opt-in once (default no); a detached, app-driven update never asks and
never enables it.

Full detail on why the grants are shaped this way is in the **Security model**
section above.

## Uninstall

```sh
curl -fsSL https://couchside.tv/install.sh | bash -s -- --uninstall
```

That removes the service, sudoers rules, udev/modules-load drop-ins, the privileged helper and its units, the install dir (it asks before deleting the token), and the Decky Loader manager pieces if they were installed — the root wrapper `/etc/couchside/couchside-decky-loader`, the unit template `couchside-decky-loader@.service`, the `allow-decky` marker and declined stamp, the `zz-couchside-decky` grant, the run-state files under `/run/couchside/decky-loader.*`, and the user-side caches `~/.cache/couchside/decky-icons` and `~/.cache/couchside/decky-job.json`. **Decky Loader itself and your plugins are left alone.** To do it by hand:

```sh
sudo systemctl disable --now couchside.service
sudo rm -rf /etc/couchside /etc/sudoers.d/couchside ~/.local/opt/couchside
sudo rm -f /etc/udev/rules.d/99-couchside-uinput.rules \
           /etc/modules-load.d/couchside-uinput.conf \
           /etc/systemd/network/50-couchside-wol.link
sudo rm -f /etc/systemd/system/couchside.service && sudo systemctl daemon-reload
# SteamOS keep-list drop-in and the install manifest, if present
sudo rm -f /etc/atomic-update.conf.d/couchside.conf /var/lib/couchside/install-manifest
# Decky Loader manager pieces (agent 2.9.105+), if present; Decky itself is untouched
sudo rm -f /etc/sudoers.d/zz-couchside-decky \
           /etc/systemd/system/couchside-decky-loader@.service \
           /run/couchside/decky-loader.lock /run/couchside/decky-loader.log \
           /run/couchside/decky-loader.result
rm -rf ~/.cache/couchside/decky-icons ~/.cache/couchside/decky-job.json
sudo systemctl daemon-reload
```

Then delete the app from your phone.

## Development

Start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup, focused test commands and
review expectations. The [code map](docs/CODE_MAP.md) shows the main components,
request flow and security boundaries without depending on source line numbers.

- `agent/`: Linux service, privileged helper and platform ports.
- `app/`: Expo / React Native phone app, native modules and tests.
- Decky integration lives in the separate `emerytech/couchside-decky` repository.
- `protocol/`, `tests/`, `.github/workflows/`: shared contracts, regression checks and delivery.

Use [scripts/web-dev.sh](scripts/web-dev.sh) for a local browser preview. Mock mode
is useful for UI work, but does not replace device tests or isolate filesystem
writes. The API reference is in [agent/README.md](agent/README.md).

## Pricing & license

**The service is free and open source. The app's source is public. The official app builds are a free 7-day trial, then a one-time unlock: $4.99 summer launch price, rising to $7.99 on September 1.**

- **Service, installer, brand, docs: MIT.** Use them anywhere, for anything — including building your own client against the protocol. See [LICENSE](LICENSE).
- **Virtual Controller** is a separate [AGPL v3 add-on](virtual-controller/LICENSE). Its release archive contains its source, tests and [OpenPuck attribution](virtual-controller/NOTICE).
- **The mobile app (`app/`): source-available under the PolyForm Noncommercial License 1.0.0.** Read it, audit it, `npx expo run:ios` / `npx expo run:android` it onto your own phone, and modify it for personal, noncommercial use. What you can't do is sell it or redistribute it commercially. See [app/LICENSE](app/LICENSE). Local Expo development builds show **Unlocked · personal build**. For a personal release build, use the EAS `personal` profile or set `EXPO_PUBLIC_PERSONAL_BUILD=1` when bundling the app. Personal builds keep full gamepad access after seven days.
- **The official builds on the [App Store](https://apps.apple.com/app/id6786884115) and [Google Play](https://play.google.com/store/apps/details?id=com.ets3d.rescueremote) are free to download** with everything unlocked for 7 days, then a **one-time in-app unlock: $4.99 through the summer, rising to $7.99 on September 1**. No subscription, no accounts. Unlock before September 1 to keep a permanent **Early Adopter** badge. You're paying for signed, notarized, auto-updating builds and a setup that goes from `curl` to couch in under ten minutes. It's also the only funding this project has, so thank you.

© 2026 Taylor Emery (ETS3D LLC).
