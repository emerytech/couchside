# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the real launcher callbacks with a synchronous, display-free GTK stub."""
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from py_modules import launcher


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
        glib = Mock()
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
        def session(stop, update, transport):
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

    def test_disconnect_keeps_restore_error(self):
        def session(stop, update, transport):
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
        def session(stop, update, transport):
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

        def session(stop, update, transport):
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
            def session(stop, update, transport):
                if cancel:
                    self.key(self.keys.KEY_Return)
                raise ConnectionAbortedError("Connection aborted")

            self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
            launcher.run("box", session, handheld_name="Legion Go")
            self.assertEqual(self.snapshot(), {} if cancel else
                             dict(phase="error", error="Connection aborted"))
