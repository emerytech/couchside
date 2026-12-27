# SPDX-License-Identifier: AGPL-3.0-only
"""Identify the built-in controls without relying on hostnames or USB enumeration."""
from dataclasses import dataclass
from pathlib import Path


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
