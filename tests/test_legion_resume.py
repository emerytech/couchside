#!/usr/bin/env python3
"""Legion Go 2 post-resume checks. No real D-Bus, Steam or device access."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import mock_open, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agent"))
import couchsided as a

NODE = "/dev/hidraw5"
OUT = (NODE, "/sys/devices/virtual/misc/uhid/0003:28DE:12FB.001A")
HID = (OUT[1], "0003:000028DE:000012FB", "Legion Go 2 Controller")
PHYS = ("/sys/devices/pci/usb3/0003:17EF:61EB.0019", "0003:000017EF:000061EB", "Legion")
SOURCE = "/dev/hidraw6"
OWNER = ":1.54"
OBJ = "/org/shadowblip/InputPlumber/CompositeDevice0"
SAVED = ["mouse", "deck-uhid", "keyboard"]
BASE = ["mouse", "keyboard"]
TEMP = ["mouse", "hori-steam", "keyboard"]
BOTH = TEMP + ["deck-uhid"]
PROFILE = (OWNER, OBJ, [(SOURCE, PHYS[0])], SAVED)
EXPECTED = a._go2_identity(OUT, PROFILE)
RULE = '# Managed by InputPlumber\nKERNEL=="hidraw5"\nMODE="000"\n'


class Detection(unittest.TestCase):
    def test_private_worker_never_runs_in_mock_or_shutdown_modes(self):
        for arg in ("--mock", "--arm-boot-session"):
            with patch.object(sys, "argv", ["agent.py", "--legion-resume-check", EXPECTED, arg]), \
                    patch.object(a, "_go2_supported", return_value=True), \
                    patch.object(a, "_go2_recover") as recover:
                a.main()
                recover.assert_not_called()

    def test_hid_only_reads_real_hidraw_names(self):
        data = "HID_ID=0003:000028de:000012fb\nHID_NAME=Legion Go 2 Controller\n"
        with patch("builtins.open", mock_open(read_data=data)) as read, \
                patch.object(a.os.path, "realpath", return_value=OUT[1]):
            for invalid in ("/dev/input/event2", "/dev/hidraw5/other", "/dev/hidraw0abc"):
                self.assertIsNone(a._go2_hid(invalid))
            read.assert_not_called()
            self.assertEqual(a._go2_hid(NODE), HID)

    def test_steamos_nonroot_go2_only(self):
        with patch.object(a.time, "CLOCK_BOOTTIME", 7, create=True), \
                patch.object(a, "_vc_model", return_value="Legion Go 2") as model, \
                patch.object(a, "_vc_os", return_value="steamos") as system, \
                patch.object(a, "UID", 1000):
            self.assertTrue(a._go2_supported())
            with patch.object(a, "UID", 0):
                self.assertFalse(a._go2_supported())
            system.return_value = "bazzite"
            self.assertFalse(a._go2_supported())
            system.return_value = "steamos"
            for model.return_value in ["Legion Go", "Steam Deck OLED", "Legion Go S", None]:
                self.assertFalse(a._go2_supported())

    def test_only_exact_stale_rule_and_inaccessible_uhid(self):
        with patch.object(a.glob, "glob", return_value=[NODE]) as nodes, \
                patch.object(a, "_go2_hid", return_value=HID) as hid, \
                patch.object(a.os, "lstat", return_value=SimpleNamespace(st_mode=stat.S_IFCHR)) as st, \
                patch.object(a.os, "access", return_value=False) as access, \
                patch("builtins.open", mock_open(read_data=RULE)) as rule:
            self.assertEqual(a._go2_blocked(), OUT)
            rule.assert_called_once_with("/run/udev/rules.d/96-inputplumber-hide-hidraw5-late.rules")
            for invalid in (RULE.replace("5", "6"), RULE.replace("000", "660"), RULE[26:]):
                with patch("builtins.open", mock_open(read_data=invalid)):
                    self.assertIsNone(a._go2_blocked())
            access.return_value = True
            self.assertIsNone(a._go2_blocked())
            access.return_value = False
            for st.return_value.st_mode in [stat.S_IFREG, stat.S_IFLNK, stat.S_IFCHR | 0o660]:
                self.assertIsNone(a._go2_blocked())
            for hid.return_value in [PHYS, (PHYS[0], *HID[1:]), (*HID[:2], "Other")]:
                self.assertIsNone(a._go2_output())
            hid.return_value = HID
            nodes.return_value = [NODE, "/dev/hidraw7"]
            self.assertIsNone(a._go2_output())

    def test_steam_required_no_holders_or_legacy_sender(self):
        for results, expected in [([set()], False), ([{"4"}, {"7"}], False),
                                  ([{"4"}, set(), {"4"}], False), ([{"4"}, set(), set()], True)]:
            with patch.object(a, "_go2_probe", side_effect=results):
                self.assertEqual(a._go2_idle(NODE), expected)
        with patch.object(a.subprocess, "run", return_value=subprocess.CompletedProcess(
                [], 1, stdout="", stderr="permission denied")):
            with self.assertRaises(RuntimeError):
                a._go2_idle(NODE)


    def test_wait_for_disappearance_and_a_distinct_uhid(self):
        new = ("/sys/devices/virtual/misc/uhid/0003:0F0D:01AB.0192",
               "0003:00000F0D:000001AB", "HORI CO.,LTD. HORIPAD STEAM")
        with patch.object(a.os.path, "exists", side_effect=[True, False, False, True, True, True, True]), \
                patch.object(a, "_go2_hid", side_effect=[HID, (new[0], HID[1], new[2]), (*new[:2], "Other"), new]), \
                patch.object(a.time, "sleep") as wait:
            a._go2_wait_slot(OUT, reserved=False)
            a._go2_wait_slot(OUT, reserved=True)
            self.assertEqual(wait.call_count, 7)
        with patch.object(a.os.path, "exists", return_value=True), \
                patch.object(a, "_go2_hid", return_value=PHYS), patch.object(a.time, "sleep"):
            for reserved in (True, False):
                with self.assertRaises(RuntimeError):
                    a._go2_wait_slot(OUT, reserved=reserved)


class Resume(unittest.TestCase):
    def run_watch(self, samples, blocked, profiles=None):
        with patch.object(a, "_saber_sleep_offset", side_effect=samples), \
                patch.object(a, "_go2_blocked", side_effect=blocked) as checks, \
                patch.object(a, "_go2_profile", side_effect=profiles, return_value=PROFILE), \
                patch.object(a.time, "sleep"), patch("builtins.print"), \
                patch.object(a.subprocess, "run") as worker:
            with self.assertRaises(StopIteration):
                a._go2_resume_watch()
        for invoked in worker.call_args_list:
            self.assertEqual(invoked.args[0][-2:], ["--legion-resume-check", EXPECTED])
        return checks.call_count, worker.call_count

    def test_no_startup_or_clock_noise_trigger(self):
        self.assertEqual(self.run_watch([None, 100, None, 100.01, 100.01], []), (0, 0))

    def test_healthy_wake_checks_are_bounded(self):
        self.assertEqual(self.run_watch([0] + [42] * 60, [None] * 60), (18, 0))

    def test_transient_or_moved_node_does_not_trigger(self):
        changed = (NODE, OUT[1] + "1")
        self.assertEqual(self.run_watch([0] + [4] * 7, [OUT, None, OUT, changed, OSError(), OUT]),
                         (6, 0))

    def test_late_source_and_another_wake(self):
        self.assertEqual(self.run_watch([0, None] + [4] * 26 + [8] * 8, [OUT] * 10,
                                        [None, RuntimeError(), PROFILE, PROFILE, PROFILE, PROFILE]),
                         (6, 2))

    def test_capture_or_changed_physical_controller(self):
        other = OWNER, OBJ, [(SOURCE, PHYS[0] + "2")], SAVED
        self.assertEqual(self.run_watch([0] + [4] * 4, [OUT] * 3, [None, other, PROFILE]),
                         (3, 0))

    def test_target_order_does_not_matter(self):
        reordered = (*PROFILE[:3], SAVED[::-1])
        self.assertEqual(self.run_watch([0, 4, 4, 4], [OUT] * 2, [PROFILE, reordered]), (2, 1))


class InputPlumber(unittest.TestCase):
    def setUp(self):
        self.name, self.mode = "Lenovo Legion Go 2", 0
        self.sources = [SOURCE, "/dev/input/event2"]
        self.targets = SAVED.copy()
        self.supported = BOTH
        self.objects = [OBJ]
        self.writes = []
        self.wait = self.enterContext(patch.object(a, "_go2_wait_slot"))
        self.after_write = lambda: None
        self.enterContext(patch.object(a, "_go2_bus", self.bus))
        self.hid = self.enterContext(patch.object(
            a, "_go2_hid", side_effect=lambda n: PHYS if n == SOURCE else None))
        self.blocked = self.enterContext(patch.object(a, "_go2_blocked", return_value=OUT))
        self.idle = self.enterContext(patch.object(a, "_go2_idle", return_value=True))
        self.enterContext(patch.object(a.time, "sleep"))
        self.enterContext(patch("builtins.print"))

    def bus(self, verb, *args):
        if verb == "call" and args[0] == "org.freedesktop.DBus":
            return json.dumps({"data": [OWNER]})
        if verb == "tree":
            self.assertEqual(args, ("--list", OWNER))
            return "\n".join(self.objects)
        self.assertEqual(args[0], OWNER)
        if verb == "get-property":
            if args[-1] == "SupportedTargetDeviceIds":
                return json.dumps({"data": self.supported})
            if args[-1] == "DeviceType":
                return json.dumps({"data": args[1]})
            self.assertEqual(args[1], OBJ)
            return "\n".join(json.dumps({"data": value}) for value in
                             [self.name, self.mode, self.sources, self.targets])
        self.assertEqual(verb, "call")
        self.assertEqual(args[1:5], (OBJ, a._GO2_INTERFACE, "SetTargetDevices", "as"))
        self.targets = list(args[6:])
        self.assertEqual(int(args[5]), len(self.targets))
        self.writes.append(self.targets)
        self.after_write()
        return ""

    def test_replaces_only_deck_then_restores_original_order(self):
        self.assertTrue(a._go2_reseat(OUT, EXPECTED))
        self.assertEqual(self.writes, [BASE, TEMP, BOTH, SAVED])
        self.assertEqual(self.targets, SAVED)

    def test_reservation_failure_still_restores(self):
        self.wait.side_effect = [None, RuntimeError("slot not reserved")]
        with self.assertRaises(RuntimeError):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [BASE, TEMP, SAVED])

    def test_capture_custom_profile_unsupported_or_busy_no_mutations(self):
        for self.targets in [["xbox-elite", "touchpad"], ["deck-uhid"], BOTH, TEMP]:
            self.assertFalse(a._go2_reseat(OUT, EXPECTED))
        self.targets = SAVED.copy()
        self.supported = SAVED
        self.assertFalse(a._go2_reseat(OUT, EXPECTED))
        self.supported = BOTH
        self.idle.return_value = False
        self.assertFalse(a._go2_reseat(OUT, EXPECTED))
        self.idle.return_value = True
        self.blocked.return_value = None
        self.assertFalse(a._go2_reseat(OUT, EXPECTED))
        self.assertEqual(self.writes, [])

    def test_ambiguous_or_wrong_source_fails_closed(self):
        for field, value in (("objects", [OBJ, OBJ + "1"]), ("mode", 1), ("name", "Other"),
                             ("sources", [NODE, SOURCE]), ("targets", SAVED + ["mouse"])):
            original = getattr(self, field)
            setattr(self, field, value)
            with self.subTest(field=field), self.assertRaises((RuntimeError, ValueError)):
                a._go2_reseat(OUT, EXPECTED)
            setattr(self, field, original)
        self.hid.side_effect = None
        self.hid.return_value = HID
        with self.assertRaises(RuntimeError):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [])

    def test_rollback_if_change_was_queued_before_timeout(self):
        def timeout():
            if self.targets == BOTH:
                raise subprocess.TimeoutExpired("busctl", 2)
        self.after_write = timeout
        with self.assertRaises(subprocess.TimeoutExpired):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [BASE, TEMP, BOTH, SAVED])

    def test_failed_uhid_creation_does_not_strand_keyboard_mouse(self):
        def failed():
            if self.targets == TEMP:
                self.targets = ["mouse", "keyboard"]
                raise RuntimeError("failed to attach")
        self.after_write = failed
        with self.assertRaises(RuntimeError):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [BASE, TEMP, SAVED])

    def test_rollback_retries_temporary_dbus_failure(self):
        def transient():
            if len(self.writes) == 4:
                self.targets = BOTH
                raise RuntimeError("busy")
        self.after_write = transient
        self.assertTrue(a._go2_reseat(OUT, EXPECTED))
        self.assertEqual(self.writes, [BASE, TEMP, BOTH, SAVED, SAVED])

    def test_release_does_not_overwrite_another_profile(self):
        def takeover():
            self.targets = ["xbox-elite", "touchpad"]
            raise RuntimeError("profile changed")
        self.after_write = takeover
        with self.assertRaises(RuntimeError):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [BASE])

    def test_hotplug_cannot_retarget_replacement_at_same_path(self):
        def disconnect():
            self.hid.side_effect = None
            self.hid.return_value = (PHYS[0] + "2", *PHYS[1:])
            raise RuntimeError("hotplug")
        self.after_write = disconnect
        with self.assertRaises(RuntimeError):
            a._go2_reseat(OUT, EXPECTED)
        self.assertEqual(self.writes, [BASE])

    def test_reusing_blocked_number_never_reports_success(self):
        with tempfile.TemporaryDirectory() as runtime, patch.object(a, "XDG_RUNTIME_DIR", runtime), \
                patch.object(a, "_go2_output", return_value=(NODE, OUT[1] + "2")), \
                patch.object(a, "_go2_probe") as probe, patch("builtins.print") as log:
            a._go2_recover(EXPECTED)
            probe.assert_not_called()
            self.assertIn("unconfirmed", log.call_args.args[0])

    def test_worker_rejects_hotplug_after_watcher_handoff(self):
        with tempfile.TemporaryDirectory() as runtime, patch.object(a, "XDG_RUNTIME_DIR", runtime):
            self.blocked.return_value = NODE, OUT[1] + "2"
            a._go2_recover(EXPECTED)
            self.blocked.return_value = OUT
            for old in ((":1.8", *PROFILE[1:]), (OWNER, OBJ + "1", *PROFILE[2:]),
                        (OWNER, OBJ, [(SOURCE, PHYS[0] + "2")], SAVED)):
                a._go2_recover(a._go2_identity(OUT, old))
            self.assertEqual(self.writes, [])
            self.idle.assert_not_called()

    def test_capture_lock_prevents_changes_released_on_success(self):
        with tempfile.TemporaryDirectory() as runtime, patch.object(a, "XDG_RUNTIME_DIR", runtime):
            with open(os.path.join(runtime, "couchside-go2-target.lock"), "w") as lock:
                a.fcntl.flock(lock, a.fcntl.LOCK_EX | a.fcntl.LOCK_NB)
                with self.assertRaises(BlockingIOError):
                    a._go2_recover(EXPECTED)
                self.assertEqual(self.writes, [])
                a.fcntl.flock(lock, a.fcntl.LOCK_UN)
                with patch.object(a, "_go2_output", return_value=("/dev/hidraw8", "new")), \
                        patch.object(a.os, "access", return_value=True), \
                        patch.object(a, "_go2_probe", side_effect=[{"4"}, {"4"}]):
                    a._go2_recover(EXPECTED)
                self.assertEqual(self.writes, [BASE, TEMP, BOTH, SAVED])
                a.fcntl.flock(lock, a.fcntl.LOCK_EX | a.fcntl.LOCK_NB)


if __name__ == "__main__":
    unittest.main()
