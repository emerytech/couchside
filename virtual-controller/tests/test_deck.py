# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise physical Deck input without touching any local devices."""
from contextlib import nullcontext
import ctypes
import errno
from pathlib import Path
import socket
import struct
import tempfile
import unittest
from unittest.mock import patch

from py_modules import deck, handheld, legion


def frame(*buttons):
    data = bytearray(64)
    data[:4] = b"\x01\x00\x09\x38"
    data[8:8+len(buttons)] = bytes(buttons)
    return bytes(data)


class DeckTests(unittest.TestCase):
    def test_physical_detection(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(deck, "_USB", root))
        model = self.enterContext(patch.object(handheld, "detect"))
        dev = root / "3-2"
        dev.mkdir()
        for name, value in (("idVendor", "28de"), ("idProduct", "1205"), ("busnum", "3"),
                            ("devnum", "19"), ("bConfigurationValue", "1")):
            (dev / name).write_text(value + "\n")
        for i in range(3):
            iface = dev / f"3-2:1.{i}"
            iface.mkdir()
            (iface / "bInterfaceClass").write_text("03\n")
        model.return_value = handheld.Profile("deck", "Steam Deck LCD", "Steam Deck", True)
        self.assertFalse(deck.devices())
        (iface / "ep_83").mkdir()
        for name in ("Steam Deck LCD", "Steam Deck OLED"):
            model.return_value = handheld.Profile("deck", name, "Steam Deck", True)
            self.assertEqual(deck.devices(), [{"path": "/dev/bus/usb/003/019",
                                               "name": name + " Controller"}])
        model.return_value = None
        self.assertFalse(deck.devices())

    def test_layout_and_non_state_filter(self):
        raw = bytearray(frame(0x80, 0x20, 0x18, 0, 0, 6, 4))
        struct.pack_into("<10h", raw, 16, -1, 2, -3, 4, 5, 6, 7, 8, 9, -10)
        struct.pack_into("<HH4hHH", raw, 44, 128, 32767, -32768, 32767, 17, -21, 42, 915)
        state = deck._decode(raw)
        self.assertEqual(len(state), 38)
        self.assertEqual(struct.unpack("<I4hBB4hHH6h", state),
                         (0x02230091, -32768, 32767, 17, -21, 1, 255,
                          -1, 2, -3, 4, 42, 915, 5, 6, 7, 8, 9, -10))
        self.assertIsNone(deck._decode(raw[:-1]))
        raw[2] = 4
        self.assertIsNone(deck._decode(raw))

    def test_both_exit_shortcuts(self):
        pad = deck.Pad("unused")
        clock = self.enterContext(patch.object(deck.time, "monotonic"))
        for now in (10.0, 10.2):
            clock.return_value = now
            pad._accept(frame(0, 0x10))
            pad._accept(frame(0, 0x10))
            pad._accept(frame())
        clock.return_value = 10.4
        with self.assertRaisesRegex(legion.UserExit, "View"):
            pad._accept(frame(0, 0x10))
        both = frame(0, 0, 0x40, 4)
        pad._accept(both)
        clock.return_value = 12.3
        pad._accept(both)
        clock.return_value = 12.5
        with self.assertRaisesRegex(legion.UserExit, "L3"):
            pad._accept(both)

    def test_latest_and_stalled_input(self):
        local, peer = socket.socketpair(type=socket.SOCK_DGRAM)
        with local, peer, patch.object(deck, "_watch", return_value=nullcontext(local)):
            peer.send(frame())
            with deck.Pad("mock") as pad:
                peer.send(frame(0x40))
                peer.send(frame(0x80))
                self.assertEqual(pad.read(), b"\x01" + bytes(37))
                self.assertEqual(peer.recv(1), b".")
                pad._last -= .2
                with self.assertRaisesRegex(RuntimeError, "stopped"):
                    pad.read()


class UsbTests(unittest.TestCase):
    def setUp(self):
        self.drivers = [b"usbhid"] * 3
        self.failure = None
        self.calls = []
        self.enterContext(patch.object(deck.fcntl, "ioctl", self.ioctl))
        self.enterContext(patch.object(deck.time, "sleep"))

    def ioctl(self, fd, cmd, data):
        index, = struct.unpack_from("=I", data)
        if cmd == deck._GET_DRIVER:
            if self.drivers[index] is None:
                raise OSError(errno.ENODATA, "unbound")
            data[4:] = self.drivers[index].ljust(256, b"\0")
        elif cmd == deck._DISCONNECT_CLAIM:
            self.assertEqual(data[4:], struct.pack("=I256s", 1, b"usbhid"))
            self.assertEqual(self.drivers[index], b"usbhid")
            self.drivers[index] = None
            if index == self.failure:
                raise OSError(errno.EBUSY, "claim failed")
            self.drivers[index] = b"usbfs"
        elif cmd == deck._RELEASE:
            self.assertEqual(self.drivers[index], b"usbfs")
            self.drivers[index] = None
        elif cmd == deck._IOCTL:
            self.assertEqual(data, struct.pack("@iiP", index, deck._CONNECT, 0))
            self.assertIsNone(self.drivers[index])
            self.drivers[index] = b"usbhid"
        elif cmd == deck._BULK:
            endpoint, size, timeout, address = struct.unpack("@IIIP", data)
            self.assertEqual((endpoint, size, timeout), (0x83, 64, 25))
            self.assertEqual(self.drivers, [b"usbfs"] * 3)
            ctypes.memmove(address, frame(0x80), 64)
            return 64
        else:
            self.fail("Unexpected USB operation")
        self.calls.append((cmd, index))

    def test_partial_failure_rebinds_every_touched_interface(self):
        for self.failure in range(3):
            with self.assertRaises(OSError):
                with deck._claimed(42):
                    self.fail("unexpected capture")
            self.assertEqual(self.drivers, [b"usbhid"] * 3)

    def test_parent_crash_and_missed_heartbeat_restore(self):
        for sender_gone in (False, True):
            local, peer = socket.socketpair(type=socket.SOCK_DGRAM)
            with local, peer, patch.object(deck.signal, "signal"), \
                    patch.object(deck.time, "monotonic", side_effect=[0, .1, 3]):
                if sender_gone:
                    peer.send(b"")
                deck._worker(42, local)
                if not sender_gone:
                    peer.settimeout(.1)
                    self.assertEqual(peer.recv(64), frame(0x80))
            self.assertEqual(self.drivers, [b"usbhid"] * 3)

    def test_killed_worker_recovered_by_parent(self):
        pair = socket.socketpair(type=socket.SOCK_DGRAM)
        fake = "/dev/bus/usb/001/010"
        descriptor = bytes(8) + struct.pack("<HH", 0x28DE, 0x1205) + bytes(6)
        with patch.object(deck, "devices", return_value=[{"path": fake}]), \
                patch.object(deck, "os") as os, patch.object(deck.subprocess, "Popen") as child, \
                patch.object(deck.socket, "socketpair", return_value=pair):
            os.open.return_value = 42
            os.read.return_value = descriptor
            child.return_value.wait.return_value = -9
            with deck._watch(fake):
                self.drivers = [b"usbfs"] * 3
            self.assertEqual(self.drivers, [b"usbhid"] * 3)
            os.close.assert_called_once_with(42)
            self.assertEqual(child.call_args.kwargs["pass_fds"][0], 42)

    def test_busy_device_never_detached(self):
        fake = "/dev/bus/usb/001/010"
        self.drivers[2] = b"usbfs"
        with patch.object(deck, "devices", return_value=[{"path": fake}]), \
                patch.object(deck, "os") as os, patch.object(deck.subprocess, "Popen") as child:
            os.read.return_value = bytes(8) + struct.pack("<HH", 0x28DE, 0x1205) + bytes(6)
            with self.assertRaisesRegex(RuntimeError, "busy"):
                with deck._watch(fake):
                    self.fail("busy controller accepted")
            child.assert_not_called()
            self.assertTrue(all(cmd == deck._GET_DRIVER for cmd, _ in self.calls))
