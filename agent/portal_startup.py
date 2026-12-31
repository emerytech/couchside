"""Opt-in Steam Machine video startup. All files belong to the login user.

The saved choice, the one-use session selector and peer registrations have
independent lifetimes. A failed attempt never schedules another attempt.
"""
from contextlib import contextmanager
import fcntl
import hashlib
import json
from ipaddress import IPv4Address, IPv4Interface
import os
from pathlib import Path
import platform
import re
import stat
import subprocess as sp
import sys
import tempfile
import time

CANDIDATE = '619f302566c225d54f98a0e479b5292c07ebb3ab284e7644ff145e5a1d66537a'
UID = 1000
RUN = Path("/run/user/1000")
UNIT = "gamescope-session.service"
BASE = "/usr/lib/systemd/user/"
STOCK = "/usr/lib/steamos/gamescope-session"
CLEAN = BASE + UNIT + ".d/drm_janitor.conf"
HOME = Path("/home/deck")
STORE = HOME / ".local/share/couchside/portal-gamescope"
BINARY = STORE / CANDIDATE / "gamescope"

AGENT = HOME / ".local/opt/couchside"
HELPER = AGENT / "portal_startup.py"
ROOT = AGENT / "portal-beta"
LIVE = ROOT / "installed"
STATE = ROOT / "streaming-startup.json"
UNITS = HOME / ".config/systemd/user"
WANTS = UNITS / "gamescope-session.target.wants"
DROP = RUN / "systemd/user" / (UNIT + ".d") / "99-couchside-portal-boot.conf"
TICKET = RUN / "couchside-portal-boot.ticket"
HOST = "couchside-deck.service"
TRACKER = Path("/tmp/steamos-short-session-tracker")

HASHES = {
    STOCK: "e1499b725efd8afcf5693b5dc240d7311d2bbc389b92df1bb9eea8dd5688d23e",
    "/usr/bin/gamescope": "7641336a1dab0da6831ef2692ea10c9f956104d55bafec27fabf6afd3d62a427",
    "/usr/bin/start-gamescope-session": "10462d319e9d2a97a8fc9265628c03819bd6fd86dc13cee6e38151fc9b270407",
    BASE + UNIT: "78f9bb2a97ff5cb08e5e648bed9984a6ffba68a7fff9d214b0d28a532ee66601",
    BASE + "gamescope-session.target": "6fbac560ef24747c3e45621e0dc188fc031418a2f60dde9a1cd0efeb0c3827c5",
    CLEAN: "6fc7336232b9de9025e1d81a4274d183a22ea3ee6ba2ba2566930472b8bc986f",
    "/usr/lib/steamos/steam-short-session-tracker":
        "674367927b9d0665a1e1c57ebcd7373683659b1dc1020d2bffd4ab50e4af73fa",
}
ENV = dict(PATH="/usr/bin:/bin", HOME="/home/deck", LANG="C", XDG_RUNTIME_DIR=str(RUN),
           DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus")


def require(ok, msg):
    if not ok:
        raise RuntimeError(msg)


def command(*argv, timeout=4):
    return sp.check_output(argv, env=ENV, stdin=sp.DEVNULL, text=True, timeout=timeout).strip()


def user(*argv):
    return command("/usr/bin/systemctl", "--user", "--no-pager", *argv)


def directory(path, private=False):
    info = path.lstat()
    require(path.resolve(strict=True) == path and stat.S_ISDIR(info.st_mode) and info.st_uid == UID
            and not info.st_mode & (0o077 if private else 0o022), "Unsafe directory: " + str(path))


def file(path, owner, limit):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == owner and st.st_nlink == 1
                and not st.st_mode & 0o6022 and 0 < st.st_size <= limit, "Unsafe file: " + str(path))
        data = stream.read(limit + 1)
        require(len(data) == st.st_size, "Changed during read")
        return data


def stock_check():
    require(command("/usr/bin/pacman", "-Q", "gamescope", timeout=1) == "gamescope 3.16.30.2-2",
            "Unexpected Gamescope package")
    require(not any(os.path.lexists(path) for path in
                    ("/var/lib/pacman/db.lck", "/run/reboot-required", "/system-update")), "Pending update")
    for path, digest in HASHES.items():
        payload = file(path, 0, 8 * 1024**2)
        require(hashlib.sha256(payload).hexdigest() == digest, "Stock file changed: " + path)
        if path == STOCK:
            session = payload
    return session


def free_mb():
    fs = os.statvfs("/home/deck")
    return fs.f_bavail * fs.f_frsize // 1024**2


def session_copy(original):
    # Exclude SteamOS's low-space deletion branch from our in-memory copy.
    low = b'if [[ "$free_disk_space_megs" -lt "$minimum_free_disk_space_needed_megs" ]]; then\n'
    end = b'\nfi\n\nexport GAMESCOPE_STATS='
    target = b'\nexec gamescope '
    require(original.count(low) == original.count(end) == original.count(target) == 1,
            "Session script layout changed")
    before, deleted = original.split(low)
    deleted, after = deleted.split(end)
    require(b"rm -rf --one-file-system" in deleted and target in after, "Unexpected deletion block")
    result = before + low + b'    exit 1' + end + after.replace(target, b'\nexec ' + str(BINARY).encode() + b' ')
    require(b"rm -rf" not in result and result.startswith(b"#!/bin/bash"), "Unsafe session copy")
    # Bash command substitution in drop_in() strips trailing newlines. The
    # pinned SteamOS script ends in a continued line and a blank line. Keep
    # both or Gamescope receives a literal backslash as a child program.
    return result + b"\n# End of verified Gaming Mode session\n"


def now():
    return time.clock_gettime_ns(time.CLOCK_BOOTTIME)


def boot():
    value = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    require(re.fullmatch(r"[0-9a-f-]{36}", value), "Invalid boot ID")
    return value


def write(path, data, *, replace=False, mode=0o600):
    directory(path.parent)
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
        if replace:
            if os.path.lexists(path):
                file(path, UID, 4096)
            os.replace(name, path)
        else:
            os.link(name, path)
    finally:
        Path(name).unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def boot_lock():
    # Approval and uninstall already take this lock in the parent process.
    # Never delay a login waiting for a package operation.
    directory(ROOT, True)
    fd = os.open(ROOT / "addon.lock", os.O_NOFOLLOW | os.O_CREAT | os.O_RDWR | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+b") as locked:
        fcntl.flock(locked, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def save(phase):
    write(STATE, json.dumps({"boot": boot(), "phase": phase}).encode(), replace=True)


def state():
    if not os.path.lexists(STATE):
        return None
    record = json.loads(file(STATE, UID, 4096))
    require(isinstance(record, dict) and set(record) == {"boot", "phase"} and
            re.fullmatch("[0-9a-f-]{36}", record["boot"]) and
            record["phase"] in ("pending", "trying", "ready"), "Invalid startup record")
    return record


def units():
    result = {}
    for action, order, kind in (("prepare", "Before", "oneshot"), ("finish", "After", "exec")):
        path = UNITS / f"couchside-portal-{action}.service"
        result[path] = (
            "[Unit]\nDescription=Couchside Portal video " + action + "\n"
            + order + "=" + UNIT + "\n"
            "[Service]\nType=" + kind + "\nTimeoutStartSec=10\n"
            "UMask=0077\nExecStart=/usr/bin/python3 -IB " + str(HELPER) + " " + action + "\n"
        ).encode()
    return result


def hooks():
    found = []
    for path, data in units().items():
        link = WANTS / path.name
        if os.path.lexists(path):
            directory(UNITS)
            require(file(path, UID, 4096) == data, "Unrecognized service")
            found.append(path)
        if os.path.lexists(link):
            directory(WANTS)
            require(link.lstat().st_uid == UID and os.readlink(link) == str(path), "Unrecognized link")
            found.append(link)
    return found


def drop_in():
    # ':' leaves bash variables alone. On any verification failure, including
    # a missing helper, run stock. No persistent ExecStart override is used.
    return ("[Service]\nExecStart=\nExecStart=:/usr/bin/bash -c '"
            'script=$(/usr/bin/python3 -IB ' + str(HELPER) + ' select) && '
            '[[ -n "$script" ]] && exec /usr/bin/bash -c "$script" ' + STOCK +
            "; exec " + STOCK + "'\n").encode()


def cleanup():
    if os.path.lexists(TICKET):
        directory(RUN, True)
        require(file(TICKET, UID, 128).isdigit(), "Unrecognized ticket")
    if os.path.lexists(DROP):
        directory(DROP.parent)
        require(file(DROP, UID, 4096) == drop_in(), "Unrecognized override")
    TICKET.unlink(missing_ok=True)
    if os.path.lexists(DROP):
        DROP.unlink()
        user("daemon-reload")


def check_image(path):
    data = file(path, UID, 8 << 20)
    require(path.resolve(strict=True) == path and hashlib.sha256(data).hexdigest() == CANDIDATE
            and "security.capability" not in os.listxattr(path), "Incompatible compositor")
    return data


def image(install=False):
    if not os.path.lexists(BINARY):
        source = check_image(AGENT / "portal-gamescope")
        if not install:
            return
        for path in (HOME / ".local/share", STORE.parent, STORE, BINARY.parent):
            path.mkdir(mode=0o700, exist_ok=True)
            directory(path, private=path == BINARY.parent)
        write(BINARY, source, mode=0o700)
    directory(BINARY.parent, private=True)
    require(stat.S_IMODE(BINARY.lstat().st_mode) == 0o700 and os.access(BINARY, os.X_OK),
            "Incompatible compositor permissions")
    check_image(BINARY)


def platform_check(*, schedule=False):
    require(os.getuid() == os.geteuid() == UID and platform.machine() == "x86_64"
            and platform.freedesktop_os_release().get("ID") == "steamos"
            and tuple((Path("/sys/class/dmi/id") / name).read_text().strip().upper()
                      for name in ("sys_vendor", "product_name")) == ("VALVE", "FREMONT"),
            "Unsupported device")
    require(Path(__file__).resolve() == HELPER, "Unexpected installation")
    for path in (HOME, HOME / ".local", AGENT, ROOT, LIVE, UNITS, RUN):
        directory(path, private=path in (RUN, ROOT, LIVE))
    require(not os.path.lexists(LIVE / "disabled") and free_mb() >= 2048, "Unsafe session")
    if os.path.lexists(TRACKER):
        # SteamOS clears one short session on *stop* of a healthy launcher.
        # Allow an explicit next-boot retry after recovery. Never clear the
        # tracker ourselves or launch a replacement with any marker present.
        record = state() if schedule else None
        require(record and record["boot"] == boot() and record["phase"] in ("trying", "pending")
                and file(TRACKER, UID, 5) == b"frog\n" and launcher_settled(), "Unsafe session")


def portal():
    catalog = json.loads(file(AGENT / "portal-release.json", UID, 2048))
    manifest = file(LIVE / "SHA256SUMS", UID, 1 << 20)
    require(catalog["portable"] is True and hashlib.sha256(manifest).hexdigest() == catalog["manifest"],
            "Portal update required")
    # Verify the entire pinned payload before invoking the bundled probe.
    for name in ("deck/capture_check.py", "deck/portal_device.py", HOST):
        path = LIVE / name
        require(path.resolve(strict=True) == path and
                (hashlib.sha256(file(path, UID, 1 << 20)).hexdigest() + "  " + name).encode()
                in manifest.splitlines(), "Missing verified component")
    sp.run(["/usr/bin/sha256sum", "--quiet", "--strict", "--check", "SHA256SUMS"],
           cwd=LIVE, env=ENV, check=True, stdin=sp.DEVNULL, timeout=5)


def properties():
    values = dict(row.split("=", 1) for row in user("show", UNIT, "-p",
                  "MainPID,ActiveState,FragmentPath,DropInPaths,NeedDaemonReload,ExecStart").splitlines())
    require(values["FragmentPath"] == BASE + UNIT and values["DropInPaths"].split() == [CLEAN]
            and values["NeedDaemonReload"] == "no" and
            values["ExecStart"].startswith("{ path=" + STOCK + " ;"), "Unexpected Gaming Mode unit")
    return values


def preflight(install=False, *, schedule=False):
    platform_check(schedule=schedule)
    props = properties()
    script = session_copy(stock_check())
    sp.run(["/usr/bin/bash", "-n"], input=script, env=ENV, check=True, timeout=1)
    image(install)
    return props


def enable():
    previous = state()
    require(not previous or previous["phase"] == "trying" and not checking(previous), "Already enabled")
    found = hooks()
    require(not found or len(found) == 4, "Incomplete startup installation")
    require(not os.path.lexists(DROP) and not os.path.lexists(TICKET), "Startup in progress")
    require(hosting(), "Pair and enable hosting first")
    portal()
    preflight(install=True, schedule=True)
    WANTS.mkdir(exist_ok=True, mode=0o700)
    directory(WANTS)
    added = []
    try:
        if not found:
            for path, data in units().items():
                write(path, data)
                added.append(path)
            for path in units():
                link = WANTS / path.name
                link.symlink_to(path)
                added.append(link)
        user("daemon-reload")
        save("pending")
    except Exception:
        for path in reversed(added):
            path.unlink(missing_ok=True)
        if added:
            user("daemon-reload")
        raise


def disable():
    found = hooks()
    if os.path.lexists(STATE):
        directory(ROOT, True)
        state()
    cleanup()
    STATE.unlink(missing_ok=True)
    for path in reversed(found):
        path.unlink()
    if found:
        user("daemon-reload")


def prepare():
    record = state()
    if not record or record["phase"] == "trying" or record["boot"] == boot():
        return
    require(len(hooks()) == 4, "Incomplete startup installation")
    if not hosting():
        return
    props = preflight()
    require(props["MainPID"] == "0" and props["ActiveState"] == "inactive" and
            not os.path.lexists(DROP) and not os.path.lexists(TICKET), "Already running")
    require(BINARY.exists(), "Missing component")
    # An agent update can arrive before the owner approves the matching
    # Portal package. A stock boot in that gap isn't a failed launch.
    portal()
    # Arm fallback before the first change to the user manager.
    save("trying")
    for path in (RUN / "systemd", RUN / "systemd/user", DROP.parent):
        path.mkdir(mode=0o700, exist_ok=True)
        directory(path)
    try:
        write(TICKET, str(now()).encode())
        write(DROP, drop_in())
        user("daemon-reload")
    except Exception:
        cleanup()
        raise


def select():
    # The session has a tight notify timeout. No network, manager calls or
    # retries here. Consume the ticket before returning any shell program.
    directory(RUN, True)
    issued = file(TICKET, UID, 128)
    require(issued.isdigit(), "Unrecognized ticket")
    TICKET.unlink()
    require(0 <= now() - int(issued) < 30 * 10**9 and
            state() == {"boot": boot(), "phase": "trying"}, "Stale startup ticket")
    platform_check()
    require(BINARY.exists(), "Missing compositor")
    image()
    return session_copy(stock_check())


def registered():
    return [LIVE / profile for profile in ("deck", "deck-oled")
            if (LIVE / profile / "paired").is_file()]


def hosting():
    # Host can be turned off independently in the paired handheld flow.
    # A saved video preference alone never grants permission to host.
    return bool(registered() and user("is-enabled", HOST) == "enabled" and
                file(UNITS / HOST, UID, 1 << 16) == file(LIVE / HOST, UID, 1 << 16))


def receiver():
    # The stock receiver exits successfully if no saved peer is on-link
    # during login. Respect disabled hosting and never restart a live link.
    props = dict(line.split("=", 1) for line in user(
        "show", HOST, "-p", "UnitFileState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState").splitlines())
    if (props["UnitFileState"] != "enabled" or props["ActiveState"] != "inactive"
            or props["FragmentPath"] != str(UNITS / HOST) or props["DropInPaths"]
            or props["NeedDaemonReload"] != "no" or os.path.lexists(LIVE / "disabled")
            or file(UNITS / HOST, UID, 1 << 16) != file(LIVE / HOST, UID, 1 << 16)):
        return True
    rows = json.loads(command("/usr/bin/ip", "-j", "-4", "address", "show", "up", timeout=2))
    links = [IPv4Interface(f"{addr['local']}/{addr['prefixlen']}") for row in rows
             for addr in row.get("addr_info", []) if addr.get("scope") == "global"]
    for path in registered():
        peer = IPv4Address(file(path / "address", UID, 15).decode("ascii"))
        if any(peer in link.network and peer != link.ip for link in links):
            user("--no-block", "start", HOST)
            return True
    return False


def launcher_settled():
    # Steam tracks short sessions for its own repair routine. Do not clear
    # the crash marker during that window even if PipeWire is already up.
    fields = dict(line.split("=", 1) for line in user(
        "show", "steam-launcher.service", "-p", "ActiveState,ActiveEnterTimestampMonotonic").splitlines())
    since = int(fields.get("ActiveEnterTimestampMonotonic", 0))
    return (fields["ActiveState"] == "active" and since > 0 and
            time.monotonic_ns() // 1000 - since >= 65_000_000)


def stable_launcher():
    return launcher_settled() and not os.path.lexists(TRACKER)


def healthy():
    if not stable_launcher():
        return False
    result = sp.run(["/usr/bin/python3", "-EBsu", "capture_check.py"], cwd=LIVE / "deck",
                    env=ENV, stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=6)
    return result.returncode == 0 and stable_launcher()


def finish():
    cleanup()
    attempt = {"boot": boot(), "phase": "trying"}
    if state() != attempt:
        return
    platform_check()
    props = properties()
    pid = int(props["MainPID"])
    require(pid > 1 and props["ActiveState"] == "active" and
            os.path.samefile(BINARY, f"/proc/{pid}/exe"), "Stock session retained")
    portal()
    deadline = now() + 140 * 10**9
    need_receiver = bool(registered())
    expected = attempt
    while now() < deadline and state() == expected:
        if need_receiver:
            try:
                with boot_lock():
                    if state() == expected:
                        need_receiver = not receiver()
            except (OSError, sp.SubprocessError, ValueError, KeyError, RuntimeError):
                pass
        try:
            if expected == attempt:
                require(properties()["MainPID"] == str(pid), "Gaming Mode session changed")
            if expected == attempt and healthy() and properties()["MainPID"] == str(pid):
                with boot_lock():
                    if state() == attempt:
                        save("ready")
                        expected = dict(attempt, phase="ready")
            if expected != attempt and not need_receiver:
                return
        except (OSError, sp.SubprocessError):
            pass
        time.sleep(2)
    if expected == attempt and state() == attempt:
        raise RuntimeError("Video unavailable")


def checking(record):
    return (record == {"boot": boot(), "phase": "trying"} and
            user("show", "couchside-portal-finish.service", "-p", "ActiveState",
                 "--value") in ("active", "activating"))


def status():
    configured = os.path.lexists(STATE)
    try:
        record = state()
        if checking(record) or (os.path.lexists(TICKET) and configured):
            return "pending"
        require(len(hooks()) == (4 if record else 0), "Incomplete startup installation")
        props = preflight(schedule=True)
        if not record:
            return "off"
        require(BINARY.exists(), "Missing compositor")
        if record["phase"] == "trying":
            return "fallback"
        if record["phase"] == "ready" and record["boot"] == boot():
            pid = int(props["MainPID"])
            try:
                if pid > 1 and os.path.samefile(BINARY, f"/proc/{pid}/exe"):
                    return "ready"
            except PermissionError:
                # The stock image can hide /proc/PID/exe upon desktop re-entry.
                pass
        return "pending"
    except (OSError, RuntimeError, KeyError, ValueError, TypeError, sp.SubprocessError):
        return "incompatible" if configured else ""


def main(action):
    os.umask(0o077)
    if action == "status":
        print(status())
    elif action == "disable" and (os.getuid() != UID or os.geteuid() != UID or Path.home() != HOME):
        return
    elif action == "prepare":
        with boot_lock():
            prepare()
    elif action == "select":
        sys.stdout.buffer.write(select())
    else:
        {"enable": enable, "disable": disable, "finish": finish}[action]()


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except (OSError, RuntimeError, KeyError, ValueError, TypeError, IndexError, sp.SubprocessError):
        print("Portal startup unavailable. Keep the normal Gaming Mode session.", file=sys.stderr)
        sys.exit(1)
