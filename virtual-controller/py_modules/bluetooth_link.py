# SPDX-License-Identifier: AGPL-3.0-only
"""Bluetooth Classic stream transport for the same mutually authenticated TLS protocol.

Both endpoints know the RFCOMM channel. There is no discovery, SDP service,
pairing agent or Bluetooth HID emulation. BlueZ owns the existing OS bond.
"""
import errno
import os
import re
import socket
import subprocess

CHANNEL = 23  # RFCOMM server channels are 1..30, independent of TCP ports.
_ADDRESS = r"(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}"


def _address(value):
    if not isinstance(value, str) or not re.fullmatch(_ADDRESS, value):
        return ""
    value = value.upper()
    if value in ("00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF"):
        return ""
    return value


def _ctl(*args):
    try:
        proc = subprocess.run(
            ["/usr/bin/bluetoothctl", *args], env={**os.environ, "LC_ALL": "C"},
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, errors="replace", timeout=2,
        )
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return proc.stdout if proc.returncode == 0 else ""


def local_address() -> str:
    """Default adapter identity, even when powered off. Never enables it."""
    match = re.search(rf"^Controller[ \t]+({_ADDRESS})(?:\s|$)", _ctl("show"), re.M)
    return _address(match[1]) if match else ""


def available(address: str) -> bool:
    """Require an existing, unblocked pairing on the default adapter.

    Connected may be false before RFCOMM opens. Trust is not proof of pairing.
    """
    peer = _address(address)
    if not peer:
        return False
    info = _ctl("info", peer)
    device = re.search(rf"^Device[ \t]+({_ADDRESS})(?:\s|$)", info, re.M)
    return bool(device and _address(device[1]) == peer
                and re.search(r"^[ \t]*Paired:[ \t]+yes[ \t]*$", info, re.M)
                and not re.search(r"^[ \t]*Blocked:[ \t]+yes[ \t]*$", info, re.M))


def _socket():
    if not hasattr(socket, "AF_BLUETOOTH") or not hasattr(socket, "BTPROTO_RFCOMM"):
        raise OSError(errno.EAFNOSUPPORT, "Bluetooth Classic needs Linux RFCOMM support")
    raw = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
    try:
        # Linux struct bt_security { u8 level, key_size }. Older Python builds
        # omit the socket option names. SteamOS may use Just Works bonding.
        # Require link encryption, then authenticate both pinned TLS peers
        # before any input or HID access.
        raw.setsockopt(getattr(socket, "SOL_BLUETOOTH", 274),
                       getattr(socket, "BT_SECURITY", 4),
                       bytes((getattr(socket, "BT_SECURITY_MEDIUM", 2), 0)))
        return raw
    except BaseException:
        raw.close()
        raise


def listen() -> socket.socket:
    """Listen locally. The caller checks available(peer[0]) and mutual TLS."""
    raw = _socket()
    try:
        raw.bind((getattr(socket, "BDADDR_ANY", "00:00:00:00:00:00"), CHANNEL))
        raw.listen(2)
        return raw
    except BaseException:
        raw.close()
        raise


def connect(address: str) -> socket.socket:
    """Open a paired RFCOMM stream. The caller must perform mutual TLS next."""
    peer = _address(address)
    if not available(peer):
        raise ConnectionError("Pair the handheld and Steam Machine in Bluetooth settings first.")
    raw = _socket()
    try:
        raw.settimeout(5)
        raw.connect((peer, CHANNEL))
        return raw
    except BaseException:
        raw.close()
        raise
