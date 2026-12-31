# Couchside Portal beta

Use a handheld as a controller for your TV or switch to the game on its own screen. The same game keeps running on the host. Your phone manages installation and pairing. This beta does not stream games to phones.

## What you need

- Couchside 2.9.92 or newer on iPhone or Android. Portal is free for everyone during beta. After beta, Portal will require Couchside Forever Unlock. If you already own it, Portal is included at no extra cost. On Basic, you can manage one paired box at a time.
- Couchside Linux service 2.9.152 or newer on **both** devices. A standard install includes setup support. The optional package downloads separately after approval.
- A Steam Deck OLED or Legion Go 2 running SteamOS as the handheld.
- A Bazzite Deck NVIDIA host in Gaming Mode or the headless setup below. A stock Steam Machine supports controller mode. Selected test builds also offer [streaming at startup](#steam-machine-streaming-at-startup).
- The primary desktop user (UID 1000), Steam signed in and a shared private IPv4 subnet. Use a home network you trust. Ethernet on the host is recommended. Weak signals, downloads, interference and Wi-Fi scanning can cause lag, stutters or audio gaps. Stable Wi-Fi is off by default.

## Install and pair

On your phone, find **Couchside Portal** under **Setup → Prefs → General**. If your app has an **Add-ons** tab (Couchside 2.9.92), use **Setup → Add-ons** for the steps below.

**Using Basic?** When switching devices, choose **Setup → Boxes → Replace paired box → Remove box**, then pair your phone with the next device. This removes the previous box from your phone. Portal stays installed on that device.

1. Close games and exit Portal. **Install on the handheld first.** On your phone, open **Setup → Boxes** and pair with or select the handheld. Open **Couchside Portal** and tap **Install Portal**.
2. Enter the handheld’s six-digit approval PIN on the phone within two minutes. Remote viewing and controls pause until approval or expiry. Accept Steam’s shortcut prompt if it appears. Check **Library → Non-Steam** for Couchside Portal. If the tile is missing, use Desktop Mode to add it from Applications to Steam.
3. When the handheld’s Portal card shows **On**, switch your phone to the host under **Setup → Boxes**. On Basic, use **Replace paired box** to pair with the host. For a host with a display, repeat the installation using its own approval PIN. For a host without a monitor, [follow the headless instructions](#a-bazzite-host-without-a-monitor) instead.
4. Open Portal on both devices. On the host choose **Host** and your handheld. **Games only** limits the view to supported games. **Steam Home and games**, where available, also exposes Steam menus, notifications and the Store. Only grant that access to a trusted handheld.
5. On the handheld choose **Remote** and select the host. Compare both groups of characters on both screens before entering the host's pairing PIN on the handheld. If they differ, cancel. Keep all codes private.

On a supported Bazzite host, tap **Show game on handheld** to stream a running game, or choose a game in **Game Library**. To return to controller mode, click and release **L3 + R3** together, then choose **Play on Host**. The game keeps running. Open **Host vitals** to check performance while you play.

## Steam Machine streaming at startup

Use Couchside 2.9.93 or newer, Linux service 2.9.153 or newer and Portal beta.38 or newer. This optional setting appears on compatible Steam Machines after you pair a handheld and turn on **Host**. The test build uses a separate copy of Gamescope for Gaming Mode. Your SteamOS files stay in place. Allow at least 2 GB of free space.

1. Close games and disconnect Portal. In Couchside on your phone, select the Steam Machine and open **Setup → Prefs → General → Couchside Portal**.
2. Tap **Turn on streaming at startup** and enter the PIN shown on the TV into your phone. Save any work, then restart the host once when convenient. The setting itself never restarts your computer.
3. After Steam Home loads, allow a minute for the startup checks. On a paired handheld choose **Remote → Steam Machine**, then **Show game on handheld**. Video and audio only start on request. Each handheld keeps its original sharing permission. A restart does not require another pairing PIN.

If the setting is missing, check that hosting is on and both Portal and the Linux agent are up to date. The current test requires the matching optional component and a verified SteamOS Gamescope build. If a compatibility check fails, controller mode remains available. If the session fails verification, the next boot uses stock Gaming Mode unless you choose **Retry streaming at startup**. Check the host status before changing a pairing.

**Turn off streaming at startup** restores stock Gaming Mode on the next restart and keeps the controller and saved pairings. Disabling Portal also removes its startup setting. In a local terminal, the same choices are available through `couchside portal startup-enable` and `couchside portal startup-disable`.

## A Bazzite host without a monitor

Before disconnecting any displays, [install Portal on the handheld](#install-and-pair) and pair your phone with the Bazzite host. On Basic, use **Setup → Boxes → Replace paired box → Remove box**, then pair with the host. Keep the host selected throughout setup.

Sign in to Steam on the Bazzite Deck NVIDIA host, then exit Steam normally and disconnect all monitors. Keep the desktop session running. The private Steam display is temporary and does not start at boot.

Use the standard Plasma Wayland desktop. It must reserve X displays `:0` and `:1`, leaving `:2` and `:3` free for Portal. If the layout is unsupported, Portal stops before launching Steam. Use a connected display in Gaming Mode instead.

1. In a trusted interactive terminal on the host, run `couchside portal headless`. If the command is missing after a plugin-only install, use `/usr/bin/python3 -IB "$HOME/.local/opt/couchside/couchsided.py" --portal-headless`. Leave the terminal open.
2. On the paired phone, open **Couchside Portal** and tap the refresh icon. Enter the eight-digit terminal code within two minutes and tap **Approve setup**. This authorizes setup on this phone for up to 15 minutes. Keep this screen open. Leaving it or changing devices clears the phone’s permission.
3. Tap **Install Portal** or **Update Portal** and confirm. When it is on, choose the correct handheld and sharing option. Start pairing on the phone first. On the handheld select **Remote → Bazzite**. Compare the two groups before revealing the pairing PIN on the phone, then enter it on the handheld.
4. Reconnect an already paired handheld directly. You do not need another pairing for each game. After a host logout or reboot, start the private display again from the host terminal. A new pairing requires approval again.

This preview supports one paired handheld per model on each host. It will not silently replace a paired device. A failed display check can mean Steam is already open, another session is active, or the private display is unavailable. Save your game, exit the conflicting session normally and retry. If Steam needs you to sign in or resolve a prompt, use the host desktop first.

## Troubleshooting and rollback

- If you can’t find Portal, expand **General** or search for “Portal” in **Prefs**. On Couchside 2.9.92, check **Setup → Add-ons**. If Portal is unavailable, check the service version on both devices, the model, the connection lock, Steam login and free space. Allow roughly 500 MB of free space per device.
- If discovery fails, check that both devices are on the same subnet and guest isolation is off. A restrictive host firewall can block discovery and pairing (UDP and TCP 19779), service connections (TCP 19778 and 19781) or video (UDP 19777). Keep the firewall on. Restrict any exceptions to the trusted local network. Never forward these ports to the internet.
- To update or disable, exit Portal on both devices and close running games. Select each device in **Setup → Boxes** and open **Couchside Portal** to approve the change. Disable keeps pairings and downloaded files. You can remove an unused Steam shortcut separately.
- For feedback, include the phone app, service and Portal versions, host GPU and OS, handheld model, connection type and what you expected to see. Omit PINs, pairing links, private keys and account details.

## Source and licenses

The Portal screen links to the source, build instructions and license notices for your installed version. You can also use the link in `PORTAL-NOTICE.txt` or download the source for [beta.38](https://downloads.couchside.tv/portal/0.1.0-beta.38/Couchside-Portal-source.tar.gz) or [beta.37](https://downloads.couchside.tv/portal/0.1.0-beta.37/Couchside-Portal-source.tar.gz) for free. The app and Linux service can update independently of the optional add-on.
