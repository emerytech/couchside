# SPDX-License-Identifier: AGPL-3.0-only
"""Opt-in gamepad-only output using the existing Couchside uinput permission."""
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
