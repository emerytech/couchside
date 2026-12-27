# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the real launcher callbacks with a synchronous, display-free GTK stub."""
import math
import struct
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from py_modules import launcher


def pad_point(side, x=0, y=0):
    """Forward transform for a point in the controller illustration."""
    cx, angle = (306, .154) if side == "l" else (654, -.154)
    co, si = math.cos(angle), math.sin(angle)
    return (889 + .57*(cx-480 + co*x - si*y), 144 + .57*(390 + si*x + co*y))


class TouchPadTests(unittest.TestCase):
    def setUp(self):
        self.pads = launcher.TouchPads()
        self.clock = self.enterContext(patch.object(launcher.time, "monotonic", return_value=1.))

    def test_simultaneous_rotated_pads_dont_change_other_inputs(self):
        original = struct.pack("<I4hBB4hHH6h", 0x8001, 1, -2, -3, 4, 100, 254,
                               0, 0, 0, 0, 0, 0, 6, 7, -8, 9, 10, 11)
        self.assertIs(self.pads.apply(original), original)
        self.pads.gesture(1, "begin", *pad_point("l", -47, 47))
        self.pads.gesture(2, "begin", *pad_point("r", 47, -47))
        self.pads.gesture(3, "begin", *pad_point("l"))  # occupied
        data = self.pads.apply(original)
        self.assertEqual(struct.unpack_from("<I", data)[0], 0x02208001)
        self.assertEqual(struct.unpack_from("<4hHH", data, 14),
                         (-16384, -16384, 16384, 16384, 8192, 8192))
        self.assertEqual(data[4:14], original[4:14])
        self.assertEqual(data[26:], original[26:])
        self.pads.gesture(1, "update", *pad_point("l", 150, 120))
        self.pads.gesture(2, "cancel", *pad_point("r"))
        self.assertEqual(struct.unpack_from("<4hHH", self.pads.apply(original), 14),
                         (32767, -32768, 0, 0, 8192, 0))
        self.pads.gesture(1, "end", *pad_point("l", -47, 47))
        self.assertIs(self.pads.apply(original), original)  # a drag never clicks

    def test_tap_click_and_safety_timeouts(self):
        point = pad_point("l")
        self.pads.gesture(1, "begin", *pad_point("l", 90, 90))  # outside rounded corner
        self.assertFalse(self.pads.active())
        self.pads.gesture(1, "begin", *point)
        self.pads.gesture(1, "end", *point)
        self.clock.return_value = 1.050
        data = self.pads.apply(bytes(38))
        self.assertEqual(struct.unpack_from("<I", data)[0], 0x06000000)
        self.assertEqual(struct.unpack_from("<H", data, 22)[0], 32767)
        self.clock.return_value = 1.070
        self.assertFalse(self.pads.active())
        self.assertEqual(self.pads.apply(bytes(38)), bytes(38))
        self.pads.gesture(1, "begin", *point)
        self.clock.return_value = 1.500
        self.pads.gesture(1, "end", *point)
        self.assertFalse(self.pads.active())  # a hold doesn't click
        self.pads.gesture(1, "begin", *point)
        self.clock.return_value = 12
        self.assertEqual(self.pads.apply(bytes(38)), bytes(38))  # lost release

    def test_physical_touch_pressure_and_click_each_win_on_their_side(self):
        self.pads.gesture(1, "begin", *pad_point("r"))
        for buttons, pressure in ((0x200000,0), (0x400000,0), (0,1234)):
            with self.subTest(buttons=buttons, pressure=pressure):
                data = struct.pack("<I14xhh2xH12x", buttons, 123, -456, pressure)
                self.assertIs(self.pads.apply(data), data)
        self.pads.gesture(2, "begin", *pad_point("l"))
        self.assertEqual(self.pads.apply(data)[18:22], data[18:22])
        self.assertEqual(struct.unpack_from("<I", self.pads.apply(data))[0], 0x02000000)


class DiagramTests(unittest.TestCase):
    def test_saved_mode_selects_the_same_layout_idle_and_live(self):
        for output, layout in (("steam", "_steam_controller"), ("standard", "_gamepad")):
            for phase in ("idle", "live"):
                canvas = Mock()
                canvas.text_extents.return_value = (0,) * 6
                state = dict(phase=phase, buttons=1)
                with self.subTest(output=output, phase=phase), patch.object(launcher, layout) as draw:
                    launcher._draw(canvas, 1280, 800, "box", state, handheld_name="Legion Go 2",
                                   output=output)
                    draw.assert_called_once()
                    self.assertIs(draw.call_args.args[1], state)

    def test_touch_marker_follows_the_correct_pad_and_inverts_y(self):
        for side, touch in (("l", 0x02000000), ("r", 0x00200000)):
            for clicking in (False, True):
                canvas = Mock()
                keys = touch | (touch << 1 if clicking else 0)
                state = {"buttons": keys, side+"px": 16384, side+"py": 8192,
                         side+"p_pressure": 32767}
                launcher._steam_trackpad(canvas, state, "l" if side == "r" else "r")
                canvas.circle.assert_not_called()
                launcher._steam_trackpad(canvas, state, side)
                tint = launcher.GREEN if clicking else launcher.BLUE
                self.assertEqual(canvas.circle.call_args_list[0].args, (35,-17.5,21,None,tint,3))
                self.assertEqual(canvas.circle.call_args.args, (35,-17.5,9,tint,launcher.DEEP,2))

    def test_hidden_button_labels_follow_the_corresponding_control(self):
        for name, value in (("LB",0x80000), ("RB",0x200), ("L4",0x20000), ("R4",0x80),
                            ("L5",0x40000), ("R5",0x100), ("LT",0), ("RT",0)):
            with self.subTest(name=name):
                canvas = Mock()
                state = dict(buttons=value, lt=128 if name=="LT" else 0, rt=64 if name=="RT" else 0)
                launcher._steam_shell(canvas, state)
                canvas.text.assert_called_once()
                self.assertEqual(canvas.text.call_args.args[2], name)

    @unittest.skipIf(launcher.cairo is None, "Real Cairo surface required")
    def test_input_can_change_each_control_and_return_to_neutral(self):
        cairo = launcher.cairo
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 640, 400)
        context = cairo.Context(surface)
        def render(**inputs):
            launcher._draw(context, 640, 400, "box", dict(phase="live", **inputs),
                           handheld_name="Steam Deck OLED")
            surface.flush()
            return bytes(surface.get_data())
        neutral = render()
        for bit in range(28):
            with self.subTest(bit=bit):
                self.assertNotEqual(neutral, render(buttons=1 << bit))
        for axis in ("lx", "ly", "rx", "ry", "lt", "rt"):
            self.assertNotEqual(neutral, render(**{axis: 127 if axis.endswith("t") else -24576}))
        self.assertEqual(neutral, render())


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.handlers = {}
        self.window = Mock()
        self.window.connect.side_effect = self.handlers.__setitem__
        self.canvas = Mock()
        self.canvas.connect.side_effect = self.handlers.__setitem__
        self.canvas.get_allocated_width.return_value = 1280
        self.canvas.get_allocated_height.return_value = 720
        self.gtk = Mock()
        self.gtk.Window.return_value = self.window
        self.gtk.DrawingArea.return_value = self.canvas
        self.keys = Mock()
        self.glib = glib = Mock()
        glib.idle_add.side_effect = lambda callback, *args: callback(*args)
        repository = SimpleNamespace(Gtk=self.gtk, Gdk=self.keys, GLib=glib)
        self.enterContext(patch.dict(sys.modules, {"gi": Mock(), "gi.repository": repository}))
        self.art = self.enterContext(patch("py_modules.artwork.refresh"))
        self.draw = self.enterContext(patch.object(launcher, "_draw"))

        def immediate(target, args, daemon):
            return SimpleNamespace(start=lambda: target(*args))
        self.enterContext(patch.object(launcher.threading, "Thread", immediate))

    def key(self, value, release=True):
        event = SimpleNamespace(keyval=value)
        self.handlers["key-press-event"](self.window, event)
        if release:
            self.handlers["key-release-event"](self.window, event)

    def click(self, target):
        event = SimpleNamespace(button=1, x=target[0]+10, y=target[1]+10)
        self.handlers["button-press-event"](self.canvas, event)

    def snapshot(self):
        self.handlers["draw"](self.canvas, None)
        return self.draw.call_args.args[4]

    def test_steam_art_and_scaled_touch_controls_on_a_16_by_10_screen(self):
        self.canvas.get_allocated_width.return_value = 1920
        self.canvas.get_allocated_height.return_value = 1200
        def tap(target):
            x, y, width, height = target
            event = SimpleNamespace(button=1, x=1.5*(x+width/2), y=60+1.5*(y+height/2))
            self.assertTrue(self.handlers["button-press-event"](self.canvas, event))
        def session(stop, update, transport, pads):
            self.assertEqual(transport, "wifi")
            update(dict(phase="live", route="Ethernet"))
            self.assertEqual(self.snapshot()["route"], "Ethernet")
            tap(launcher.ACTION)
            self.assertTrue(stop.is_set())
        self.gtk.main.side_effect = lambda: tap(launcher.ACTION)
        start = Mock(side_effect=session)
        launcher.run("box", start, handheld_name="Legion Go 2")
        start.assert_called_once()
        self.assertEqual(self.snapshot(), {})
        self.art.assert_called_once_with()
        self.assertTrue(self.window.set_icon_from_file.call_args.args[0].endswith("/controller-icon.png"))
        tap(launcher.CLOSE)
        self.window.destroy.assert_called_once()

    def test_gtk_touch_pointer_and_cleanup(self):
        self.canvas.get_allocated_width.return_value = 1920
        self.canvas.get_allocated_height.return_value = 1200
        def event(side, event_type):
            x, y = pad_point(side)
            return SimpleNamespace(button=1, type=event_type, x=1.5*x, y=60+1.5*y,
                                   get_event_sequence=lambda: side)
        def touch(side, phase):
            self.handlers["touch-event"](self.canvas, event(side, phase))
        observed = []
        def session(stop, update, transport, pads):
            def record():
                observed.append(struct.unpack_from("<I", pads.apply(bytes(38)))[0])
            t = self.keys.EventType
            touch("l", t.TOUCH_BEGIN)
            record()  # connecting
            update(dict(phase="live"))
            touch("l", t.TOUCH_BEGIN)
            touch("r", t.TOUCH_BEGIN)
            record()
            touch("l", t.TOUCH_CANCEL)
            record()
            self.handlers["focus-out-event"](self.window, None)
            record()
            self.handlers["button-press-event"](self.canvas, event("l", t.BUTTON_PRESS))
            record()
            self.handlers["motion-notify-event"](self.canvas, event("r", t.MOTION_NOTIFY))
            self.handlers["button-release-event"](self.canvas, event("r", t.BUTTON_RELEASE))
            record()  # drag ending over another pad must release the original
            touch("r", t.TOUCH_BEGIN)
            update(dict(phase="switching"))
            record()
            update(dict(phase="live"))
            touch("l", t.TOUCH_BEGIN)
            self.key(self.keys.KEY_Return)
            record()
        self.gtk.main.side_effect = lambda: self.key(self.keys.KEY_Return)
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [0, 0x02200000, 0x00200000, 0, 0x02000000, 0, 0, 0])
        observed.clear()
        launcher.run("box", session, handheld_name="Legion Go 2", output="standard")
        self.assertEqual(observed, [0]*8)

    def test_auto_sleep_blacks_window_and_swallows_wake_tap(self):
        now = [100.]
        events = []
        def session(stop, update, transport, pads):
            refresh = self.glib.timeout_add.call_args.args[1]
            update(dict(phase="live", rumble_available=True))
            refresh()
            now[0] += 61
            refresh()
            now[0] += 1
            refresh()
            context = Mock()
            self.handlers["draw"](self.canvas, context)
            events.append(context.set_source_rgb.call_args.args)
            events.append(self.draw.call_count)
            self.canvas.queue_draw.reset_mock()
            update(dict(phase="live", buttons=1))
            refresh()
            events.append(self.canvas.queue_draw.call_count)
            self.click(launcher.ACTION)
            events.append(stop.is_set())
            events.append(self.snapshot()["buttons"])
            self.click(launcher.RUMBLE)
            events.append(pads.rumble_enabled)
            self.click(launcher.SLEEP)
            self.click((780, 356))
            events.append(pads.active())
            self.click(launcher.ACTION)
            events.append(stop.is_set())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(events, [(0,0,0), 0, 0, False, 1, False, False, True])
        self.assertEqual(self.snapshot(), {})

    def test_timer_choices_and_reconnect_wake(self):
        now = [100.]
        events = []
        def session(stop, update, transport, pads):
            refresh = self.glib.timeout_add.call_args.args[1]
            update(dict(phase="live"))
            for _ in range(2):
                self.click(launcher.AUTO_SLEEP)
                events.append(self.snapshot()["sleep_delay"])
            now[0] += 600
            refresh()
            self.click((780, 356))
            events.append(pads.active())
            self.click(launcher.SLEEP)
            events.append(pads.active())
            update(dict(phase="switching"))
            refresh()
            events.append(self.snapshot()["phase"])
            update(dict(phase="live"))
            self.click(launcher.ACTION)
            events.append(stop.is_set())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(events, [300, 0, True, False, "switching", True])

    def test_disconnect_keeps_restore_error(self):
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            self.click(launcher.ACTION)
            if stop.is_set():
                raise RuntimeError("Controller restore failed. Restart InputPlumber.")

        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(self.snapshot(), dict(phase="error",
                         error="Controller restore failed. Restart InputPlumber."))
        self.window.destroy.assert_not_called()

    def test_close_failure_keeps_recovery_visible_until_second_close(self):
        def session(stop, update, transport, pads):
            self.key(self.keys.KEY_Right)
            self.key(self.keys.KEY_Right)
            self.key(self.keys.KEY_KP_Enter)
            if stop.is_set():
                raise RuntimeError("Reboot to restore controls.")

        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Steam Deck OLED")
        self.assertEqual(self.snapshot()["error"], "Reboot to restore controls.")
        self.window.destroy.assert_not_called()
        self.click(launcher.CLOSE)
        self.window.destroy.assert_called_once()

    def test_keyboard_disconnect_and_autorepeat(self):
        seen = []

        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            self.key(self.keys.KEY_Return)  # repeat before first key release
            seen.append(stop.is_set())
            self.key(self.keys.KEY_space)
            seen.append(stop.is_set())

        self.gtk.main.side_effect = lambda: self.key(self.keys.KEY_Return, release=False)
        launcher.run("box", session, handheld_name="Steam Deck LCD")
        self.assertEqual(seen, [False, True])
        self.assertEqual(self.snapshot(), {})

    def test_cancelled_connection_is_quiet_but_unexpected_abort_is_visible(self):
        for cancel in (True, False):
            def session(stop, update, transport, pads):
                if cancel:
                    self.key(self.keys.KEY_Return)
                raise ConnectionAbortedError("Connection aborted")

            self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
            launcher.run("box", session, handheld_name="Legion Go")
            self.assertEqual(self.snapshot(), {} if cancel else
                             dict(phase="error", error="Connection aborted"))
