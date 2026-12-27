"""Linux controller capture tests. No devices, D-Bus or Steam required."""
import os
import queue
import subprocess
import sys
import struct
import threading
import time
import unittest
from contextlib import ExitStack, nullcontext
from types import SimpleNamespace
from unittest.mock import MagicMock, call, patch

import py_modules
from py_modules import legion as L
from py_modules.handheld import Profile


def pad_state(*keys):
    axes = {i: [0, -32768, 32767] for i in (0, 1, 3, 4)}
    axes.update({2: [0, 0, 255], 5: [0, 0, 255], 16: [0, -1, 1], 17: [0, -1, 1]})
    return SimpleNamespace(axes=axes, keys=sum(1 << k for k in keys), pump=lambda: None)


class EncodingTests(unittest.TestCase):
    def test_packet(self):
        pad = pad_state(0x130, 0x133, 0x13C, 0x13B, 0x2C5, 0x2C6, 0x136)
        pad.axes[0][0] = -32768
        pad.axes[1][0] = -32768
        pad.axes[2][0] = 255
        pad.axes[3][0] = 32767
        pad.axes[4][0] = 10000
        pad.axes[5] = [512, 0, 1023]
        pad.axes[16][0] = -1
        pad.axes[17][0] = 1
        touch = pad_state(0x14A, 0x110)
        touch.axes.update({0: [1024, 0, 1024], 1: [512, 0, 1024]})
        self.assertEqual(L._encode(pad, touch), struct.pack(
            "<I4hBB4hHH6h", 0x086B1545, -32768, 32767, 32767, -10000, 255, 128,
            0, 0, 32767, 0, 0, 32767, 0, 0, 0, 0, 0, 0))

    def test_select_start_and_xy(self):
        for key, mask in ((0x13A, 0x4000), (0x13B, 0x40), (0x133, 4), (0x134, 8)):
            self.assertEqual(L._encode(pad_state(key), None),
                             struct.pack("<I", mask) + bytes(34))

    def test_exit_chord_requires_continuous_hold(self):
        source = L.Pad("mock")
        source.pad = pad_state(0x13D, 0x13E)
        with patch.object(L.time, "monotonic", side_effect=[0, 1.5, 2, 3.99, 4]):
            source.read()
            source.pad.keys = 0
            self.assertEqual(source.read(), bytes(38))
            source.pad = pad_state(0x13D, 0x13E)
            source.read()
            source.read()
            with self.assertRaisesRegex(L.UserExit, "L3"):
                source.read()

    def test_three_view_clicks_in_one_read(self):
        def events(*times, code=0x13A):
            return b"".join(L._EVENT.pack(15, t, 1, code, value)
                            for t in times for value in (1, 2, 0))

        pad = L._Evdev.__new__(L._Evdev)
        pad.keys, pad.fd, pad.dropped = 0, 42, False
        pad.view_presses = L.deque(maxlen=3)
        data = events(0, 1, 2, code=0x13B) + events(0, 300000, 900001)
        with patch.object(os, "read", side_effect=[data, BlockingIOError(), events(950000)]):
            pad.pump()  # Start is separate, repeats ignored, View span exceeds 900 ms
            with self.assertRaisesRegex(L.UserExit, "View"):
                pad.pump()

    def test_evdev_snapshot_and_drop_recovery(self):
        def ioctl(fd, code, value):
            opcode = code & 0xFF
            if opcode == 2:
                value[:] = struct.pack("4H", 3, 0x045E, 0x0B00, 1)
            elif opcode == 6:
                value[:len(L._ELITE[2])] = L._ELITE[2].encode()
            elif 0x40 <= opcode < 0x80:
                value[:] = struct.pack("6i", *pad_state().axes[opcode - 0x40], 0, 0, 0)

        data = b"".join(L._EVENT.pack(0, 0, *ev) for ev in (
            (1, 0x131, 1), (0, 3, 0), (1, 0x136, 1), (0, 0, 0),
            (1, 0x130, 1), (3, 0, 2000), (0, 0, 0)))
        with patch.object(os, "open", return_value=22), patch.object(os, "close") as close, \
                patch.object(L.fcntl, "ioctl", side_effect=ioctl) as ioctl_mock, \
                patch.object(os, "read", side_effect=[data, BlockingIOError(), OSError()]):
            with self.assertRaisesRegex(RuntimeError, "disconnected"):
                with ExitStack() as stack:
                    source = L.Pad("mock")
                    source.pad = L._Evdev(stack, "/dev/input/event9")
                    ioctl_mock.assert_called_with(22, 0x40044590, 1)
                    self.assertEqual(source.read(), struct.pack("<Ih", 1, 2000) + bytes(32))
                    source.read()
            close.assert_called_once_with(22)

    def test_untrusted_path(self):
        with ExitStack() as stack, patch.object(os, "open") as opened:
            for path in ("/dev/input/event3/../../x", "/dev/input/event", "/tmp/file"):
                with self.assertRaises(RuntimeError):
                    L._Evdev(stack, path)
            opened.assert_not_called()


class RumbleTests(unittest.TestCase):
    def setUp(self):
        pad = pad_state()
        pad.fd = 10
        self.path = "/dev/input/event19"
        self.enterContext(patch.object(L, "_watch", return_value=nullcontext(
            (None, (self.path, None)))))
        self.enterContext(patch.object(L, "_Evdev", return_value=pad))
        self.open = self.enterContext(patch.object(os, "open", return_value=11))
        self.close = self.enterContext(patch.object(os, "close"))
        self.node = SimpleNamespace(st_ino=111, st_dev=1)
        self.stat = self.enterContext(patch.object(os, "fstat", return_value=self.node))
        self.caps = self.enterContext(patch.object(
            L, "_get", return_value=(1 << 0x50).to_bytes(16, "little")))
        self.uploads = []
        self.events = queue.Queue()

        def ioctl(fd, op, data):
            if op == 0x40304580:
                self.uploads.append(bytes(data))
                struct.pack_into("=h", data, 2, 7)

        def write(fd, data):
            self.events.put((fd, L._EVENT.unpack(data)))
            return len(data)

        self.ioctl = self.enterContext(patch.object(L.fcntl, "ioctl", side_effect=ioctl))
        self.write = self.enterContext(patch.object(os, "write", side_effect=write))

    def expect(self, value):
        self.assertEqual(self.events.get(timeout=1), (11, (0, 0, 0x15, 7, value)))

    def test_renews_effect_without_reupload_and_expires_without_updates(self):
        with L.Pad("mock") as pad:
            self.assertTrue(pad.rumble_available)
            self.caps.assert_called_once_with(10, 0x35, 16)
            self.open.assert_called_once_with(self.path, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW)
            self.assertTrue(pad.rumble(65535, 123))
            self.expect(1)
            time.sleep(.025)
            refresh = time.monotonic()
            pad.rumble(65535, 123)
            self.expect(1)
            self.expect(0)
            self.assertGreaterEqual(time.monotonic() - refresh, .09)
            self.assertEqual(self.uploads, [
                struct.pack("=HhHHHHHHHH", 0x50, -1, 0, 0, 0, 100, 0, 0, 0, 0) + bytes(28),
                struct.pack("=HhHHHHHHHH", 0x50, 7, 0, 0, 0, 100, 0, 0, 65535, 123)
                + bytes(28)])
            pad.rumble(0, 765)
            self.expect(1)
            self.assertEqual(struct.unpack_from("=h", self.uploads[-1], 2), (7,))
            pad.rumble(0, 0)
            self.expect(0)
            self.assertEqual(pad.read(), bytes(38))
            pad.rumble(123, 0)
            self.expect(1)
        self.expect(0)
        self.assertFalse(pad.rumble_available)
        self.ioctl.assert_called_with(11, 0x40044581, 7)
        self.close.assert_called_once_with(11)

    def test_silent_allocation_allows_a_short_first_pulse(self):
        # On the Legion the initial allocation can outlast a short pulse.
        allocated = threading.Event()
        original = self.ioctl.side_effect
        now = [1.]
        def warm_up(fd, op, data):
            original(fd, op, data)
            if op == L._EVIOCSFF and len(self.uploads) == 1:
                now[0] += .35
                allocated.set()
        self.ioctl.side_effect = warm_up
        with patch.object(L, "time", SimpleNamespace(monotonic=lambda: now[0])), L.Pad("mock") as pad:
            self.assertTrue(allocated.wait(1))
            self.assertEqual(struct.unpack_from("=HH", self.uploads[0], 16), (0, 0))
            self.assertTrue(self.events.empty())
            pad.rumble(20500, 14500)
            self.expect(1)
            self.assertEqual(struct.unpack_from("=h", self.uploads[1], 2), (7,))
            pad.rumble(0, 0)
            self.expect(0)

    def test_no_feedback_does_not_block_capture(self):
        self.caps.return_value = bytes(16)
        with L.Pad("mock") as pad:
            self.assertFalse(pad.rumble_available)
            self.assertFalse(pad.rumble(250, 100))
            self.assertEqual(pad.read(), bytes(38))
        self.open.assert_not_called()
        self.caps.return_value = (1 << 0x50).to_bytes(16, "little")
        self.open.side_effect = PermissionError()
        with L.Pad("mock") as pad:
            self.assertFalse(pad.rumble_available)
            self.assertEqual(pad.read(), bytes(38))
        self.open.side_effect = None
        self.stat.side_effect = [self.node, SimpleNamespace(st_ino=112, st_dev=1)]
        with L.Pad("mock") as pad:
            self.assertFalse(pad.rumble_available)
            self.assertEqual(pad.read(), bytes(38))
        self.close.assert_called_once_with(11)
        self.write.assert_not_called()

    def test_upload_failure_disables_only_rumble(self):
        self.ioctl.side_effect = OSError()
        with L.Pad("mock") as pad:
            pad.rumble(1, 2)
            pad._rumble.thread.join(1)
            self.assertFalse(pad.rumble_available)
            self.assertFalse(pad.rumble(3, 4))
            self.assertEqual(pad.read(), bytes(38))
        self.write.assert_not_called()
        self.close.assert_called_once_with(11)

    def test_blocked_upload_never_plays_superseded_levels(self):
        entered, resume = threading.Event(), threading.Event()
        upload = self.ioctl.side_effect

        def block(*args):
            entered.set()
            resume.wait(1)
            upload(*args)

        self.ioctl.side_effect = block
        with L.Pad("mock") as pad:
            pad.rumble(10, 11)
            self.assertTrue(entered.wait(1))
            self.assertEqual(pad.read(), bytes(38))
            pad.rumble(20, 21)
            pad.rumble(30, 31)
            resume.set()
            self.expect(1)
            self.assertEqual([struct.unpack_from("=HH", u, 16) for u in self.uploads],
                             [(0, 0), (30, 31)])
        self.expect(0)
        self.assertTrue(self.events.empty())

    def test_continuous_changes_do_not_starve_playback_and_stop_wins(self):
        # Simulate a fresh update 13 ms into every 18 ms driver upload.
        upload = self.ioctl.side_effect
        now = 1.0

        def changing(fd, op, data):
            nonlocal now
            upload(fd, op, data)
            if op == 0x40304580 and len(self.uploads) > 1:
                now += .013
                pad.rumble(len(self.uploads) if len(self.uploads) < 7 else 0, 0)
                now += .005

        self.ioctl.side_effect = changing
        with patch.object(L, "time", SimpleNamespace(monotonic=lambda: now)), L.Pad("mock") as pad:
            pad.rumble(1, 0)
            self.expect(1)
            self.expect(1)
            self.expect(0)  # Stop received during the sixth upload.
            self.assertEqual(len(self.uploads), 7)
        self.expect(0)
        self.assertTrue(self.events.empty())

    def test_slow_upload_cannot_restart_expired_effect(self):
        checked = threading.Event()

        def now():
            if len(self.uploads) > 1:
                checked.set()
                return 1.2
            return 1.0

        with patch.object(L, "time", SimpleNamespace(monotonic=now)), L.Pad("mock") as pad:
            pad.rumble(100, 200)
            self.assertTrue(checked.wait(1))
        self.expect(0)
        self.assertTrue(self.events.empty())


PROFILES = [
    (Profile("go", "Legion Go", "Lenovo Legion Go", True), (0x17EF, 0x6182)),
    (Profile("go2", "Legion Go 2", "Lenovo Legion Go 2", True), (0x17EF, 0x61EB)),
    (Profile("gos", "Legion Go S", "Lenovo Legion Go S", False), (0x1A86, 0xE310)),
    (Profile("ally", "ROG Ally", "ASUS ROG Ally", False), (0x0B05, 0x1ABE)),
    (Profile("allyx", "ROG Ally X", "ASUS ROG Ally X", False), (0x0B05, 0x1B4C)),
    (Profile("deck", "Steam Deck", "Steam Deck", True), (0x28DE, 0x1205)),
]
OBJ = "/org/shadowblip/InputPlumber/CompositeDevice0"
HID = "/dev/hidraw5"
ELITE = ("/dev/input/event19", L._ELITE, "/sys/devices/virtual/input/input150")
TOUCH = ("/dev/input/event18", L._TOUCH, "/sys/devices/virtual/input/input149")


class GuardTests(unittest.TestCase):
    def test_isolated_guard_import_without_pythonpath(self):
        cmd = "import runpy, sys; assert runpy.run_path(sys.argv[1])['handheld'].detect"
        subprocess.run([sys.executable, "-IB", "-c", cmd, L.__file__], check=True)

    def test_steam_os_snapshot(self):
        for profile, source in PROFILES:
            def bus(op, *args):
                if op == "call":
                    if "NameHasOwner" in args:
                        return '{"data":[true]}'
                    return '{"data":[":1.5"]}'
                if op == "tree":
                    return OBJ + "\n/other"
                if args[-1] == "InterceptMode":
                    return L.json.dumps({"data": profile.composite}) + (
                        '\n{"data":["/dev/hidraw5"]}\n{"data":0}')
                if args[-1] == "TargetDevices":
                    return '{"data":["mouse0","keyboard0","gamepad1"]}'
                return '{"data":"%s"}' % dict(mouse0="mouse", keyboard0="keyboard",
                                              gamepad1="deck-uhid")[args[1]]

            with self.subTest(key=profile.key), patch.object(L, "_bus", side_effect=bus), \
                    patch.object(L.handheld, "detect", return_value=profile), \
                    patch.object(L, "_source_id", return_value=source):
                self.assertEqual(L._snapshot(profile),
                                 (":1.5", OBJ, [HID], ["mouse", "keyboard", "deck-uhid"]))
                self.assertEqual(L.devices(), [{"path": OBJ, "name": profile.name}])

    def test_unsupported_host_cannot_take_a_virtual_pad(self):
        with patch.object(L.handheld, "detect", return_value=None), patch.object(L, "_bus") as bus:
            self.assertEqual(L.devices(), [])
            bus.assert_not_called()

    def test_external_controller_and_wrong_source(self):
        profile, _ = PROFILES[1]
        for name, expected in (("Xbox Wireless Controller", False), (profile.composite, True)):
            with patch.object(L, "_bus", side_effect=['{"data":[true]}', '{"data":[":1.5"]}', OBJ]), \
                    patch.object(L, "_props", return_value=(name, [HID], 0)), \
                    patch.object(L, "_targets", return_value=["xbox-elite"]), \
                    patch.object(L, "_source_id", return_value=(0x045E, 0x0B00)):
                if expected:
                    with self.assertRaises(RuntimeError):
                        L._snapshot(profile)
                else:
                    self.assertIsNone(L._snapshot(profile))

    def test_unmanaged_deck_and_only_deck_dispatches_directly(self):
        deck = MagicMock()
        deck.devices.return_value = [{"path": HID, "name": "Steam Deck"}]
        with patch.object(py_modules, "deck", deck, create=True), \
                patch.object(L, "_bus", return_value='{"data":[false]}'), \
                patch.object(L.handheld, "detect", return_value=PROFILES[-1][0]) as model:
            items = L.devices()
            self.assertEqual(items, [{"path": "deck:" + HID, "name": "Steam Deck"}])
            with L.Pad(items[0]["path"]) as source:
                self.assertIs(source, deck.Pad.return_value.__enter__.return_value)
            deck.Pad.assert_called_once_with(HID)
            deck.Pad.return_value.__exit__.assert_called_once()
            model.return_value = PROFILES[0][0]
            self.assertEqual(L.devices(), [])
            with self.assertRaises(RuntimeError):
                with L.Pad("deck:" + HID):
                    self.fail("Untrusted direct capture")

    def test_restore_on_failure_for_each_profile(self):
        saved = ["keyboard", "deck-uhid", "mouse"]
        for profile, source in PROFILES:
            temporary = ["xbox-elite", "touchpad"] if profile.touchpad else ["xbox-elite"]
            snapshot = ("owner", OBJ, [HID], saved)
            with self.subTest(key=profile.key), \
                    patch.object(L, "_props", return_value=(profile.composite, [HID])), \
                    patch.object(L, "_source_id", return_value=source), \
                    patch.object(L, "_targets", return_value=temporary), \
                    patch.object(L, "_set_targets") as change, patch.object(L, "_wait_targets") as wait:
                with self.assertRaisesRegex(RuntimeError, "lost"):
                    with L._temporary_targets(profile, snapshot):
                        raise RuntimeError("lost")
                expected = [call("owner", OBJ, temporary), call("owner", OBJ, saved)]
                self.assertEqual(change.call_args_list, expected)
                self.assertEqual(wait.call_args_list, expected)

    def test_matching_outputs_reused_without_writing(self):
        for profile, _ in PROFILES:
            targets = ["touchpad", "xbox-elite"] if profile.touchpad else ["xbox-elite"]
            with self.subTest(key=profile.key), patch.object(L, "_set_targets") as change, \
                    patch.object(L, "_events", return_value=[ELITE, TOUCH]), \
                    patch.object(os, "access", return_value=True):
                with L._temporary_targets(profile, ("owner", OBJ, [HID], targets)):
                    paths = L._capture_paths(profile, targets, {ELITE[2], TOUCH[2]})
                    self.assertEqual(paths, [ELITE[0], TOUCH[0] if profile.touchpad else None])
                change.assert_not_called()

    def test_go_s_suppresses_local_cursor_and_restores(self):
        profile, source = PROFILES[2]
        saved = ["xbox-elite", "mouse", "keyboard"]
        with patch.object(L, "_props", return_value=(profile.composite, [HID])), \
                patch.object(L, "_source_id", return_value=source), \
                patch.object(L, "_targets", return_value=["xbox-elite"]), \
                patch.object(L, "_set_targets") as change, patch.object(L, "_wait_targets"), \
                patch.object(L, "_events", return_value=[ELITE]), \
                patch.object(os, "access", return_value=True):
            with L._temporary_targets(profile, ("owner", OBJ, [HID], saved)):
                self.assertEqual(L._capture_paths(profile, saved, {ELITE[2]}), [ELITE[0], None])
            self.assertEqual(change.call_args_list, [call("owner", OBJ, ["xbox-elite"]),
                                                      call("owner", OBJ, saved)])

    def test_new_target_must_be_new_and_unambiguous(self):
        profile, _ = PROFILES[3]
        other = ("/dev/input/event10", L._ELITE, "/sys/devices/virtual/input/input100")
        physical = ("/dev/input/event11", L._ELITE, "/sys/devices/pci0000:00/input/input101")
        with patch.object(L, "_events", return_value=[other, physical]) as events, \
                patch.object(os, "access", return_value=True):
            self.assertIsNone(L._capture_paths(profile, ["deck-uhid"], {other[2]}))
            self.assertIsNone(L._capture_paths(profile, ["xbox-elite"], {ELITE[2]}))
            events.return_value.append(ELITE)
            self.assertEqual(L._capture_paths(profile, ["deck-uhid"], {other[2]}), [ELITE[0], None])
            with self.assertRaisesRegex(RuntimeError, "Multiple virtual"):
                L._capture_paths(profile, ["xbox-elite"], {other[2], ELITE[2]})


if __name__ == "__main__":
    unittest.main()
