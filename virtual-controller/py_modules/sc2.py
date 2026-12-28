# SPDX-License-Identifier: AGPL-3.0-only
"""One virtual Bluetooth Steam Controller (Triton) on Linux UHID.

Descriptor, identity replies and report layout adapted from OpenPuck's
ReversePuckFirmware/{ctrl_usb,identity,report45}.cpp, revision 88fe3406.
The Wi-Fi peer provides controller state only, never raw HID events.

Advertise the BLE transport to Steam. The 1302 USB path offers pairing
with real dongles and Steam can write a physical slot before contacting
the virtual pad. UHID does not use a Bluetooth adapter or create a bond.
"""
import errno
import hashlib
import os
import re
import struct
import time
from contextlib import suppress
from pathlib import Path


# linux/uhid.h uses packed structs and native endianness for events. HID
# reports themselves are little-endian. Short UHID writes are zero extended.
DESTROY, START, STOP, CLOSE, OUTPUT = 1, 2, 3, 5, 6
GET_REPORT, GET_REPLY, CREATE2, INPUT2, SET_REPORT, SET_REPLY = range(9, 15)
FEATURE_REPORT, OUTPUT_REPORT = 0, 1
UHID_DATA_MAX = 4096
BUS_BLUETOOTH = 5
VID, PID = 0x28DE, 0x1303

# Keep the physical descriptor's top-level usages and report ID ordering.
# The only INPUT2 report emitted by this module is 0x45. We never forward
# arbitrary keyboard/mouse reports, even though the firmware advertises them.
_DESKTOP = bytes.fromhex("""
    05 01 09 02 a1 01 85 40 09 01 a1 00 05 09 19 01
    29 02 15 00 25 01 75 01 95 02 81 02 75 06 95 01
    81 01 05 01 09 30 09 31 15 81 25 7f 75 08 95 02
    81 06 95 01 09 38 81 06 05 0c 0a 38 02 95 01 81
    06 c0 c0 05 01 09 06 a1 01 85 41 05 07 19 e0 29
    e7 15 00 25 01 75 01 95 08 81 02 81 01 19 00 29
    65 15 00 25 65 75 08 95 06 81 00 c0
""")
_INPUT_IDS = {0x42: 53, 0x44: 5, 0x79: 1, 0x43: 14, 0x7B: 12, 0x45: 45}
_OUTPUT_IDS = {0x80: 9, 0x81: 7, 0x82: 3, 0x83: 9, 0x84: 8,
               0x85: 3, 0x86: 3, 0x87: 63, 0x89: 63, 0x88: 63}
# SDL steam/controller_structs.h, MsgHapticRumble with numbered report ID.
_RUMBLE = struct.Struct("<BBHHbHb")
_RUMBLE_TIMEOUT = .120  # Three 40 ms resends in SDL_hidapi_steam_triton.c.


def _descriptor():
    desc = bytearray(_DESKTOP + bytes.fromhex("06 00 ff 09 01 a1 01"))
    for kind, reports in ((0x81, _INPUT_IDS), (0x91, _OUTPUT_IDS)):
        for rid, size in reports.items():
            desc.extend((0x85, rid, 0x15, 0, 0x26, 255, 0, 0x75, 8,
                         0x95, size, 0x09, rid, kind, 2))
    for rid in (1, 2):
        desc.extend((0x85, rid, 0x95, 63, 0x09, 1, 0xB1, 2))
    desc.append(0xC0)
    return bytes(desc)


DESCRIPTOR = _descriptor()
# The 0x83 product attribute is the underlying controller model (1302).
# Its transport PID (1303) belongs only in the UHID device header.
# A virtual controller has no flash. Mirror the local Steam client's
# controller build on attach so it never needs to run a physical updater.
_FALLBACK_BUILD = 0x6B19C043
_UPDATER = "bin/hardwareupdater/hardwareupdater.cfg"


def _controller_build(home):
    for base in (".steam/steam", ".local/share/Steam"):
        try:
            with (home / base / _UPDATER).open("rb") as config:
                data = config.read(16384)
        except OSError:
            continue
        match = re.search(rb"(?m)^[ \t]*TRITON_FW_TS:[ \t]*([0-9a-fA-F]{8})[ \t]*\r?$", data)
        if match and 0 < int(match[1], 16) < 0xFFFFFFFF:
            return int(match[1], 16)
    return _FALLBACK_BUILD


def _attributes(home):
    return (bytes.fromhex("01 02 13 00 00  02 00 00 00 00  0a 2e f9 d2 68  04")
            + struct.pack("<I", _controller_build(home))
            + bytes.fromhex("09 48 00 00 00"))
_PAYLOAD = struct.Struct("<I4hBB4hHH6h")
_TRITON = struct.Struct("<BBIHH4h2hH2hHI6h")


def report45(payload, sequence, micros):
    buttons, lx, ly, rx, ry, lt, rt, px, py, qx, qy, lp, rp, *imu = _PAYLOAD.unpack(payload)
    return _TRITON.pack(
        0x45, sequence & 0xFF, buttons, lt << 7, rt << 7, lx, ly, rx, ry,
        px, py, lp, qx, qy, rp, micros & 0xFFFFFFFF, *imu,
    )


class Controller:
    """Use as a context manager. Call pump even when input is stationary."""

    def __init__(self, serial: str):
        if not re.fullmatch(r"FXA[0-9A-F]{10}", serial):
            suffix = hashlib.sha256(serial.encode()).hexdigest()[:5].upper()
            serial = "FXA99602" + suffix
        self.serial = serial
        self._attributes = _attributes(Path.home())
        self.handshakes = 0
        self.heartbeats = 0
        self.started = False
        self._fd = None
        self._seq = 0
        self._pending = None
        self._motors = (0, 0)
        self._rumble_until = 0.
        self._responses = {rid: bytes([rid]) + bytes(63) for rid in (1, 2)}

    def _write(self, event):
        if os.write(self._fd, event) != len(event):
            raise OSError(errno.EIO, "Short UHID write")

    def __enter__(self):
        event = struct.pack(
            "=I128s64s64sHHIIII", CREATE2, b"Steam Controller",
            b"couchside-wifi-pad/input0", self.serial.encode("ascii"),
            len(DESCRIPTOR), BUS_BLUETOOTH, VID, PID, 0x0101, 0,
        ) + DESCRIPTOR
        self._fd = os.open("/dev/uhid", os.O_RDWR | os.O_NONBLOCK)
        try:
            self._write(event)
            self._deadline = time.monotonic() + 3
        except BaseException:
            os.close(self._fd)
            self._fd = None
            raise
        return self

    def __exit__(self, exc_type, exc, traceback):
        try:
            if self.started:
                with suppress(OSError):
                    self.send(bytes(_PAYLOAD.size))
            with suppress(OSError):
                self._write(struct.pack("=I", DESTROY))
        finally:
            os.close(self._fd)
            self._fd = None
            self.started = False
            self._pending = None
            self._rumble_until = 0.

    def send(self, payload: bytes):
        if not self.started:
            # CREATE2 returns before the HID driver finishes probing.
            self._pending = payload
            return
        data = report45(payload, self._seq, time.monotonic_ns() // 1000)
        self._write(struct.pack("=IH", INPUT2, len(data)) + data)
        self._seq = (self._seq + 1) & 0xFF

    def _feature(self, rid, data):
        if len(data) < 3 or data[0] != rid:
            return errno.EINVAL
        cmd, length = data[1:3]
        params = data[3:3 + min(length, 61)]
        if cmd == 0x83:
            result = self._attributes
        elif cmd == 0xAE:
            index = params[0] if params else 1
            text = {0: "M" + self.serial[1:], 1: self.serial,
                    3: "7054257d2da7"}.get(index, "NA")
            result = struct.pack("B19s", index, text.encode("ascii"))
        elif cmd == 0xB4:
            # No RF link. The virtual controller always exists while streaming.
            result = b"\x02"
        elif cmd == 0xED:
            # ReversePuck/scpair.py uses selector 2 for slot 0. Report
            # absent radio bonds as zero-length values, never echo a key.
            result = b"\x02" if params.rstrip(b"\0") == b"user/wireless_transport" else b""
        elif cmd == 0xA3:
            result = bytes(24)  # No stored radio bond.
        elif cmd in (0x90, 0x95, 0xA2, 0xAD, 0xEE, 0xEF):
            # This virtual device has no radio pairing or bootloader.
            return errno.EOPNOTSUPP
        else:
            if cmd == 0x87:
                # Host disables desktop mappings when taking over input.
                if any(params[i:i+3] == b"\x09\0\0" for i in range(0, len(params), 3)):
                    self.heartbeats += 1
            result = params
        self._responses[rid] = struct.pack("BBB61s", rid, cmd, len(result), result)
        return 0

    def _output(self, report):
        # Report 0x80 in feature space configures mappings. Only consume
        # the separately numbered Triton OUTPUT report, never a feature.
        if len(report) != _RUMBLE.size or report[0] != 0x80:
            return
        _, kind, _, strong, _, weak, _ = _RUMBLE.unpack(report)
        # SDL's RumbleJoystick sends type and intensity zero even while
        # running. OpenPuck/haptics.cpp sets type 4. Both use the two
        # speeds to encode low/high motor strength. Never relay raw reports.
        if kind in (0, 4):
            self._motors = (strong, weak)
            self._rumble_until = time.monotonic() + _RUMBLE_TIMEOUT if strong or weak else 0.

    def rumble_state(self):
        """Latest pair of uint16 motor levels, expiring if the host goes quiet."""
        if self._rumble_until and time.monotonic() < self._rumble_until:
            return self._motors
        return (0, 0)

    def _event(self, data):
        kind, = struct.unpack_from("=I", data)
        if kind == START:
            self.started = True
            if self._pending is not None:
                self.send(self._pending)
                self._pending = None
        elif kind in (CLOSE, STOP):
            self._rumble_until = 0.
            if kind == STOP:
                self.started = False
                raise OSError(errno.ENODEV, "Kernel stopped the virtual Steam Controller")
        elif kind == OUTPUT:
            # linux/uhid.h places size and rtype *after* the fixed array.
            offset = 4 + UHID_DATA_MAX
            if len(data) >= offset + 3:
                size, rtype = struct.unpack_from("=HB", data, offset)
                if rtype == OUTPUT_REPORT and size == _RUMBLE.size:
                    self._output(data[4:4+size])
        elif kind == GET_REPORT:
            token, rid, rtype = struct.unpack_from("=IBB", data, 4)
            response = self._responses.get(rid, b"") if rtype == FEATURE_REPORT else b""
            error = 0 if response else errno.EOPNOTSUPP
            self._write(struct.pack("=IIHH", GET_REPLY, token, error, len(response)) + response)
            if response:
                self.handshakes += 1
        elif kind == SET_REPORT:
            token, rid, rtype, size = struct.unpack_from("=IBBH", data, 4)
            if rtype == FEATURE_REPORT and rid in self._responses:
                error = self._feature(rid, data[12:12+size])
            elif rtype == OUTPUT_REPORT and rid in _OUTPUT_IDS:
                if rid == 0x80 and size == _RUMBLE.size:
                    self._output(data[12:12+size])
                error = 0
            else:
                error = errno.EOPNOTSUPP
            self._write(struct.pack("=IIH", SET_REPLY, token, error))

    def pump(self):
        if not self.started and time.monotonic() >= self._deadline:
            raise TimeoutError("Kernel did not start the virtual Steam Controller")
        # Bound work per tick so a host's feature traffic can't starve input.
        for _ in range(32):
            try:
                event = os.read(self._fd, 4380)
            except BlockingIOError:
                return
            if not event:
                raise OSError(errno.ENODEV, "UHID closed")
            self._event(event)
