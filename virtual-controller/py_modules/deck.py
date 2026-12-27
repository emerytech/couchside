# SPDX-License-Identifier: AGPL-3.0-only
"""Native LCD/OLED Deck input for machines without an InputPlumber composite.

Like ReversePuck/input_source.py, take the three physical controller interfaces
together. Merely grabbing evdev still lets Steam process the hidraw traffic.
Use Linux usbfs directly to avoid installing Python USB packages on SteamOS.
"""
from collections import deque
from contextlib import contextmanager
import ctypes
import errno
import fcntl
import os
from pathlib import Path
import select
import signal
import socket
import struct
import subprocess
import sys
import time


_USB = Path("/sys/bus/usb/devices")
_PAD = (0x28DE, 0x1205)
_IFACES = (0, 1, 2)
# linux/usbdevice_fs.h on x86-64. USBDEVFS_BULK submits an interrupt URB
# for interrupt endpoints (drivers/usb/core/devio.c, do_proc_bulk).
_BULK = 0xC0185502
_GET_DRIVER = 0x41045508
_RELEASE = 0x80045510
_IOCTL = 0xC0105512
_CONNECT = 0x5517
_DISCONNECT_CLAIM = 0x8108551B
_STATE = struct.Struct("<I4hBB4hHH6h")

# Linux hid-steam.c DeckState bytes 8..14 -> Triton button bits. Physical
# View (left) is bit 14 on Triton. Menu (right) is bit 6.
_BITS = {
    8: (23, 27, 9, 19, 3, 1, 2, 0),
    9: (13, 11, 12, 10, 14, 16, 6, 18),
    10: (8, 26, 22, 25, 21, None, 15),
    11: (None, None, 5),
    13: (None, 17, 7, None, None, None, 24, 20),
    14: (None, None, 4),
}
_MAP = [(offset, 1 << source, 1 << target)
        for offset, bits in _BITS.items()
        for source, target in enumerate(bits) if target is not None]


def _decode(report):
    if len(report) != 64 or report[:3] != b"\x01\x00\x09":
        return None
    buttons = sum(mask for offset, bit, mask in _MAP if report[offset] & bit)
    lt, rt, lx, ly, rx, ry, lp, rp = struct.unpack_from("<HH4hHH", report, 44)
    # Both controllers use up-positive Y, 2 g and 2000 degrees/s IMU scales.
    pads_and_motion = struct.unpack_from("<10h", report, 16)
    return _STATE.pack(buttons, lx, ly, rx, ry, min(255, lt >> 7), min(255, rt >> 7),
                       *pads_and_motion[:4], lp, rp, *pads_and_motion[4:])


def devices():
    from . import handheld
    profile = handheld.detect()
    if not profile or profile.key != "deck":
        return []
    found = []
    for dev in _USB.glob("[0-9]*-*"):
        if ":" in dev.name:
            continue
        try:
            if tuple(int((dev / field).read_text(), 16)
                     for field in ("idVendor", "idProduct")) != _PAD:
                continue
            cfg = int((dev / "bConfigurationValue").read_text())
            interfaces = [dev / f"{dev.name}:{cfg}.{i}" for i in _IFACES]
            if any(int((iface / "bInterfaceClass").read_text(), 16) != 3
                   for iface in interfaces) or not (interfaces[2] / "ep_83").is_dir():
                continue
            bus, node = (int((dev / field).read_text()) for field in ("busnum", "devnum"))
            found.append({"path": f"/dev/bus/usb/{bus:03d}/{node:03d}",
                          "name": profile.name + " Controller"})
        except (OSError, ValueError):
            continue
    return found if len(found) == 1 else []


def _driver(fd, index):
    data = bytearray(struct.pack("=I256s", index, b""))
    try:
        fcntl.ioctl(fd, _GET_DRIVER, data)
    except OSError as exc:
        if exc.errno == errno.ENODATA:
            return None
        raise
    return bytes(data[4:]).split(b"\0", 1)[0]


def _restore(fd, touched):
    failed = []
    for index in reversed(touched):
        for attempt in range(3):
            try:
                driver = _driver(fd, index)
                if driver == b"usbfs":
                    # RELEASE acts only on claims owned by this open file.
                    fcntl.ioctl(fd, _RELEASE, struct.pack("=I", index))
                if _driver(fd, index) is None:
                    fcntl.ioctl(fd, _IOCTL, struct.pack("@iiP", index, _CONNECT, 0))
                if _driver(fd, index) == b"usbhid":
                    break
            except OSError as exc:
                if exc.errno == errno.ENODEV:
                    return  # Device disappeared. A new enumeration rebinds it.
            if attempt < 2:
                time.sleep(.04)
        else:
            failed.append(index)
    if failed:
        raise RuntimeError(f"Steam Deck USB restore failed for {failed}. Reboot to restore controls.")


@contextmanager
def _claimed(fd):
    touched = []
    try:
        for index in _IFACES:
            # Kernel can detach before claim fails. Include this interface
            # in rollback even when the ioctl itself reports an error.
            touched.append(index)
            fcntl.ioctl(fd, _DISCONNECT_CLAIM, struct.pack("=II256s", index, 1, b"usbhid"))
        yield
    finally:
        _restore(fd, touched)


def _worker(fd, channel):
    stopped = False

    def stop(*_):
        nonlocal stopped
        stopped = True

    for sig in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, stop)
    channel.settimeout(.1)
    report = ctypes.create_string_buffer(64)
    request = bytearray(struct.pack("@IIIP", 0x83, 64, 25, ctypes.addressof(report)))
    with _claimed(fd):
        deadline = time.monotonic() + 2
        while not stopped and time.monotonic() < deadline:
            if select.select([channel], [], [], 0)[0]:
                if not channel.recv(1):
                    break
                deadline = time.monotonic() + 2
            try:
                size = fcntl.ioctl(fd, _BULK, request)
            except OSError as exc:
                if exc.errno == errno.ETIMEDOUT:
                    continue
                raise
            if size == 64 and report.raw[:3] == b"\x01\x00\x09":
                channel.sendall(report.raw)


@contextmanager
def _watch(path):
    if path not in [d["path"] for d in devices()]:
        raise RuntimeError("Steam Deck controller changed during connection")
    try:
        fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
    except PermissionError as exc:
        raise RuntimeError("Steam Deck controller USB access unavailable. Check Steam's uaccess rules.") from exc
    try:
        descriptor = os.read(fd, 18)
        if len(descriptor) != 18 or struct.unpack_from("<HH", descriptor, 8) != _PAD:
            raise RuntimeError("USB device changed during connection")
        if any(_driver(fd, i) != b"usbhid" for i in _IFACES):
            raise RuntimeError("Steam Deck controller is busy or already managed")
        channel, peer = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with channel, peer:
            # The worker restores on sender death, stalled reads and signals.
            # Keep a duplicate of the same usbfs handle in the sender so a
            # killed worker also has a surviving process able to release it.
            child = subprocess.Popen(
                [sys.executable, "-IB", os.path.abspath(__file__), "--guard",
                 str(fd), str(peer.fileno())], pass_fds=(fd, peer.fileno()),
                start_new_session=True, stdin=subprocess.DEVNULL)
            peer.close()
            try:
                yield channel
            finally:
                channel.close()
                if child.wait():
                    _restore(fd, _IFACES)
    finally:
        os.close(fd)


class Pad:
    def __init__(self, path):
        self._watch = _watch(path)
        self._view = deque(maxlen=3)
        self._buttons = 0
        self._hold = None
        self._heartbeat = 0

    def __enter__(self):
        self._channel = self._watch.__enter__()
        try:
            self._channel.settimeout(2)
            self._accept(self._channel.recv(512))
            self._channel.setblocking(False)
            return self
        except BaseException:
            self._watch.__exit__(*sys.exc_info())
            raise

    def __exit__(self, *exc):
        return self._watch.__exit__(*exc)

    def _accept(self, report):
        from .legion import UserExit
        if report.startswith(b"!"):
            raise RuntimeError(report[1:].decode(errors="replace"))
        state = _decode(report)
        if state is None:
            raise RuntimeError("Steam Deck controller disconnected")
        now = time.monotonic()
        buttons = int.from_bytes(state[:4], "little")
        if buttons & 0x4000 and not self._buttons & 0x4000:
            self._view.append(now)
            if len(self._view) == 3 and now - self._view[0] <= .9:
                raise UserExit("Stopped by triple-clicking View")
        if buttons & 0x8020 == 0x8020:
            if self._hold is None:
                self._hold = now
            elif now - self._hold >= 2:
                raise UserExit("Stopped by holding L3 + R3")
        else:
            self._hold = None
        self._buttons, self._state, self._last = buttons, state, now

    def read(self):
        now = time.monotonic()
        if now >= self._heartbeat:
            self._channel.send(b".")
            self._heartbeat = now + .5
        for _ in range(32):
            try:
                report = self._channel.recv(512)
            except BlockingIOError:
                break
            self._accept(report)
        if now - self._last > .120:
            raise RuntimeError("Steam Deck stopped reporting input")
        return self._state


if __name__ == "__main__" and sys.argv[1:2] == ["--guard"]:
    with socket.socket(fileno=int(sys.argv[3])) as peer:
        try:
            _worker(int(sys.argv[2]), peer)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            try:
                peer.send(b"!" + str(exc).encode()[:500])
            except OSError:
                pass
            sys.exit(1)
