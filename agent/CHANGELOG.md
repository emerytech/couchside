# Agent changelog

The text under each version heading becomes that GitHub release's body, which
is what the app shows as **"What's new"** on the *Box update available* card.

`scripts/release-agent.sh` extracts the section matching the AGENT version in
`couchsided.py` — not the tag, which is an app version — and **refuses to
publish** if there is no matching section.

Only the newest section is published. Boxes routinely skip several agent
versions between updates (2.9.38 straight to 2.9.41 here), so when a release
bundles more than one version, the top section must describe **everything a
user is getting**, not just the last change. That is deliberate:
before this file existed, the script wrote one hardcoded sentence — and only
when it had to *create* a release — so every agent release for months told users
the same thing regardless of what actually changed.

Write for the person holding the phone, not for the commit log. They are
deciding whether to press "Update now" on a machine across the room.

## 2.9.154

- **Find a connected Steam Controller from your phone.** In Couchside 2.9.94, open Pad → Controllers and tap Find to repeat its signal for up to 10 seconds. Tap Found it to stop early. A sleeping or powered-off controller needs to reconnect first.
- See which controller has Player 1, identify supported controllers, swap two players or turn off a supported Steam Controller. The app asks you to confirm swaps and power changes.
- Requires a securely paired phone and a supported Linux host running Steam. Portal is optional.

## 2.9.153

- **Stream from a supported Steam Machine with Portal beta.38.** In Couchside 2.9.93, open Setup → Prefs → General → Couchside Portal. After pairing a handheld and enabling Host, turn on streaming and restart the Steam Machine once.
- The host checks streaming at startup and keeps your pairings and sharing choices. If the check fails, the next restart uses standard Gaming Mode. You can still use controller mode.
- Portal stays optional. Video and audio start when you choose Show game on handheld.

## 2.9.152

- **Couchside Portal is an optional beta.** In Couchside 2.9.92, open Setup → Add-ons on each supported device to install Portal. Approve the change on that device. Existing pairings and Virtual Controller stay in place.
- Use a Steam Deck OLED or Legion Go 2 as a controller. Stream games from a supported Bazzite Deck NVIDIA host, including a headless host with a private Steam display. Stock Steam Machine hosts support controller mode only.
- Headless hosts can authorize a paired phone for 15 minutes. Run `couchside portal headless` in the host terminal, then enter the code under Add-ons. Steam Home sharing requires a separate choice.

## 2.9.151

- **Signed Decky updates.** Couchside now prepares a matching signed Decky plugin after each Linux agent release. Once the plugin is available, open Couchside in Quick Access and confirm the update. Your pairings, settings and controller mappings stay the same.

## 2.9.150

- **Privacy cleanup for the Linux agent.** Couchside now uses fictional device names and example addresses in demo data and setup examples. Your own device names, saved pairings and controller settings stay the same. You can update without pairing again.

## 2.9.149

- **Automatic controller recovery on Legion Go 2.** If both grips and Quick Access stop responding after waking from sleep, Couchside checks whether SteamOS has hidden the controller from Steam. When it detects this issue, it reconnects the controller and restores the original controls automatically. Give it a few seconds after waking.
- Recovery works locally with the default SteamOS controller profile, even without your phone or Decky. It leaves working controllers, custom profiles and active Virtual Controller sessions alone.

## 2.9.148

- **Finish service updates from your phone.** On SteamOS and Bazzite, open **Setup → Account** and choose **Update now**. Couchside can now use its installed helper to restart the service even when the older restart permission is missing. Leave the app open until the new version appears. Your device stays on.
- Phone updates keep your existing Couchside Player and screensaver choices. The Linux installer verifies the release signature before replacing the service.
- If an older installation has neither the helper nor restart permission, check the running version first. If it hasn’t changed, use **Quick Access → Decky → Couchside → Restart service** where available.

## 2.9.147

- **Update the Couchside plugin from your phone.** In Couchside 2.9.90 or later, select your SteamOS or Bazzite device and open **Setup → Account → Couchside plugin for Decky**. Choose **Check for plugin updates**. This works even when the old plugin reports a certificate error.
- If prompted, enter the six-digit PIN shown in Game Mode. It approves one signed update and leaves your other permissions unchanged. A newer bundled service may also update. After installation, you can restart Decky to refresh Quick Access.
- **Older devices** with a plugin below 0.2.111 can use the [Game Mode ZIP fallback](https://github.com/emerytech/couchside-decky/releases/tag/v0.2.111) if the service cannot update from the phone. Decky’s manual URL installer skips Couchside’s automatic signature check. Use the official link only.

## 2.9.146

- The handheld’s top bar shows its battery percentage and a bolt while plugged in. Green changes to yellow at 30% and red at 15%.
- **Virtual Controller (Beta)** lets you save multiple PCs on a handheld. Tap **Disconnect** to switch, select a PC and tap **Connect**. **Make default** chooses the PC selected next time.
- **Pair without a phone.** Update Couchside on both devices and open the updated Virtual Controller shortcut in Steam. Choose a nearby PC or tap **Find a PC**. Compare the check codes on both screens, then enter the TV’s six-digit PIN on the handheld only if they match. You can enter a local IP address if discovery misses a PC.
- **Install from Desktop Mode.** Download **Install-Couchside.desktop** from this release, open it and follow the prompts. On a supported handheld, accept the offer to add the Steam shortcut. If you already have the updated command-line tools, run `couchside virtual-controller --handheld` to add or refresh it.
- The controller PIN grants gamepad access and starts the receiver at login. Use **Actions → Virtual Controller** in the mobile app for optional keyboard access. Bazzite support remains experimental.

## 2.9.145

- **Virtual Controller (Beta)** now detects SteamOS and Bazzite separately. Use a handheld to play on your living-room PC, even when the two devices run different systems. Bazzite support is experimental.
- **Set up in Game Mode.** Update both agents and use Couchside 2.9.88 or later on your phone. Pair both devices securely and open **Actions → Virtual Controller**. Select both devices. If you already use the beta, disconnect and close the handheld launcher. Tap **Check both devices → Disable receiver** to stop the old version and keep your pairings. Then tap **Check both devices → Enable controller**.
- On supported Bazzite PCs, Couchside loads the driver for Steam Controller 2 and checks access automatically. If that mode is unavailable, the app offers a standard gamepad when supported. Keyboard and shortcut access is optional and can be revoked separately.
- The handheld now has two corner touchpads, adjustable wireless rumble, a screen sleep option and updated Steam library artwork. Available controls depend on your hardware and controller mode. Tap the sleeping screen to wake it.
- Local network connections prefer Ethernet where available and can fall back to Wi-Fi. Setup verifies the paired connection before you start playing.

## 2.9.144

- **Virtual Controller (Beta)** can now be set up from a compatible Couchside phone app. Update Couchside on both SteamOS devices, pair them securely with your phone, then open **Actions → Virtual Controller**. Select your handheld and Steam Machine and check the suggested controller type before enabling it. No Desktop Mode, terminal or SSH is needed for this setup.
- Couchside uses Steam Controller 2 when the receiver already has access. Otherwise, it offers an Xbox-style standard gamepad using existing permissions. The standard mode covers sticks, triggers, D-pad and buttons. It omits Steam-specific touchpads and motion.
- Tap **Open on handheld**, then **Connect** on its screen to start sending controls. Tap **Disconnect** or triple-press View to return to local controls. **Disable receiver** in the phone app stops the listener and keeps your pairing.

## 2.9.143

- **Virtual Controller (Beta) for SteamOS** lets you play on a Steam Machine with your handheld over Wi-Fi or paired Bluetooth. No Decky Loader or phone update is required. Tested on Legion Go 2. Other handheld profiles are experimental.
- To opt in, install Couchside on both devices and run `couchside virtual-controller steam-machine.local` on the handheld in Desktop Mode. Substitute your Steam Machine's address. Setup uses SSH and asks before enabling virtual input. Open **Couchside Virtual Controller** in Steam or the handheld's Launch tab. Tap **Disconnect** to return to local controls. [Setup and removal guide](https://github.com/emerytech/couchside/blob/agent-v2.9.143/virtual-controller/README.md)
- Pairing codes from the Linux installer now use the running service’s connection details. The installer withholds the code if it can’t verify the service.
- Open **Actions → OpenPuck receiver** in the updated Couchside app to check your receiver firmware, inspect battery and signal, or run a ten-second wireless connection test.
- **Advanced pairing** shows the slots on each receiver and controller. Rename a pairing, move it between controller slots, or connect two empty slots while keeping your original pairing. Close Steam before editing. Wireless access depends on receiver firmware.
- Reinstall or update a compatible OpenPuck from the app. Couchside checks the firmware file and confirms that the receiver reconnects after flashing. Official Valve receivers support pairing tools only.

## 2.9.142

- Seeing “App 489830” in Play? Steam changed how it stores game names. Update the Couchside agent on this PC to restore titles in your recommendations. Your pairing and play history stay in place.

## 2.9.141

- Crimson Saber now includes ignition, crackle and retraction sounds for standalone and Decky installs. Existing custom WAVs take priority for each cue.

## 2.9.140

- On a Steam Machine with an addressable light bar, select Crimson Saber under RGB & Lighting → Themes. Ignite the blade from the left, let it shimmer red, and use Activate / Deactivate Saber to retract it. Supply your own WAV files for activation and sleep sounds.
- Upgrading from Decky's 2.9.136 also brings guided Air Mouse setup, LG TV pointer control, BG3 camera key release on disconnect, and Samsung TV pairing token renewal from the intervening Linux agent releases.

## 2.9.136

- Browse Decky's plugin store with current loader-version negotiation and clearer guidance when Decky itself needs an update.
- Correct loader version checks so an up-to-date installation is not offered an unnecessary update.
- Open Steam's uninstall confirmation for a known installed, idle game from its Couchside card. Steam owns the removal; Couchside refreshes the installed library afterward.
- Support optional validated TV appearance packs through the existing Steam appearance tools.
- Keep existing pairing, Xbox-compatible controls and helper configuration compatible.

## 2.9.135

- Add HDMI-CEC source discovery and switching for supported boxes. Devices that do not advertise themselves over CEC may need the TV's own input menu.
- Includes 2.9.134's optional Couchside Themes (Beta), lighting effects and editable sequences, and optional Couchside Player sample-film prototype.
- Includes earlier secure-connection and private file-upload improvements. Existing pairing, controls and helper configuration remain compatible.
- Availability depends on the box, TV and installed optional add-ons. This candidate is not yet published.

## 2.9.134

- Add optional Couchside Themes (Beta), with console-style layouts, a theme picker and Theme Studio. Themes remain off until applied, and Steam's normal home can be restored.
- Expand supported lighting effects and editable sequences, including supported handheld ring controls. Available effects depend on the lighting hardware.
- Add the optional Couchside Player sample-film prototype, with playback progress, pause, seek and stop controls from the phone.
- Includes 2.9.133's clearer Couch Mode explanations and the earlier secure-connection, private file-upload and controller-diagnostic improvements. Existing pairing and controls remain compatible.

## 2.9.133

- Couch Mode now explains when automatic TV input switching is unavailable, without implying that a paired TV has no working controls. TV power, session switching, display and audio behavior are unchanged.
- Includes 2.9.132 secure-connection responsiveness and private, atomic file uploads, plus the earlier transfer-ticket permission and controller-diagnostic improvements.
- This is an agent update; no phone app update is required for the clearer stage explanation.

## 2.9.132

- Keep secure connections responsive when another device opens a TLS connection without finishing it. Incomplete handshakes now have a short deadline within the existing connection limit.
- Make file uploads safer: each transfer uses its own private temporary file and publishes the complete file atomically. Interrupted or simultaneous transfers cannot share a partial file, and existing destination symlinks are rejected.
- Completed uploads are readable and writable only by the box's desktop user. Existing apps, pairing credentials, upload interfaces and ordinary same-name replacements stay compatible.
- Includes 2.9.131 scoped transfer-ticket permissions and 2.9.130 controller diagnostics. This is an agent update; no phone app update is required.

## 2.9.131

- Tighten permissions on short-lived transfer tickets: image tickets can only read images, and upload tickets can only authorize one file upload.
- Keep existing apps, pairing credentials, image loading and file-upload interfaces compatible.
- Includes 2.9.130 controller diagnostics and automatic refresh of virtual-controller access after recovery.

## 2.9.130

- Refresh virtual-controller access in status responses so a startup permission failure does not remain cached after recovery.
- Add authenticated controller diagnostics distinguishing a missing input device, denied access, and a failed controller-creation attempt. Successful creation clears the recorded failure.
- Diagnostics do not create devices, change permissions, or alter input timing. Decky uses these details to offer targeted help instead of a generic reinstall message.

## 2.9.129

- Wake Box now uses the connected Ethernet adapter's wake address even when Wi-Fi carries other traffic. This improves waking machines connected by both Ethernet and Wi-Fi.
- Custom lighting sequences keep accurate frame timing, including real on/off strobe effects and delays between frames.
- Wake devices can save a verified setting for a specific USB port and device model with privileged helper 1.3.0. Saved rules survive reboots and SteamOS updates and are removed when Couchside is uninstalled. Older helpers retain session-only support.
- Includes the responsive Play/Steam library caches and control-queue improvements from 2.9.128.

## 2.9.128

**More responsive Steam data.** Slow Steam lookups now refresh in the background,
with a limit on simultaneous requests. Previously loaded data stays available
during temporary failures, and concurrent phone requests share the same refresh.

**More reliable wishlist prices.** Failed price lookups are retried instead of
being saved as an empty sale list. Switching Steam accounts also discards pending
results from the previous account.

Includes wishlist price-drop alerts from 2.9.127, with optional IsThereAnyDeal
all-time-low comparisons.

## 2.9.127

**Wishlist price drops.** With Steam connected, the Play tab now flags the games on
your wishlist that got cheaper since you last looked — and which are at their lowest
price ever (when IsThereAnyDeal is set up). The box remembers the prices for you; no
cloud, no account, and it only ever looks at your own wishlist.

## 2.9.126

**Fixes.** All-time-low prices (IsThereAnyDeal) now show up: the box was reading
IsThereAnyDeal's price data one level too shallow, so every lookup silently came
back empty. It also now sends your region in the format IsThereAnyDeal expects.
And a recommendation that read "untouched for 4 weeks ago" now reads "untouched
for 4 weeks."

## 2.9.125

**All-time-low prices (IsThereAnyDeal).** Add your own free IsThereAnyDeal API key
(Setup, next to the Steam key, with a link to the guide) and Couchside marks which
games in your deals and wishlist are at their lowest price ever — not just "on sale."
The key is opt-in, stored only on the box, never shown again, and used only to look
up all-time lows for the games you're already viewing.

## 2.9.124

**Weekly and monthly play time.** When Steam is connected, the Play tab now shows
how many hours you've played across your whole library in the last 7 and 30 days,
alongside the existing two-week figure. The agent keeps a small daily total on the
box (in your own config dir, never uploaded) so it can show real week/month trends
that Steam's API doesn't expose directly.

## 2.9.123

**Wishlist on sale.** With Steam connected, Couchside can show which games on your
Steam wishlist are discounted right now, with the price and how much off. It checks
only your own wishlist, only while the integration is on, about once an hour.

## 2.9.122

**Achievement progress.** With Steam connected, Couchside can show how far you are in a
game's achievements and highlight the rarest one you've earned — the percentage of all
players who have it. Reads only your own achievements, only while the integration is on.

## 2.9.121

**See what's on sale.** With Steam connected, Couchside adds an "On sale now" row —
current Steam specials with their discount and price, in your region. It's a public
price list (no account needed for it), shown only while your Steam integration is on,
and it refreshes about once an hour.

## 2.9.120

**Your Steam profile, on the box.** If you've connected a Steam Web API key, Couchside
now shows a profile card — your avatar, name, whether you're online, what you're playing
(even on another device), and your Steam level — plus a snapshot of your whole library:
how many games you own, total hours, your most-played, and how big the backlog is. All of
it reads only your own Steam account, only when you've opted in, and nothing new leaves the
box beyond the same Steam calls.

## 2.9.119

**Connect your Steam account for smarter picks (optional).** In the app's Advanced
settings you can now add your Steam profile and a free Steam Web API key. With it,
Couchside pulls your own Steam library and profile to make What-to-Play smarter and
add a few personal touches. It is entirely optional and stays off until you add a
key; the key lives only on your box, never leaves it except to talk to Steam itself,
and you can disconnect any time. This is the ONLY thing on the box that reaches the
internet — everything else stays on your network.

Set it up from a recent app; older apps simply don't show the option.

## 2.9.118

**Game Aura — your strip lights up in the game's colours.** On a box with an addressable LED
strip, Couchside can now wash the bar in colours pulled from the game you're playing: open the
strip's lighting card, and it suggests an aura for whatever's running, or pick one yourself from
the built-in library. A Faithful / Subtle / Punchy control keeps the original palette or pushes
it brighter. The aura stays until you change it, and — like every other strip effect — it steps
aside the moment Steam drives the lights itself, then picks back up when Steam is done.

This is the box side of the Aura library that shipped in the app: update the box and the auras
you already see on your phone start actually painting the strip. Needs Couchside 2.9.66 or newer
on your phone; older app versions keep working exactly as before.

## 2.9.117

**Your LED strip can show how the box is doing.** On boxes with an addressable light strip,
pick a reactive mode on the strip card and the bar tracks the box live: a CPU meter whose
length follows how busy the processor is and whose colour warms with its temperature, plus a
battery meter on boxes that have a battery. When Steam is driving the lights itself (Steam's
own light-bar animation in Game Mode, for example), Couchside steps aside and waits instead of
fighting it.

**A playtime countdown on the strip.** Set a timer and the bar drains as it runs down,
turning amber, then red near the end, with a flash in the last seconds. It follows the same
rule: Steam's own lights come first. When the timer runs out, the strip goes dark once and is
handed back, and a timer that ran out while the box was off stays finished after a reboot.

**Finer LED control.** Effect speed is now a smooth slider instead of three steps, and
colours can be softened all the way to white.

These need Couchside 2.9.63 or newer on your phone. Older app versions keep working as
before and simply don't show the new modes.

## 2.9.116

**Your Steam Deck keeps Couchside through SteamOS updates.** A SteamOS update throws away
most changes to the system folder, and that has been taking Couchside's pairing token file,
its controller rules and its sudo permissions with it, while the service itself kept
running with pieces missing. The box now tells SteamOS to keep those files, so the next
update leaves them alone. If an earlier update already took some, the app's Console shows
"Box installation is damaged" with the one command that puts them back, and running that
command keeps your existing phone pairings.

**Safer handling of the pairing key on the box.** The installer no longer lets a file
planted in the service's own state folder steer where it writes the pairing key. A box
installed with `--no-sudoers` now gets a repair command that keeps that choice.

## 2.9.115

**Your box comes back to Game Mode after a Bazzite update.** On boxes set to "Boots into:
Game Mode" in Couchside, updating to Bazzite 44 could leave the TV sitting at a login
screen: the setting still pointed at Game Mode's old name, which Bazzite 44 renamed. The
service now notices that on its own, clears it, and brings the box back to Game Mode, and it
no longer changes that setting while an OS update is waiting to install. Couch Mode works on
Bazzite 44 again too.

**Removing the Couchside panel from Decky now sticks.** If you remove Couchside from Decky's
plugin list, updates no longer put it back, and the box keeps running Couchside on its own.
Want it back later? Run the installer on the box with `--decky`.

## 2.9.114

**The box no longer goes dark if its pairing key goes missing.** After a SteamOS
3.8.28 update, at least one Steam Deck lost the file that holds its pairing key, and
the box service refused to start, so the phone just saw the box as offline. The
service now keeps a backup copy of the key next to its other settings, in a place
that survived that update, and uses it if the original is ever lost, so your phones
stay paired. Existing boxes make the copy on their own the next time the service
starts. If both are ever missing, the service still comes up and shows a fresh
pairing QR (`couchside pair`) instead of staying dark.

## 2.9.113

**Security fix for the box's own local pages.** The pages the box shows only to
itself — the pairing QR, the update screen, and the new on-box quick panel — first
check that the request really came from the box, not from somewhere on your
network. That check accepted a specially crafted web address that merely *looked*
local (it began with "127."); it now requires a genuinely local address. The only
way to reach this was a web page loaded in a browser running on the box itself,
and we have no indication anyone did — but please update. The Windows agent
(0.4.12-win) gets the same fix.

**Groundwork for a Steam Deck quick panel.** The box can now show a small
Couchside panel on its own screen in Game Mode — live temperatures, memory and
uptime plus the same quick actions as the phone — without Decky and without
touching Steam's own interface. Nothing new appears in the app yet; a later app
update will add the button that opens it.

## 2.9.111

**Arm your controller to wake the box.** If a controller (or its dongle) can wake
the machine from sleep, you can now turn that on from the phone — pick the device
in the power menu and arm it, instead of hunting through BIOS or a terminal. It
only offers devices the box actually reports as wake-capable, and the change is
made by the box's own privileged helper — nothing you send from the phone becomes
a command or a file path.

## 2.9.112

**Your media apps now open on the TV in Game Mode too.** Kodi, Plex and the rest
used to only launch when the box was on its desktop; on a Steam Deck / Steam
Machine in Game Mode the tiles were hidden. Now they launch there as well, by
opening through Steam so the app actually shows up on the TV. Still only the apps
Couchside knows by name, still the box's own copy.

## 2.9.110

**Open your media apps from the phone.** On a box running the DESKTOP session, if
it has Kodi, Plex, Jellyfin, Moonlight, VLC or Spotify installed natively, they
now show up in Watch and launch with a tap — no more being limited to the web
services. Kodi opens straight into its fullscreen TV mode where it offers one.
(On a Steam Deck / Steam Machine in Game Mode the tiles stay hidden for now —
launching a native app there needs a bit more plumbing, coming in a later update.)

Only apps Couchside knows by name are offered, and it only ever launches the
box's own copy — nothing you send from the phone becomes a command.

**More Steam settings shortcuts.** The Pad's Steam menu can now jump straight to
the Notifications and In Game settings pages, alongside the ones it already had.

## 2.9.109

**Paste from the box, and watch the network move.** Copy something on the box
— a link, a login code, a path — and pull it straight onto your phone with a
tap, no typing it back by hand. And the Console's vitals now show live network
throughput, so you can see a download actually pulling instead of guessing from
the progress bar.

Both are read-only and stay on your LAN. Paste-from-box works on a desktop
session; in Steam's Game Mode the clipboard isn't reachable, so it quietly
doesn't offer it there.

## 2.9.108

**Your phone stays paired.** Some people found their phone losing its
connection to the box every couple of weeks and having to pair again from
scratch. The cause: two ways the box could quietly forget its own security
key — a small typo in its settings file, or a settings file that was busy for
a moment while something saved — and a box with a new key looks like a
stranger to the phone, which rightly refuses it. The box now keeps its key
through both, so a pairing lasts until you remove it. Nothing to redo: if
you've been re-pairing, this is the last time.

And if the settings file ever does break badly enough that the box can't read
it at all, the box now says so — the phone can tell you "the settings file is
broken" instead of "the box may be restarting". Pressing the box-software
update while one is already running no longer starts a second one on top of
it.

## 2.9.107

**More at a glance on the Console.** The vitals strip now shows your CPU's live
clock speed, and — on a handheld — how healthy the battery is: its full-charge
capacity compared to when it was new, plus how many charge cycles it has been
through, so a tired battery is easy to tell from a fresh one. When a game is
running, each GPU also reports how many watts it is drawing and how fast its
cores are clocked. Every one of these shows up only on boxes that actually
measure it, so a machine that can't report a number simply doesn't display it —
nothing to turn on.

## 2.9.106

**Your light bar stops fighting Steam.** On a Steam Deck or Steam Machine, Steam
sometimes takes over the front light bar for itself — for example to show download
progress. If you had a Couchside effect running (a rainbow or any animation), the
two used to fight over the bar and it flickered. Now Couchside notices when Steam
has taken the bar, quietly steps aside so Steam's own lighting shows cleanly, and
brings your effect back on its own a few seconds after Steam is done. Nothing to
set — a bar that wasn't flickering is unaffected.

## 2.9.105

**Install Decky Loader and manage its plugins from your phone.** A new Decky
Loader row in Setup › Utilities (and a Decky card in Setup › Account) can
install, repair, update or remove Decky Loader on the box, and a new Decky
screen lists your installed plugins, updates or removes them one at a time, and
installs new ones from the official Decky store. It stays off until you run
`couchside allow-decky on` on the box once — that step lets the app control a
root-level service, so the command spells out exactly what it enables before it
does anything. Repair installs the latest **stable** loader and restarts every
plugin; Decky's own in-app updater is not used. A box without Decky Loader is
unchanged, and a box that has not opted in only gains a hint on how to.

**The secure connection heals itself after an update.** On an encrypted box, if a
restart or update ever left the box unable to re-open its secure port, the app
used to sit stuck reconnecting until you rebooted the box by hand. The agent now
re-binds that port on its own within seconds — the connection comes back without
you touching the box. Nothing changes when it was already working.

## 2.9.104

**Switch your TV to the box, over HDMI-CEC.** On a box with real CEC (a Steam
Machine, most modern motherboards) the app's "switch the TV to this box" button
now works — one tap wakes the TV and pulls it to the box's HDMI input, no
universal-remote setup, no IR blaster. It was already there for the serial-panel
boxes; now CEC boxes get it too. Nothing changes on a box without CEC.

## 2.9.103

**The Player no longer requires Google Chrome.** Couchside Player (the experimental
Watch tile) only ever looked for Google Chrome, so on a de-Googled box it quietly
did nothing. It now works with any Chromium-based browser that can play DRM — Brave,
Vivaldi, Microsoft Edge, ungoogled-chromium or plain Chromium — and picks up
whichever one you already have. Chrome still works exactly as before, so nothing
changes for boxes already set up on it. If none of these is installed the Player
stays hidden rather than opening a black screen. (The Player is still early — expect
rough edges.)

## 2.9.102

**The light-bar themes actually light up now.** Portal, Police, Rainbow River and
Heartbeat in the LED card played to a dark strip — the box accepted the tap and
then rendered every frame as "off", so nothing visibly happened. Fixed: all four
built-in themes now animate the strip the way they were designed to (verified on
a Steam Machine's light bar). Solid colours, firmware effects and your own saved
presets were never affected. If you're a version or two behind, this update also
brings the Combos panel (hold the keyboard button on the Pad for one-tap copy /
paste / Kodi and media shortcuts) and a fix for the first keypress after
connecting sometimes being dropped.

## 2.9.101

**Combos, and a snappier connection.** This powers the app's new Combos panel —
hold the keyboard button on the Pad to fire one-tap key combinations: copy,
paste and more for the desktop, plus Kodi and media shortcuts (play/pause,
context menu, info, back). It also fixes a first-tap hiccup — the very first key
or combo you sent right after connecting could get dropped while the box got
ready; now it lands every time. Pairs with the matching app update; older phones
keep working unchanged.

## 2.9.99

**See the volume on your phone.** When you change the volume from the Couchside
app, your phone now flashes the change instantly — so you can tell it worked
without looking at the TV. This pairs with the matching app update; older phones
are unaffected. Also carries the earlier fix so games launch reliably from the
couch (the box now finds the right display instead of guessing).

## 2.9.98

**Games launch reliably from the couch.** On some setups, launching a game from
the app could fail with Steam's "Unable to open a connection to X" instead of
starting the game — the box couldn't tell which display to launch onto and
guessed wrong. It now reads the right display from your running session, so a
tap on the phone starts the game like it should. If yours already worked, nothing
changes.

## 2.9.97

**Light themes update from the box.** Built-in RGB strip themes (Portal, Rainbow
River, Heartbeat, Police) now live on the box, so new ones arrive with a box
update and show up in the app on their own — no app-store wait. Other boxes are
unaffected.

## 2.9.96

**Watch d-pad works even when the box's window isn't in front.** The pad's OK and
Back now drive the page directly instead of typing a key at whatever the box has
focused, so they keep working after you switch away and back on the box. No change
for other boxes.

## 2.9.95

**Move around a streaming site from the couch.** The Watch screen's swipe pad now
moves between tiles in **all four directions** on Netflix, YouTube and the rest —
including in Game Mode, where the old key-based approach used to pop Steam's side
menu instead of moving. Pages also open **properly sized for a TV** now (zoomed for
the couch, adjustable from the app), and every service's home page is navigable —
including the ones that used to ignore the pad entirely. Also hardens the keyboard
channel: a malformed key from a client is refused cleanly instead of dropping the
remote's connection. Boxes coming from an older version also get the Legion Go S
thumbstick lighting fixes, quicker game-list switching and a pairing fix; other
boxes are unaffected.

## 2.9.94

**Legion Go S thumbstick lighting — colours and effects that actually stick.** The
rings run whatever their firmware is set to, so just sending a colour left them
spinning their factory rainbow. The box now switches them to a solid colour when you
pick one, and can also run their built-in **rainbow** and **breathe** effects — all
from the Light card, and it survives a reboot. (This finishes the half-done fix in
2.9.93, which lit the rings but left the rainbow running.) Also included for boxes
coming from an older version: quicker game-list switching and a pairing fix. Other
boxes are unaffected.

## 2.9.93

**Legion Go S thumbstick lighting now works from the app.** The Go S drives its
joystick-ring RGB through a special mode that turns the lights OFF the instant any
setting is written — so the app would "set a colour" and the rings would just stay
dark. The box now speaks that driver's language: pick a colour and brightness from
the Light card and the rings actually light up, and stay lit across reboots. (Effect
buttons show as a solid colour on the rings for now — the driver's own animations
aren't safely controllable yet.) Other boxes are unaffected.

Also in this update: switching between your game lists (Steam Link and your
uninstalled-games list) is quicker — the box no longer re-reads a multi-megabyte
Steam file each time — plus a small pairing-robustness fix.

## 2.9.92

**Your game lists stop re-reading a big file every time you look at them.** The box
kept the names for Steam Link and your uninstalled-games list in two separate
caches that knocked each other over, so switching between those screens made it
re-read a multi-megabyte Steam file each time — about a fifth of a second of work
on a 1,500-game library, over and over. It now reads that file once and both
screens share it. Same names, same lists; the box just stops doing the work twice.

**Pairing is steadier against junk input.** If something on your network sent the
pairing endpoint a malformed request, the box answered with a server error instead
of a clean refusal. It now refuses cleanly, the way it always did for a wrong PIN.
Nothing about how you pair changes, and no PIN or token was ever exposed by this —
the box was just giving an untidy answer to a question it should simply decline.

## 2.9.91

**Build your own light-strip animations, frame by frame.** Custom timed sequences
can now hold each frame for a **different** length of time, so a pattern can linger
on one look and flash quickly through others. This is what powers the app's new
**frame-by-frame strip editor** — paint a look, capture it as a frame, set how long
each frame plays, and the box loops them on its own (and remembers across reboots).
Older sequences keep playing exactly as before. Show up in the app's Light card once
your app updates too.

## 2.9.90

**More ways to light up your strip.** If your box has an addressable RGB strip —
like a Steam Machine's — it can now run a bunch of new looks: a one-way "circle"
chase that wraps around, a comet with a fading tail, a colour wipe, and a twinkle,
each with a direction control. It also gained **custom timed sequences** — the box
plays a series of frames you set on a loop, which is what powers new presets like a
red/blue "Police" flasher and (soon) a build-your-own pattern editor. These show up
in the app's Light card once your app updates too.

## 2.9.89

**Your light strip stops reverting.** If your box has an addressable RGB strip —
like a Steam Machine's — switching between Game Mode and the desktop, or restarting,
used to knock the strip back to its factory default and undo your effect. The box
now notices when something resets the strip and re-applies your effect within a few
seconds, so your night-rider (or whatever you set) stays put. Also cleans up a case
where a saved strip effect and older hand-painted colours could fight each other.

## 2.9.88

**Encryption, on by default.** Your box now protects its connection automatically.
On this update it creates its own security certificate and starts serving an
encrypted channel **alongside** the normal one — nothing you use changes, and older
phones keep working exactly as before (the plain connection never goes away). Pair
or re-pair this box in the app to see the new green lock, which means the link to
this box is encrypted and pinned to this exact machine so nothing else on your
network can read it. (Prefer it off? Set `tls` `enabled` to false in the box config.)

## 2.9.87

**A much faster remote screen in Game Mode.** When your box is in Steam Game Mode
(Big Picture), opening the remote screen viewer on the phone used to hang for
several seconds — sometimes up to ten — before the first picture appeared. Now it
goes straight to the live preview, so what's on your TV shows up on the phone in
about a second. (Game Mode can't do the fully smooth video the desktop uses — that
is a limit of the game compositor itself, not the app — so this is the fastest
preview Game Mode can give.) Desktop sessions are unchanged and still stream smooth
video. The viewer also keeps up now when you switch between Game Mode and the
desktop without restarting anything.

## 2.9.86

**Correct CPU temperature on AMD boxes.** On some AMD builds (for example a Ryzen
7800X3D on a Gigabyte board) the Console showed a single, frozen CPU temperature
that never moved. The box was reading the wrong sensor. It now finds the real CPU
temperature on AMD as well as Intel, so the reading tracks your machine. Everything
from the last update is here too:

**Your light bar, brought to life.** If your box has an addressable RGB strip —
like a Steam Machine's — the app now drives the whole strip at once. Run a real
"night rider" sweep, a rainbow, or a breathe, and they run **on the box itself**,
so they keep going with the phone closed, asleep, or gone, and come back after a
reboot. Paint each LED its own colour by hand and save the look, pick one colour
and brightness for the whole strip, and save named presets you can tap to recall.

**Whole-system RGB.** If you run OpenRGB on the box, a new card controls your
motherboard, RAM and strip lighting from the phone too — including a real sweep
across the zones.

Everything the LIGHT card does still works, and simple front/status LEDs now get
effects and presets as well.

## 2.9.83

**Pairing now works on desktop-session boxes.** On a box sitting at the Linux
desktop (not Game Mode), the pairing PIN could fail to appear on the box's screen
— a hard stop, since you can't finish setup without it. The box now reliably shows
the PIN full-screen. (Game Mode was unaffected.) Everything from the last update is
here too:

**Fluid remote desktop.** When your box has a hardware H.264 encoder, the Control
screen streams smooth, hardware-decoded video — trackpad, tap-to-point, keyboard,
landscape — much closer to sitting at the machine. Boxes without an encoder keep
the existing view.

**Switch your audio output from the couch.** A new AUDIO OUTPUT card moves the
box's sound to the TV, a speaker, or its built-in output with one tap.

**Set your box's light from the phone.** A new LIGHT card sets a controllable front
RGB/status LED's colour and brightness, or turns it off.

## 2.9.82

Three features, now with a more reliable fluid remote desktop.

**Fluid remote desktop.** When your box has a hardware H.264 encoder, the Control
screen streams smooth, hardware-decoded video — the same trackpad, tap-to-point,
keyboard and landscape mode, much closer to sitting at the machine. This update
fixes two cases where it could fail to start and drop back to the older
frame-by-frame view: the app now switches up to H.264 the moment your box gains an
encoder, and the capability check no longer stalls while a screen-share prompt is
open. Boxes without an encoder keep the existing view automatically. LAN-only.

**Switch your audio output from the couch.** A new AUDIO OUTPUT card on the
Console tab lists the devices your box can play through — the TV over HDMI, a
Bluetooth speaker, the built-in output — and moves the sound there with one tap,
including whatever is already playing.

**Set your box's light from the phone.** If your machine has a controllable front
RGB or status LED, a new LIGHT card sets its colour and brightness, or turns it
off. Boxes with no controllable LED don't show the card.

## 2.9.81

Three things land here if you're coming from an older agent.

**Fluid remote desktop.** When your box has a hardware H.264 video encoder, the
Control screen now streams smooth, hardware-decoded video instead of the older
frame-by-frame picture — much closer to sitting at the machine, with the same
trackpad, tap-to-point, keyboard and landscape mode. Boxes without an encoder
keep the existing view automatically. LAN-only, and it uses the same remote-
desktop module you already opted into.

**Switch your audio output from the couch.** A new AUDIO OUTPUT card on the
Console tab lists the devices your box can play through — the TV over HDMI, a
Bluetooth speaker, the built-in output — and one tap moves the sound there,
including whatever is already playing. Boxes without PipeWire/PulseAudio simply
don't show the card.

**Set your box's light from the phone.** If your machine has a controllable
front RGB or status LED, a new LIGHT card lets you pick a colour and brightness
(or turn it off) with a tap. Boxes with no controllable LED don't show the card —
and note that on many machines the LED files are locked to the system account, so
this needs a one-time permission grant before it can take effect.

## 2.9.80

**Switch your audio output from the couch.** A new AUDIO OUTPUT card on the
Console tab lists the devices your box can play through — the TV over HDMI, a
Bluetooth speaker, the built-in output — and one tap moves the sound there,
including whatever is already playing. LAN-only like everything else; boxes
without PipeWire/PulseAudio simply don't show the card.

## 2.9.79

**Steer your Steam Big Picture menus from the phone.** With the remote-desktop
module installed, the Control screen now works in Game Mode too: tap a Big
Picture menu item on your phone and it selects there, with a D-pad + Select on the
toolbar as a fallback. (On the desktop it stays the full remote desktop.) Boxes
without the module, or in Game Mode without it, are unaffected.

## 2.9.78

**"Switch to Game Mode" works on the newest SteamOS.** On a Steam Machine, a
Legion Go S, or any box running a recent SteamOS build, the Couch button now
hands the box to Game Mode correctly instead of falling back to Big Picture (or
failing with an "Unable to open a connection to X" error). Your box's Game Mode
session is now recognised by the name current SteamOS ships it under.

**Smoother remote desktop (opt-in module).** For boxes with the remote-desktop
module installed, controlling the desktop from your phone is markedly more fluid:
reopening the view is instant, the picture stays low-latency under motion,
there's an on-screen keyboard, and a full-screen landscape "Remote Desktop" mode.
Boxes without the module are unaffected.

## 2.9.77

**OpenPuck firmware now comes straight from the source.** Flashing an OpenPuck
receiver fetches the firmware at flash time from the maintained OpenPuck build on
GitHub, verifies it (exact checksum + size + UF2 format) before writing a single
byte, and caches it so the next flash is instant. A copy is still seeded at
install time, so flashing works with the box offline. New: an optional "check for
newer firmware" — the box never installs a newer build on its own; you choose.

## 2.9.76

**Your whole library, instantly.** The Not-installed page used to fill in game
names through Steam's rate-limited store API, so a big library appeared a few
dozen games at a time (an 1101-app library showed 88 after days). The box now
reads the names Steam already keeps on disk and sends them with the list — every
game appears immediately, alphabetical and searchable, even with the internet
down. Genres and release years still fill in gradually for the filters.

## 2.9.75

**Utilities can now flash an OpenPuck receiver.** The OpenPuck utility gained a
Flash button: plug an nRF52840 board into the box (in its UF2 bootloader), press
Flash, and Couchside writes the OpenPuck firmware — the board reboots as a Steam
Controller 2 wireless receiver. The firmware is fetched and verified by the
installer, so flashing works with the box offline; the bootloader is kept, so you
can re-flash any time. HDMI-CEC detection is now honest about whether the box can
actually open the CEC device (so a permissions fix shows up), and the installer
adds a udev rule that grants that access. Needs the app that ships alongside this
agent.

## 2.9.74

**Utilities — one-click hardware helpers (new, opt-in).** Setup gains a Utilities
section that shows what your box can help with: flashing an nRF52840 board into an
OpenPuck Steam Controller receiver, and turning on HDMI-CEC so the box can power
your TV and switch inputs over the HDMI cable. This first release only *detects*
and reports status — it tells you when a board is plugged in and ready, or when a
CEC adapter is present — with the flashing and enabling actions to follow. It's
off by default; turn it on under Setup, and older apps don't show it at all.

## 2.9.73

**Install a game you own but haven't downloaded.** Couchside can now list the
Steam games in your library that aren't on the box yet and start the download
from your phone. It reads the library your Steam client already cached on disk —
no Steam account, no API key, nothing leaves the box — and hands the install to
Steam itself, so it only ever installs a game you actually own. Needs the app
that ships alongside this agent; older apps simply don't show the new section.

## 2.9.72

**Per-game install size.** Each Steam game now reports how much disk it is
using, read straight out of Steam's own `appmanifest_*.acf`. The app pairs it
with playtime to answer the question you actually have when a drive fills up:
what is big, and which of it have I never played?

Costs nothing extra to collect — those manifests were already being read to
find your games in the first place. A game Steam has not measured yet reports
no size at all rather than a zero, because "0 GB" reads as free space that is
not free.

## 2.9.71

- **Fresh installs work again on a Steam Deck.** The installer stopped partway
  through on SteamOS — it tried to create a folder in a place SteamOS keeps
  read-only, and quit before the service was fully set up. It now puts that
  piece somewhere writable instead. Nothing to do on an existing install; this
  only affected setting up a new box.
- **Couchside's own log is no longer listed as a broken service.** On Windows
  the Console showed a permanent yellow `couchside-agent inactive/not-found`.
  It was never a service — it is there so its log shows up in the Logs tab —
  so it no longer pretends to be one. Requires the Windows service 0.4.5-win.
- **The app can now tell you what you've actually played.** The service reads
  the playtime Steam already records on your own machine, so the app can sort
  and filter your library by hours played and last played. It never leaves your
  box: no Steam account, no API key, nothing sent anywhere.
- **Update wrappers work again.** The helper looked for the flatpak and OS
  update commands in a folder the installer never wrote to, so both quietly
  reported "unavailable" on every box.

## 2.9.70

- **Big Picture on boxes that can't do Game Mode.** If your machine has Steam
  but isn't a Steam Deck / Bazzite-style setup, the couch control now opens
  **Steam Big Picture** on it instead of being missing entirely — tap to open,
  long-press to come back to the desktop. Boxes that can do the real Game Mode
  handoff are unaffected and keep it.
- **The Console shows the right OS name on Nobara** (and any distro that bakes
  its version into the name) — it was reading "Nobara Linux 43 … 43".
- **Uninstalling now removes everything**, including the privileged helper
  added in 2.9.69. Re-running the installer restores it.

## 2.9.69

- **Groundwork release: a safer way for Couchside to do its privileged work.**
  A small root-side helper now ships alongside the agent and takes over the
  boot-session steering that previously ran through sudo rules. You should
  notice nothing — every feature behaves exactly as before — but under the
  hood each privileged action is now a single named operation that is checked
  and refused unless it is exactly right, and a box whose login manager
  changes no longer needs the installer re-run to keep "Boots into" working.
  The old path remains as a fallback, so updating is safe on every box.
- Re-run the installer (or use the app's update button) to get the helper;
  a quick agent-only update works too and simply keeps the previous behaviour.

## 2.9.68

- **The Console now shows which OS your box runs**, under the service version —
  "Bazzite 43", "CachyOS rolling", "SteamOS 3.8.21". Handy when you have more
  than one box, and the first thing worth knowing in a bug report.

## 2.9.67

The "Boots into" setting was breaking your box's own session switching. It
isn't any more.

- **Switching to the desktop works again.** If you had ever set "Boots into",
  Couchside left a file on the box telling it which session to start — and
  because every switch to the desktop is really the box logging in again, that
  file overruled the switch and sent you straight back to Game Mode. It broke
  **Steam's own "Switch to Desktop" button** too, which made it look like your
  distro was at fault. The setting now writes that file only while the box is
  shutting down, so nothing of ours is in the way while you are using it.

- **A switch that doesn't happen no longer says it worked.** Leaving Game Mode
  reported success as soon as the box accepted the request, without checking
  where you actually ended up. It waits and tells you the truth now.

- **Every GPU is reported, not just the first one.** On a machine with two —
  a laptop with an integrated chip and a discrete card — Couchside picked
  whichever came first, which was usually the integrated one, and showed its
  small memory carve-out as if it were your graphics card. Both now appear,
  with their own temperature and memory.

## 2.9.66

Machines that aren't SteamOS or Bazzite get features they should have had all
along, and one setting stops pretending to work.

- **"Boots into" works on newer KDE login screens.** KDE is moving from SDDM to
  plasmalogin, and CachyOS handheld images already ship it. On those boxes the
  card appeared, said "unknown", and quietly did nothing — every change was
  written to a folder the machine does not have. It now finds the login manager
  your box actually runs and writes where that manager reads, so the setting
  takes effect on the next boot.

- **"Restart session" aims at the right service.** The fix-a-black-screen button
  was hardcoded to SDDM. On a box running something else it either failed or,
  worse, could have started a second login manager on top of your live session.

- **Couch Mode, the desktop controls and the controller shortcut show up on more
  machines.** They were offered based on the name in your box's OS file, so a
  CachyOS or ChimeraOS machine carrying exactly the same session tooling as a
  Steam Deck was refused for its name alone. Couchside now checks whether the
  box can actually make the switch.

- **A box whose login manager can't be identified hides the boot setting**
  instead of showing one that silently does nothing. A missing control is
  better than one that lies.

## 2.9.65

Three fixes, all found by testing against real boxes rather than reading code.

- **"Return to Game Mode" no longer appears when you are already in Game Mode.**
  Tapping it there did more than nothing: it quietly changed what your box boots
  into, and it could restart the session out from under a running game. The
  button is still there when you are on the desktop, which is when it makes
  sense. If a Game Mode session ever wedges, the app can still restart it.

- **Storage no longer shows the same drive twice.** On Bazzite the card listed
  `/home` and `/var` as two separate disks with identical numbers, so a 464 GB
  drive read as though you had nearly a terabyte. They are two names for one
  filesystem, and now they count once. Steam Decks were never affected.

- **Custom Steam machines can read their boot setting again.** On boxes that use
  greetd instead of SDDM, asking the box which mode it starts in failed outright,
  so the "Boots into" card never loaded. It answers now.

## 2.9.64

The Couchside Player arrives — an optional, experimental add-on.

- **Streaming services, driven from your phone.** Install the Couchside Player
  add-on and a new tile appears in Game Mode that opens Netflix, YouTube, Max,
  Hulu, Disney+ and the rest on the TV. Pick a service from the phone, send it a
  link, or search a title without typing on the TV — the box opens that
  service's own results. Play, pause, skip and mute all work from the phone
  while it plays.
- **A home screen on the TV.** The tile has its own picker with a proper
  highlight you can move with the swipe pad, for when the phone is not the thing
  in your hand.
- **It is EARLY.** Expect rough edges. Streaming sites still need the trackpad
  rather than the d-pad — they do not let a remote move a highlight, which is a
  limitation of those sites rather than something we can change from outside.
  Switching services can also leave the TV showing the previous screen; stop and
  pick again if that happens.
- **Entirely opt-in.** Re-run the installer and say yes, or pass `--player`.
  A box that never asks for it is unchanged, and the app hides the whole feature
  on any box without it.

Also in this release:

- **"Boots into" no longer quietly reverts.** SteamOS and Bazzite both ship a
  script that writes the same login setting Couchside was writing — and its file
  took priority over ours, so anything that ran it (switching to Desktop from the
  phone, or Couch Mode) put the setting back without telling you. Ours now takes
  priority and survives. Setting it still never disturbs the session you are in;
  it applies at the next boot.

## 2.9.63

A boot-session fix for Bazzite, and early groundwork for other kinds of box.

- **Fixed: "Boots into → Desktop" could leave a Bazzite box at the login
  screen.** It pointed the automatic login at a desktop session that exists on
  SteamOS but not on Bazzite, so the box stopped at the password prompt and then
  came up in Game Mode anyway — and if your Couchside service runs under your own
  login, it would not start until you signed in, so the phone lost the box. The
  box now uses a desktop session it has confirmed is installed, and refuses to
  change the setting at all if it cannot find one. **This is the part of this
  release that is tested and working.**
- **Groundwork, ALPHA — boxes that do not use SDDM.** The box can now identify
  which login manager it runs, and there is early support for setting the boot
  session on **greetd** (common on Arch/CachyOS gamescope builds and ChimeraOS).
  **This has not been tested on a real greetd machine yet** — it is written
  ahead of proper support rather than proven, so treat it as experimental and
  expect it may not work. GDM and LightDM are recognised but not supported at
  all yet; on those the setting simply will not appear.
- If greetd support does run, your existing configuration is preserved and a
  backup is saved beside it, and anything that cannot be changed safely is left
  alone rather than risking your boot.

## 2.9.62

Fixes "Boots into: Desktop" on Bazzite.

- **Setting your box to boot into Desktop could leave it at the login screen.**
  It pointed the automatic login at a desktop session name that exists on
  SteamOS but not on Bazzite, so the box stopped at the password prompt instead
  and then came up in Game Mode anyway. If your box also runs the Couchside
  service under your own login, it would not have started until you signed in —
  so the phone lost the box. The box now checks which desktop sessions are
  actually installed and uses one of those, and refuses to change the setting at
  all if it cannot find one, rather than leaving you locked out.
- If you hit this, the setting is repaired automatically the next time you set
  it; no need to touch the box.

## 2.9.61

Small fixes to the pairing screen and to updating.

- **The "get the app" code now opens a page with just the two store links** —
  App Store and Google Play, nothing else. It used to drop you on the middle of
  the website, which is a lot to wade through when you are stood in front of the
  TV holding a phone.
- **Updating no longer restarts your other Decky plugins.** Every update used to
  reload Decky Loader whether or not the Couchside panel had actually changed,
  which restarted everything else you have installed alongside it. Now it only
  happens when the panel is genuinely new.

## 2.9.60

Your box now tells the app more about itself, and box-software updates finish cleanly.

- **What it's actually sending the TV.** The box reports its live resolution and
  refresh rate, plus HDR and VRR state, the monitor's own name, and which speaker
  is playing — the new Display / Audio panel on the Console tab, once your app
  updates to match. It reads the real signal, not what the box was asked for, so
  it won't tell you HDR is on when the panel is showing SDR.
- **Updating box software no longer hangs.** Updating your flatpaks from the phone
  used to sit on "Updating…" when an app couldn't be updated (an end-of-life
  runtime, say) — now the box reports when the update itself finishes, so the
  card completes and an OS update behind it isn't left waiting.

## 2.9.58

Choose which mode your box starts in.

- **Boots into: Game Mode, Desktop, or Last used.** A new card at the top of the
  Actions tab. The switches below it have always been one-shot — they change
  what is on screen now and the box still comes back up however it was set. This
  is the setting that actually decides that.
- Works on Bazzite as well as SteamOS. They do it in completely different ways
  under the hood, so boxes that can't do it simply don't show the card.

## 2.9.57

Your streaming apps now show up in the phone's Launch tab.

- **Netflix, Hulu, Disney+, Prime Video, Max — and anything else you have added
  to Steam yourself.** Until now the Launch tab only listed games you had
  installed through Steam, which on a SteamOS or Bazzite box leaves out almost
  everything you actually watch. Streaming services, EmuDeck's launchers, a
  browser shortcut, Waydroid — all of those are "non-Steam shortcuts", and the
  phone could not see any of them. On the box this was tested on, that was 5
  things listed out of 36 that were really there.
- Tap one and it opens on the TV exactly as it would if you had picked the tile
  with a controller — same app, same window, so you stay signed in.
- Nothing to set up. If you have no shortcuts, the Launch tab looks exactly as
  it did before.

## 2.9.56

Send files to the box from your phone — and the screen preview works again.

- **Send a file to your box.** A new card on the Console tab: pick anything on
  your phone — a ROM, a save, a PDF, a photo — and it lands in
  `~/Downloads/Couchside` on the box. Big files are fine; they stream straight
  across rather than being held in memory. On the desktop, **Show on box** opens
  that folder on the TV so you can get at what you just sent.
- **The screen preview is fixed.** If you had ever switched between Game Mode
  and the desktop, the preview would quietly stop updating — a stale picture, or
  nothing at all, taking about nine seconds to give up each time. It was aiming
  at the session you had left, which sticks around after it ends. The box now
  checks whether that session is genuinely still running, so the preview follows
  you between Game Mode and the desktop.
- **Preview frames arrive about 2.4x faster** — roughly two seconds down to
  under one — so the Screen card feels far less sluggish.
- **Windows: pairing from the app works.** Tapping your PC in "Scan for boxes"
  used to fail with *unauthorized* — the PC had no way to show you a PIN, so the
  only ways in were the QR page or typing the token by hand. Now it shows a
  six-digit PIN on the PC's own screen, same as a Steam Deck.
- **Windows: a fix for the missing Pad tab.** Some `.exe` installs shipped
  without the driver file the virtual controller needs, so the box reported no
  gamepad support and the app hid the Pad tab entirely. Builds can no longer be
  made that way. If your Pad tab is missing, reinstall with the current
  `CouchsideSetup.exe`.
- Coming from before 2.9.53, you also get: the trackpad no longer goes dead
  after the phone sits idle, and on Windows your Epic, GOG and Xbox / Game Pass
  games appear next to Steam.

## 2.9.53

The trackpad stays alive — and on Windows, your whole game library shows up.

- **No more dead mouse after the phone sits idle.** If the app was in the
  background (or the phone locked, or you switched to Desktop mode), the
  connection could go quiet and the box would quietly drop it — you'd come back
  to a green "connected" dot and a trackpad that moved nothing, and the only fix
  was force-quitting the app. The box now keeps the link awake itself, and your
  first swipe rebuilds the connection if it did die. Pointer, keyboard, and
  controller all recover on their own.
- **Windows: Epic, GOG, and Xbox / Game Pass games now appear** next to your
  Steam library, in the same cover grid — tap one and it starts on the TV. The
  Launch tab also shows up on a PC that has no Steam installed at all.
- **Windows: a double-click installer.** `CouchsideSetup.exe` sets the service
  up without pasting anything into PowerShell. Grab it from
  <https://couchside.tv/windows>.

## 2.9.52

A smoother first pairing on the box's own screen.

- **The pairing screen now comes up in front.** On a desktop (non–Game Mode)
  install it could open *behind* the terminal window, leaving you staring at the
  install log instead of the QR. It now raises itself to the front so the code
  and the 6-digit PIN are right there.
- **One code to get the app, not two.** The "get Couchside on your phone" step
  shows a single QR that opens the download page for both the App Store and
  Google Play — scan it and pick your store on the phone, instead of aiming the
  camera at the right one of two codes.

## 2.9.51

Updating the box from your phone now finishes on its own — and tells you if it
doesn't.

- **The box's update screen shows when an update didn't finish**, instead of
  spinning forever. It says the box is still on the old version and how to retry.
- **App-triggered updates now restart the service cleanly** on boxes installed as
  a system service — including boxes that also have Decky installed, which the
  first version of this fix missed. On an existing box, re-run the installer once
  (in a terminal) to enable it; after that, phone updates finish on their own.

## 2.9.50

Two fixes for updating the box from your phone.

- **The box's update screen now tells you if an update didn't finish**, instead
  of spinning forever. If it stalls, it says the box is still on the old version
  and how to retry.
- **App-triggered updates now finish on more boxes.** On a box installed as a
  system service, an update could quietly stop after downloading the new agent —
  leaving the old one running — because it had no way to restart the service
  without a password. It now restarts cleanly. On an existing box, re-run the
  installer once (in a terminal) to enable this; after that, phone updates finish
  on their own.

## 2.9.49

Desktop PCs no longer show a phantom battery. If you had a wireless controller
paired, its charge could appear as the machine's own battery — a desktop
reading "On battery 15%" when it has no battery at all. The box now only reports
its own pack, never a controller, mouse, or headset.

## 2.9.48

The first-pairing screen now helps you get the app, and it opens reliably from
Desktop Mode.

- **The pairing screen shows App Store and Google Play QR codes** — if you don't
  have Couchside on your phone yet, scan one to install it, then scan the big
  code to pair. No hunting through a store.
- **The guide now actually opens after a Desktop-Mode install.** On SteamOS's
  KDE desktop it was silently failing to launch a browser, so nothing appeared;
  it now opens a real browser full-screen (Firefox, Chrome, Chromium, Brave, or
  Edge — whichever you have).

## 2.9.47

Update your whole box from the couch, plus a friendlier first pairing.

- **Update your Flatpak apps and your operating system from the phone** (SteamOS
  and Bazzite), together or one at a time. Since system updates need root, it's
  a one-time opt-in you turn on at the box — `couchside allow-system-updates on`
  — which spells out exactly what it grants. An OS update is staged and applies
  on the next reboot; the app says so plainly instead of pretending it finished.
- **A fresh install now shows a short guide right on the box's screen** — open
  the app, scan, tap this box — that turns into the pairing PIN the moment you
  start. And a device on your network can no longer pop that pairing screen onto
  your TV over and over.
- **Closing the running game from your phone actually closes it now** — the
  button used to report success while the game kept running.

## 2.9.46

Update your box's Flatpak apps from the phone. If your apps are system-wide
(most are), run `couchside allow-system-updates on` on the box once — it
explains exactly what it grants — and the app can then update them for you.
Without it, only your per-user apps update.

Everything in 2.9.45 below is also new if you're coming from older:

## 2.9.45

Fresh installs now show a short animated guide on the box's own screen —
open the app, Scan, tap this box — that turns into the pairing PIN the moment
you start. No more staring at a finished terminal wondering what to do next.

Also closes a small nuisance: a device on your network could pop the pairing
screen onto your TV on repeat. It can't anymore.

## 2.9.44

Closing a game from the phone now actually closes it. The button reported
success without stopping anything.

## 2.9.43

Storage now reports how full a drive really is. It was dividing by space you
cannot actually use, so a nearly-full drive could read several points low.

Game drives appear too — a Steam Deck's SD card was invisible before.

The GPU no longer looks like it has half a gigabyte. Handhelds share memory
with the system, and only the small dedicated slice was being reported — it now
shows the whole pool, plus how busy the GPU actually is.

Memory now shows swap in use and, when the box is actually struggling, how much
time it spends stalled waiting on memory — the thing you feel as stutter, which
a used-percentage does not tell you.

Handhelds also show current power draw and the machine's power profile — and
while charging, how long until the battery is full.

You can close the running game from your phone. The Gaming card shows what is
playing and how long it has been on, with a button to quit it.

Game cover art now appears on Android. It never has — the phone was quietly
dropping the credential on image requests, so every tile fell back to a plain
card.

While the box updates itself, the app now shows what it is actually doing, and
the box's own screen shows an update page so you are not staring at a frozen TV.

## 2.9.42

Adds the box-side half of the app's new Steam search button.

## 2.9.41

Poster art now appears for games that were showing a blank card. Recent Steam
files its artwork somewhere the box was not looking, so it was on your machine
the whole time — nothing is downloaded.

Handhelds report their own battery: charge, whether you are on AC, and how long
is left.

New "Send keys instead of a controller" option in the app. Steam navigates the
same way, but the box stops announcing a controller every time you connect — so
a game already running cannot lose player one to your phone.

## 2.9.40

Handhelds now report their own battery. The Console tab shows charge, whether
you're on AC, and how long you have left.

## 2.9.39

New "Send keys instead of a controller" option. Steam navigates the same way,
but the box stops announcing a controller every time you connect — so a game
that's already running can't lose player one to your phone.

## 2.9.38

Couch Mode now restores the exact audio device it moved, instead of guessing at
one by name. Disk readings no longer count the same drive twice.

## 2.9.37

Signed agent assets for install.sh / `couchside update`.
