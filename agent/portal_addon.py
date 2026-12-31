"""Couchside Portal add-on for approved SteamOS hardware and Bazzite NVIDIA hosts.

The agent calls this fixed-action helper after local approval. Package identity
is pinned by the trusted deployment, never accepted from a mobile client.
"""
import fcntl
import hashlib
import json
import os
import platform
import re
import ssl
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import contextmanager

PINNED = {}  # provision_addon.py binds the signed build to the local device
BASE = Path(__file__).resolve().parent
ROOT = BASE / "portal-beta"
LIVE = ROOT / "installed"
PAD = BASE / "wifi-pad" / "Wi-Fi Pad"
SERVICE = "couchside-deck.service"
UNIT = Path.home() / ".config/systemd/user" / SERVICE
PROFILES = ("deck", "machine", "deck-oled")
PORTABLE_PROFILES = (*PROFILES, "bazzite")
DISABLED = LIVE / "disabled"


def require(ok):
    if not ok:
        raise ValueError("Portal precondition failed")


def private(path, directory=False):
    info = path.lstat()
    require(info.st_uid == os.geteuid() and not info.st_mode & 0o022)
    require(stat.S_ISDIR(info.st_mode) if directory else
            stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return path


def digest(path):
    result = hashlib.sha256()
    with private(path).open("rb") as src:
        for chunk in iter(lambda: src.read(262144), b""):
            result.update(chunk)
    return result.hexdigest()


def put(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            temp.chmod(mode)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def run(*args, cwd=None, check=True):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=check, timeout=15, cwd=cwd)


def service(action, name=SERVICE, check=True):
    return run("systemctl", "--user", action, name, check=check).returncode == 0


@contextmanager
def lock(path):
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+b") as file:
        private(path)
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def idle():
    if (ROOT / "handheld").exists() or service("is-active", "couchside-wifi-trial.service", False):
        return False
    rows = run("ss", "-Htn", "state", "established",
               "( sport = :19781 or dport = :19781 or sport = :19782 or dport = :19782 )")
    return not rows.stdout.strip()


def package():
    return ROOT / ("bundle-" + PINNED["archive"] + ".tar")


CATALOG = BASE / "portal-release.json"
DOWNLOAD = "https://downloads.couchside.tv/portal/"
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+")
MODELS = {("VALVE", "GALILEO"): "handheld", ("LENOVO", "83N0"): "handheld",
          ("VALVE", "FREMONT"): "host"}
BAZZITE = ("BAZZITE", "DECK-NVIDIA")
NVIDIA = Path("/dev/nvidia0")
DRIVER = Path("/proc/driver/nvidia/version")
GAMESCOPE = Path("/run/user/1000/gamescope-0")
PRIVATE_DISPLAY = "couchside-portal-display"
# Informational only. The signed host independently verifies the complete
# capture environment in capture_check.py before granting any video.
CAPTURE = "619f302566c225d54f98a0e479b5292c07ebb3ab284e7644ff145e5a1d66537a"
COMPOSITOR = Path("/home/deck/.local/share/couchside/portal-gamescope") / CAPTURE / "gamescope"
PROC = Path("/proc")
MAX_SIZE = 256 * 1024 * 1024


def release():
    # These six fields are installed with the agent from its signed release.
    # No request can change the download target, verifier, key or content hash.
    require(private(CATALOG).stat().st_size <= 2048)
    meta = json.loads(CATALOG.read_bytes())
    require(isinstance(meta, dict) and set(meta) == {"archive", "key", "manifest", "size", "version", "portable"})
    require(meta["portable"] is True and type(meta["size"]) is int and 0 < meta["size"] <= MAX_SIZE)
    require(VERSION.fullmatch(meta["version"]))
    for field in ("archive", "key", "manifest"):
        require(re.fullmatch("[a-f0-9]{64}", meta[field]))
    return meta


def portable():
    return PINNED.get("portable") is True


def model():
    release = platform.freedesktop_os_release()
    if release.get("ID") == "bazzite" and release.get("VARIANT_ID") == "bazzite-deck-nvidia":
        if (stat.S_ISCHR(NVIDIA.lstat().st_mode) and os.access(NVIDIA, os.R_OK | os.W_OK)
                and "NVIDIA" in DRIVER.read_text()):
            return BAZZITE
    if release.get("ID") != "steamos":
        return ()
    dmi = Path("/sys/class/dmi/id")
    hardware = tuple((dmi / name).read_text().strip().upper() for name in ("sys_vendor", "product_name"))
    return hardware if hardware in MODELS else ()


def compatible_compositor():
    try:
        info = private(COMPOSITOR).stat()
        require(0 < info.st_size <= 8 << 20)
        pid = run("/usr/bin/systemctl", "--user", "show", "gamescope-session.service",
                  "--property=MainPID", "--value").stdout.strip()
        require(pid.isdigit() and int(pid) > 1)
        exe = PROC / pid.decode("ascii") / "exe"
        require(Path(os.readlink(exe)) == COMPOSITOR)
        with exe.open("rb") as image:
            return (os.path.samestat(info, os.fstat(image.fileno()))
                    and hashlib.sha256(image.read()).hexdigest() == CAPTURE)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def display_status():
    """Discovery only. Preparing the display requires an explicit local command."""
    try:
        helper = private(BASE / "portal_display.py")
        proc = subprocess.run(["/usr/bin/python3", "-IB", str(helper), "status"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=3)
        state = json.loads(proc.stdout)
        require(isinstance(state, dict) and isinstance(state.get("detail"), str)
                and all(type(state.get(k)) is bool for k in ("headless", "ready", "busy"))
                and proc.returncode == 0 and state["headless"])
        return state
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}


def private_display():
    return os.path.lexists(GAMESCOPE.parent / PRIVATE_DISPLAY)


def gaming_mode():
    """KDE may retain a stale gamescope-0. Require the compositor and Steam focus property."""
    try:
        if private_display():
            return display_status().get("ready", False)
        info = GAMESCOPE.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
            return False
        options = dict(stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       check=True, timeout=1)
        subprocess.run(["/usr/bin/pgrep", "-u", str(os.getuid()), "-x", "gamescope(-wl)?"], **options)
        focus = subprocess.run(["/usr/bin/xprop", "-display", ":0", "-root", "GAMESCOPE_FOCUSED_APP"],
                               **options)
        return bool(re.fullmatch(rb"GAMESCOPE_FOCUSED_APP\(CARDINAL\) = [0-9]+", focus.stdout.strip()))
    except (OSError, subprocess.SubprocessError):
        return False


def supported():
    if portable():
        try:
            return (platform.system() == "Linux" and platform.machine() == "x86_64"
                    and os.getuid() == os.geteuid() == 1000 and model() in (*MODELS, BAZZITE)
                    and not (LIVE / "controller.pin").exists() and not (LIVE / "controller.pin").is_symlink())
        except (OSError, UnicodeError, KeyError):
            return False
    return bool(PINNED and os.geteuid() == os.getuid() == 1000 and
                Path("/etc/hostname").read_text().strip() == PINNED["host"] and
                Path("/sys/class/dmi/id/product_name").read_text().strip().upper() == PINNED["model"])


def shortcut(action):
    try:
        helper = private(BASE / "portal_shortcut.py")
        return run("/usr/bin/python3", "-IB", str(helper), action, check=False).stdout.decode("ascii").strip()
    except (ValueError, OSError, subprocess.SubprocessError):
        return "missing"


def refresh_shortcut_art():
    # Only after unpack verified the signature and committed the payload.
    # New Steam shortcuts may appear later, so roles.py retries on launch.
    try:
        private(LIVE / "wifi-pad/py_modules/artwork.py")
        run("/usr/bin/python3", "-IB", "-c",
            "import sys;sys.path.insert(0,'wifi-pad');from py_modules import artwork;artwork.refresh_portal()",
            cwd=LIVE, check=False)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass  # An optional cover cannot invalidate an installed update.


def enough_space(cached):
    free = shutil.disk_usage(ROOT if ROOT.exists() else BASE).free
    return free >= PINNED["size"] * (1 if cached else 2) + (16 << 20)


def get_package():
    # Cache only complete verified files. Fetch on approval, never on polling.
    require(VERSION.fullmatch(PINNED["version"]))
    url = DOWNLOAD + PINNED["version"] + "/Couchside-Portal.tar"
    dest = package()
    cached = dest.exists() and private(dest).stat().st_size == PINNED["size"] and digest(dest) == PINNED["archive"]
    require(enough_space(cached))
    if cached:
        return
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as out:
        tmp = Path(out.name)
    try:
        subprocess.run(["/usr/bin/curl", "-q", "--fail", "--silent", "--location",
                        "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "5",
                        "--max-filesize", str(PINNED["size"]), "--connect-timeout", "6",
                        "--max-time", "150", "--output", str(tmp), url],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=155, check=True)
        require(private(tmp).stat().st_size == PINNED["size"] and digest(tmp) == PINNED["archive"])
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def startup(action):
    helper = private(BASE / "portal_startup.py")
    return run("/usr/bin/python3", "-IB", str(helper), action).stdout.decode("ascii").strip()


def host_enabled():
    try:
        return (service("is-enabled", check=False) and
                private(UNIT).read_bytes() == private(LIVE / SERVICE).read_bytes() and
                any((LIVE / name / "paired").is_file() for name in ("deck", "deck-oled")))
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def startup_status(result):
    if not result["enabled"]:
        return
    try:
        value = startup("status")
        if value in ("off", "pending", "ready", "fallback", "incompatible"):
            if result["update_available"] or not host_enabled():
                if value == "off":
                    return
                value = "incompatible"
            result["streaming_startup"] = value
    except (OSError, ValueError, subprocess.SubprocessError):
        # Older packages have no startup helper. Never block controller use.
        pass


def status():
    result = dict(supported=False, installed=False, enabled=False, available=False,
                  busy=False, update_available=False, role="", version="",
                  detail="Portal requires a supported SteamOS device or Bazzite NVIDIA gaming host and the Portal beta.")
    if not supported():
        return result
    if portable():
        hardware = model()
        result.update(supported=True, role="host" if hardware == BAZZITE else MODELS[hardware])
        if ROOT.exists() or ROOT.is_symlink():
            require(stat.S_IMODE(private(ROOT, True).stat().st_mode) == 0o700)
        cached = package().exists() and private(package()).stat().st_size == PINNED["size"]
        result["available"] = enough_space(cached)
    else:
        result.update(supported=True, role=PINNED["role"])
        private(ROOT, True)
    if not portable() and package().exists():
        result["available"] = private(package()).stat().st_size == PINNED["size"]
    if LIVE.exists() or LIVE.is_symlink():
        private(LIVE, True)
        info = LIVE / "portal-addon.json"
        if info.exists():
            record = json.loads(private(info).read_text())
            if portable():
                require(record.get("portable") is True and set(record) == {"version", "portable"})
            else:
                require(record["host"] == PINNED["host"])
            result.update(installed=True, enabled=not DISABLED.exists(),
                          version=str(record["version"]),
                          update_available=result["available"] and
                          digest(LIVE / "SHA256SUMS") != PINNED["manifest"])
    try:
        if portable() and not LIVE.exists():
            result["busy"] = not idle()
        if ROOT.exists():
            with lock(ROOT / "addon.lock"):
                if LIVE.exists():
                    with lock(LIVE / "launcher.lock"):
                        result["busy"] = not idle()
    except BlockingIOError:
        result["busy"] = True
    display = {}
    if portable() and hardware == BAZZITE:
        display = display_status()
        if display:
            result["headless"] = True
        if private_display() and not display.get("ready"):
            # Never guess that a partially started or stale display is idle.
            result.update(busy=True, available=False, update_available=False,
                          detail=display.get("detail", "Run local Portal setup again to verify the private display."))
            return result
        if display and not display["ready"]:
            result.update(busy=True, available=False, update_available=False, detail=display["detail"])
            return result
    if portable() and hardware == ("VALVE", "FREMONT"):
        startup_status(result)
        if not compatible_compositor():
            result["controller_only"] = True
    if result["busy"]:
        result["detail"] = "Close Portal and wait for any stream to finish."
    elif portable() and hardware == BAZZITE and not display and not gaming_mode():
        result.update(available=False, update_available=False,
                      detail="Switch to Gaming Mode on this Bazzite host, then refresh Portal.")
    elif portable() and not result["available"]:
        result["detail"] = "Free some storage on this device, then refresh to install or update Portal."
    elif not result["available"]:
        result["detail"] = "Portal package unavailable. Update Couchside on this device."
    elif display:
        result["detail"] = ("Steam Home is ready. Pair your handheld in Couchside." if result["enabled"] else
                            "Private display is ready. Use Couchside to install or enable Portal.")
    elif portable() and result["enabled"]:
        result["detail"] = {
            "registered": "Open Couchside Portal in Steam. Choose Host on the gaming device and Remote on the handheld.",
            "pending": "Accept the Steam prompt, then check Library → Non-Steam. If missing, add Couchside Portal to Steam in Desktop Mode.",
            "manual": "In Desktop Mode, right-click Couchside Portal in Applications and choose Add to Steam.",
        }.get(shortcut("status"), "Portal is installed. Check your existing Steam shortcut and desktop launcher.")
    elif portable():
        result["detail"] = ("Keeps your pairings when re-enabled." if result["installed"] else
                            "Install on both devices. First use requires pairing on their screens.")
    elif result["enabled"]:
        result["detail"] = ("Open Couchside Virtual Controller in Steam." if PINNED["model"] == "83N0"
                            else "Open Couchside Portal in Steam.")
    else:
        result["detail"] = "Keeps your saved pairings. Stable Wi-Fi starts off."
    if portable() and result["role"] == "host" and not result["busy"] and result["available"]:
        if hardware == BAZZITE and not display:
            result["detail"] += " Bazzite NVIDIA hosting requires Gaming Mode."
        elif result.get("controller_only") and "streaming_startup" not in result:
            result["detail"] += " Controller only. Steam Machine video needs a compatible Gamescope capture build."
    return result


def unpack(stage):
    require(digest(package()) == PINNED["archive"])
    # Never delegate path selection, permission restoration or links to tar.
    with tarfile.open(package(), "r:") as archive:
        total = 0
        for count, item in enumerate(archive, 1):
            total += item.size
            require(count <= 256 and total <= PINNED["size"] and item.sparse is None)
            name = Path(item.name)
            require(item.isfile() and not name.is_absolute() and ".." not in name.parts
                    and str(name) == item.name and item.mode in (0o600, 0o700))
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with dest.open("xb") as out:
                shutil.copyfileobj(archive.extractfile(item), out)
            dest.chmod(item.mode)
    verify_payload(stage)
    expected = dict(version=PINNED["version"])
    if portable():
        expected["portable"] = True
        forbidden = {"controller.pin", "private.key", "token", "local.pem", "peer.pem", "address",
                     "paired", "remote-paired", "steam-view", "disabled", "handheld.json"}
        require(not any(p.name in forbidden for p in stage.rglob("*")))
        require(not any((stage / n).exists() for n in ("machine", "deck-oled", "bazzite")))
        if model() == BAZZITE:
            # Metadata and agent files can be staged before the new runtime
            # arrives. Only activate an explicitly signed NVIDIA host.
            host = private(stage / "deck/host-nv")
            require(host.stat().st_mode & stat.S_IXUSR and host.stat().st_size > 0)
            line = digest(host) + "  deck/host-nv"
            require((stage / "SHA256SUMS").read_text().splitlines().count(line) == 1)
    else:
        expected["host"] = PINNED["host"]
    require(json.loads((stage / "portal-addon.json").read_text()) == expected)
    for name in PROFILES:
        path = stage / name
        if path.exists():
            for field in ("local.pem", "private.key", "paired", "remote-paired", "steam-view"):
                require(not (path / field).exists())


def profile_file(path):
    require(stat.S_IMODE(private(path).stat().st_mode) == 0o600 and 0 < path.stat().st_size <= 8192)
    return path.read_bytes()


def restore_portable(stage):
    """Each role owns its identity. Never accept or regenerate a partial old one."""
    hardware = model()
    host = hardware == BAZZITE or MODELS[hardware] == "host"
    for profile in (("deck", "deck-oled") if host else ("deck", "machine", "bazzite")):
        old, new = LIVE / profile, stage / profile
        new.mkdir(mode=0o700, exist_ok=True)
        new.chmod(0o700)
        # Existing handhelds only have deck/ and machine/. Generate the
        # additional host identity once, never copy the Steam Machine grant.
        added = profile == "bazzite" and not old.exists() and not old.is_symlink()
        if LIVE.exists() and not added:
            require(stat.S_IMODE(private(old, True).stat().st_mode) == 0o700)
            for name in ("local.pem", "private.key"):
                put(new / name, profile_file(old / name))
            fields = ("peer.pem", "token", "address", "paired", "remote-paired", "steam-view")
            present = {n for n in fields if (old / n).exists() or (old / n).is_symlink()}
            if present:
                require({"peer.pem", "token", "address"} <= present and present & {"paired", "remote-paired"})
                require(not host or "remote-paired" not in present)
                require(profile not in ("machine", "bazzite") or "paired" not in present)
                require("steam-view" not in present or (host and "paired" in present))
                saved = {name: profile_file(old / name) for name in present}
                require(re.fullmatch(b"[a-f0-9]{64}", saved["token"]))
                ip = IPv4Address(saved["address"].decode("ascii"))
                require(any(ip in IPv4Network(cidr) for cidr in ("192.168.0.0/16", "172.16.0.0/12", "10.0.0.0/8")))
                for name in ("paired", "remote-paired", "steam-view"):
                    if name in saved:
                        require(saved[name] == hashlib.sha256(saved["peer.pem"]).hexdigest().encode())
                for name, data in saved.items():
                    put(new / name, data)
                run("openssl", "x509", "-in", str(new / "peer.pem"), "-noout", "-checkend", "0")
        else:
            run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                "-nodes", "-days", "1825", "-subj", "/CN=Couchside Portal",
                "-addext", "subjectAltName=DNS:portal.local", "-addext", "basicConstraints=critical,CA:FALSE",
                "-addext", "keyUsage=critical,digitalSignature", "-keyout", "private.key", "-out", "local.pem",
                cwd=new)
            for name in ("private.key", "local.pem"):
                private(new / name).chmod(0o600)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(new / "local.pem", new / "private.key", password="")
        run("openssl", "x509", "-in", str(new / "local.pem"), "-noout", "-checkend", "0")
    # Test dependencies without launching the viewer, a service or a listener.
    # The Bazzite host uses the GTK role picker and never opens the QML viewer.
    require(hardware == BAZZITE or shutil.which("qml6") is not None)
    run("/usr/bin/python3", "-EBsu", "-c",
        "import roles,receiver,unified,deck_client,portal_device,portal_pin,portal_bootstrap;"
        "assert portal_device.identity();receiver._installed();"
        "import gi;gi.require_version('Gtk','3.0');from gi.repository import Gtk", cwd=stage)
    run("/usr/bin/python3", "-EBsu", "-c",
        "import deck_service,deck_media,media_worker,media_source,portal_device;"
        "assert portal_device.identity()", cwd=stage / "deck")


def restore_identity(stage):
    if portable():
        return restore_portable(stage)
    keys = private(ROOT / "handheld-identity", True)
    if LIVE.exists():
        require(digest(LIVE / "controller.pin") == digest(stage / "controller.pin"))
    for profile in PROFILES:
        old, new = LIVE / profile, stage / profile
        if old.exists():
            private(old, True)
            for field in ("token", "peer.pem"):
                require(digest(old / field) == digest(new / field))
            for field in ("private.key", "local.pem"):
                require(digest(old / field) == digest(keys / field))
            for marker in ("paired", "remote-paired", "steam-view"):
                if (old / marker).exists():
                    saved = private(old / marker).read_bytes()
                    require(saved == digest(new / "peer.pem").encode())
                    require(marker != "steam-view" or (new / "paired").exists())
                    put(new / marker, saved)
        if new.exists():
            new.chmod(0o700)
            for field in ("private.key", "local.pem"):
                put(new / field, private(keys / field).read_bytes())
            run("openssl", "x509", "-in", str(new / "peer.pem"), "-noout", "-checkend", "0")
    run("/usr/bin/python3", "-EBsu", "-c",
        "import roles,receiver,unified,deck_client,portal_device,portal_pin;"
        "assert portal_device.identity();link,_,_=receiver._installed();"
        "from pathlib import Path;link.context(Path('deck'),False)", cwd=stage)
    run("/usr/bin/python3", "-EBsu", "-c",
        "import deck_service,deck_media,media_worker,media_source;"
        "from py_modules import link;from pathlib import Path;link.context(Path.cwd(),True)",
        cwd=stage / "deck")


def reload_unit(enabled, active):
    run("systemctl", "--user", "daemon-reload")
    service("enable" if enabled else "disable")
    if active:
        service("start")
        time.sleep(0.75)
        service("is-active")


def retire_previous(backup):
    # Only the backup made by this transaction, after activation succeeded.
    # Preserve anything outside the previous signed file list and known state.
    try:
        if not backup.exists():
            return
        info = json.loads(private(backup / "portal-addon.json").read_bytes())
        require(isinstance(info, dict) and info.get("portable") is True)
        sums = private(backup / "SHA256SUMS")
        require(sums.stat().st_size <= 65536)
        managed = {line[66:] for line in sums.read_text().splitlines()}
        managed.update(("launcher.lock", "release.pub", "SHA256SUMS", "SHA256SUMS.sig",
                        "disabled", "session.log"))
        for profile in PORTABLE_PROFILES:
            for field in ("private.key", "local.pem", "token", "peer.pem", "address",
                          "paired", "remote-paired", "steam-view"):
                managed.add(profile + "/" + field)
        for path in backup.rglob("*"):
            private(path, path.is_dir())
            name = str(path.relative_to(backup))
            if path.is_dir():
                require(any(field.startswith(name + "/") for field in managed))
            else:
                require(name in managed)
        shutil.rmtree(backup)
    except (ValueError, OSError, TypeError):
        pass  # Cleanup must never roll back a working service.


def remember_package():
    # Retire just our previous verified download, never arbitrary files in ROOT.
    record = ROOT / "managed-cache"
    try:
        old = private(record).read_bytes() if record.exists() and record.stat().st_size == 64 else b""
        put(record, PINNED["archive"].encode())
        if re.fullmatch(b"[0-9a-f]{64}", old) and old.decode() != PINNED["archive"]:
            path = ROOT / ("bundle-" + old.decode() + ".tar")
            if digest(path) == old.decode():
                path.unlink()
    except (OSError, ValueError):
        pass


def change(stage):
    # Run under both locks. Never replace a separately modified controller or service.
    legion = not portable() and PINNED["model"] == "83N0"
    private(UNIT.parent, True)
    require(not UNIT.is_symlink() and not LIVE.is_symlink())
    prev = private(UNIT).read_bytes() if UNIT.exists() else None
    if prev is not None:
        require(prev == private(LIVE / SERVICE).read_bytes())
    old_pad = private(PAD).read_bytes() if legion else None
    if legion:
        require(hashlib.sha256(old_pad).hexdigest() == PINNED["original_pad"] or
                old_pad == private(LIVE / "launcher.sh").read_bytes())
    require(idle())
    bazzite = portable() and model() == BAZZITE
    if bazzite and private_display():
        require(gaming_mode())
    active = service("is-active", check=False)
    enabled = service("is-enabled", check=False)
    was_disabled = DISABLED.exists()
    backup = ROOT / ("installed.previous." + str(time.time_ns()))
    swapped = False
    pad_replaced = False
    try:
        if active:
            service("stop")
        require(idle())
        if stage is None:
            previous = b"restore-host" if enabled or active else b"off"
            put(DISABLED, b"restore-autostart" if bazzite and enabled else previous)
            reload_unit(False, False)
            if portable() and model() == ("VALVE", "FREMONT"):
                if os.path.lexists(BASE / "portal_startup.py"):
                    startup("disable")
                else:
                    require(not os.path.lexists(ROOT / "streaming-startup.json"))
            return
        restore_identity(stage)
        if bazzite:
            require(gaming_mode())
        previous = private(DISABLED).read_bytes() if was_disabled else b"off"
        resume = enabled or active or previous in (b"restore-host", b"restore-autostart")
        with lock(stage / "launcher.lock"):
            if LIVE.exists():
                LIVE.rename(backup)
            stage.rename(LIVE)
            swapped = True
            put(UNIT, (LIVE / SERVICE).read_bytes())
            if legion:
                put(PAD, (LIVE / "launcher.sh").read_bytes(), 0o700)
                pad_replaced = True
            # A headless host started only for this login must stay temporary
            # across package updates. Preserve its separate boot preference.
            auto = (enabled or previous == b"restore-autostart") if bazzite else resume
            reload_unit(auto, resume and any((LIVE / p / "paired").exists() for p in ("deck", "deck-oled")))
    except Exception:
        # A broken user manager can fail again during rollback. Restore the
        # independent Wi-Fi Pad launcher before making any more service calls.
        if pad_replaced:
            put(PAD, old_pad, 0o700)
        if swapped:
            service("stop", check=False)
            LIVE.rename(stage)
        if backup.exists():
            backup.rename(LIVE)
        if not was_disabled:
            DISABLED.unlink(missing_ok=True)
        if prev is None:
            UNIT.unlink(missing_ok=True)
            run("systemctl", "--user", "daemon-reload")
        else:
            put(UNIT, prev)
            reload_unit(enabled, active)
        raise
    if portable():
        retire_previous(backup)
        remember_package()


def verify_payload(stage):
    require(digest(private(stage / "release.pub")) == PINNED["key"])
    require(digest(private(stage / "SHA256SUMS")) == PINNED["manifest"])
    run("openssl", "pkeyutl", "-verify", "-pubin", "-inkey", "release.pub", "-rawin",
        "-in", "SHA256SUMS", "-sigfile", "SHA256SUMS.sig", cwd=stage)
    run("sha256sum", "--quiet", "--strict", "-c", "SHA256SUMS", cwd=stage)


def start_headless(profile, scope):
    require(portable() and model() == BAZZITE and private_display() and display_status().get("ready"))
    require(profile in ("deck", "deck-oled") and scope in ("steam", "games"))
    require(not DISABLED.exists() and idle())
    private(ROOT, True)
    private(LIVE, True)
    verify_payload(LIVE)
    entry = private(LIVE / "portal_bootstrap.py")
    require(digest(entry) + "  portal_bootstrap.py" in (LIVE / "SHA256SUMS").read_text().splitlines())
    os.chdir(LIVE)
    os.execv("/usr/bin/python3", ["/usr/bin/python3", "-EBsu", "portal_bootstrap.py",
                                    "host-headless", profile, scope])


def apply(action):
    snapshot = status()
    require(snapshot["supported"] and not snapshot["busy"])
    if portable():
        ROOT.mkdir(mode=0o700, exist_ok=True)
        require(stat.S_IMODE(private(ROOT, True).stat().st_mode) == 0o700)
        UNIT.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if action in ("startup-enable", "startup-disable"):
        enable = action == "startup-enable"
        allowed = ("off", "fallback") if enable else ("pending", "ready", "fallback", "incompatible")
        require(portable() and model() == ("VALVE", "FREMONT") and snapshot["enabled"]
                and snapshot.get("streaming_startup") in allowed)
        with lock(ROOT / "addon.lock"), lock(LIVE / "launcher.lock"):
            private(LIVE, True)
            require(not os.path.lexists(DISABLED) and idle())
            if enable:
                verify_payload(LIVE)
                # Never turn on a host receiver the owner has disabled.
                require(host_enabled())
            startup("enable" if enable else "disable")
        return status()
    with lock(ROOT / "addon.lock"), tempfile.TemporaryDirectory(dir=ROOT) as folder:
        stage = Path(folder) / "next"
        if action == "enable":
            require(snapshot["available"])
            if portable():
                get_package()
            stage.mkdir(mode=0o700)
            unpack(stage)
        else:
            require(action == "disable" and snapshot["installed"] and snapshot["enabled"])
            stage = None
        if LIVE.exists():
            with lock(LIVE / "launcher.lock"):
                change(stage)
        else:
            require(stage is not None)
            change(stage)
        if portable() and stage is not None and not snapshot.get("headless"):
            if shortcut("ensure") == "registered":
                refresh_shortcut_art()
    return status()


if __name__ == "__main__":
    os.umask(0o077)
    os.environ.update(PATH="/usr/bin:/bin", XDG_RUNTIME_DIR="/run/user/1000",
                      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus")
    os.environ.setdefault("DISPLAY", ":0")
    try:
        if not PINNED and (CATALOG.exists() or CATALOG.is_symlink()):
            PINNED = release()
        if len(sys.argv) == 4 and sys.argv[1] == "host-headless":
            start_headless(sys.argv[2], sys.argv[3])
        require(len(sys.argv) == 2 and sys.argv[1] in ("status", "enable", "disable",
                                                          "startup-enable", "startup-disable"))
        print(json.dumps(status() if sys.argv[1] == "status" else apply(sys.argv[1])))
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, subprocess.SubprocessError):
        print(json.dumps({"error": "Portal could not finish. Check the package and close any active session."}))
        sys.exit(1)
