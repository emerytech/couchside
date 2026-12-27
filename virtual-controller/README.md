# Couchside Virtual Controller (Beta) for SteamOS

Use a SteamOS handheld as a Steam Controller 2 on a Steam Machine over the LAN or a direct Bluetooth connection. This optional SteamOS add-on runs alongside Couchside. Couchside discovers the handheld shortcut on its existing Launch tab. There is no Decky dependency or video stream.

## Handheld detection

The same package runs on every listed handheld. At launch it reads the system vendor and model or board ID from Linux DMI, then matches the built-in controller. It does not rely on the hostname or select the first gamepad plugged in. Unknown machines cannot start capture. This is a SteamOS build. Windows needs a different sender.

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

## Play

1. Wake both devices and sign in to Steam. For Wi-Fi mode, connect them to the same trusted home network.
2. On the handheld open **Library → Non-Steam → Couchside Virtual Controller → Play**. Alternatively select the handheld in Couchside and open **Launch → Couchside Virtual Controller**.
3. Select **Wi-Fi** (default) or **Bluetooth**, then tap **Connect**. The screen switches to **Controller mode** with a live control diagram. Test the D-pad on the Steam Machine. In the Steam Machine's controller settings, look for Steam Controller. The virtual device uses the Bluetooth Triton identity (28de:1303) to avoid Steam's USB pairing prompts. Wi-Fi mode works without Bluetooth pairing. Neither mode requires a physical puck. If Steam asks to pair a puck or update firmware, cancel the prompt and disconnect. The virtual controller never needs either step.
4. Tap **Disconnect** on the handheld to restore handheld controls. You can also press View (the Select button) three times within 0.9 seconds or hold both stick buttons for two seconds. The first two View presses can reach the game. Use the touchscreen when this matters. Close exits the launcher.

Only gamepad and controller touchpad input are captured. The touchscreen and system controls such as volume and power stay local. Triggers, sticks, face buttons, D-pad, menu, View and exposed paddles are mapped. InputPlumber capture simulates right pad pressure when available and omits motion, dedicated Quick Access and the second trackpad. Grip sensors, wake, rumble, physical puck pairing and firmware updates are outside this build. Touchpad, paddle and special button behavior depend on InputPlumber's mappings. No hardware firmware is flashed. The virtual device reads the TRITON_FW_TS version from Steam’s local bin/hardwareupdater/hardwareupdater.cfg on each connection, falling back to 6B19C043 when unavailable. It has no physical firmware to update. This leaves Steam’s updater and physical controller settings unchanged.

## Connection options

- **Wi-Fi** targets 500 reports per second. The sender prioritizes the Steam Machine's Ethernet address on the local subnet. If that connection fails it tries the other known addresses, including Wi-Fi. Each authenticated connection refreshes the saved address list. The screen shows the receiver address's interface. The handheld can remain on Wi-Fi when the destination says Ethernet. Changing networks during play requires reconnecting. No operating system routing settings are changed.
- **Bluetooth** targets 125 reports per second. Pair the handheld and Steam Machine to each other using SteamOS Bluetooth settings, then reopen the launcher. Only confirm requests from the intended device. This mode uses Bluetooth Classic RFCOMM channel 23 and the same pinned TLS session, with no Wi-Fi dependency during play. It needs BlueZ, bluetoothctl, two paired Classic adapters and kernel RFCOMM support. The installer saves the default adapters' addresses. Re-run setup if either adapter changes. Bluetooth latency can be substantially higher than local Wi-Fi.
- **Rate** shows actual sender cadence. The hardware may produce fresh samples less frequently. Round trip measures the sender-to-receiver exchange including processing and acknowledgements. It excludes button scanning, game logic and display latency.

## Install or update

Install the current Couchside Linux service on both devices under the `deck` account. Use a trusted home network. Disconnect any active controller and close the launcher before updating. Normal agent updates leave the add-on alone.

1. In Desktop Mode on the Steam Machine, make sure SSH is available to the handheld. If you need SSH just for setup, start it with `sudo systemctl start sshd` and stop it afterwards with `sudo systemctl stop sshd`. Only stop a service you started for this purpose. You can see the Steam Machine's IP in its network settings. Check its SSH host key fingerprint locally with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` for an Ed25519 key.
2. On the handheld, leave Steam running and open Konsole in Desktop Mode. Run `couchside virtual-controller steam-machine.local`, replacing `steam-machine.local` with the Steam Machine's hostname or LAN IPv4 address. Use the same command to update the add-on or pair an additional handheld.
3. On the first connection, compare the SSH key type and fingerprint with the Steam Machine before accepting. Authenticate as the Steam Machine's `deck` user. The installer checks both devices, copies the signed source distribution, exchanges public certificates and registers a non-Steam shortcut. Private keys stay on their own device.
4. Review the receiver permission prompt. Accept to enable it, then enter the **Steam Machine's** sudo password when prompted. If already running, setup offers to restart the receiver. Declining leaves the files and pairing in place and prints how to finish later.
5. Return to Gaming Mode. Start the shortcut on the handheld, choose Wi-Fi and tap **Connect**. After the test, tap **Disconnect** and check that the handheld responds locally again.

If a phone update only refreshed the agent and your terminal doesn't recognize the new command, run the following on the handheld with the Steam Machine's address. This uses the release installer to set up only the controller.

```sh
curl -fsSL https://github.com/emerytech/couchside/releases/latest/download/install.sh | bash -s -- --virtual-controller=steam-machine.local
```

You can also run `python3 install.py --local-handheld steam-machine.local` from the verified source archive. For a setup computer with two trusted SSH aliases, run `python3 install.py handheld steam-machine --host steam-machine.local` and follow its printed activation step.

### Permissions and requirements

The admin step grants the Steam Machine's **deck** user control of `/dev/uhid` through a udev rule. **Other programs running as deck can also create virtual input devices.** The receiver runs as deck and starts at login. It listens on IPv4 TCP 48762 using mutually authenticated TLS 1.3 with pinned certificates. Keep this port off the public internet. Setup leaves firewall settings, phone tokens, base services and persistent InputPlumber profiles unchanged. If a SteamOS update removes the device permission, repeat setup.

Use current SteamOS with Python 3.11+, OpenSSL 3, OpenSSH and user systemd. The handheld needs PyGObject, GTK 3, Cairo and Steam. InputPlumber capture requires the stock device profile, permission to switch targets and access to input devices. Native Steam Deck capture needs read/write permission on the 28de:1205 USB device. The Steam Machine needs UHID and Steam hidraw access. Setup stops if it detects a conflicting receiver unit or permission rule.

### Pairing and revocation

Each handheld accepts a single pinned Steam Machine. The receiver remembers multiple handhelds and accepts one active controller at a time. On the handheld, edit `~/.config/couchside/wifi-pad/host` if the receiver's LAN address changes.

On the Steam Machine, run `systemctl --user stop couchside-wifi-pad` before revoking a pairing. In `~/.config/couchside/wifi-pad`, the first handheld uses `peer.pem` and `bluetooth`. Others use `handhelds/<SHA256 of sender local.pem>.pem` and the matching `.bluetooth` file. Identify a handheld by running `sha256sum ~/.config/couchside/wifi-pad/local.pem` on it and comparing its hash to the receiver's copies. Move the matching pair of files outside the configuration directory. If removing the first handheld, promote a remaining pair by moving its two files to `peer.pem` and `bluetooth` before restarting the service. With no remaining handhelds, disable the receiver instead. Remove Bluetooth bonds separately in SteamOS.

## Operation and recovery

Run `python3 ~/.local/opt/couchside/wifi-pad/pad.py devices` on the handheld to inspect detection without taking over input. For managed devices the sender temporarily selects InputPlumber gamepad and supported touchpad outputs. On a Steam Deck without a managed controller, it claims the built-in controller’s USB HID interfaces and reconnects the drivers on exit. Exclusive Linux input grabs keep those events out of local Steam. A guard process restores the previous targets on exit, lost heartbeat or sender crash. If external software kills both processes together, reconnect the controllers or reboot the handheld to restore the stock profile.

The sender transmits a 38-byte ReversePuck state every 2 ms on the LAN or 8 ms over Bluetooth. The receiver constructs Steam Controller reports locally. After streaming begins, a gap over 120 ms releases all controls and ends the session so delayed presses cannot replay. The sender also drops a session after 500 ms without acknowledgements. It creates one UHID device only during a session. After a disconnect tap Connect again. Round trip includes processing and return over the network. HID queries indicate host traffic. Check Steam's own controller log to verify its selected layout.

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

Disconnect and close the launcher. Remove Couchside Virtual Controller via Steam's Manage menu. On the Steam Machine, run the following as `deck`.

```sh
~/.local/opt/couchside/wifi-pad/disable-receiver.sh
```

This stops the receiver, removes its login service and removes the matching UHID rule. Pairings remain available for re-enabling with `~/.local/opt/couchside/wifi-pad/enable-receiver.sh`.

Remove `~/.local/share/applications/couchside-virtual-controller.desktop` on the handheld. The dedicated `~/.local/opt/couchside/wifi-pad` source and `~/.config/couchside/wifi-pad` identity directories can then be removed from both devices. Removing the identity directory also forgets the Couchside pairing. OS Bluetooth pairing is separate and can be removed in SteamOS Bluetooth settings.

## Source and tests

Run `python3 -m unittest discover -s tests -v` for protocol, input, recovery and TLS tests. The optional `python3 tests/preview.py` launcher demo uses synthetic values. This add-on is distributed as source under GNU AGPL v3, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Both machines receive this source in `~/.local/opt/couchside/wifi-pad`. The HID descriptor, identities, controller reports and mapping follow [OpenPuck and ReversePuck](https://github.com/emerytech/openpuck) revision 88fe34066f76942e869a0e46948b41e164a7dff7. It is a separate process from the main Couchside agent and mobile app.
