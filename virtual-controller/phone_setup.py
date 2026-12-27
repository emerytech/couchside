#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Local half of the authenticated phone setup. One JSON request and reply."""
import fcntl
import hashlib
from ipaddress import IPv4Address, IPv4Network
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import ssl
import stat
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    # The agent executes this signed source using isolated Python (-I).
    sys.path.insert(0, str(HERE))

from py_modules import bluetooth_link, handheld, link, routes

# Older agents extract only the files in their original signed allowlist.
try:
    from py_modules import artwork
except ImportError:
    artwork = None

UNIT = "couchside-wifi-pad.service"
NETWORKS = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ROUTES = ("Ethernet", "Wi-Fi", "LAN")
ACCESS_ERROR = ("The receiver's SteamOS user service cannot access the selected virtual "
                "input device. Check its permissions or choose another controller mode.")


class SetupError(Exception):
    pass


def check(ok, message):
    if not ok:
        raise SetupError(message)


def directory(path, create=False):
    for parent in (*reversed(path.parents), path):
        check(not parent.is_symlink() and (not parent.exists() or parent.is_dir()),
              "Unexpected link or file in the controller setup folders.")
    if create:
        path.mkdir(mode=0o700, parents=True, exist_ok=True)


def read(path, limit=65536):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= limit
          and info.st_uid == os.geteuid(), "Unsafe controller file. Check " + path.name + ".")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        data = stream.read(limit + 1)
    check(len(data) <= limit, "Controller file too large.")
    return data


def write(path, data):
    """Atomic replacement prevents a running receiver seeing a partial pin."""
    if read(path) == data:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        try:
            temp.write(data)
            temp.flush()
            os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def certificate(value):
    check(isinstance(value, str) and len(value) <= 8192 and re.fullmatch(
        r"-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----(?:\r?\n)?",
        value), "Invalid controller certificate. Prepare both devices again.")
    try:
        der = ssl.PEM_cert_to_DER_cert(value)
        ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=der)
    except (ValueError, ssl.SSLError):
        raise SetupError("Unreadable controller certificate. Prepare both devices again.") from None
    return ssl.DER_cert_to_PEM_cert(der).encode("ascii")


def lan(item):
    if not isinstance(item, dict) or set(item) != {"address", "route"}:
        return False
    if item["route"] not in ROUTES or not isinstance(item["address"], str):
        return False
    try:
        ip = IPv4Address(item["address"])
    except ValueError:
        return False
    return any(ip in n and ip not in (n.network_address, n.broadcast_address) for n in NETWORKS)


def peer_card(card):
    check(isinstance(card, dict) and set(card) == {"cert", "bluetooth", "routes"},
          "Invalid pairing details. Prepare both devices again.")
    radio = card["bluetooth"]
    check(radio == "" or bluetooth_link._address(radio), "Invalid Bluetooth adapter address.")
    addresses = card["routes"]
    check(isinstance(addresses, list) and len(addresses) <= 16 and all(map(lan, addresses)),
          "Invalid LAN address. Connect both devices to the same private network.")
    return (certificate(card["cert"]), radio.upper().encode("ascii"),
            sorted(addresses, key=lambda row: ROUTES.index(row["route"])))


def ctl(*args):
    result = subprocess.run(["/usr/bin/systemctl", "--user", *args], stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=6)
    if args[0] == "show":
        props = dict(row.split("=", 1) for row in result.stdout.splitlines() if "=" in row)
        if result.returncode == 0 or props.get("LoadState") == "not-found":
            return props
    check(result.returncode == 0, "Receiver service setup failed. Sign into SteamOS and retry.")


def backend_access(backend):
    # The agent can have supplementary groups its user manager lacks. Test
    # permissions in that manager, without opening or creating any devices.
    device = "/dev/uhid" if backend == "steam" else "/dev/uinput"
    test = ("import os,stat,sys; p=sys.argv[1]; "
            "sys.exit(not(stat.S_ISCHR(os.lstat(p).st_mode) and "
            "os.access(p, os.W_OK | (os.R_OK if p=='/dev/uhid' else 0))))")
    try:
        result = subprocess.run(["/usr/bin/systemd-run", "--user", "--quiet", "--wait", "--collect",
                                 "/usr/bin/python3", "-IB", "-c", test, device],
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=6)
    except (OSError, subprocess.SubprocessError):
        raise SetupError("Could not check receiver permissions. Sign into SteamOS and retry.") from None
    check(result.returncode == 0, ACCESS_ERROR)


def preflight(profile):
    for command in ("steamos-add-to-steam", "busctl", "pgrep", "ip", "openssl"):
        check(shutil.which(command), f"Missing handheld command {command}. Check the SteamOS installation.")
    try:
        import gi
        import cairo
        gi.require_version("Gtk", "3.0")
        gi.require_foreign("cairo")
        from gi.repository import Gtk
    except (ImportError, ValueError):
        raise SetupError("Install SteamOS GTK 3, PyGObject and Cairo first.") from None
    options = dict(stdin=subprocess.DEVNULL, capture_output=True, timeout=5)
    check(subprocess.run(["/usr/bin/pgrep", "-u", str(os.getuid()), "-x", "steam"],
                         **options).returncode == 0, "Start Steam on the handheld.")
    if profile.key != "deck":
        check(subprocess.run(["/usr/bin/systemctl", "is-active", "--quiet", "inputplumber.service"],
                             **options).returncode == 0, "Start InputPlumber on the handheld.")


def registered(home):
    paths = (os.fsencode(home/".local/opt/couchside/wifi-pad/Wi-Fi Pad"),
             os.fsencode(home/".local/share/applications/couchside-virtual-controller.desktop"))
    for path in (home/".steam/steam/userdata").glob("*/config/shortcuts.vdf"):
        try:
            if path.is_symlink() or not path.is_file():
                continue
            with path.open("rb") as stream:
                data = stream.read(16 << 20)
            for match in re.finditer(rb"\x01(?i:exe)\x00([^\x00]{1,4096})\x00", data):
                exe = match[1].replace(b"%20", b" ")
                if exe.startswith(b'"') and exe.endswith(b'"'):
                    exe = exe[1:-1]
                if exe in paths:
                    return True
        except OSError:
            pass
    return False


class Setup:
    def __init__(self, home):
        self.home = home
        self.base = home/".local/opt/couchside/wifi-pad"
        self.config = home/".config/couchside/wifi-pad"
        self.unit = home/".config/systemd/user"/UNIT

    def identity(self, prepare):
        config = self.config
        cert = read(config/"local.pem", 8192)
        key = read(config/"private.key", 8192)
        check((cert and key) or (prepare and cert is None and key is None
                                and read(config/"peer.pem") is None),
              "Missing controller identity. Restore the original files or prepare both devices again.")
        try:
            pem = link.identity(config)
            ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_cert_chain(
                config/"local.pem", config/"private.key", password="")
            return certificate(pem.decode("ascii"))
        except (ValueError, OSError, subprocess.SubprocessError):
            raise SetupError("Could not load the local controller identity. Check OpenSSL and the pairing files.") from None

    def desktop(self, create):
        folder = self.home/".local/share/applications"
        directory(folder, create=create)
        desktop = folder/"couchside-virtual-controller.desktop"
        existing = read(desktop)
        if existing is None and not create:
            return
        data = (f'[Desktop Entry]\nType=Application\nName=Couchside Virtual Controller\n'
                f'Comment=Use this handheld as a Steam Controller over Wi-Fi or Bluetooth (Beta)\n'
                f'Exec="{self.base}/Wi-Fi Pad"\nTerminal=false\nCategories=Game;Utility;\n').encode()
        icon = self.base/"controller-icon.png"
        branded = data + f"Icon={icon}\n".encode()
        legacy = data.replace(b" Bluetooth (Beta)\n", b" Bluetooth\n")
        if existing not in (None, data, legacy, branded):
            # Keep a user-selected launcher icon if the rest of the file
            # matches our own entry. Never adopt a different executable.
            check(re.sub(rb"(?m)^Icon=[^\r\n]*\n", b"", existing, count=1) in (data, legacy),
                  "A different Virtual Controller desktop shortcut exists.")
            return desktop
        if icon.is_file() and not icon.is_symlink():
            write(desktop, branded)
        elif existing is None:
            write(desktop, data)
        return desktop

    def refresh_shortcut(self):
        # A custom desktop entry, read-only grid or missing art must not
        # prevent an existing controller from launching or being updated.
        if artwork is not None:
            try:
                self.desktop(create=False)
            except (OSError, SetupError):
                pass
            artwork.refresh(self.home)

    def shortcut(self, add_to_steam="/usr/bin/steamos-add-to-steam"):
        desktop = self.desktop(create=True)
        # Steam writes shortcuts.vdf asynchronously, sometimes only on exit.
        # Suppress immediate duplicate requests, but allow a fresh Enable
        # after 30 seconds if a pending shortcut was cancelled or removed.
        stamp = self.config/"shortcut-requested"
        if not registered(self.home) and not (read(stamp) == b"requested" and
                                             0 <= time.time() - stamp.stat().st_mtime < 30):
            try:
                result = subprocess.run([add_to_steam, str(desktop)],
                                        stdin=subprocess.DEVNULL, capture_output=True, timeout=6)
            except (OSError, subprocess.SubprocessError):
                return False
            if result.returncode != 0:
                return False
            write(stamp, b"requested")
            os.utime(stamp, follow_symlinks=False)
        if artwork is not None:
            artwork.refresh(self.home)
        return True

    def receiver(self):
        directory(self.unit.parent/"default.target.wants")
        template = read(self.base/UNIT)
        check(template and read(self.unit) in (None, template),
              "A different receiver service is installed. Leave it stopped and check the unit.")
        check(not os.path.lexists(str(self.unit) + ".d"), "Remove custom receiver drop-ins first.")
        enabled = self.unit.parent/"default.target.wants"/UNIT
        if os.path.lexists(enabled):
            check(enabled.is_symlink() and os.path.normpath(enabled.parent/os.readlink(enabled))
                  == str(self.unit), "Unexpected receiver startup link.")
        state = ctl("show", UNIT, "-p", "LoadState", "-p", "FragmentPath",
                    "-p", "DropInPaths", "-p", "ActiveState")
        check(not state.get("DropInPaths"), "Receiver service has custom drop-ins.")
        if state.get("LoadState") == "not-found" and not state.get("FragmentPath"):
            return False
        check(state.get("LoadState") == "loaded" and state.get("FragmentPath") == str(self.unit)
              and self.unit.is_file(), "Unexpected receiver service. Check the user systemd unit.")
        check(state.get("ActiveState") in ("active", "inactive", "failed"),
              "The receiver is changing state. Retry in a few seconds.")
        return state["ActiveState"] == "active"

    def version(self):
        digest = hashlib.sha256()
        directory(self.base/"py_modules")
        for path in [self.base/UNIT, self.base/"pad.py", *sorted((self.base/"py_modules").glob("*.py"))]:
            body = read(path, 1 << 20)
            check(body, "Receiver files missing. Reinstall the controller module.")
            digest.update(path.name.encode() + b"\0" + body)
        return digest.hexdigest().encode()

    def activate(self, active, version):
        if not self.unit.exists():
            directory(self.unit.parent, create=True)
            write(self.unit, read(self.base/UNIT))
        if not active:
            ctl("daemon-reload")
            self.receiver()
        ctl("enable", "--now", UNIT)
        if not active:
            time.sleep(.2)
        check(self.receiver(), "Receiver did not start. Check controller permissions and retry.")
        write(self.config/"service-version", version)

    def check_receiver(self, backend):
        active = self.receiver()
        version = self.version()
        if active:
            mode = read(self.config/"output")
            previous = read(self.config/"service-version")
            check((b"steam" if mode is None else mode) in (backend.encode(), backend.encode() + b"\n"),
                  "Disable the receiver before changing controller mode.")
            check(previous == version or (previous is None and backend == "steam"),
                  "A previous receiver version is running. Disable the receiver and retry.")
        return active, version

    def pair(self, role, backend, own, peer):
        cert, radio, addresses = peer_card(peer)
        check(own != cert, "Select two different devices.")
        config = self.config
        pin = config/"peer.pem"
        bluetooth = config/"bluetooth"
        mode = config/"output"
        saved = read(pin)
        if saved is not None and certificate(saved.decode("ascii")) != cert:
            check(role == "receiver", "Handheld already paired to another receiver. Existing pairing kept.")
            directory(config/"handhelds", create=True)
            pin = config/"handhelds"/(hashlib.sha256(cert).hexdigest() + ".pem")
            bluetooth = pin.with_suffix(".bluetooth")
            check(read(pin) in (None, cert), "The saved handheld certificate differs.")
        if role == "receiver":
            active, version = self.check_receiver(backend)
            backend_access(backend)
        else:
            check(addresses, "Steam Machine has no private LAN address. Check the network and retry.")
            check(os.access(self.base/"Wi-Fi Pad", os.X_OK), "Controller launcher is missing or not executable.")

        # Commit the trust entry last, after checking every affected path.
        for target in (mode, bluetooth, pin):
            read(target)
        if role == "handheld":
            read(config/"host")
            read(config/"routes.json")
            check(self.shortcut(), "Could not add the shortcut. Start Steam on the handheld and retry setup.")
            write(config/"routes.json", json.dumps(addresses).encode())
            write(config/"host", (addresses[0]["address"] + "\n").encode())
        write(mode, backend.encode())
        write(bluetooth, radio)
        write(pin, cert)
        if role == "handheld":
            return {"ok": True, "shortcut": True}
        try:
            self.activate(active, version)
        except (OSError, SetupError, subprocess.SubprocessError):
            raise SetupError("Pairing saved, but the receiver did not start. Check permissions and retry.") from None
        return {"ok": True, "active": True}

    def execute(self, req):
        check(isinstance(req, dict), "Expected a controller setup request.")
        action = req.get("action")
        if action == "stop":
            check(set(req) == {"action"}, "Unexpected receiver option.")
            if self.receiver() or self.unit.exists():
                ctl("disable", "--now", UNIT)
                check(not self.receiver(), "Receiver is still running.")
            return {"ok": True, "active": False}
        role = req.get("role")
        check(role in ("handheld", "receiver"), "Choose handheld or receiver.")
        check((action == "prepare" and role == "handheld" and set(req) == {"action", "role"}) or
              (action == "prepare" and role == "receiver" and set(req) == {"action", "role", "backend"}
               and req["backend"] in ("steam", "standard")) or
              (action == "pair" and set(req) == {"action", "role", "peer", "backend"}
               and req["backend"] in ("steam", "standard")), "Invalid controller setup request.")
        if role == "handheld":
            profile = handheld.detect()
            check(profile, "Use a supported handheld to send controls.")
            if action == "prepare":
                preflight(profile)
                if (self.config/"peer.pem").is_file():
                    self.refresh_shortcut()
        elif action == "prepare":
            # Detect a conflicting unit, mode or version before the phone
            # commits a new pin on the handheld. Recheck at commit time.
            self.check_receiver(req["backend"])
        own = self.identity(action == "prepare")
        if action == "prepare":
            return {"ok": True, "card": dict(cert=own.decode("ascii"),
                     bluetooth=bluetooth_link.local_address(), routes=[a for a in routes.addresses() if lan(a)][:16])}
        return self.pair(role, req["backend"], own, req["peer"])

    def run(self, request):
        directory(self.base)
        directory(self.config, create=True)
        fd = os.open(self.config, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return self.execute(request)
        finally:
            os.close(fd)


def reply(request, home):
    try:
        return Setup(home).run(request)
    except SetupError as exc:
        return {"ok": False, "error": str(exc)}
    except BlockingIOError:
        return {"ok": False, "error": "Another controller setup is in progress. Retry shortly."}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"ok": False, "error": "Check the local controller files and SteamOS session, then retry."}


def main():
    os.umask(0o077)
    os.environ["PATH"] = "/usr/bin:/bin"
    result = {"ok": False, "error": "Run controller setup from the signed-in SteamOS deck account."}
    try:
        user = pwd.getpwuid(os.geteuid())
        home = Path(user.pw_dir)
        if user.pw_uid and user.pw_name == "deck" and HERE == home/".local/opt/couchside/wifi-pad":
            raw = sys.stdin.buffer.read(65537)
            if len(raw) > 65536:
                raise ValueError
            result = reply(json.loads(raw), home)
    except (ValueError, KeyError, RecursionError):
        result = {"ok": False, "error": "Invalid controller setup request."}
    print(json.dumps(result))


if __name__ == "__main__":
    if sys.argv[1:] == ["--shortcut"]:
        # The command-line installer shares the phone's exact shortcut
        # matching, duplicate suppression, icon migration and art handling.
        home = Path.home().resolve()
        if HERE != home/".local/opt/couchside/wifi-pad":
            raise SystemExit("Run shortcut setup from the installed controller directory.")
        try:
            check(Setup(home).shortcut("steamos-add-to-steam"),
                  "Could not add the shortcut. Start Steam on the handheld and retry setup.")
        except SetupError as exc:
            raise SystemExit(str(exc)) from None
    else:
        main()
