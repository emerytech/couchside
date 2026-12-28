# Couchside Virtual Controller (Beta) for SteamOS and Bazzite

Use a handheld as a Steam Controller 2 or standard gamepad on a Steam Machine or living-room PC over your home network or Bluetooth. The Couchside add-on checks each device independently, so you can mix SteamOS and Bazzite. Launch the handheld shortcut from Steam or Couchside’s Launch tab. No Decky installation or video stream is required.

Bazzite support is experimental. A SteamOS Legion Go 2 has sent neutral reports over the LAN to a Bazzite Deck 44 PC with both standard gamepad and Steam Controller 2 virtual devices. Bazzite handheld capture, gameplay, Bluetooth and keyboard input still need hardware tests.

The top bar shows the handheld’s battery percentage when the system reports it. Green changes to yellow at 30% and red at 15%. A bolt indicates external power, including at full charge or a charge limit when the system reports an online adapter. Battery checks pause in OLED sleep.

## Handheld detection

The same package runs on every listed handheld. At launch it reads the system vendor and model or board ID from Linux DMI, then matches the built-in controller. It does not rely on the hostname or select the first gamepad plugged in. Unknown machines cannot start capture. On Bazzite, managed capture needs InputPlumber. HHD alone cannot capture controls for this add-on. Windows needs a different sender.

| Detected model | Hardware ID | Capture path |
|---|---|---|
| Lenovo Legion Go | 83E1 | InputPlumber, right touchpad |
| Lenovo Legion Go 2 | 83N0 or 83N1 | InputPlumber, right touchpad |
| Lenovo Legion Go S | 83L3, 83N6, 83Q2 or 83Q3 | InputPlumber, gamepad only |
| ASUS ROG Ally | RC71L | InputPlumber, gamepad only |
| ASUS ROG Ally X | RC72LA | InputPlumber, gamepad only |
| Valve Steam Deck LCD | Jupiter | Native USB or InputPlumber |
| Valve Steam Deck OLED | Galileo | Native USB or InputPlumber |

Hardware checks so far cover the Legion Go 2. Treat the other profiles as experimental until tested on each device. The Go S surface normally acts as a mouse. Its local mouse output is suspended during capture. Native Deck capture supports both trackpads, pressure, motion data and Quick Access. Motion calibration and model-specific button mappings need hands-on confirmation.

## Pair from the handheld

Install agent 2.9.146 or later on both devices. In Desktop Mode you can download [Install-Couchside.desktop](https://github.com/emerytech/couchside/releases/latest/download/Install-Couchside.desktop) and open it. Confirm the launch if prompted. Only run the installer from Couchside’s official release. Install the agent on the receiving SteamOS or Bazzite PC and sign in to Steam. During a fresh interactive install on a supported handheld, accept the offer to add **Couchside Virtual Controller** to Steam. Confirm Steam’s prompt if it appears. Accept the shortcut prompt again to update an older launcher without replacing your saved PCs. To add or refresh it with the updated command-line tools, run `couchside virtual-controller --handheld` once on the handheld. Setup may need internet access to download the signed add-on.

1. Connect both devices to the same trusted home network. Open **Library → Non-Steam → Couchside Virtual Controller**. With no saved PCs, the handheld searches automatically. Otherwise tap **Find a PC**.
2. Choose a PC. Couchside opens a pairing page on that PC’s screen. Compare the two groups of four characters on both screens. If they differ, tap **Back** and stop.
3. If the codes match, enter the six-digit TV PIN on the handheld and tap **Pair controller**. This authorizes gamepad input and starts the PC’s receiver at login. It grants no new keyboard or mobile remote access. Keep both devices awake until verification finishes. Dismiss the TV page with **B** in Game Mode or close the browser on desktop.
4. Tap **Connect** to start sending controls. **Disconnect** returns control to the handheld. The first paired PC is the default. Adding another PC selects it for this session. Only **Make default** changes the saved choice.

Each PIN expires in two minutes, after five incorrect attempts, or on use. After cancelling a request, wait up to 15 seconds before requesting another. Pairing checks the receiver over mutual TLS before saving it locally. If setup stops after PIN approval, the receiver may already trust this handheld. Retry with the same profile to finish.

If the list is empty, wake the PC, check for agent updates and tap **Refresh**. **Enter IP address** can reach a local PC if the network filters discovery broadcasts. On the default configuration, discovery uses UDP 8787 and HTTP 8787, pairing needs HTTPS 8788, and the controller needs TCP 48762. Keep both devices on the same private IPv4 subnet with device-to-device communication. Manual entry also requires a directly connected subnet. Keep those ports off the public internet. The handheld checks the PC address and TLS fingerprint advertised during discovery. Comparing the check codes on the two screens is essential on the first connection.

## Enable from Couchside

Open **Actions → Virtual Controller (Beta)** in Couchside. For mixed systems use the app, Linux agent and signed add-on with Bazzite support. The original 2.9.144 phone setup only supports the SteamOS `deck` account. Run the agent as `deck` on SteamOS or as the signed-in gaming user on Bazzite. Once Couchside is installed and the necessary device permissions are present, you can stay in Game Mode. Phone setup needs no SSH or administrator password.

1. Wake both devices, sign in to Steam and connect them to the same trusted home network. In Couchside **Setup**, securely pair your phone with each device. If you paired before secure connections were available, pair again.
2. On your phone, open **Actions → Virtual Controller**. Select the handheld first and the living-room PC second. Tap **Check both devices**. This checks each operating system, the handheld model, required software and the receiver’s existing permissions without installing anything.
3. Review the controller type. Tap **Enable controller** and confirm. Each device downloads and verifies the signed add-on the first time, so both need internet access during setup. Your phone exchanges public certificates and local connection details between the two devices. Private keys stay on the device that created them. The PC starts the receiver now and at login. Updated devices verify the paired connection before play, without capturing controls or sending gameplay input.
4. Tap **Open on handheld**. If Steam asks to add the shortcut, confirm on the handheld and retry Open. Under **Choose a PC**, select your receiver if you have more than one. Tap **Connect** on the handheld to send controls. For later sessions you can start the shortcut directly from Steam without the phone.

If the connection check fails, close any active controller session, make sure your home network allows the handheld to reach the PC on TCP port 48762, then tap **Retry connection check**. Keep this port off the public internet. No firewall rules change during phone setup.

Once Steam saves the shortcut, Couchside fills empty artwork slots at setup or launch. It also updates the original Couchside covers, banner and icon to match the Steam Controller design. Your custom artwork and existing shortcut stay in place. If the old artwork still appears, reopen the Steam library. Steam may cache it until its next restart.

| Receiver access | What Steam sees |
|---|---|
| Read and write access to `/dev/uhid` | Steam Controller 2, preferred when available |
| Only `/dev/uinput` is writable | Standard Xbox-style gamepad with buttons, D-pad, sticks and triggers. Steam touchpads, motion, Quick Access, paddles and haptics are unavailable in this mode. |
| Neither | No controller is enabled. After installing or updating Couchside, restart the Steam Machine once and check again. |

The phone grants no new Linux permissions. To change output or update a running receiver, disconnect and close the handheld launcher, select both devices and tap **Check both devices → Disable receiver**, then repeat setup. This stops the receiver for all paired handhelds, turns off automatic startup and keeps pairings. If your receiver was set up by command line, run **Enable controller** once to add phone management. A receiver can be checked and disabled while its handheld is asleep.

### Steam Controller 2 on Bazzite

Sign in to Game Mode on the receiving PC. **Check both devices** only checks compatibility. If the app offers automatic setup, tap **Enable controller** and confirm. Couchside tries to load the UHID driver, then checks access from the account running the receiver. Bazzite’s existing device rule gives the active local user access. The app never asks for your Linux password.

If a standard receiver is already running, disconnect first. Tap **Check both devices → Disable receiver**, then **Check both devices → Enable controller** to switch modes. Your pairings stay saved. Keyboard and shortcut access remains a separate choice.

- Full Couchside installations on Bazzite with the stock Sunshine UHID rule load the driver and save `/etc/modules-load.d/couchside-uhid.conf` for future boots. Uninstall removes the unmodified Couchside file and leaves the shared driver loaded until reboot.
- On an older install, the updated agent can load the missing driver on demand if the system already authorizes that operation without a password. It also retries at startup for a paired Steam Controller 2 receiver set to start at login.
- Custom device rules, a disabled driver or missing authorization can prevent automatic setup. When standard gamepad access is available, the phone offers it as a fallback. Couchside does not replace local access rules or add an administrator grant for this feature.

## Play

1. Wake both devices and sign in to Steam. For Wi-Fi mode, connect them to the same trusted home network.
2. On the handheld open **Library → Non-Steam → Couchside Virtual Controller → Play**. Alternatively select the handheld in Couchside and open **Launch → Couchside Virtual Controller**.
3. If you have multiple paired PCs, tap your destination under **Choose a PC**. The highlighted row is the selected PC. Select **Wi-Fi** (default) or **Bluetooth**, then tap **Connect**. The screen switches to **Controller mode** with a live control diagram. Test the D-pad on the Steam Machine. In the Steam Machine's controller settings, look for an Xbox-style gamepad in standard mode or Steam Controller in Steam Controller 2 mode. The latter uses the Bluetooth Triton identity (28de:1303) to avoid Steam's USB pairing prompts. Wi-Fi mode works without Bluetooth pairing. Neither mode requires a physical puck. If Steam asks to pair a puck or update firmware, cancel the prompt and disconnect. The virtual controller never needs either step.
4. Tap **Disconnect** on the handheld to restore handheld controls. You can also press View (the Select button) three times within 0.9 seconds or hold both stick buttons for two seconds. The first two View presses can reach the game. Use the touchscreen when this matters. Close exits the launcher.

### Switching PCs

To add another PC directly, tap **Find a PC** and repeat the TV pairing steps. If you prefer phone setup, open **Actions → Virtual Controller**, choose the same handheld and the new PC, check both devices and enable the controller. After phone setup, close and reopen the handheld launcher to refresh the list. The existing pairing stays in place. This requires the selector update on the handheld. The command-line installer still sets up a single primary PC.

Tap **Disconnect** before changing PCs. Tap a PC to select it and **Connect** to start sending input. The selection lasts until you close the launcher or choose another PC. **Make default** changes which PC is selected when you next open the launcher. If there are more than two PCs, **More** cycles through pairs. You can also use the arrow keys and Enter. Check the highlighted destination before connecting, especially when the PC allows keyboard input. Each PC has its own trusted identity, controller mode, Bluetooth address and network routes.

### Screen, trackpads and rumble

- **Sleep now** fades the controller window to black. The handheld stays awake and continues sending gamepad input. The **Auto** button cycles between 1 minute (default), 5 minutes, off and 30 seconds since the last screen interaction. Playing with physical controls won't reset the timer. Tap once anywhere to wake. That tap is consumed. Disconnecting also wakes the screen.
- In **Steam Controller 2** mode, use the two large trackpads in the bottom corners. Drag to move and tap briefly to click. The smaller pads on the controller illustration send the same inputs. **Disconnect** stays in the middle. A drag stays on the pad where it began, even if your thumb slides over a button. Steam Input decides what each pad does in the game. Map the pads in your Steam controller layout if necessary. A physical pad takes priority on its side. Two fingers can operate separate pads when the display supplies independent touch events. Mouse emulation supports one contact.
- On a Legion Go 2 with the supported built-in panel, Couchside follows each thumb independently even if Steam's mouse stops responding. It reads current contact IDs and positions only while the launcher is focused on the internal display, including to detect a wake tap. It releases the panel on loss of focus. Steam’s touch settings stay unchanged. If panel access or Gamescope focus detection is unavailable, the app uses the touch or mouse events Steam provides.
- **Rumble** appears with a compatible InputPlumber gamepad and updated Steam Controller 2 receiver. Tap to cycle through **100%, 75%, 50%, 25%, Off** and back to full. This scales both motors for Couchside only. If the Legion Go 2 grips stay silent, check the device's vibration intensity. Its hardware **Off** setting silences both motors. Touchpad haptics, direct Steam Deck HID capture and standard gamepad mode do not supply rumble. Older builds can connect without rumble. Sleep and rumble preferences reset when you close the launcher.

Volume and power stay local. Triggers, sticks, face buttons, D-pad, menu, View and exposed paddles are mapped. InputPlumber capture simulates right pad pressure when available and omits motion and dedicated Quick Access. Grip sensors, waking the Steam Machine, physical puck pairing and firmware updates are outside this build. Touchpad, paddle and special button behavior depend on InputPlumber's mappings. No hardware firmware is flashed. In Steam Controller 2 mode the virtual device reads the TRITON_FW_TS version from Steam’s local bin/hardwareupdater/hardwareupdater.cfg on each connection, falling back to 6B19C043 when unavailable. It has no physical firmware to update. This leaves Steam’s updater and physical controller settings unchanged.

### Second screen keyboard and shortcuts (experimental)

When both devices support it and the Steam Machine has authorized this handheld, **Keyboard** and **Shortcuts** appear during play. Physical controller input continues while either page is open. Tap **Controller** to return to the pads.

- **Keyboard** sends taps immediately to the focused window on the Steam Machine. Select a text field there first. The layout assumes US English. **Shift** changes the next character only. No typed text or physical keyboard input is recorded. Avoid using this beta for passwords.
- **Shortcuts** has Adventure, Shooter and Hotbar presets. Each tile sends the key shown. Match the shortcuts to your game's bindings using **Edit keys** → a tile → a key → **Done**. Edits last until the launcher closes. Games that switch between gamepad and keyboard input may change their on-screen hints.
- Taps are separate from the Steam Controller HID reports. They require a negotiated, authenticated connection, are rate-limited, and expire after 80 ms. Switching pages, losing focus, screen sleep and reconnecting cancel pending taps. There are no held keys, macros or arbitrary keycodes.

Typing is off by default. To authorize a handheld, check both devices and switch on **Grant keyboard and shortcut access** before you tap **Enable controller**. Confirm only if you trust that handheld to type into any focused window on the PC during controller sessions. The receiver needs write access to `/dev/uinput`. A new grant replaces the previous one. Leaving the switch off preserves existing access. Use **Revoke keyboard access** to stop typing without removing controller pairing.

## Connection options

- **Wi-Fi** targets 500 reports per second over your home network. Couchside tries the Steam Machine's local Ethernet address first and uses Wi-Fi if Ethernet is unavailable. It can discover a newly plugged-in cable before capturing controls. A docked handheld also prefers its own Ethernet connection when the receiver is on that network.
- **Receiver link** shows the Steam Machine's connection. Couchside asks Linux to use that interface for incoming reports and outgoing replies on the controller socket. The handheld can stay on Wi-Fi while this says **Ethernet**. **LAN** means Couchside could not verify the interface. System network settings stay unchanged.
- If Ethernet drops during play, Couchside tries Wi-Fi once. When the handheld loses its dock, Couchside can still reach a wired Steam Machine over the handheld's Wi-Fi. When the Steam Machine loses its cable, Couchside tries its known local Wi-Fi address. The controller may briefly disconnect in Steam. The handheld discards inputs during the switch and keeps the exit gestures active. If the switch fails, controls return to the handheld. Tap **Try again** to reconnect. Reconnect after plugging a cable back in to switch from Wi-Fi to Ethernet.
- **Bluetooth** targets 125 reports per second. Pair the handheld and Steam Machine to each other using SteamOS Bluetooth settings, then reopen the launcher. Only confirm requests from the intended device. This mode uses Bluetooth Classic RFCOMM channel 23 and the same pinned TLS session, with no Wi-Fi dependency during play. It needs BlueZ, bluetoothctl, two paired Classic adapters and kernel RFCOMM support. The installer saves the default adapters' addresses. Re-run setup if either adapter changes. Bluetooth latency can be substantially higher than local Wi-Fi.
- **Rate** shows actual sender cadence. The hardware may produce fresh samples less frequently. Round trip measures the sender-to-receiver exchange including processing and acknowledgements. It excludes button scanning, game logic and display latency.

## Command-line setup

This optional route enables Steam Controller 2 on machines that need a new UHID permission. It also works with older phone apps. Skip it if you used phone setup.

Install the current Couchside Linux service on both devices under the gaming account. Use a trusted home network. Disconnect any active controller and close the launcher before updating. Normal agent updates leave the add-on alone.

1. In Desktop Mode on the Steam Machine, make sure SSH is available to the handheld. If you need SSH just for setup, start it with `sudo systemctl start sshd` and stop it afterwards with `sudo systemctl stop sshd`. Only stop a service you started for this purpose. You can see the Steam Machine's IP in its network settings. Check its SSH host key fingerprint locally with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` for an Ed25519 key.
2. On the handheld, leave Steam running and open Konsole in Desktop Mode. Run `couchside virtual-controller steam-machine.local`, replacing `steam-machine.local` with the Steam Machine's hostname or LAN IPv4 address. The receiver account defaults to `deck`. For Bazzite, specify the actual login, for example `couchside virtual-controller alex@living-room.local`. Use the same command to update the add-on or pair an additional handheld.
3. On the first connection, compare the SSH key type and fingerprint with the Steam Machine before accepting. Authenticate as the receiver's gaming user. The installer checks both devices, copies the signed source distribution, exchanges public certificates and registers a non-Steam shortcut. Private keys stay on their own device.
4. Review the receiver permission prompt. Accept to enable it, then enter the **Steam Machine's** sudo password when prompted. If already running, setup offers to restart the receiver. Declining leaves the files and pairing in place and prints how to finish later.
5. Return to Gaming Mode. Start the shortcut on the handheld, choose Wi-Fi and tap **Connect**. After the test, tap **Disconnect** and check that the handheld responds locally again.

If a phone update only refreshed the agent and your terminal doesn't recognize the new command, run the following on the handheld with the Steam Machine's address. This uses the release installer to set up only the controller.

```sh
curl -fsSL https://github.com/emerytech/couchside/releases/latest/download/install.sh | bash -s -- --virtual-controller=steam-machine.local
```

You can also run `python3 install.py --local-handheld steam-machine.local` from the verified source archive. For a setup computer with two trusted SSH aliases, run `python3 install.py handheld steam-machine --host steam-machine.local` and follow its printed activation step.

### Permissions and requirements

The command-line admin step can grant the receiver's gaming user control of `/dev/uhid` through a udev rule. **Other programs running as this user can also create virtual input devices.** The receiver runs as the gaming user and starts at login. It listens on IPv4 TCP 48762 using mutually authenticated TLS 1.3 with pinned certificates. Keep this port off the public internet. Setup leaves firewall settings, phone tokens, base services and persistent InputPlumber profiles unchanged. If an OS update removes the device permission, repeat setup.

Use SteamOS or Bazzite with Python 3.11+, OpenSSL 3 and user systemd. Only the command-line setup needs OpenSSH. The handheld needs PyGObject, GTK 3, Cairo and Steam. InputPlumber capture requires the stock device profile, permission to switch targets and access to input devices. Native Steam Deck capture needs read/write permission on the 28de:1205 USB device. Steam Controller 2 mode needs UHID and Steam hidraw access on the Steam Machine. Setup stops if it detects a conflicting receiver unit or permission rule.

### Pairing and revocation

The handheld keeps the original PC in `~/.config/couchside/wifi-pad` and additional PCs in `receivers/<SHA256 of receiver local.pem>/` inside that directory. To forget an additional PC, close the launcher and move its folder outside the configuration directory. The original PC becomes the default if the selected default is missing. The receiver remembers multiple handhelds and accepts one active controller at a time. If the receiver’s LAN address changes, pair it again using **Find a PC** or **Enable controller** on the phone to refresh its addresses.

On the Steam Machine, run `systemctl --user stop couchside-wifi-pad` before revoking a pairing. In `~/.config/couchside/wifi-pad`, the first handheld uses `peer.pem` and `bluetooth`. Others use `handhelds/<SHA256 of sender local.pem>.pem` and the matching `.bluetooth` file. Identify a handheld by running `sha256sum ~/.config/couchside/wifi-pad/local.pem` on it and comparing its hash to the receiver's copies. Move the matching pair of files outside the configuration directory. If removing the first handheld, promote a remaining pair by moving its two files to `peer.pem` and `bluetooth` before restarting the service. With no remaining handhelds, disable the receiver instead. Remove Bluetooth bonds separately in SteamOS.

## Operation and recovery

Run `python3 ~/.local/opt/couchside/wifi-pad/pad.py devices` on the handheld to inspect detection without taking over input. For managed devices the sender temporarily selects InputPlumber gamepad and supported touchpad outputs. On a Steam Deck without a managed controller, it claims the built-in controller’s USB HID interfaces and reconnects the drivers on exit. Exclusive Linux input grabs keep those events out of local Steam. A guard process restores the previous targets on exit, lost heartbeat or sender crash. If external software kills both processes together, reconnect the controllers or reboot the handheld to restore the stock profile.

The sender transmits a 38-byte ReversePuck state every 2 ms on the LAN or 8 ms over Bluetooth. The receiver translates the state to Steam Controller reports or standard gamepad events locally. A gap over 120 ms releases all controls. On the LAN, updated devices can recover from a short Wi-Fi scan without removing the controller from Steam. Couchside discards queued input until the handheld confirms it received a new acknowledgement after the gap and sends a fresh sample. Without fresh input or acknowledgements within 500 ms, the connection ends. Bluetooth and older versions disconnect at the original 120 ms cutoff. Wi-Fi fallback starts a new authenticated session with a fresh sequence while the original input capture is still active. After returning controls to the handheld, Couchside waits for you to tap **Connect** or **Try again**. The receiver creates a virtual device only during a session. Check Steam's own controller log to verify its selected layout.

On the Steam Machine, check service status and recent events with

```sh
systemctl --user status couchside-wifi-pad
journalctl --user -u couchside-wifi-pad -n 20
grep -aiE '28de 1303|controller_triton|Steam controller device opened' ~/.steam/steam/logs/controller.txt | tail
```

For a ten-second Wi-Fi test with no controls pressed, disconnect first and run this on the handheld.

```sh
cd ~/.local/opt/couchside/wifi-pad
python3 pad.py neutral --seconds 10
```

Add `--transport bluetooth` to run the neutral check over the paired Bluetooth connection.

Steam may register the virtual controller and synchronize its own configuration when it first appears. Removal can produce a hid_read failure log as the device goes away.

## Removal

To pause the beta, use **Disable receiver** in the phone app. This leaves any permissions previously granted through the CLI unchanged.

For complete removal, disconnect and close the launcher. Remove Couchside Virtual Controller via Steam's Manage menu. On the receiving PC, run the following as the gaming account that enabled the receiver.

```sh
~/.local/opt/couchside/wifi-pad/disable-receiver.sh
```

This stops the receiver, removes its login service and removes the matching UHID rule. Pairings remain available for re-enabling from the phone or the command line.

Remove `~/.local/share/applications/couchside-virtual-controller.desktop` on the handheld. The dedicated `~/.local/opt/couchside/wifi-pad` source and `~/.config/couchside/wifi-pad` identity directories can then be removed from both devices. Removing the identity directory forgets the controller pairing. The phone’s Couchside pairing is separate. OS Bluetooth pairing is separate and can be removed in SteamOS Bluetooth settings.

## Source and tests

Run `python3 -m unittest discover -s tests -v` for protocol, input, recovery and TLS tests. The optional `python3 tests/preview.py` launcher demo uses synthetic values. This add-on is distributed as source under GNU AGPL v3, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Both machines receive this source in `~/.local/opt/couchside/wifi-pad`. The HID descriptor, identities, controller reports and mapping follow [OpenPuck and ReversePuck](https://github.com/emerytech/openpuck) revision 88fe34066f76942e869a0e46948b41e164a7dff7. It is a separate process from the main Couchside agent and mobile app.
