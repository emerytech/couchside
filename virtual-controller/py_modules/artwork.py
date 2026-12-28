# SPDX-License-Identifier: AGPL-3.0-only
"""Install and refresh stock art for a registered controller shortcut."""
import hashlib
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
# Only the exact previous Couchside image in its original slot is replaceable.
PREVIOUS = {
    "portrait": "a51450db916794db1f22d58946aa5db27a0d8840e0cc3cab244fd1b2eae0d952",
    "landscape": "bae741de0f6e615952c212386f5ccbae8a6f6bc3b501ddc051360f50320bd93b",
    "hero": "a0af4e6d498ab6bb576e23b0212b56dee5cb8ab7b40b3cb3572867d1cad3f1ca",
    "icon": "ff4a53b70c43c1f7d3ad91db6cb6a4a54aa558c8026c6fcbcf25954594618d7e",
}


def _ids(data, home):
    """Match Exe and uint32 appid in the *same* binary KeyValues record.

    Steam can rename a shortcut, reorder fields and add nested tag lists.
    A field in a different shortcut or inside a tag must never authorize art.
    """
    header = b"\0shortcuts\0"
    if data[:len(header)].lower() != header:
        return set()
    from .handheld import home_aliases
    paths = {os.fsencode(root/target) for root in home_aliases(home)
             for target in (BASE/"Wi-Fi Pad", DESKTOP)}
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


def _read(path, limit, directory=None):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags, dir_fd=directory), "rb") as f:
        meta = os.fstat(f.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > limit:
            return b""
        if directory is not None and (meta.st_uid != os.getuid() or meta.st_nlink != 1):
            return b""
        data = f.read(limit + 1)
        return data if len(data) <= limit else b""


def _matches(directory, name, digest):
    try:
        data = _read(name, 1 << 20, directory)
        return bool(data) and hashlib.sha256(data).hexdigest() == digest
    except OSError:
        return False


def _exchange(directory, first, second):
    """Swap both files atomically so we can inspect the displaced file."""
    try:
        import ctypes
    except ImportError as exc:
        raise OSError("Artwork exchange unavailable") from exc
    # Linux RENAME_EXCHANGE and macOS RENAME_SWAP both use flag 2.
    symbol = "renameatx_np" if sys.platform == "darwin" else "renameat2"
    swap = getattr(ctypes.CDLL(None), symbol, None)
    if not swap or swap(directory, os.fsencode(first), directory, os.fsencode(second), 2):
        raise OSError("Artwork exchange unavailable")


def _slots(fd):
    # A custom extension or duplicate file occupies the entire slot.
    # Steam's appid.json is metadata, not the wide capsule.
    slots = {}
    for name in os.listdir(fd):
        stem, extension = os.path.splitext(name.lower())
        if extension != ".json":
            slots.setdefault(stem, []).append(name)
    return slots


def _publish(directory, name, data, previous=None):
    # Every operation is relative to the same open Steam grid directory.
    tmp = ".couchside-" + secrets.token_hex(12)
    out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    cleanup = True
    try:
        with os.fdopen(out, "wb") as stream:
            stream.write(data)
            staged = os.fstat(stream.fileno())
        expected = [name] if previous else []
        if _slots(directory).get(os.path.splitext(name)[0], []) != expected:
            return
        if not previous:
            os.link(tmp, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
        elif _matches(directory, name, previous):
            _exchange(directory, tmp, name)
            # Another writer may have replaced the old art right before
            # the exchange. Restore their file if ours still occupies the
            # slot. If a second writer raced us, keep both user files.
            cleanup = False
            if _matches(directory, tmp, previous):
                cleanup = True
                return
            current = os.stat(name, dir_fd=directory, follow_symlinks=False)
            digest = hashlib.sha256(data).hexdigest()
            if os.path.samestat(staged, current) and _matches(directory, name, digest):
                _exchange(directory, tmp, name)
                restored = os.stat(tmp, dir_fd=directory, follow_symlinks=False)
                cleanup = os.path.samestat(staged, restored) and _matches(directory, tmp, digest)
    finally:
        if cleanup:
            os.unlink(tmp, dir_fd=directory)


def _install(base, grid, appids):
    grid.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(grid, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        occupied = _slots(fd)
        for appid in appids:
            for asset, suffix in SLOTS.items():
                stem = f"{appid}{suffix}"
                name = stem + ".png"
                previous = PREVIOUS.get(asset)
                if stem in occupied and (occupied[stem] != [name] or not previous
                                         or not _matches(fd, name, previous)):
                    continue
                try:
                    data = _read(base/f"controller-{asset}.png", 1 << 20)
                    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                        continue
                    if stem not in occupied:
                        _publish(fd, name, data)
                    elif hashlib.sha256(data).hexdigest() != previous:
                        _publish(fd, name, data, previous)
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
