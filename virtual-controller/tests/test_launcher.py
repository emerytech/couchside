# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the real launcher callbacks with a synchronous, display-free GTK stub."""
import math
from pathlib import Path
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from py_modules import launcher


def pad_point(side, x=0, y=0):
    """Forward transform for a point in the controller illustration."""
    cx, angle = (306, .154) if side == "l" else (654, -.154)
    co, si = math.cos(angle), math.sin(angle)
    return (launcher._STEAM_X + launcher._STEAM_SCALE*(cx-480 + co*x - si*y),
            launcher._STEAM_Y + launcher._STEAM_SCALE*(390 + si*x + co*y))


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

    def test_thumb_pads_follow_screen_edges_including_letterbox_space(self):
        for width, height in ((1280, 720), (1920, 1200), (2560, 1080)):
            with self.subTest(width=width, height=height):
                scale, left, top = launcher._layout(width, height)
                corners = launcher._corner_pads(width, height)
                dx, dy, dw, dh = launcher.DISCONNECT
                for side in ("l", "r"):
                    x, y, w, h = corners[side]
                    self.assertEqual((w, h), (288, 288))
                    edge = left+x*scale if side == "l" else width-left-(x+w)*scale
                    self.assertAlmostEqual(edge, 16*scale)
                    self.assertAlmostEqual(height-top-(y+h)*scale, 16*scale)
                    self.assertTrue(x+w < dx or x > dx+dw or y+h < dy or y > dy+dh)

    def test_corner_gestures_lock_to_original_surface_and_respect_physical_pad(self):
        corners = launcher._corner_pads(1280, 720)
        self.pads.gesture(1, "begin", 88, 632, corners)
        self.pads.gesture(2, "begin", 1192, 488, corners)
        # A third finger on the diagram must not steal the left pad.
        self.pads.gesture(3, "begin", *pad_point("l"), corners)
        both = self.pads.apply(bytes(38))
        self.assertEqual(struct.unpack_from("<I", both)[0], 0x02200000)
        self.assertEqual(struct.unpack_from("<4hHH", both, 14),
                         (-16384, -16384, 16384, 16384, 8192, 8192))
        physical = struct.pack("<I14xhh2xH12x", 0x00200001, 333, -444, 1234)
        merged = self.pads.apply(physical)
        self.assertEqual(struct.unpack_from("<I", merged)[0], 0x02200001)
        self.assertEqual(struct.unpack_from("<4hHH", merged, 14),
                         (-16384, -16384, 333, -444, 8192, 1234))
        self.pads.gesture(2, "cancel", 1192, 488, corners)
        self.pads.gesture(1, "update", 1120, 560, corners)
        moved = self.pads.apply(bytes(38))
        self.assertEqual(struct.unpack_from("<I", moved)[0], 0x02000000)
        self.assertEqual(struct.unpack_from("<4hHH", moved, 14), (32767, 0, 0, 0, 8192, 0))
        self.pads.gesture(1, "end", 88, 632, corners)
        self.assertEqual(self.pads.apply(bytes(38)), bytes(38))

    def test_corner_tap_slop_uses_screen_units_and_drag_cannot_click(self):
        corners = launcher._corner_pads(1280, 720)
        self.pads.gesture(1, "begin", 160, 560, corners)
        self.pads.gesture(1, "end", 166, 560, corners)
        self.assertEqual(struct.unpack_from("<I", self.pads.apply(bytes(38)))[0], 0x06000000)
        self.clock.return_value += .070
        self.pads.gesture(2, "begin", 1120, 560, corners)
        self.pads.gesture(2, "update", 1106, 560, corners)
        self.pads.gesture(2, "end", 1120, 560, corners)
        self.assertEqual(self.pads.apply(bytes(38)), bytes(38))


class KeyboardTests(unittest.TestCase):
    def setUp(self):
        self.pads = launcher.TouchPads()
        self.tools = launcher._SecondScreen(self.pads)
        self.tools.show(1)
        self.clock = self.enterContext(patch.object(launcher.time, "monotonic", return_value=5.))

    def tap(self, label):
        bounds = next(b for b, text, *_ in self.tools.controls() if text == label)
        x, y, w, h = bounds
        self.tools.press(x+w/2, y+h/2)

    def test_complete_keyboard_and_one_shot_shift(self):
        codes = set()
        for shift in (True, False):
            for (x, y, w, h), label, code in launcher._typing_keys(shift):
                self.assertTrue(60 <= x and x+w <= 1221 and 210 <= y and y+h <= 700)
                if label != "Shift":
                    codes.add(code)
        self.assertEqual(codes, set(range(27,127)) | {8,9,13})
        for label in ("Shift", "T", "e", "s", "t"):
            self.tap(label)
        self.assertEqual([self.pads.take_key() for _ in range(5)], [84,101,115,116,0])
        self.tap("Enter")
        self.clock.return_value += .081
        self.assertEqual(self.pads.take_key(), 0)

    def test_shortcut_rebind_is_local_and_no_taps_survive_page_change(self):
        self.tools.show(2)
        self.tap("Map")
        self.assertEqual(self.pads.take_key(), ord("m"))
        for label in ("Edit keys", "Map", "p", "Done"):
            self.tap(label)
        self.assertEqual(self.pads.take_key(), 0)
        self.tap("Map")
        self.assertEqual(self.pads.take_key(), ord("p"))
        self.tap("Shooter")
        self.tap("Map")
        self.assertEqual(self.pads.take_key(), ord("m"))
        self.tap("Hotbar")
        self.tap("Slot 10")
        self.assertEqual(self.pads.take_key(), ord("0"))
        self.tap("Slot 1")
        self.tools.show(0)
        self.assertEqual(self.pads.take_key(), 0)

    @unittest.skipIf(launcher.cairo is None, "Real Cairo surface required")
    def test_overlay_pages_render_at_both_aspect_ratios(self):
        cairo = launcher.cairo
        for h in (720, 800):
            surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1280, h)
            context = cairo.Context(surface)
            frames = set()
            for page in (0,1,2):
                self.tools.show(page)
                launcher._draw(context, 1280, h, "box",
                               dict(phase="live", keyboard_available=True, second_screen=self.tools),
                               handheld_name="Legion Go 2")
                surface.flush()
                frames.add(bytes(surface.get_data()))
            self.assertEqual(len(frames), 3)


class BatteryTests(unittest.TestCase):
    def test_system_pack_only_skipping_peripherals_empty_bays_and_bad_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def pack(name, level, *extra):
                folder = root / name
                folder.mkdir(exist_ok=True)
                (folder / "uevent").write_text("\n".join(
                    "POWER_SUPPLY_" + line for line in ("TYPE=Battery", f"CAPACITY={level}", *extra)))
            self.assertIsNone(launcher._handheld_battery(root / "missing"))
            pack("0mouse", 3, "SCOPE=Device")
            pack("1bay", 0, "PRESENT=0")
            pack("2bad", "?")
            pack("3bad", 101)
            self.assertIsNone(launcher._handheld_battery(root))
            pack("BAT0", 48, "STATUS=Discharging")
            self.assertEqual(launcher._handheld_battery(root), (48, False))
            pack("BAT0", 0, "SCOPE=System", "STATUS=Charging")
            self.assertEqual(launcher._handheld_battery(root), (0, True))
            pack("BAT0", 100, "STATUS=Full")
            self.assertEqual(launcher._handheld_battery(root), (100, False))

    def test_online_adapter_shows_bolt_even_when_full_or_charge_limited(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            battery, adapter = root / "BAT0", root / "USB-C"
            battery.mkdir()
            adapter.mkdir()
            for pct, status in ((100, "Full"), (80, "Not charging"), (12, "Discharging")):
                (battery / "uevent").write_text(
                    f"POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS={status}\nPOWER_SUPPLY_CAPACITY={pct}")
                for kind, scope, online, bolt in (("Mains", "System", 1, True),
                                                   ("USB_PD", "System", 1, True),
                                                   ("USB_PD", "System", 2, True),
                                                   ("USB", "Device", 1, False),
                                                   ("Mains", "System", 0, False)):
                    (adapter / "uevent").write_text(
                        f"POWER_SUPPLY_TYPE={kind}\nPOWER_SUPPLY_SCOPE={scope}\nPOWER_SUPPLY_ONLINE={online}")
                    self.assertEqual(launcher._handheld_battery(root), (pct, bolt))

    def test_icon_and_percentage_share_color_even_when_charging(self):
        for level, expected in ((0, launcher.RED), (15, launcher.RED), (16, "facc15"),
                                (30, "facc15"), (31, launcher.GREEN), (100, launcher.GREEN)):
            for charging in (False, True):
                d = Mock()
                launcher._battery_indicator(d, level, charging)
                self.assertEqual(d.text.call_args.args[2:5], (f"{level}%", 21, expected))
                self.assertEqual(d.box.call_args_list[1].args[6], expected)
                self.assertEqual(d.path.called, charging)
                if charging:
                    self.assertEqual(d.path.call_args.args[1], expected)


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
        self.battery = self.enterContext(patch.object(launcher, "_handheld_battery", return_value=None))
        self.draw = self.enterContext(patch.object(launcher, "_draw"))
        self.panel = self.enterContext(patch("py_modules.legion.ThumbScreen.open", return_value=None))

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

    def _paired_pcs(self):
        from py_modules.receivers import Choices, PC
        pcs = Choices.__new__(Choices)
        pcs.items = [PC(Path("one"),"a","steam.local","Steam Machine","steam"),
                     PC(Path("two"),"b","living.local","Living Room","standard")]
        pcs.selected = pcs.default = 0
        self.enterContext(patch("py_modules.bluetooth_link.available", return_value=False))
        return pcs

    def _discovery(self, count=2):
        import py_modules
        from py_modules import pairing_ui as ui
        pcs = self._paired_pcs()
        pcs.root = Path("handheld")
        pcs.reload = Mock()
        discovery = Mock()
        discovery.discover.return_value = [
            SimpleNamespace(name=f"PC {n}", ip=f"192.168.1.{n+1}") for n in range(count)]
        pairing = Mock()
        pairing.RetryPin = type("RetryPin", (ValueError,), {})
        pairing.begin.return_value = SimpleNamespace(check="ABCD 1234")
        pairing.finish.return_value = "saved"
        for name, module in (("discovery", discovery), ("pairing", pairing)):
            self.enterContext(patch.object(py_modules, name, module, create=True))
        return pcs, ui, discovery, pairing

    def test_address_hint_labels_existing_pc_without_sending_input(self):
        pcs, ui, discovery, pairing = self._discovery()
        picker = ui.Picker(pcs, lambda fn, *args: fn(*args), Mock(), Mock())
        with patch("py_modules.link.read_hints", return_value=[{"address": "192.168.1.2"}]):
            picker.scan()
        draw = Mock()
        picker.draw(draw, Mock())
        labels = [call.args[2] for call in draw.text.call_args_list]
        self.assertEqual(labels.count("Pair"), 1)
        self.assertEqual(labels.count("Pair again"), 1)
        pairing.begin.assert_not_called()

    def test_no_pairing_scans_then_requires_explicit_code_and_connect(self):
        pcs, ui, discovery, pairing = self._discovery()
        paired, pcs.items = pcs.items[1], []
        def reload(_):
            pcs.items = [paired]
        pcs.reload.side_effect = reload
        launch = Mock()
        def test():
            picker = self.snapshot()["picker"]
            self.assertEqual(picker.page, "list")
            discovery.discover.assert_called_once_with()
            pairing.begin.assert_not_called()
            self.assertNotIn(ui.BACK, picker.targets())
            self.click(ui.ROWS[1])
            pairing.begin.assert_called_once_with(pcs.root, discovery.discover.return_value[1])
            self.assertEqual(picker.session.check, "ABCD 1234")
            for digit in "0129<34":
                self.click(next(b for b, key in ui.KEYS.items() if key == digit))
            self.click(ui.SUBMIT)
            pairing.finish.assert_not_called()
            self.click(next(b for b, key in ui.KEYS.items() if key == "5"))
            self.click(ui.SUBMIT)
            pairing.finish.assert_called_once_with(pairing.begin.return_value, "012345")
            pcs.reload.assert_called_once_with("saved")
            self.assertEqual(self.snapshot()["pc_name"], paired.name)
            self.assertEqual(self.draw.call_args.args[9], paired.output)
            self.assertFalse(picker.page or picker.value or picker.session)
            launch.assert_not_called()
            self.click(launcher.ACTION)
            launch.assert_called_once()
        self.gtk.main.side_effect = test
        launcher.run("", launch, handheld_name="Legion Go 2", choices=pcs)
        pairing.cancel.assert_not_called()

    def test_manual_entry_confirms_before_tv_and_pin_retry_preserves_default(self):
        pcs, ui, discovery, pairing = self._discovery(0)
        target = SimpleNamespace(name="Office", ip="192.168.1.55")
        discovery.manual.side_effect = [ValueError("Use a private IP."), target]
        pairing.finish.side_effect = [pairing.RetryPin("Incorrect PIN."), "saved"]
        self.keys.keyval_to_unicode.side_effect = lambda key: key
        pcs.reload.side_effect = lambda pin: setattr(pcs, "selected", 1)
        launch = Mock()
        def test():
            discovery.discover.assert_not_called()
            self.click(launcher.FIND)
            picker = self.snapshot()["picker"]
            self.click(ui.MANUAL)
            self.key(ord("9"))
            self.key(self.keys.KEY_Return)
            self.assertEqual(picker.error, "Use a private IP.")
            self.key(self.keys.KEY_BackSpace)
            for digit in target.ip:
                self.key(ord(digit))
            self.key(self.keys.KEY_Return)
            self.assertEqual(picker.results, [target])
            pairing.begin.assert_not_called()
            self.key(self.keys.KEY_Down)
            self.key(self.keys.KEY_Return)
            pairing.begin.assert_called_once_with(pcs.root, target)
            for digit in "012345":
                self.key(ord(digit))
            self.key(self.keys.KEY_Return)
            self.assertEqual((picker.page, picker.error, picker.value), ("pin", "Incorrect PIN.", ""))
            pcs.reload.assert_not_called()
            for digit in "543210":
                self.key(ord(digit))
            self.key(self.keys.KEY_Return)
            pcs.reload.assert_called_once_with("saved")
            self.assertEqual((pcs.selected, pcs.default), (1, 0))
            self.assertEqual(self.snapshot()["pc_name"], "Living Room")
        self.gtk.main.side_effect = test
        launcher.run("box", launch, handheld_name="Steam Deck LCD", choices=pcs)
        launch.assert_not_called()

    def test_close_after_wrong_pin_cancels_even_if_gtk_never_delivers_reply(self):
        pcs, ui, _, pairing = self._discovery()
        pending = []
        picker = ui.Picker(pcs, lambda fn, *args: pending.append((fn, args)), Mock(), Mock())
        session = picker.session = pairing.begin.return_value
        pairing.finish.side_effect = pairing.RetryPin("Incorrect PIN.")
        picker._request("saving", pairing.finish, session, "012345")
        self.assertEqual(len(pending), 1)
        pairing.cancel.assert_not_called()
        picker.close()
        pairing.cancel.assert_called_once_with(session)
        # A late callback must not cancel twice or reopen the PIN page.
        fn, args = pending.pop()
        self.assertFalse(fn(*args))
        self.assertEqual(picker.page, "")
        pairing.cancel.assert_called_once_with(session)
        pcs.reload.assert_not_called()

    def test_inflight_and_abandoned_tv_prompts_cannot_overwrite_selection(self):
        pcs, ui, discovery, pairing = self._discovery(4)
        launch = Mock()
        def test():
            self.click(launcher.FIND)
            picker = self.snapshot()["picker"]
            self.click(ui.MORE)
            self.click(ui.ROWS[1])
            pairing.begin.assert_not_called()
            complete = []
            immediate = self.glib.idle_add.side_effect
            self.glib.idle_add.side_effect = lambda callback, *args: complete.append((callback, args))
            self.click(ui.ROWS[0])
            self.assertEqual(picker.page, "request")
            pairing.begin.assert_called_once_with(pcs.root, discovery.discover.return_value[3])
            self.key(self.keys.KEY_Escape)
            self.assertEqual(picker.page, "list")
            self.glib.idle_add.side_effect = immediate
            for fn, args in complete:
                fn(*args)
            self.assertEqual(picker.page, "list")
            pairing.cancel.assert_called_once_with(pairing.begin.return_value)
            self.click(ui.REFRESH)
            self.click(ui.ROWS[0])
            self.assertEqual(picker.page, "pin")
            self.click(launcher.CLOSE)
            self.assertEqual(pairing.cancel.call_count, 2)
            self.window.destroy.assert_called_once()
        self.gtk.main.side_effect = test
        launcher.run("box", launch, handheld_name="Legion Go 2", choices=pcs)
        pcs.reload.assert_not_called()
        launch.assert_not_called()

    def test_discovery_unavailable_while_connecting_or_live(self):
        pcs, ui, discovery, pairing = self._discovery()
        def session(stop, update, transport, pads):
            self.click(launcher.FIND)
            self.assertNotIn("picker", self.snapshot())
            update(dict(phase="live"))
            self.assertNotIn("picker", self.snapshot())
            self.click(launcher.DISCONNECT)
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Steam Deck LCD", choices=pcs)
        self.assertNotIn("error", self.snapshot())
        discovery.discover.assert_not_called()
        pairing.begin.assert_not_called()

    def test_choosing_pc_changes_mode_and_destination_only_between_sessions(self):
        pcs = self._paired_pcs()
        seen = []
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            before = pcs.current
            self.click(launcher.PC_ROWS[0])
            self.assertIs(before, pcs.current)
            self.assertNotIn("choices", self.snapshot())
            seen.append((pcs.current.name, self.draw.call_args.args[3], self.draw.call_args.args[9]))
            self.click(launcher.DISCONNECT if pcs.current.output == "steam" else launcher.ACTION)
            self.assertTrue(stop.is_set())
        def exercise():
            self.click(launcher.PC_ROWS[1])
            self.assertEqual(pcs.selected, 1)
            self.assertFalse(seen)
            self.click(launcher.ACTION)
            self.assertIs(self.snapshot()["choices"], pcs)
            self.click(launcher.PC_ROWS[0])
            self.click(launcher.ACTION)
        self.gtk.main.side_effect = exercise
        launcher.run("box", session, handheld_name="Legion Go 2", choices=pcs)
        self.assertEqual(seen,[("Living Room","Living Room","standard"),
                               ("Steam Machine","Steam Machine","steam")])
        self.assertEqual(pcs.default, 0)
        self.assertNotIn("error", self.snapshot())

    def test_legion_panel_tap_selects_without_connecting_or_changing_default(self):
        pcs = self._paired_pcs()
        guard, panel, poll = self._direct_screen()
        def test():
            poll({})
            poll({1:(.20,380/800), 2:(.21,485/800)})
            self.assertEqual((pcs.selected, pcs.default), (1,0))
            poll({})
            poll({3:(.20,284/800)})
            self.assertEqual((pcs.selected, pcs.default), (0,0))
        self.gtk.main.side_effect = test
        launch = Mock()
        launcher.run("box", launch, handheld_name="Legion Go 2", choices=pcs)
        launch.assert_not_called()

    def test_keyboard_navigation_default_button_and_additional_pc_page(self):
        pcs = self._paired_pcs()
        pcs.items.append(SimpleNamespace(name="Office", folder=Path("third"),
                                         host="desk.local", output="steam"))
        pcs.make_default = Mock()
        def test():
            for _ in range(3):
                self.key(self.keys.KEY_Down)
            self.key(self.keys.KEY_Return)
            self.assertEqual(pcs.selected, 1)
            pcs.make_default.assert_not_called()
            self.click(launcher.PC_DEFAULT)
            pcs.make_default.assert_called_once_with()
            self.click(launcher.PC_MORE)
            self.assertEqual(pcs.selected, 2)
            self.click(launcher.PC_ROWS[1])
            self.assertEqual(pcs.selected, 2)
            self.click(launcher.PC_MORE)
            self.assertEqual(pcs.selected, 0)
        self.gtk.main.side_effect = test
        launch = Mock()
        launcher.run("box", launch, handheld_name="Legion Go 2", choices=pcs)
        launch.assert_not_called()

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
            self.assertFalse(stop.is_set())  # old Connect area is no longer a button
            tap(launcher.DISCONNECT)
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

    def test_scaled_gtk_corners_drag_over_disconnect_and_wake_without_click(self):
        self.canvas.get_allocated_width.return_value = 1920
        self.canvas.get_allocated_height.return_value = 1200
        t = self.keys.EventType
        def touch(sequence, kind, x, y):
            event = SimpleNamespace(type=kind, x=x, y=y, get_event_sequence=lambda: sequence)
            self.handlers["touch-event"](self.canvas, event)
        left, right = (240, 960), (1680, 960)
        def session(stop, update, transport, pads):
            touch(1, t.TOUCH_BEGIN, *left)
            self.assertFalse(pads.active())
            update(dict(phase="live"))
            touch(2, t.TOUCH_BEGIN, *left)
            touch(3, t.TOUCH_BEGIN, *right)
            data = pads.apply(bytes(38))
            self.assertEqual(struct.unpack_from("<I", data)[0], 0x02200000)
            self.assertEqual(struct.unpack_from("<4hHH", data, 14), (0, 0, 0, 0, 8192, 8192))
            touch(3, t.TOUCH_CANCEL, *right)
            x, y, w, h = launcher.DISCONNECT
            target = (1.5*(x+w/2), 60+1.5*(y+h/2))
            touch(2, t.TOUCH_UPDATE, *target)
            touch(2, t.TOUCH_END, *target)
            self.assertFalse(stop.is_set())
            self.assertFalse(pads.active())
            # A tap in the old Disconnect rectangle now belongs to the left pad.
            touch(4, t.TOUCH_BEGIN, 210, 780)
            self.assertFalse(stop.is_set())
            self.assertTrue(pads.active())
            touch(4, t.TOUCH_CANCEL, 210, 780)
            touch(5, t.TOUCH_BEGIN, 1500, 145)
            touch(5, t.TOUCH_END, 1500, 145)
            touch(6, t.TOUCH_BEGIN, *right)
            touch(6, t.TOUCH_END, *right)
            self.assertEqual(pads.apply(bytes(38)), bytes(38))
            touch(7, t.TOUCH_BEGIN, *right)
            touch(7, t.TOUCH_END, *right)
            self.assertEqual(struct.unpack_from("<I", pads.apply(bytes(38)))[0], 0x00600000)
            update(dict(phase="switching"))
            touch(8, t.TOUCH_BEGIN, *right)
            self.assertFalse(pads.active())
            update(dict(phase="live"))
            touch(9, t.TOUCH_BEGIN, *target)
            self.assertTrue(stop.is_set())
        self.gtk.main.side_effect = lambda: self.key(self.keys.KEY_Return)
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(self.snapshot(), {})

    def test_standard_gamepad_keeps_original_disconnect_and_ignores_corners(self):
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            for point in ((150, 550), (1110, 550)):
                self.click(point)
                self.assertFalse(pads.active())
                self.assertFalse(stop.is_set())
            self.click(launcher.ACTION)
            self.assertTrue(stop.is_set())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Legion Go 2", output="standard")
        self.assertEqual(self.snapshot(), {})

    def test_battery_refresh_is_throttled_and_does_not_wake_oled(self):
        observed = []
        now = [1.]
        self.battery.side_effect = [(31, False), (30, True), None]
        def session(stop, update, transport, pads):
            refresh = self.glib.timeout_add.call_args.args[1]
            update(dict(phase="live", rumble_available=True))
            for t in (1, 5, 6):
                now[0] = t
                refresh()
                self.snapshot()
                observed.append(self.draw.call_args.kwargs["battery"])
            self.click(launcher.SLEEP)
            now[0] = 60
            refresh()
            observed.append(self.battery.call_count)
            self.click((150, 550))
            refresh()
            self.snapshot()
            observed.append(self.draw.call_args.kwargs["battery"])
            self.click(launcher.DISCONNECT)
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [(31, False), (31, False), (30, True), 2, None])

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
            self.click(launcher.DISCONNECT)
            events.append(stop.is_set())
            events.append(self.snapshot()["buttons"])
            self.click(launcher.RUMBLE)
            events.append(pads.rumble_percent)
            self.click(launcher.SLEEP)
            self.click((150, 550))
            events.append(pads.active())
            self.click(launcher.DISCONNECT)
            events.append(stop.is_set())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(events, [(0,0,0), 0, 0, False, 1, 75, False, True])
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
            self.click((150, 550))
            events.append(pads.active())
            self.click(launcher.SLEEP)
            events.append(pads.active())
            update(dict(phase="switching"))
            refresh()
            events.append(self.snapshot()["phase"])
            update(dict(phase="live"))
            self.click(launcher.DISCONNECT)
            events.append(stop.is_set())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(events, [300, 0, True, False, "switching", True])

    def test_rumble_cycles_from_full_to_muted_and_back(self):
        seen = []
        def session(stop, update, transport, pads):
            update(dict(phase="live", rumble_available=True))
            for _ in range(6):
                seen.append((pads.rumble_percent, self.snapshot()["rumble_percent"]))
                self.click(launcher.RUMBLE)
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(seen, [(i, i) for i in (100, 75, 50, 25, 0, 100)])

    def _direct_screen(self):
        self.canvas.get_allocated_height.return_value = 800
        guard = Mock()
        self.enterContext(patch("py_modules.legion.GamescopeFocus.open", return_value=guard))
        panel = self.panel.return_value = Mock()
        panel.points.return_value = {}
        def poll(points):
            panel.points.return_value = points
            for call in self.glib.timeout_add.call_args_list:
                if call.args[0] == 8:
                    self.assertTrue(call.args[1]())
                    return
            self.fail("Missing foreground panel timer")
        self.gtk.main.side_effect = lambda: self.key(self.keys.KEY_Return)
        return guard, panel, poll

    def test_both_thumbs_without_any_mouse_events_and_staggered_releases(self):
        guard, panel, poll = self._direct_screen()
        left, right = (.125,.8), (.875,.8)
        now = [10.]
        seen = []
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            poll({})
            for points in ({11:left}, {11:left, 12:right}, {11:left, 12:(.92,.82)},
                           {11:left}, {11:left, 13:right}, {13:right}, {13:(.9,.8)}, {},
                           {21:right}, {21:(.9,.8)}, {}):
                now[0] += .12
                poll(points)
                seen.append(struct.unpack_from("<I", pads.apply(bytes(38)))[0])
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(seen, [0x2000000, 0x2200000, 0x2200000, 0x2000000,
                                0x2200000, 0x200000, 0x200000, 0, 0x200000, 0x200000, 0])
        panel.close.assert_called_once()
        guard.close.assert_called_once()

    def test_stuck_mouse_cannot_block_menu_or_wake_and_cannot_repeat_taps(self):
        guard, panel, poll = self._direct_screen()
        stray = {7:(.35,.8)}
        observed = []
        def session(stop, update, transport, pads):
            update(dict(phase="live", rumble_available=True))
            poll({})
            poll({**stray, 1:(.125,.8), 2:(.875,.8)})
            observed.append(pads.active())
            poll(stray)
            poll({**stray, 3:(.5,.12)})
            self.click((630,90))  # Emulated mouse click, same tap
            observed.append(pads.rumble_percent)
            poll({**stray, 4:(.78,.12)})  # Sleep
            poll(stray)
            poll({**stray, 5:(.5,.73)})  # Wake over Disconnect
            observed.append(stop.is_set())
            poll(stray)
            poll({**stray, 6:(.5,.73)})
            observed.append(stop.is_set())
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [True,75,False,True])

    def test_thumb_reader_respects_focus_and_recovers_from_device_loss(self):
        guard, panel, poll = self._direct_screen()
        observed = []
        now = [100.]
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            guard.active.return_value = False
            poll({})
            observed.append(self.panel.call_count)
            guard.active.return_value = True
            poll({1:(.125,.8)})
            observed.append(pads.active())  # Held on regaining focus
            poll({})
            poll({2:(.125,.8)})
            observed.append(pads.active())
            panel.points.side_effect = OSError()
            poll({})
            observed.append(pads.active())
            panel.points.side_effect = None
            now[0] += 2
            poll({})
            poll({3:(.875,.8)})
            observed.append(pads.active())
            guard.active.return_value = False
            poll({})
            observed.append(pads.active())
            observed.append(panel.close.call_count)
        with patch.object(launcher.time, "monotonic", side_effect=lambda: now[0]):
            launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [0,False,True,False,True,False,2])

    def test_keyboard_requires_capability_and_consumes_hidden_controls(self):
        observed = []
        def session(stop, update, transport, pads):
            update(dict(phase="live", keyboard_available=False))
            self.click(launcher._TOOLS["steam"][0])
            self.assertNotIn("second_screen", self.snapshot())
            with patch.object(launcher.time, "monotonic", return_value=0.):
                update(dict(phase="live", keyboard_available=True))
                self.assertFalse(self.snapshot()["keyboard_available"])
            update(dict(phase="live", keyboard_available=True))
            self.click(launcher._TOOLS["steam"][0])
            tools = self.snapshot()["second_screen"]
            self.assertEqual(tools.page, 1)
            self.click(launcher.DISCONNECT)  # now behind the keyboard
            observed.append(stop.is_set())
            pads.keys.clear()
            key = next(b for b, label, *_ in tools.controls() if label == "t")
            self.click(key)
            observed.append(pads.take_key())
            self.click(key)
            self.handlers["focus-out-event"](self.window, None)
            observed.extend([pads.take_key(), tools.page])
            self.click(launcher._TOOLS["steam"][0])
            self.click(key)
            update(dict(phase="switching"))
            observed.append(pads.take_key())
        self.gtk.main.side_effect = lambda: self.click(launcher.ACTION)
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [False, ord("t"), 0, 0, 0])

    def test_direct_keyboard_taps_without_mouse_and_wake_is_consumed(self):
        guard, panel, poll = self._direct_screen()
        observed = []
        def session(stop, update, transport, pads):
            with patch.object(launcher.time, "monotonic", return_value=0.):
                update(dict(phase="live", keyboard_available=True))
            update(dict(phase="live", keyboard_available=True))
            poll({})
            # Right pad overlaps Enter on the page opened by the first thumb.
            poll({1:(.13,.46), 2:(.89,.64)})
            poll({})
            self.assertEqual(pads.take_key(), 0)
            tools = self.snapshot()["second_screen"]
            observed.append(tools.page)
            for i, key in enumerate(("a","b","c"), 2):
                x,y,w,h = next(b for b, label, *_ in tools.controls() if label == key)
                poll({i:((x+w/2)/1280, (y+40+h/2)/800)})
                poll({})
            observed.extend([pads.take_key() for _ in range(4)])
            poll({9:(.78,.12)})
            poll({})
            poll({10:(.13,.46)})
            poll({})
            observed.extend([tools.page,pads.take_key()])
        launcher.run("box", session, handheld_name="Legion Go 2")
        self.assertEqual(observed, [1,97,98,99,0,0,0])

    def test_disconnect_keeps_restore_error(self):
        def session(stop, update, transport, pads):
            update(dict(phase="live"))
            self.click(launcher.DISCONNECT)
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
