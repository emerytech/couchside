# SPDX-License-Identifier: AGPL-3.0-only
"""Identify the built-in controls without relying on hostnames or USB enumeration."""
from dataclasses import dataclass
import os
from pathlib import Path
import platform
import re


def system_id():
    """Use the installed OS, never a hostname, Steam app or handheld model."""
    try:
        name = platform.freedesktop_os_release().get("ID", "").lower()
    except (OSError, ValueError, AttributeError):
        return ""
    return name if name in ("steamos", "bazzite") else ""


def stock_service_settings(dropins):
    # Bazzite applies this Fedora shutdown policy to every user service.
    # An override in /etc, a per-unit override or an extra path still fails.
    return not dropins or (dropins == "/usr/lib/systemd/user/service.d/10-timeout-abort.conf"
                           and system_id() == "bazzite")


def account_supported(user):
    """Keep in sync with the pre-download account check in couchsided.py."""
    uid = user.pw_uid
    if not uid or uid != os.getuid() or uid != os.geteuid():
        return False
    if user.pw_name == "deck":
        return True
    return (system_id() == "bazzite" and uid >= 1000 and uid != 65534
            and bool(re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_.-]{0,31}", user.pw_name))
            and user.pw_name != "root"
            and user.pw_dir in ("/home/" + user.pw_name, "/var/home/" + user.pw_name))


def home_aliases(home):
    """Match either spelling of an Atomic desktop's home, never an arbitrary link."""
    if home.parent in (Path("/home"), Path("/var/home")):
        try:
            if not home.is_symlink() and Path("/home").samefile("/var/home"):
                other = "/home" if home.parent == Path("/var/home") else "/var/home"
                return home, Path(other)/home.name
        except OSError:
            pass
    return (home,)


@dataclass(frozen=True)
class Profile:
    key: str
    name: str
    composite: str
    touchpad: bool


# Match SteamOS InputPlumber's devices/50-*.yaml. touchpad indicates a
# dedicated target in the profile, not whether a physical surface exists.
_GO = Profile("go", "Legion Go", "Lenovo Legion Go", True)
_GO2 = Profile("go2", "Legion Go 2", "Lenovo Legion Go 2", True)
_GOS = Profile("gos", "Legion Go S", "Lenovo Legion Go S", False)
_LENOVO = {
    "83E1": _GO,
    "83N0": _GO2, "83N1": _GO2,
    "83L3": _GOS, "83N6": _GOS, "83Q2": _GOS, "83Q3": _GOS,
}
_ASUS = {
    "RC71L": Profile("ally", "ROG Ally", "ASUS ROG Ally", False),
    "RC72LA": Profile("allyx", "ROG Ally X", "ASUS ROG Ally X", False),
}
_VALVE = {
    "JUPITER": Profile("deck", "Steam Deck LCD", "Steam Deck", True),
    "GALILEO": Profile("deck", "Steam Deck OLED", "Steam Deck", True),
}


def detect(root=Path("/sys/class/dmi/id")) -> Profile | None:
    """Match only known vendor and product/board pairs. Never read serials."""
    def field(name):
        try:
            return (root / name).read_text(encoding="ascii").strip().upper()
        except (OSError, UnicodeError):
            return ""

    vendor = field("sys_vendor")
    if vendor == "LENOVO":
        return _LENOVO.get(field("product_name"))
    if vendor == "ASUSTEK COMPUTER INC.":
        return _ASUS.get(field("board_name"))
    if vendor == "VALVE":
        return _VALVE.get(field("product_name"))
    return None
