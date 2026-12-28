# SPDX-License-Identifier: AGPL-3.0-only
"""Handheld receiver choices. Each PC keeps its own pin and route cache."""
from dataclasses import dataclass
import hashlib
from ipaddress import IPv4Address
from pathlib import Path
import re

from phone_setup import SetupError, certificate, directory, read, write


@dataclass(frozen=True)
class PC:
    folder: Path
    pin: str
    host: str
    name: str
    output: str


def _load(folder):
    directory(folder)
    raw = certificate((read(folder/"peer.pem", 8192) or b"").decode("ascii"))
    pin = hashlib.sha256(raw).hexdigest()
    host = (read(folder/"host", 256) or b"").decode("ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,252}", host):
        raise ValueError("Missing or invalid receiver address")
    mode = (read(folder/"output", 32) or b"steam").decode("ascii").strip()
    if mode not in ("steam", "standard"):
        raise ValueError("Unknown controller mode")
    title = (read(folder/"name", 168) or b"").decode().strip()
    if not title or len(title) > 42 or not title.isprintable():
        try:
            title = str(IPv4Address(host))
        except ValueError:
            title = host.removesuffix(".local").replace("-", " ").title()
    return PC(folder, pin, host, title, mode)


class Choices:
    """Only Make default persists. Selecting a row never modifies pairing files."""

    def __init__(self, root):
        self.root = root
        directory(root)
        self.items = []
        self.selected = self.default = 0
        # The first launch may have only the handheld's own identity.
        if read(root/"peer.pem", 8192) is None:
            return
        primary = _load(root)
        self.items.append(primary)
        saved = root/"receivers"
        if saved.is_dir() and not saved.is_symlink():
            for path in sorted(saved.iterdir()):
                if not re.fullmatch("[0-9a-f]{64}", path.name) or path.name == primary.pin:
                    continue
                try:
                    pc = _load(path)
                except (SetupError, OSError, ValueError):
                    continue  # An incomplete pairing must not hide another PC.
                if pc.pin == path.name:
                    self.items.append(pc)
        try:
            preferred = (read(root/"default-pc", 64) or b"").decode("ascii")
        except (SetupError, OSError, ValueError):
            preferred = ""
        self.default = next((i for i, pc in enumerate(self.items) if pc.pin == preferred), 0)
        self.selected = self.default

    @property
    def current(self):
        return self.items[self.selected]

    def reload(self, pin):
        """Refresh after pairing. Never fall through to a different destination."""
        try:
            fresh = Choices(self.root)
            index = next(i for i, pc in enumerate(fresh.items) if pc.pin == pin)
        except (OSError, ValueError, SetupError, StopIteration):
            raise RuntimeError("Reopen Virtual Controller to refresh saved PCs.") from None
        self.items, self.selected, self.default = fresh.items, index, fresh.default

    def validate(self):
        # A phone can update a pairing while the launcher is open. Don't
        # silently connect to another PC or use a different controller mode.
        try:
            if _load(self.current.folder) == self.current:
                return
        except (SetupError, OSError, ValueError):
            pass
        raise RuntimeError("PC settings changed. Reopen Virtual Controller.") from None

    def make_default(self):
        self.validate()
        try:
            write(self.root/"default-pc", self.current.pin.encode("ascii"))
        except (OSError, SetupError):
            raise RuntimeError("Could not save the default PC.") from None
        self.default = self.selected
