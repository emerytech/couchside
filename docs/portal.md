# Couchside Portal beta

Use a handheld as a controller for your TV or switch to the game on its own screen. The same game keeps running on the host. Your phone manages installation and pairing. This beta does not stream games to phones.

## What you need

- Couchside 2.9.92 or newer on iPhone or Android, paired securely to each device you want to manage. The Basic edition keeps its one-device limit.
- Couchside Linux service 2.9.152 or newer on **both** devices. A standard install includes setup support. The optional package downloads separately after approval.
- A Steam Deck OLED or Legion Go 2 running SteamOS as the handheld.
- A Bazzite Deck NVIDIA host in Gaming Mode or the headless setup below. A stock Steam Machine supports controller mode only in this beta. This installer leaves your system compositor alone.
- The primary desktop user (UID 1000), Steam signed in and a shared private IPv4 subnet. Use a home network you trust. Ethernet on the host is recommended. Weak signals, downloads, interference and Wi-Fi scanning can cause lag, stutters or audio gaps. Stable Wi-Fi is off by default.

## Install and pair

1. Close any game and exit Portal. Open **Setup → Boxes** in Couchside, select the host, then open **Setup → Add-ons → Couchside Portal**.
2. Tap **Install Portal**. On a device with a display, enter its six-digit approval PIN in Couchside within two minutes. Remote viewing and controls pause for confirmation and resume on completion or expiry. On a host without a display, use the instructions below instead.
3. Repeat on the handheld. Accept the Steam shortcut prompt if it appears. If the tile is missing, check **Library → Non-Steam**, or use Desktop Mode to add Couchside Portal from Applications to Steam.
4. Open Portal on both devices. On the host choose **Host** and your handheld. **Games only** limits the view to supported games. **Steam Home and games**, where available, also exposes Steam menus, notifications and the Store. Only grant that access to a trusted handheld.
5. On the handheld choose **Remote** and select the host. Compare both groups of characters on both screens before entering the host's pairing PIN on the handheld. If they differ, cancel. Keep all codes private.

Once paired, use **Show game on handheld** or **Library** on a streaming host. Click and release **L3 + R3** together for the wheel. **Play on TV** returns to controller mode. **Host vitals** lets you keep controlling the host while watching performance.

## A Bazzite host without a monitor

Use a signed-in Bazzite Deck NVIDIA desktop session with Steam already configured, no monitors attached and no active game. Exit Steam normally before the first setup. Keep the desktop session running. The private Steam display is temporary and does not start at boot.

1. In a trusted interactive terminal on the host, run `couchside portal headless`. If the command is missing after a plugin-only install, use `/usr/bin/python3 -IB "$HOME/.local/opt/couchside/couchsided.py" --portal-headless`. Leave the terminal open.
2. In **Setup → Add-ons** on the paired phone, select the host and refresh Portal. Enter the eight-digit terminal code within two minutes. This authorizes setup on this phone for up to 15 minutes. Keep Add-ons open. Leaving the screen or changing devices clears the phone's permission.
3. Tap **Install Portal** or **Update Portal** and confirm. When it is on, choose the correct handheld and sharing option. Start pairing on the phone first. On the handheld select **Remote → Bazzite**. Compare the two groups before revealing the pairing PIN on the phone, then enter it on the handheld.
4. Reconnect an already paired handheld directly. You do not need another pairing for each game. After a host logout or reboot, start the private display again from the host terminal. A new pairing requires approval again.

This preview supports one paired handheld per model on each host. It will not silently replace a paired device. A failed display check can mean Steam is already open, another session is active, or the private display is unavailable. Save your game, exit the conflicting session normally and retry. If Steam needs you to sign in or resolve a prompt, use the host desktop first.

## Troubleshooting and rollback

- If Add-ons is missing, check the phone app version. If Portal is unavailable, check the service version on both devices, the model, the connection lock, Steam login and free space. Allow roughly 500 MB of free space per device.
- If discovery fails, check that both devices are on the same subnet and guest isolation is off. A restrictive host firewall can block discovery and pairing (UDP and TCP 19779), service connections (TCP 19778 and 19781) or video (UDP 19777). Keep the firewall on. Restrict any exceptions to the trusted local network. Never forward these ports to the internet.
- To update or disable, exit Portal on both devices and close running games. Select each device in **Setup → Add-ons** and approve the change. Disable keeps pairings and downloaded files. You can remove an unused Steam shortcut separately.
- For feedback, include the phone app, service and Portal versions, host GPU and OS, handheld model, connection type and what you expected to see. Omit PINs, pairing links, private keys and account details.

The matching source and notices are linked from the Portal card. The app and Linux service can update independently of the optional add-on.
