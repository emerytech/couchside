#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Add Portal to a Steam library via the native client, never by editing VDF.

Call ensure(home) only after committing the install. Steam may ask for local
confirmation and can defer writing shortcuts.vdf until exit. Keep the desktop
entry on disable. remove(home) removes our files on a full uninstall and
leaves removing the Steam tile to the user.
"""
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time
from urllib.parse import quote


ROOT = Path(".local/opt/couchside/portal-beta")
LAUNCHER = ROOT / "installed/launcher.sh"
DESKTOP = Path(".local/share/applications/couchside-portal.desktop")
STAMP = ROOT / "shortcut-requested"
MARKER = Path("/tmp/addnonsteamgamefile")
REQUEST = b"Couchside Portal requested\n"
LIMIT = 16 << 20


def _entry(home):
    # Home comes from the local account. Do not allow Exec escapes, shell
    # metacharacters or desktop field codes to become part of the path.
    if (not home.is_absolute() or ".." in home.parts or
            not re.fullmatch(r"/[A-Za-z0-9_./ -]+", str(home))):
        raise ValueError("Unsupported home directory")
    return (f'[Desktop Entry]\nType=Application\nName=Couchside Portal\n'
            f'Comment=Play on this device or connect a handheld\n'
            f'Exec="{home/LAUNCHER}"\nTerminal=false\nCategories=Game;Utility;\n'
            f'Icon={home/ROOT}/installed/wifi-pad/controller-icon.png\n').encode()


def _check_dir(home, relative, create=False):
    folder = home
    for part in ("", *relative.parts):
        folder = folder / part
        if create and part:
            folder.mkdir(mode=0o700, exist_ok=True)
        try:
            info = folder.lstat()
        except FileNotFoundError:
            return False
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise ValueError("Unexpected shortcut directory")
    return True


def _read(path, limit=4096, executable=False):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid()
                or info.st_mode & 0o022 or (executable and not info.st_mode & stat.S_IXUSR)
                or info.st_size > limit):
            raise ValueError("Unexpected shortcut file")
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Oversize shortcut file")
        return data


def _create(path, data):
    # No replacement, even if a custom desktop entry appeared mid-install.
    with path.open("xb") as out:
        try:
            os.fchmod(out.fileno(), 0o600)
            out.write(data)
            out.flush()
        except OSError:
            path.unlink(missing_ok=True)
            raise


def _records(data):
    """Read Exe and appname from the same binary KeyValues record."""
    header = b"\0shortcuts\0"
    if data[:len(header)].lower() != header:
        raise ValueError("Unknown Steam shortcut format")
    pos, depth = len(header), 1
    while pos < len(data):
        kind = data[pos]
        pos += 1
        if kind == 8:
            if depth == 2:
                yield exe, name
            depth -= 1
            if not depth:
                return
            continue
        end = data.index(0, pos)
        key, pos = data[pos:end].lower(), end + 1
        if kind == 0:
            if depth == 1:
                exe, name = b"", b""
            depth += 1
        elif kind == 1:
            end = data.index(0, pos)
            if depth == 2 and key == b"exe":
                exe = data[pos:end].replace(b"%20", b" ")
                if exe.startswith(b'"') and exe.endswith(b'"'):
                    exe = exe[1:-1]
            elif depth == 2 and key == b"appname":
                name = data[pos:end]
            pos = end + 1
        elif kind in (2, 3, 4, 6):
            pos += 4
        elif kind in (7, 10):
            pos += 8
        else:
            raise ValueError("Unknown Steam shortcut key")
    raise ValueError("Incomplete Steam shortcut list")


def _registered(home):
    # On Bazzite, Steam can save /var/home/... for a shortcut submitted
    # through /home/... (or vice versa). Accept only the same home directory.
    homes = {home}
    if home.parent in (Path("/home"), Path("/var/home")):
        alias = (Path("/var/home") if home.parent == Path("/home") else Path("/home")) / home.name
        if alias.exists() and alias.samefile(home):
            homes.add(alias)
    allowed = {os.fsencode(root / item) for root in homes for item in (LAUNCHER, DESKTOP)}
    registered = False
    # Native Steam may not have created ~/.steam/steam yet.
    userdata = home / ".steam/steam/userdata"
    if not userdata.is_dir():
        userdata = home / ".local/share/Steam/userdata"
    for file in userdata.glob("*/config/shortcuts.vdf"):
        data = _read(file, LIMIT)
        if data is None:
            continue
        for exe, name in _records(data):
            if exe in allowed:
                registered = True
            elif name.lower() == b"couchside portal":
                raise ValueError("Different Portal shortcut")
    return registered


def _request(desktop):
    """Follow Virtual Controller's native add-to-Steam handoff."""
    options = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=6)
    if subprocess.run(["/usr/bin/pgrep", "-u", str(os.getuid()), "-x", "steam"], **options).returncode:
        return False
    helper = shutil.which("steamos-add-to-steam", path="/usr/bin:/bin")
    if helper:
        command = [helper, str(desktop)]
    else:
        steam = shutil.which("steam", path="/usr/bin:/bin")
        if not steam:
            return False
        flags = os.O_CREAT | os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        fd = os.open(MARKER, flags, 0o600)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or info.st_size or info.st_uid != os.geteuid()):
                return False
            os.utime(fd)
        finally:
            os.close(fd)
        command = [steam, "steam://addnonsteamgame/" + quote(str(desktop), safe="")]
    return subprocess.run(command, **options).returncode == 0


def _shortcut(home, create=False, retry_request=False):
    home = Path(home)
    try:
        data = _entry(home)
        if not _check_dir(home, LAUNCHER.parent) or not _read(home / LAUNCHER, 1 << 20, True):
            return "missing"
        entry, stamp = home / DESKTOP, home / STAMP
        if not _check_dir(home, DESKTOP.parent, create):
            return "missing"
        current = _read(entry)
        marker = _read(stamp)
        if current not in (None, data) or marker not in (None, REQUEST):
            return "conflict"
        registered = _registered(home)
        if current is None:
            if not create:
                return "missing"
            _create(entry, data)
        if registered:
            # Steam can finish asynchronously. A later status check may be
            # the first to see the saved tile. Retire only our pending marker
            # so an explicit re-enable can replace a subsequently removed tile.
            if marker == REQUEST:
                stamp.unlink(missing_ok=True)
            return "registered"
        if marker is not None:
            if not retry_request or time.time() - stamp.stat().st_mtime < 30:
                return "pending"
            stamp.unlink()
        if not create:
            return "manual"
        # Reserve before dispatch. An ambiguous timeout cannot duplicate the
        # request on an automatic upgrade. A local retry is explicit.
        _create(stamp, REQUEST)
        try:
            if _request(entry):
                return "pending"
        except subprocess.TimeoutExpired:
            return "pending"
        except (OSError, subprocess.SubprocessError):
            pass
        stamp.unlink()
        return "manual"
    except (ValueError, OSError):
        return "conflict"


def status(home):
    return _shortcut(home)


def ensure(home):
    return _shortcut(home, create=True)


def retry(home):
    return _shortcut(home, create=True, retry_request=True)


def remove(home):
    home = Path(home)
    try:
        for relative, expected in ((DESKTOP, _entry(home)), (STAMP, REQUEST)):
            if _check_dir(home, relative.parent):
                path = home / relative
                data = _read(path)
                if data is not None:
                    if data != expected:
                        return "conflict"
                    path.unlink()
        return "missing"
    except (OSError, ValueError):
        return "conflict"


if __name__ == "__main__":
    actions = {"ensure": ensure, "status": status, "retry": retry, "remove": remove}
    if len(sys.argv) != 2 or sys.argv[1] not in actions or os.geteuid() != os.getuid() or not os.getuid():
        sys.exit(2)
    os.umask(0o077)
    os.environ["PATH"] = "/usr/bin:/bin"
    result = actions[sys.argv[1]](Path.home())
    print(result)
    sys.exit(int(result == "conflict"))
