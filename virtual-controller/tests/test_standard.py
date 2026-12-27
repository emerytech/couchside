# SPDX-License-Identifier: AGPL-3.0-only
"""Standard output tests without any input device or permission changes."""
from contextlib import nullcontext
import io
import os
import struct
import unittest
from unittest.mock import MagicMock, Mock, call, patch

import pad
from py_modules import launcher, sc2, standard


def events(data):
    rows = list(struct.iter_unpack("=qqHHi", data))
    assert rows[-1] == (0, 0, 0, 0, 0)
    return {(kind, code): value for _, _, kind, code, value in rows[:-1]}


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.root = MagicMock()
        self.file = (self.root / "output").open
        self.access = self.enterContext(patch.object(pad.os, "access", return_value=True))

    def config(self, contents):
        self.file.return_value = nullcontext(io.BytesIO(contents))

    def test_missing_uhid_does_not_enable_fallback(self):
        self.file.side_effect = FileNotFoundError
        self.assertIs(pad._receiver(self.root), sc2.Controller)
        self.access.return_value = False
        with self.assertRaisesRegex(SystemExit, "/dev/uhid"):
            pad._receiver(self.root)
        self.assertEqual(self.access.call_args_list, [call("/dev/uhid", os.R_OK | os.W_OK)] * 2)

    def test_exact_local_selection_required(self):
        for contents in (b"standard", b"standard\n"):
            self.config(contents)
            self.assertIs(pad._receiver(self.root), standard.Controller)
            self.access.assert_called_with("/dev/uinput", os.W_OK)
        for contents in (b"steam", b"steam\n"):
            self.config(contents)
            self.assertIs(pad._receiver(self.root), sc2.Controller)
        self.access.reset_mock()
        for contents in (b"", b" standard", b"standard\r\n", b"standard\n\n", b"STANDARD",
                         b"standard\x00", b"standard\nsteam"):
            self.config(contents)
            with self.assertRaisesRegex(SystemExit, "Invalid"):
                pad._receiver(self.root)
        self.access.assert_not_called()

    def test_missing_uinput_permission_fails_closed(self):
        self.config(b"standard")
        self.access.return_value = False
        with self.assertRaisesRegex(SystemExit, "/dev/uinput"):
            pad._receiver(self.root)
        self.access.assert_called_once_with("/dev/uinput", os.W_OK)

    def test_standard_status_on_idle_and_live_screens(self):
        for phase in ("idle", "live"):
            canvas = Mock()
            canvas.text_extents.return_value = (0,) * 6
            launcher._draw(canvas, 1280, 720, "box", {"phase": phase},
                           handheld_name="Steam Deck", output="standard")
            shown = [entry.args[0] for entry in canvas.show_text.call_args_list]
            self.assertIn("Standard", shown)
            self.assertIn("Saved mode", shown)
            self.assertNotIn("HID queries", shown)
            self.assertNotIn("Steam Controller 2", " ".join(shown))


class GamepadTests(unittest.TestCase):
    def setUp(self):
        self.ioctl = self.enterContext(patch.object(standard.fcntl, "ioctl"))
        self.os = self.enterContext(patch.object(standard, "os", O_WRONLY=os.O_WRONLY,
                                                  O_NONBLOCK=os.O_NONBLOCK))
        self.os.open.return_value = 37
        self.os.write.side_effect = lambda fd, data: len(data)

    def test_only_gamepad_capabilities_and_descriptor(self):
        with standard.Controller("test") as device:
            self.os.open.assert_called_once_with("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
            self.assertEqual(self.ioctl.call_args_list, [
                call(37, 0x40045564, 1), call(37, 0x40045564, 3),
                *(call(37, 0x40045565, key)
                  for key in (304, 305, 307, 308, 310, 311, 314, 315, 316, 317, 318)),
                *(call(37, 0x40045567, axis) for axis in (0, 1, 2, 3, 4, 5, 16, 17)),
                call(37, 0x5501),
            ])
            setup = self.os.write.call_args.args[1]
            self.assertEqual(len(setup), 1116)
            name, *info = struct.unpack_from("=80sHHHHI", setup)
            self.assertEqual(name.rstrip(b"\0"), b"Microsoft X-Box 360 pad")
            self.assertEqual(info, [3, 0x045E, 0x028E, 0x110, 0])
            maximum = struct.unpack_from("=64i", setup, 92)
            minimum = struct.unpack_from("=64i", setup, 348)
            self.assertEqual(minimum[:6], (-32768, -32768, 0, -32768, -32768, 0))
            self.assertEqual(maximum[:6], (32767, 32767, 255, 32767, 32767, 255))
            self.assertEqual(minimum[16:18], (-1, -1))
            self.assertEqual(maximum[16:18], (1, 1))
            device.pump()
            self.assertEqual((device.handshakes, device.heartbeats), (0, 0))

    def test_buttons_and_no_extra_events(self):
        for mask, button in ((1, 304), (2, 305), (4, 307), (8, 308), (0x80000, 310),
                             (0x200, 311), (0x4000, 314), (0x40, 315), (0x10000, 316),
                             (0x8000, 317), (0x20, 318)):
            emitted = events(standard._events(struct.pack("<I34x", mask)))
            self.assertEqual([key for key, value in emitted.items() if value], [(1, button)])
        # QAM, grip, pressure, IMU and trackpad data cannot produce extra input.
        emitted = events(standard._events(struct.pack("<I10x", 0xFF300090) + b"\xff"*24))
        self.assertFalse(any(emitted.values()))

    def test_axes_dpad_and_neutral_on_error(self):
        payload = struct.pack("<I4hBB24x", 0x2801, -32768, -32768, 32767, 200, 255, 19)
        with self.assertRaises(ValueError):
            with standard.Controller("test") as device:
                device.send(payload)
                report = events(self.os.write.call_args.args[1])
                self.assertEqual([report[(3, code)] for code in (0, 1, 2, 3, 4, 5, 16, 17)],
                                 [-32768, 32767, 255, 32767, -200, 19, 1, -1])
                device.send(payload + b"\x00")
        self.assertFalse(any(events(self.os.write.call_args.args[1]).values()))
        self.ioctl.assert_called_with(37, 0x5502)
        self.os.close.assert_called_once_with(37)
        for bits, hat in ((0x1400, (-1, 1)), (0x3C00, (0, 0))):
            report = events(standard._events(struct.pack("<I34x", bits)))
            self.assertEqual((report[3, 16], report[3, 17]), hat)

    def test_short_descriptor_write_closes_without_create(self):
        self.os.write.side_effect = lambda *_: 8
        with self.assertRaises(OSError):
            with standard.Controller("test"):
                self.fail("Unexpected controller creation")
        self.assertNotIn(call(37, 0x5501), self.ioctl.call_args_list)
        self.os.close.assert_called_once_with(37)

    def test_failed_release_still_destroys_and_closes(self):
        with standard.Controller("test"):
            self.os.write.side_effect = BrokenPipeError
        self.ioctl.assert_called_with(37, 0x5502)
        self.os.close.assert_called_once_with(37)
