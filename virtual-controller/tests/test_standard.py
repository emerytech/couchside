# SPDX-License-Identifier: AGPL-3.0-only
"""Standard output tests without any input device or permission changes."""
from contextlib import nullcontext
import io
import os
from pathlib import Path
import struct
import tempfile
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

    def test_bazzite_startup_waits_for_seat_and_never_silently_downgrades(self):
        self.file.side_effect = lambda *_: nullcontext(io.BytesIO(b"steam"))
        with patch.object(pad.handheld, "system_id", return_value="bazzite") as system, \
                patch.object(pad.time, "sleep") as sleep:
            self.access.side_effect = (False, False, True)
            self.assertIs(pad._receiver(self.root, wait_for_seat=True), sc2.Controller)
            self.assertEqual(sleep.call_count, 2)
            self.access.side_effect = None
            self.access.return_value = False
            sleep.reset_mock()
            with self.assertRaisesRegex(SystemExit, "/dev/uhid"):
                pad._receiver(self.root, wait_for_seat=True)
            self.assertEqual(sleep.call_count, 120)
            system.return_value = "steamos"
            sleep.reset_mock()
            with self.assertRaisesRegex(SystemExit, "/dev/uhid"):
                pad._receiver(self.root, wait_for_seat=True)
            sleep.assert_not_called()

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

    def test_only_selected_peer_can_type_and_revocation_is_immediate(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        first, second = "a"*64, "b"*64
        with patch.object(pad.link, "_peers", return_value={b"peer": (first, "")}):
            self.assertIsNone(pad._keyboard(root, first))
            with self.assertRaises(SystemExit):
                pad._allow_keyboard(root, second)
            pad._allow_keyboard(root, first)
            self.assertIsNone(pad._keyboard(root, second))
            keyboard = pad._keyboard(root, first)
            self.assertIsInstance(keyboard, standard.Keyboard)
            keyboard._fd = 75
            (root/"keyboard-peer").unlink()
            with patch.object(keyboard, "_close") as close, patch.object(keyboard, "_write") as write:
                with self.assertRaisesRegex(RuntimeError, "revoked"):
                    keyboard.tap(97)
                close.assert_called_once()
                write.assert_not_called()
            (root/"invalid").write_text(first+"\n")
            (root/"keyboard-peer").symlink_to(root/"invalid")
            self.assertIsNone(pad._keyboard(root, first))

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


class KeyboardTests(unittest.TestCase):
    def setUp(self):
        self.ioctl = self.enterContext(patch.object(standard.fcntl, "ioctl"))
        self.os = self.enterContext(patch.object(standard, "os", O_WRONLY=os.O_WRONLY,
                                                  O_NONBLOCK=os.O_NONBLOCK))
        self.os.open.return_value = 41
        self.os.write.side_effect = lambda fd, data: len(data)

    def test_distinct_keyboard_with_only_required_capabilities(self):
        with standard.Keyboard():
            self.os.open.assert_called_once_with("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
            keys = [*range(1, 54), 57, 103, 105, 106, 108]
            self.assertTrue(all(29 not in keys for keys in standard._TAP_KEYS.values()))
            self.assertEqual(self.ioctl.call_args_list, [
                call(41, 0x40045564, 1),
                *(call(41, 0x40045565, key) for key in keys),
                call(41, 0x5501),
            ])
            self.os.write.assert_called_once()
            setup = self.os.write.call_args.args[1]
            self.assertEqual(len(setup), 1116)
            name, *info = struct.unpack_from("=80sHHHHI", setup)
            self.assertEqual(name.rstrip(b"\0"), b"Couchside Controller Keyboard")
            self.assertEqual(info, [3, 0x045E, 0x028A, 0x111, 0])
            self.assertFalse(any(setup[92:]))
        self.ioctl.assert_called_with(41, 0x5502)
        self.os.close.assert_called_once_with(41)

    def test_all_allowed_taps_release_the_key_before_shift(self):
        expected = {8: (14,), 9: (15,), 13: (28,), 27: (1,), 28: (105,),
                    29: (106,), 30: (103,), 31: (108,), 32: (57,)}
        for plain, shifted, keys in (
            ("abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
             [30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44]),
            ("0123456789", ")!@#$%^&*(", [11, *range(2, 11)]),
            ("`-=[]\\;',./", "~_+{}|:\"<>?", [41,12,13,26,27,43,39,40,51,52,53]),
        ):
            for lower, upper, key in zip(plain, shifted, keys, strict=True):
                expected[ord(lower)] = (key,)
                expected[ord(upper)] = (42, key)
        self.assertEqual(set(expected), {8, 9, 13, *range(27, 127)})
        with standard.Keyboard() as keyboard:
            for code, keys in expected.items():
                with self.subTest(code=code):
                    self.os.write.reset_mock()
                    keyboard.tap(code)
                    raw = b"".join(c.args[1] for c in self.os.write.call_args_list)
                    rows = [r[2:] for r in struct.iter_unpack("=qqHHi", raw)]
                    self.assertEqual(rows, [
                        *((1, key, 1) for key in keys), (0, 0, 0),
                        *((1, key, 0) for key in reversed(keys)), (0, 0, 0),
                    ])

    def test_unmapped_bytes_and_wrong_types_never_write(self):
        with standard.Keyboard() as keyboard:
            self.os.write.reset_mock()
            invalid = set(range(256)) - {8, 9, 13, *range(27, 127)}
            for value in [*invalid, -1, 256, "a", b"a", True, 32.0, [], {}, None]:
                with self.assertRaises(ValueError):
                    keyboard.tap(value)
            self.os.write.assert_not_called()
        with self.assertRaises(RuntimeError):
            keyboard.tap(32)

    def test_short_setup_write_closes_before_create(self):
        self.os.write.side_effect = lambda *_: 8
        with self.assertRaises(OSError):
            with standard.Keyboard():
                self.fail("Unexpected keyboard creation")
        self.assertNotIn(call(41, 0x5501), self.ioctl.call_args_list)
        self.os.close.assert_called_once_with(41)

    def test_short_tap_write_retries_only_releases(self):
        with standard.Keyboard() as keyboard:
            self.os.write.reset_mock()
            self.os.write.side_effect = [48, 72]
            with self.assertRaises(OSError):
                keyboard.tap(ord("A"))
            self.assertEqual(self.os.write.call_count, 2)
            retry = self.os.write.call_args.args[1]
            self.assertEqual([row[2:] for row in struct.iter_unpack("=qqHHi", retry)],
                             [(1, 30, 0), (1, 42, 0), (0, 0, 0)])

    def test_release_failure_immediately_retires_keyboard(self):
        with standard.Keyboard() as keyboard:
            self.os.write.reset_mock()
            self.os.write.side_effect = BrokenPipeError
            with self.assertRaises(BrokenPipeError):
                keyboard.tap(ord("!"))
            self.assertEqual(self.os.write.call_count, 2)
            self.ioctl.assert_called_with(41, 0x5502)
            self.os.close.assert_called_once_with(41)
            with self.assertRaises(RuntimeError):
                keyboard.tap(32)
        self.os.close.assert_called_once_with(41)
