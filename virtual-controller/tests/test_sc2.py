"""Protocol regression tests. No /dev/uhid or Steam session required."""
import hashlib
import os
import struct
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

from py_modules import sc2


class TritonTests(unittest.TestCase):
    def test_reversepuck_report(self):
        payload = struct.pack(
            "<I4hBB4hHH6h", 0x12345678, -32768, 32767, 1, -1,
            127, 255, 2, -2, 3, -3, 4, 5, 6, 7, 8, -9, -10, -11,
        )
        self.assertEqual(sc2.report45(payload, 0x1A5, 0x1DEADBEEF), bytes.fromhex("""
            45 a5 78563412 803f 807f 0080 ff7f 0100 ffff
            0200 feff 0400 0300 fdff 0500 efbeadde
            0600 0700 0800 f7ff f6ff f5ff
        """))
        with self.assertRaises(struct.error):
            sc2.report45(payload + b"\x41", 0, 0)
        with self.assertRaises(struct.error):
            sc2.report45(payload[:-1], 0, 0)

    def test_triton_wireless_slots(self):
        device = sc2.Controller("test")
        for name, expected in [(b"user/wireless_transport\0", b"\x01\xed\x01\x02"),
                               (b"esb/bond\0", b"\x01\xed\0"),
                               (b"esb/bond_2\0", b"\x01\xed\0")]:
            self.assertEqual(device._feature(1, bytes([1, 0xed, len(name)]) + name), 0)
            self.assertEqual(device._responses[1], expected.ljust(64, b"\0"))

    def test_firmware_tracks_local_steam_on_each_attach(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(sc2.Path, "home", return_value=Path(tmp)):
            cfg = Path(tmp)/".steam/steam"/sc2._UPDATER
            cfg.parent.mkdir(parents=True)
            self.assertEqual(sc2._controller_build(Path(tmp)), 0x6B19C043)
            cfg.write_bytes(b"MUST_UPDATE_TRITON_FW_TS:6A18D057\r\nPROTEUS_FW_TS:6AC6869B\r\n"
                            b"TRITON_FW_TS:6B19C043\r\n")
            first = sc2.Controller("test")
            cfg.write_text("TRITON_FW_TS:6c123456")
            second = sc2.Controller("test")
            for dev, expected in [(first, 0x6B19C043), (second, 0x6C123456)]:
                dev._feature(1, bytes.fromhex("01 83 00"))
                self.assertEqual(struct.unpack_from("<I", dev._responses[1], 19)[0], expected)
            self.assertEqual(first.serial, second.serial)
            cfg.write_text("MUST_UPDATE_TRITON_FW_TS:6A18D057\nTRITON_FW_TS:bad")
            self.assertEqual(sc2._controller_build(Path(tmp)), 0x6B19C043)

    def test_stable_serial(self):
        controller = sc2.Controller("device 123")
        self.assertRegex(controller.serial, "^FXA99602[A-F0-9]{5}$")
        self.assertEqual(controller.serial, sc2.Controller("device 123").serial)
        self.assertNotEqual(controller.serial, sc2.Controller("device 456").serial)


class KernelTests(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.events = []
        self.serial = "FXA99602A1BC3"

        def read(fd, size):
            self.assertEqual(fd, 1933)
            if not self.events:
                raise BlockingIOError
            return self.events.pop(0).ljust(size, b"\0")

        def write(fd, data):
            self.assertEqual(fd, 1933)
            self.sent.append(data)
            return len(data)

        fake = patch.object(sc2, "os", O_RDWR=os.O_RDWR, O_NONBLOCK=os.O_NONBLOCK)
        self.os = fake.start()
        self.addCleanup(fake.stop)
        self.os.open.return_value = 1933
        self.os.read.side_effect = read
        self.os.write.side_effect = write

    def test_linux_create_start_and_disconnect(self):
        with sc2.Controller(self.serial) as device:
            self.os.open.assert_called_once_with("/dev/uhid", os.O_RDWR | os.O_NONBLOCK)
            create, = self.sent
            header = struct.unpack_from("=I128s64s64sHHIIII", create)
            self.assertEqual(header[0], 11)
            self.assertEqual(header[1].rstrip(b"\0"), b"Steam Controller")
            self.assertEqual(header[3].rstrip(b"\0"), self.serial.encode())
            self.assertEqual(header[4:], (372, 5, 0x28DE, 0x1303, 0x0101, 0))
            # Direct digest of CTRL_HID_DESC from ReversePuckFirmware/ctrl_usb.cpp.
            self.assertEqual(hashlib.sha256(create[280:]).hexdigest(),
                             "315a037c849ef9510d222ae520bb18c1b72552d26eb116c91b0750901a5c51fd")
            device.send(bytes(38))
            device.send(b"\x01" + bytes(37))
            self.assertEqual(len(self.sent), 1)
            self.events.append(struct.pack("=IQ", 2, 7))
            device.pump()
            self.assertTrue(device.started)
            self.assertEqual(self.sent[-1][:12], struct.pack("=IHBBI", 12, 46, 0x45, 0, 1))
            self.assertEqual(len(self.sent[-1]), 52)
        self.assertFalse(device.started)
        self.assertEqual(self.sent[-2][6:36], b"\x45\x01" + bytes(28))
        self.assertEqual(self.sent[-1], struct.pack("=I", 1))
        self.os.close.assert_called_once_with(1933)

    def feature(self, device, data, rid=1):
        token = 0x8F00CADE
        report = (bytes([rid]) + bytes.fromhex(data)).ljust(64, b"\0")
        self.events += [
            struct.pack("=IIBBH", 13, token, rid, 0, 64) + report,
            struct.pack("=IIBB", 9, token + 1, rid, 0)
        ]
        device.pump()
        self.assertEqual(self.sent[-2], struct.pack("=IIH", 14, token, 0))
        self.assertEqual(self.sent[-1][:12], struct.pack("=IIHH", 10, token + 1, 0, 64))
        self.assertEqual(self.sent[-1][12], rid)
        return self.sent[-1][13:]

    @patch.object(sc2, "_controller_build", return_value=0x6B19C043)
    def test_hidraw_identity_and_lizard_heartbeat(self, _build):
        with sc2.Controller(self.serial) as device:
            self.assertEqual(self.feature(device, "83 00"), bytes.fromhex("""
                83 19 01 02130000 02 00000000 0a 2ef9d268 04 43c0196b 09 48000000
            """).ljust(63, b"\0"))
            for index, expected in enumerate((b"MXA99602A1BC3", b"FXA99602A1BC3",
                                              b"NA", b"7054257d2da7")):
                self.assertEqual(self.feature(device, "ae 01 %02x" % index),
                                 struct.pack("BBB60s", 0xAE, 20, index, expected))
            self.assertEqual(self.feature(device, "b4 00", rid=2)[:3], b"\xb4\x01\x02")
            self.assertEqual(device.handshakes, 6)
            self.assertEqual(device.heartbeats, 0)
            self.feature(device, "87 06 30 18 00 09 00 00")
            self.feature(device, "87 03 09 01 00")
            self.assertEqual(device.heartbeats, 1)

    def test_ble_never_accepts_physical_pairing(self):
        with sc2.Controller(self.serial) as device:
            for cmd in (0xA2, 0xEE, 0xEF):
                self.assertNotEqual(device._feature(1, bytes([1, cmd, 0])), 0)
            self.assertEqual(self.feature(device, "83 00")[2:7], bytes.fromhex("01 02 13 00 00"))
            self.assertEqual(struct.unpack_from("=HHII", self.sent[0], 260)[1:], (5, 0x28DE, 0x1303))

    @staticmethod
    def output(report, rtype=1):
        return struct.pack("=I4096sHB", 6, report, len(report), rtype)

    def test_sdl_rumble_refresh_timeout_and_stop(self):
        # SDL's type and intensity are both zero, including on nonzero rumble.
        play = self.output(bytes.fromhex("80 00 0000 3412 00 ffff 00"))
        stop = self.output(b"\x80" + bytes(9))
        with sc2.Controller(self.serial) as device, patch.object(sc2.time, "monotonic") as clock:
            clock.return_value = 1.
            self.assertEqual(device.rumble_state(), (0, 0))
            self.events += [struct.pack("=I", 2), play]
            device.pump()
            self.assertEqual(device.rumble_state(), (0x1234, 0xffff))
            clock.return_value = 1.040
            self.events.append(play)
            device.pump()
            clock.return_value = 1.130
            self.assertEqual(device.rumble_state(), (0x1234, 0xffff))
            clock.return_value = 1.161
            self.assertEqual(device.rumble_state(), (0, 0))
            self.events += [play, stop]
            device.pump()
            self.assertEqual(device.rumble_state(), (0, 0))
            self.assertEqual(len(self.sent), 1)  # No reply needed to UHID_OUTPUT.

    def test_set_output_rumble_coalesces_and_clears_on_close(self):
        with sc2.Controller(self.serial) as device, patch.object(sc2.time, "monotonic", return_value=1.):
            # OpenPuck sets type 4, max intensity, and per-motor speeds.
            left = bytes.fromhex("80 04 0040 0040 00 0000 00")
            right = bytes.fromhex("80 04 00c0 0000 00 00c0 00")
            request = struct.pack("=IIBBH", 13, 32, 0x80, 1, 10) + right
            self.events += [struct.pack("=I", 2), self.output(left), request]
            device.pump()
            self.assertEqual(device.rumble_state(), (0, 0xc000))
            self.assertEqual(self.sent[-1], struct.pack("=IIH", 14, 32, 0))
            self.events.append(struct.pack("=I", 5))
            device.pump()
            self.assertTrue(device.started)
            self.assertEqual(device.rumble_state(), (0, 0))
            self.events.append(self.output(left))
            device.pump()
            self.assertEqual(device.rumble_state(), (0x4000, 0))
        self.assertEqual(device.rumble_state(), (0, 0))

    def test_rumble_ignores_invalid_output_and_unrelated_features(self):
        with sc2.Controller(self.serial) as device:
            play = bytes.fromhex("80 04 ffff 1234 00 ffff 00")
            self.events += [
                self.output(play, rtype=0), self.output(play[:-1]), self.output(play+b"X"),
                self.output(b"\x83" + play[1:]), self.output(b"\x80\xff" + play[2:]),
                struct.pack("=IIBBH", 13, 1, 0x83, 1, 10) + play,
                struct.pack("=IIBBH", 13, 2, 0x80, 1, 10) + b"\x83" + play[1:],
            ]
            device.pump()
            self.feature(device, "80 09 04 ffff 1234 00 ffff 00")
            self.assertEqual(device.rumble_state(), (0, 0))

    def test_unsupported_kernel_requests_receive_errors(self):
        with sc2.Controller(self.serial) as device:
            self.events += [
                struct.pack("=IIBBH", 13, 1, 1, 0, 3) + b"\x01\x95\0",
                struct.pack("=IIBB", 9, 2, 3, 0),
                struct.pack("=I", 6),
            ]
            device.pump()
            self.assertEqual(len(self.sent), 3)
            self.assertNotEqual(struct.unpack_from("=H", self.sent[1], 8)[0], 0)
            self.assertNotEqual(struct.unpack_from("=H", self.sent[2], 8)[0], 0)
            self.assertEqual(device.handshakes, 0)

    def test_no_start_times_out_and_cleans_up(self):
        with self.assertRaises(TimeoutError):
            with sc2.Controller(self.serial) as device:
                with patch.object(sc2.time, "monotonic", return_value=float("inf")):
                    device.pump()
        self.assertEqual(self.sent[-1], struct.pack("=I", 1))
        self.os.close.assert_called_once_with(1933)

    def test_failed_create_closes_fd(self):
        self.os.write.side_effect = OSError
        with self.assertRaises(OSError):
            with sc2.Controller(self.serial):
                self.fail("CREATE2 failed")
        self.os.close.assert_called_once_with(1933)
