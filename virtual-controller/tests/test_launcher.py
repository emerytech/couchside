# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the real launcher callbacks with a synchronous, display-free GTK stub."""
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from py_modules import launcher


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
