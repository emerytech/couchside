"""Linux controller capture tests. No devices, D-Bus or Steam required."""
import fcntl
import os
import queue
import subprocess
import sys
import struct
import tempfile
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


class GamescopeFocusTests(unittest.TestCase):
    app = b"GAMESCOPE_FOCUSED_APP(CARDINAL) = 2451676728\n"
    window = b"GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 6291459\n"
    internal = b"GAMESCOPE_DISPLAY_IS_EXTERNAL(CARDINAL) = 0\n"
    snapshot = app + window + internal

    def setUp(self):
        self.enterContext(patch.dict(os.environ, SteamAppId="2451676728"))
        self.spawn = self.enterContext(patch.object(subprocess, "Popen"))
        self.proc = self.spawn.return_value
        self.proc.poll.return_value = None
        reader, writer = os.pipe()
        self.proc.stdout = self.enterContext(os.fdopen(reader, "rb"))
        self.pipe = self.enterContext(os.fdopen(writer, "wb", buffering=0))

    def guard(self):
        guard = L.GamescopeFocus.open(6291459)
        self.addCleanup(guard.close)
        self.assertFalse(os.get_blocking(self.proc.stdout.fileno()))
        return guard

    def test_requires_real_window_and_steam_app(self):
        for xid in (None, True, "6291459", 1.0, 0, -1, 2**32):
            self.assertIsNone(L.GamescopeFocus.open(xid))
        for app in ("", "0", "00", "-10", "1\n", " 1", "3.2", "4294967296", "１"):
            os.environ["SteamAppId"] = app
            self.assertIsNone(L.GamescopeFocus.open(6291459))
        del os.environ["SteamAppId"]
        self.assertIsNone(L.GamescopeFocus.open(6291459))
        self.spawn.assert_not_called()

    def test_partial_snapshot_overlay_window_change_and_docking(self):
        guard = self.guard()
        self.spawn.assert_called_once_with(
            ["/usr/bin/xprop", "-display", ":0", "-spy", "-root", "GAMESCOPE_FOCUSED_APP",
             "GAMESCOPE_FOCUSED_WINDOW", "GAMESCOPE_DISPLAY_IS_EXTERNAL"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.assertFalse(guard.active())
        self.pipe.write(self.app + self.window + self.internal[:-1])
        self.assertFalse(guard.active())
        self.pipe.write(b"\n")
        self.assertTrue(guard.active())
        self.assertTrue(guard.active())
        for prop, other in ((self.app, b"769"), (self.window, b"62914590"),
                            (self.internal, b"1"), (self.internal, b"0, 1")):
            change = prop.split(b" = ")[0] + b" = " + other + b"\n"
            self.pipe.write(change)
            self.assertFalse(guard.active())
            self.assertFalse(guard.active())
            self.pipe.write(prop)
            self.assertTrue(guard.active())
        self.pipe.write(b"GAMESCOPE_FOCUSED_WINDOW:  not found.\n" + self.window)
        self.assertFalse(guard.active())  # Never carry a gesture across an overlay.
        self.assertTrue(guard.active())
        self.pipe.write(self.app[:10])
        self.assertFalse(guard.active())  # A pending change invalidates the prior snapshot.
        self.pipe.write(self.app[10:])
        self.assertTrue(guard.active())

    def test_eof_and_cleanup_are_safe_even_with_buffered_values(self):
        guard = self.guard()
        self.pipe.write(self.snapshot)
        self.pipe.close()
        self.assertFalse(guard.active())
        self.proc.wait.side_effect = [subprocess.TimeoutExpired("xprop", .2), 0]
        guard.close()
        guard.close()
        self.assertFalse(guard.active())
        self.assertTrue(self.proc.stdout.closed)
        self.proc.terminate.assert_called_once()
        self.proc.kill.assert_called_once()
        self.assertEqual(self.proc.wait.call_count, 2)

    def test_child_exit_stops_input(self):
        guard = self.guard()
        self.pipe.write(self.snapshot)
        self.assertTrue(guard.active())
        self.proc.poll.return_value = 1
        self.assertFalse(guard.active())
        guard.close()
        self.proc.terminate.assert_not_called()

    def test_missing_xprop_or_nonblocking_failure(self):
        with patch.object(os, "set_blocking", side_effect=OSError()):
            self.assertIsNone(L.GamescopeFocus.open(6291459))
        self.assertTrue(self.proc.stdout.closed)
        self.proc.terminate.assert_called_once()
        self.proc.wait.assert_called_once()
        self.spawn.side_effect = FileNotFoundError()
        self.assertIsNone(L.GamescopeFocus.open(6291459))


class ThumbScreenTests(unittest.TestCase):
    def setUp(self):
        self.model = self.enterContext(patch.object(L.handheld, "detect", return_value=PROFILES[1][0]))
        self.node = ("/dev/input/event86", (0x27C6, 0x0133, "GXTP6933:00 27C6:0133"),
                     "/sys/devices/platform/AMDI0010:03/i2c-2/i2c-GXTP6933:00/"
                     "0018:27C6:0133.0004/input/input11")
        self.events = self.enterContext(patch.object(L, "_events", return_value=[self.node]))
        self.open = self.enterContext(patch.object(os, "open", return_value=14))
        self.close = self.enterContext(patch.object(os, "close"))
        self.read = self.enterContext(patch.object(os, "read", side_effect=AssertionError))
        self.ioctl = self.enterContext(patch.object(L.fcntl, "ioctl", side_effect=self.query))
        self.info = {
            2: struct.pack("=4H", 0x18, 0x27C6, 0x0133, 1), 6: self.node[1][2].encode(),
            9: b"\x02", 0x23: (1 << 0x39).to_bytes(8, "little"),
            0x6F: struct.pack("=3i", 0, 0, 9), 0x75: struct.pack("=3i", 0, 0, 19200),
            0x76: struct.pack("=3i", 0, 0, 12000),
        }
        self.frames = []

    def query(self, fd, op, buf):
        self.assertEqual(fd, 14)
        self.assertEqual(op, 0x80004500 | len(buf) << 16 | (op & 255))  # only EVIOCG*
        if op == 0x802C450A:  # EVIOCGMTSLOTS for a panel with ten slots
            code, values = self.frames.pop(0) if self.frames else (0x39, [])
            self.assertEqual(struct.unpack_from("=I", buf)[0], code)
            struct.pack_into("=10i", buf, 4, *(values + [-1]*(10-len(values))))
        else:
            data = self.info[op & 255]
            buf[:len(data)] = data

    def test_two_independent_contacts_release_and_cleanup(self):
        panel = L.ThumbScreen.open()
        self.open.assert_called_once_with(self.node[0], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        ids = [0] + [-1]*8 + [123]
        self.frames = [(0x39, ids), (0x35, [4800] + [0]*8 + [19200]),
                       (0x36, [9000] + [0]*8 + [0]), (0x39, ids)]
        self.assertEqual(panel.points(), {0: (.25, .75), 123: (1., 0.)})
        self.assertEqual(panel.points(), {})
        self.read.assert_not_called()
        self.ioctl.side_effect = OSError("unplugged")
        with self.assertRaises(OSError):
            panel.points()
        panel.close()
        panel.close()
        self.close.assert_called_once_with(14)

    def test_mid_sample_release_and_slot_reuse_keep_only_stable_contacts(self):
        panel = L.ThumbScreen.open()
        self.frames = [(0x39, [1, 2, 3, 4]), (0x35, [24, 100, 9600, -40]),
                       (0x36, [15, 10, 12000, 40]), (0x39, [-1, 8, 3, 4])]
        self.assertEqual(panel.points(), {3: (.5, 1.)})
        panel.close()

    def test_only_one_builtin_go2_panel_is_eligible(self):
        self.model.return_value = PROFILES[0][0]
        self.assertIsNone(L.ThumbScreen.open())
        self.events.assert_not_called()
        self.model.return_value = PROFILES[1][0]
        for events in ([], [self.node, self.node], [(*self.node[:2], "/sys/devices/virtual/input/input7")]):
            self.events.return_value = events
            self.assertIsNone(L.ThumbScreen.open())
        self.open.assert_not_called()
        self.events.return_value = [self.node]
        self.open.side_effect = PermissionError()
        self.assertIsNone(L.ThumbScreen.open())
        self.close.assert_not_called()

    def test_recycled_node_invalid_capabilities_and_unavailable_slot_api(self):
        for code in self.info:
            with self.subTest(code=code), patch.dict(self.info, {code: b""}):
                self.assertIsNone(L.ThumbScreen.open())
        query = self.query
        def unsupported(fd, op, buf):
            if op == 0x802C450A:
                raise OSError("slots unavailable")
            query(fd, op, buf)
        self.ioctl.side_effect = unsupported
        self.assertIsNone(L.ThumbScreen.open())
        self.assertEqual(self.close.call_args_list, [call(14)]*(len(self.info)+1))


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
    def test_go2_guard_serializes_snapshot_capture_and_rollback_with_resume(self):
        profile, source = PROFILES[1]
        saved = ["keyboard", "mouse", "deck-uhid"]
        temporary = ["xbox-elite", "touchpad"]
        folder = self.enterContext(tempfile.TemporaryDirectory())
        local = os.path.join(folder, "targets.lock")
        real_open = os.open

        def open_lock(path, flags, mode):
            self.assertEqual(path, "/run/user/%d/couchside-go2-target.lock" % os.getuid())
            self.assertTrue(flags & os.O_NOFOLLOW)
            self.assertEqual(mode, 0o600)
            return real_open(local, flags, mode)

        self.enterContext(patch.object(L.os, "open", side_effect=open_lock))
        self.enterContext(patch.object(L.signal, "signal"))
        self.enterContext(patch.object(L.handheld, "detect", return_value=profile))
        self.enterContext(patch.object(L, "_events", return_value=[]))
        self.enterContext(patch.object(L, "_props", return_value=(profile.composite, [HID])))
        self.enterContext(patch.object(L, "_source_id", return_value=source))
        self.enterContext(patch.object(L, "_targets", return_value=temporary))
        self.enterContext(patch.object(L, "_wait_targets"))
        peer = self.enterContext(open(local, "w"))

        def check_locked(*_):
            with self.assertRaises(BlockingIOError):
                fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return "owner", OBJ, [HID], saved

        def capture(*_):
            check_locked()
            raise RuntimeError("capture failed")

        with patch.object(L, "_snapshot", side_effect=check_locked) as snapshot, \
                patch.object(L, "_set_targets", side_effect=check_locked) as change, \
                patch.object(L, "_capture_paths", side_effect=capture):
            fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(RuntimeError, "Try again"):
                L._guard(OBJ)
            snapshot.assert_not_called()
            change.assert_not_called()

            fcntl.flock(peer, fcntl.LOCK_UN)
            with self.assertRaisesRegex(RuntimeError, "capture failed"):
                L._guard(OBJ)
            self.assertEqual(change.call_args_list, [
                call("owner", OBJ, temporary), call("owner", OBJ, saved)])
            fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_other_profiles_do_not_require_go2_lock(self):
        for profile, _ in PROFILES:
            if profile.key == "go2":
                continue
            with self.subTest(profile=profile.key), patch.object(L.signal, "signal"), \
                    patch.object(L.handheld, "detect", return_value=profile), \
                    patch.object(L, "_go2_target_lock") as lock, \
                    patch.object(L, "_snapshot", return_value=None) as snapshot:
                with self.assertRaisesRegex(RuntimeError, "unavailable"):
                    L._guard(OBJ)
                snapshot.assert_called_once_with(profile)
                lock.assert_not_called()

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

    def test_bazzite_saved_gamepad_target_is_restored_exactly(self):
        profile, source = PROFILES[1]
        for saved in (["ds5-edge","mouse","keyboard"], ["ds5"], ["hori-steam"],
                      ["keyboard","mouse","ds5-bt"], ["ds5","deck"], ["unknown"]):
            with self.subTest(targets=saved), \
                    patch.object(L, "_bus", side_effect=['{"data":[true]}','{"data":[":1.5"]}',OBJ]), \
                    patch.object(L, "_props", side_effect=[(profile.composite,[HID],0),(profile.composite,[HID])]), \
                    patch.object(L, "_targets", side_effect=[saved,["xbox-elite","touchpad"]]), \
                    patch.object(L, "_source_id", return_value=source), \
                    patch.object(L, "_set_targets") as change, patch.object(L, "_wait_targets"):
                if saved in (["ds5","deck"], ["unknown"]):
                    with self.assertRaises(RuntimeError):
                        L._snapshot(profile)
                    change.assert_not_called()
                else:
                    with L._temporary_targets(profile, L._snapshot(profile)):
                        pass
                    change.assert_called_with(":1.5", OBJ, saved)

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
