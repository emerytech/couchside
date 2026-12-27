# SPDX-License-Identifier: AGPL-3.0-only
"""Fill empty Steam artwork slots for an already registered controller shortcut."""
import os
from pathlib import Path
import secrets
import stat
import struct
import sys

BASE = Path(".local/opt/couchside/wifi-pad")
DESKTOP = Path(".local/share/applications/couchside-virtual-controller.desktop")
SLOTS = {"portrait": "p", "landscape": "", "hero": "_hero",
         "logo": "_logo", "icon": "_icon"}


def _ids(data, home):
    """Match Exe and uint32 appid in the *same* binary KeyValues record.

    Steam can rename a shortcut, reorder fields and add nested tag lists.
    A field in a different shortcut or inside a tag must never authorize art.
    """
    header = b"\0shortcuts\0"
    if data[:len(header)].lower() != header:
        return set()
    paths = {os.fsencode(home/BASE/"Wi-Fi Pad"), os.fsencode(home/DESKTOP)}
    pos, depth = len(header), 1
    found = set()
    while pos < len(data):
        kind = data[pos]
        pos += 1
        if kind == 8:  # end of object
            if depth == 2 and appid and exe in paths:
                found.add(appid)
            depth -= 1
            if not depth:
                return found
            continue
        end = data.index(0, pos)
        key, pos = data[pos:end].lower(), end + 1
        if kind == 0:
            if depth == 1:
                appid, exe = None, None
            depth += 1
        elif kind == 1:
            end = data.index(0, pos)
            if depth == 2 and key == b"exe":
                exe = data[pos:end].replace(b"%20", b" ")
                if exe.startswith(b'"') and exe.endswith(b'"'):
                    exe = exe[1:-1]
            pos = end + 1
        elif kind in (2, 3, 4, 6):  # int32, float, pointer, color
            if depth == 2 and kind == 2 and key == b"appid":
                appid, = struct.unpack_from("<I", data, pos)
            pos += 4
        elif kind in (7, 10):  # uint64, int64
            pos += 8
        else:
            return set()
    return set()  # Steam may be in the middle of rewriting the file.


def _read(path, limit):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        meta = os.fstat(f.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > limit:
            return b""
        data = f.read(limit + 1)
        return data if len(data) <= limit else b""


def _publish(directory, name, data):
    # Keep every step relative to the same open directory. Link a complete
    # file into place only if neither Steam nor the user has created it.
    tmp = ".couchside-" + secrets.token_hex(12)
    out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(out, "wb") as stream:
            stream.write(data)
        os.link(tmp, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
    finally:
        os.unlink(tmp, dir_fd=directory)


def _install(base, grid, appids):
    grid.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(grid, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        # A user's JPEG/WebP/etc. occupies its slot just as a PNG does.
        # Steam's appid.json file stores metadata, not the wide capsule.
        occupied = {os.path.splitext(name)[0].lower() for name in os.listdir(fd)
                    if not name.lower().endswith(".json")}
        for appid in appids:
            for asset, suffix in SLOTS.items():
                stem = f"{appid}{suffix}"
                if stem in occupied:
                    continue
                try:
                    data = _read(base/f"controller-{asset}.png", 1 << 20)
                    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                        continue
                    _publish(fd, stem + ".png", data)
                except OSError:
                    continue
    finally:
        os.close(fd)


def refresh(home=None):
    """Best effort on registration and launch, never edit shortcuts.vdf."""
    try:
        home = (home or Path.home()).resolve()
        base = home/BASE
        if base.resolve() != base or (home/".steam").is_symlink():
            return
        # ~/.steam/steam itself is normally a symlink to ~/.local/share/Steam.
        steam = (home/".steam/steam").resolve()
        users = steam/"userdata"
        if not steam.is_relative_to(home) or users.is_symlink():
            return
        for account in users.iterdir():
            config = account/"config"
            try:
                if not account.name.isdecimal() or account.is_symlink() or config.is_symlink():
                    continue
                data = _read(config/"shortcuts.vdf", 16 << 20)
                ids = _ids(data, home)
                if ids:
                    _install(base, config/"grid", ids)
            except (OSError, ValueError, struct.error):
                continue
    except (OSError, RuntimeError):
        pass


if __name__ == "__main__":
    # Used just before launching from the phone, after Steam has persisted a
    # freshly added tile. Never attempt to register or launch a shortcut here.
    home = Path.home().resolve()
    if Path(__file__).resolve().parents[1] == home/BASE:
        sys.path.insert(0, str(home/BASE))
        from phone_setup import Setup
        Setup(home).refresh_shortcut()
