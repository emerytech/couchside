# SPDX-License-Identifier: AGPL-3.0-only
"""Separate gamepad and opt-in keyboard outputs using Couchside's uinput permission."""
from contextlib import suppress
import errno
import fcntl
import os
import struct

# Same x86-64 Linux uinput ABI and Xbox 360 identity as Couchside's
# UInputGamepad. Only gamepad button and absolute-axis events are enabled.
_CREATE, _DESTROY = 0x5501, 0x5502
_SET_EVBIT, _SET_KEYBIT, _SET_ABSBIT = 0x40045564, 0x40045565, 0x40045567
_KEY, _ABS = 1, 3
_EVENT = struct.Struct("=qqHHi")
_STATE = struct.Struct("<I4hBB24x")  # Ignore the two pads, pressure and IMU.
_BUTTONS = (
    (0x01, 304), (0x02, 305), (0x04, 307), (0x08, 308),  # xpad A/B/X/Y
    (0x80000, 310), (0x200, 311),  # LB/RB
    (0x4000, 314), (0x40, 315), (0x10000, 316),  # View/Menu/Guide
    (0x8000, 317), (0x20, 318),  # L3/R3
)
_AXES = (
    (0, -32768, 32767), (1, -32768, 32767), (2, 0, 255),
    (3, -32768, 32767), (4, -32768, 32767), (5, 0, 255),
    (16, -1, 1), (17, -1, 1),
)


def _descriptor():
    minimum, maximum = [0] * 64, [0] * 64
    for code, low, high in _AXES:
        minimum[code], maximum[code] = low, high
    return struct.pack("=80sHHHHI64i64i512x", b"Microsoft X-Box 360 pad",
                       3, 0x045E, 0x028E, 0x0110, 0, *maximum, *minimum)


def _events(payload):
    if len(payload) != _STATE.size:
        raise ValueError("Expected a 38-byte controller state")
    buttons, lx, ly, rx, ry, lt, rt = _STATE.unpack(payload)
    # Opposing D-pad directions cancel. Evdev stick Y increases downwards.
    dx = bool(buttons & 0x800) - bool(buttons & 0x1000)
    dy = bool(buttons & 0x400) - bool(buttons & 0x2000)
    axes = (lx, min(32767, -ly), lt, rx, min(32767, -ry), rt, dx, dy)
    events = bytearray()
    for mask, key in _BUTTONS:
        events.extend(_EVENT.pack(0, 0, _KEY, key, bool(buttons & mask)))
    for (code, _, _), value in zip(_AXES, axes):
        events.extend(_EVENT.pack(0, 0, _ABS, code, value))
    events.extend(_EVENT.pack(0, 0, 0, 0, 0))  # SYN_REPORT
    return events


class Controller:
    """Create one virtual gamepad for the lifetime of the paired session."""

    handshakes = heartbeats = 0
    serial = "standard-gamepad"

    def __init__(self, serial):
        self._fd = None

    def _write(self, data):
        if os.write(self._fd, data) != len(data):
            raise OSError(errno.EIO, "Incomplete uinput write")

    def __enter__(self):
        self._fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        try:
            for kind in (_KEY, _ABS):
                fcntl.ioctl(self._fd, _SET_EVBIT, kind)
            for _, key in _BUTTONS:
                fcntl.ioctl(self._fd, _SET_KEYBIT, key)
            for code, _, _ in _AXES:
                fcntl.ioctl(self._fd, _SET_ABSBIT, code)
            self._write(_descriptor())
            fcntl.ioctl(self._fd, _CREATE)
        except BaseException:
            os.close(self._fd)
            self._fd = None
            raise
        return self

    def pump(self):
        # No output reports or force-feedback effects are advertised.
        pass

    def send(self, payload):
        self._write(_events(payload))

    def __exit__(self, *exc):
        try:
            with suppress(OSError):
                self.send(bytes(_STATE.size))
            with suppress(OSError):
                fcntl.ioctl(self._fd, _DESTROY)
        finally:
            os.close(self._fd)
            self._fd = None


def _tap_keys():
    """Wire characters to Linux keycodes. Only US shifted characters use Shift."""
    taps = {
        8: (14,), 9: (15,), 13: (28,), 27: (1,),  # Backspace, Tab, Enter, Esc
        28: (105,), 29: (106,), 30: (103,), 31: (108,),  # Left, right, up, down
        32: (57,),  # Space
    }
    for start, plain, shifted in (
        (2, "1234567890-=", "!@#$%^&*()_+"),
        (16, "qwertyuiop[]", "QWERTYUIOP{}"),
        (30, "asdfghjkl;'`", "ASDFGHJKL:\"~"),
        (43, "\\zxcvbnm,./", "|ZXCVBNM<>?"),
    ):
        for key, (lower, upper) in enumerate(zip(plain, shifted, strict=True), start):
            taps[ord(lower)] = (key,)
            taps[ord(upper)] = (42, key)
    return taps


_TAP_KEYS = _tap_keys()
# SteamOS udev requires the complete 1..31 range to classify a keyboard.
# Advertise Left Ctrl (29) only for enumeration. It has no wire mapping.
_KEYBOARD_CODES = sorted({key for keys in _TAP_KEYS.values() for key in keys} | {29})


class Keyboard:
    """A separate, session-scoped keyboard accepting only complete key taps."""

    def __init__(self, allowed=None):
        self._allowed = allowed
        self._fd = None

    def _write(self, data):
        if os.write(self._fd, data) != len(data):
            raise OSError(errno.EIO, "Incomplete uinput keyboard write")

    def __enter__(self):
        if self._fd is not None:
            raise RuntimeError("Keyboard already open")
        self._fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        try:
            fcntl.ioctl(self._fd, _SET_EVBIT, _KEY)
            for key in _KEYBOARD_CODES:
                fcntl.ioctl(self._fd, _SET_KEYBIT, key)
            self._write(struct.pack("=80sHHHHI1024x", b"Couchside Controller Keyboard",
                                    3, 0x045E, 0x028A, 0x0111, 0))
            fcntl.ioctl(self._fd, _CREATE)
        except BaseException:
            os.close(self._fd)
            self._fd = None
            raise
        return self

    def tap(self, code: int):
        if type(code) is not int or code not in _TAP_KEYS:
            raise ValueError("Unsupported keyboard tap")
        if self._fd is None:
            raise RuntimeError("Keyboard closed")
        if self._allowed is not None and not self._allowed():
            self._close()
            raise RuntimeError("Keyboard permission revoked")
        keys = _TAP_KEYS[code]
        sync = _EVENT.pack(0, 0, 0, 0, 0)
        down = b"".join(_EVENT.pack(0, 0, _KEY, k, 1) for k in keys) + sync
        up = b"".join(_EVENT.pack(0, 0, _KEY, k, 0) for k in reversed(keys)) + sync
        try:
            # Submit the entire tap together, with distinct press and release frames.
            self._write(down + up)
        except BaseException:
            # A short write may already have asserted Shift or the base key.
            # Retry only releases, retiring the device if they cannot be sent.
            try:
                self._write(up)
            except OSError:
                self._close()
            raise

    def _close(self):
        fd, self._fd = self._fd, None
        if fd is not None:
            with suppress(OSError):
                fcntl.ioctl(fd, _DESTROY)
            os.close(fd)

    def __exit__(self, *exc):
        self._close()
