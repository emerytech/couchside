"""Exercise the local Steam display bootstrap with private filesystem fixtures."""
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch


def load(name):
    path = Path(__file__).resolve().parents[1] / name
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


display = load("agent/portal_display.py")
addon = load("agent/portal_addon.py")


class DisplayTests(unittest.TestCase):
    def setUp(self):
        base = Path(self.enterContext(tempfile.TemporaryDirectory(dir="/tmp")))
        shared = dict(RUNTIME=base/"r", PRIVATE=base/"r"/"couchside-portal-display",
                      PROC=base/"proc", X11=base/"x")
        self.enterContext(patch.multiple(display, **shared, CGROUP=base/"cg", DRM=base/"drm",
                                         ICD=base/"nvidia.json"))
        self.enterContext(patch.object(Path, "home", return_value=base))
        self.run = self.enterContext(patch.object(display, "run", return_value=""))
        for path in (display.RUNTIME, display.X11, display.PROC, display.CGROUP, display.DRM):
            path.mkdir(mode=0o700)
        display.ICD.touch()
        self.connector = display.DRM/"card1-DP-1"/"status"
        self.connector.parent.mkdir()
        self.connector.write_text("disconnected\n")
        self.sock(display.RUNTIME/"pipewire-0")
        self.sock(display.RUNTIME/"bus")
        for n in (0, 1):
            self.sock(display.X11/f"X{n}")
            (display.X11.parent/f".X{n}-lock").touch()
        self.agent = Mock(LIVE=base/"absent", BAZZITE=addon.BAZZITE)
        self.agent.model.return_value = addon.BAZZITE
        self.agent.idle.return_value = self.agent.supported.return_value = True
        self.enterContext(patch.object(display.os, "access", return_value=True))

    def sock(self, path):
        sock = self.enterContext(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
        sock.bind(str(path))
        path.chmod(0o700)

    def session(self):
        display.PRIVATE.mkdir(mode=0o700)
        (display.PRIVATE/"pipewire-0").symlink_to(display.RUNTIME/"pipewire-0")
        self.sock(display.PRIVATE/"gamescope-0")
        for n in (2, 3):
            self.sock(display.X11/f"X{n}")
        for pid, name in [(145, "gamescope-wl"), (150, "Xwayland"), (151, "Xwayland"),
                          (160, "steamwebhelper")]:
            path = display.PROC/str(pid)
            path.mkdir()
            (path/"comm").write_text(name+"\n")
            (path/"cgroup").write_text("0::"+display.GROUP+"\n")
            if name == "Xwayland":
                (path/"cmdline").write_bytes(b"Xwayland\0:" + str(pid - 148).encode() + b"\0")
        (display.CGROUP/"cgroup.procs").write_text("145\n150\n151\n155\n160\n")
        helper = Path.home()/".local/share/Steam/steamrt64/steamwebhelper"
        helper.parent.mkdir(parents=True)
        helper.touch()
        (display.PROC/"160"/"exe").symlink_to(helper)
        self.focus = ("GAMESCOPE_FOCUSED_APP(CARDINAL) = 769\nGAMESCOPE_FOCUSABLE_APPS(CARDINAL) = 769\n"
                      "GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 1354\nGAMESCOPE_DISPLAY_IS_EXTERNAL(CARDINAL) = 0")
        self.window = ('_NET_WM_NAME(UTF8_STRING) = "Steam Big Picture Mode"\n'
                       'WM_CLASS(STRING) = "steamwebhelper", "steam"\n'
                       'STEAM_GAME(CARDINAL) = 769\n_NET_WM_PID(CARDINAL) = 160')

        def command(tool, *args, **kw):
            if tool == "/usr/bin/systemctl":
                self.assertIn(display.UNIT, args)
                return "145"
            if tool == "/usr/bin/ss":
                return ""
            self.assertEqual(tool, "/usr/bin/xprop")
            self.assertEqual(args[:2], ("-display", ":2"))
            if args[2] == "-root":
                return self.focus
            self.assertEqual(args[2:4], ("-id", "1354"))
            return self.window
        self.run.side_effect = command

    def test_discovery_does_not_launch_steam(self):
        with (patch.object(display, "gpu", return_value="10de:2584"),
              patch.object(display, "launch") as launch):
            result = display.prepare(self.agent, False)
            self.assertTrue(result["headless"])
            self.assertFalse(result["ready"] or result["busy"])
            self.assertFalse(display.PRIVATE.exists())
            launch.assert_not_called()
            for status in ("unknown", "connected", ""):
                self.connector.write_text(status)
                with self.assertRaises(display.Unavailable):
                    display.prepare(self.agent, True)
            self.connector.unlink()
            self.assertFalse(display.no_monitor())
            self.connector.parent.rmdir()
            self.assertFalse(display.no_monitor())
            launch.assert_not_called()

    def test_wrong_platform_steam_or_controller_in_use_and_conflicts_block_start(self):
        self.agent.model.return_value = ("VALVE", "FREMONT")
        with self.assertRaises(display.Unavailable):
            display.prepare(self.agent, True)
        self.agent.model.return_value = addon.BAZZITE
        self.run.return_value = "42"
        with self.assertRaisesRegex(display.Unavailable, "Exit Steam"):
            display.prepare(self.agent, True)
        self.run.return_value = ""
        self.agent.idle.return_value = False
        with self.assertRaisesRegex(display.Unavailable, "Finish your game"):
            display.prepare(self.agent, True)
        self.agent.idle.return_value = True
        self.sock(display.X11/"X2")
        with self.assertRaises(display.Unavailable):
            display.prepare(self.agent, True)
        self.assertFalse(display.PRIVATE.exists())

    def test_declines_ambiguous_display_layout_before_launch(self):
        with patch.object(display, "launch") as launch:
            for n in (0, 1):
                for item in [display.X11/f"X{n}", display.X11.parent/f".X{n}-lock"]:
                    other = item.with_suffix(".saved")
                    item.rename(other)
                    with self.assertRaisesRegex(display.Unavailable, "X displays :0 and :1"):
                        display.prepare(self.agent, True)
                    other.rename(item)
            (display.X11.parent/".X2-lock").touch()
            with self.assertRaisesRegex(display.Unavailable, ":2 and :3 free"):
                display.prepare(self.agent, True)
            launch.assert_not_called()

    def test_launch_has_no_desktop_or_autostart_and_checks_real_xwayland_numbers(self):
        self.run.return_value = "0x258410DE"
        self.assertEqual(display.gpu(), "10de:2584")
        for bad in ("N/A", "0x25848086", "0x258410DE\n0x258410DE", "0x258410DE --foo"):
            self.run.return_value = bad
            with self.assertRaises(display.Unavailable):
                display.gpu()
        display.launch("10de:2584")
        argv = self.run.call_args.args
        self.assertEqual(argv[0], "/usr/bin/systemd-run")
        for value in ("--expand-environment=no", "--user", "--collect", "--unit="+display.UNIT,
                      "--property=RuntimeDirectory=couchside-portal-display", "--property=UMask=0077",
                      "--property=RuntimeDirectoryMode=0700", "XDG_RUNTIME_DIR="+str(display.PRIVATE),
                      "headless", "10de:2584"):
            self.assertIn(value, argv)
        self.assertIn('test "$DISPLAY" = :2 && test "$STEAM_GAME_DISPLAY_0" = :3 || exit 1', argv[-1])
        self.assertIn("exec /usr/bin/steam -gamepadui", argv[-1])
        self.assertNotIn("enable", argv)
        self.assertEqual(argv.count("-u"), 3)

    def test_start_publishes_binding_once_and_reuses_only_this_service(self):
        with (patch.object(display, "gpu", return_value="10de:2584"),
              patch.object(display, "launch", side_effect=lambda _: self.session()) as launch):
            self.assertTrue(display.prepare(self.agent, True)["ready"])
            display.validate()
            self.assertTrue(display.prepare(self.agent, False)["ready"])
            self.assertTrue(display.prepare(self.agent, True)["ready"])
            launch.assert_called_once_with("10de:2584")
            (display.PROC/"145"/"cgroup").write_text("0::/other.service\n")
            with self.assertRaises(display.Unavailable):
                display.prepare(self.agent, True)

    def test_reject_unpublished_stale_or_replaced_private_socket_never_fall_back_to_kde(self):
        self.sock(display.RUNTIME/"gamescope-0")
        self.session()
        with self.assertRaises(display.Unavailable):
            display.validate()
        display.validate(publish=True)
        display.validate()
        marker = display.PRIVATE/"session"
        marker.chmod(0o644)
        with self.assertRaises(display.Unavailable):
            display.validate()
        marker.chmod(0o600)
        (display.X11/"X2").rename(display.X11/"old")
        self.sock(display.X11/"X2")
        with self.assertRaises(display.Unavailable):
            display.validate()
        with self.assertRaises(display.Unavailable):
            display.validate(publish=True)

    def test_reject_wrong_xwayland_or_unrelated_owner_immediately(self):
        self.session()
        (display.PROC/"150"/"cmdline").write_bytes(b"Xwayland\0:0\0")
        with self.assertRaises(display.Unavailable):
            display.validate(publish=True)
        (display.PROC/"145"/"cgroup").write_text("0::/unrelated.service\n")
        with patch.object(display.time, "sleep") as sleep, self.assertRaises(display.Unavailable):
            display.prepare(self.agent, True)
        sleep.assert_not_called()

    def test_no_session_granted_while_game_or_desktop_is_focused(self):
        self.session()
        focus = self.focus
        for modified in (focus.replace(" = 769", " = 123"), focus.replace(" = 1354", " = 0"),
                         focus.replace("APPS(CARDINAL) = 769", "APPS(CARDINAL) = 769, 222"),
                         focus.replace("EXTERNAL(CARDINAL) = 0", "EXTERNAL(CARDINAL) = 1")):
            self.focus = modified
            result = display.prepare(self.agent, False)
            self.assertTrue(result["busy"])
            self.assertFalse(result["ready"])
        self.focus = focus
        self.window = self.window.replace("Steam Big Picture Mode", "Desktop")
        with self.assertRaises(display.Unavailable):
            display.validate(publish=True)
        self.assertFalse((display.PRIVATE/"session").exists())

    def test_timeout_retries_existing_session_without_terminating_steam(self):
        self.session()
        self.window = ""
        with (patch.object(display, "launch") as launch,
              patch.object(display.time, "monotonic", side_effect=[1, 80])):
            with self.assertRaisesRegex(display.Unavailable, "Steam updates"):
                display.prepare(self.agent, True)
            launch.assert_not_called()
        self.assertTrue(display.PRIVATE.exists())
        self.assertFalse((display.PRIVATE/"session").exists())

    def test_steam_running_preserves_headless_setup_instructions(self):
        self.run.return_value = "456"
        with (patch.dict(os.environ), patch.object(display.os, "umask"),
              patch.object(display, "_agent", return_value=self.agent),
              patch("sys.stdout", new=io.StringIO()) as stdout):
            self.assertEqual(display.main(["status"]), 0)
            state = json.loads(stdout.getvalue())
            self.assertTrue(state["headless"])
            self.assertFalse(state["ready"])
            self.assertIn("Exit Steam", state["detail"])

    def test_main_only_reports_sanitized_failure(self):
        with (patch.dict(os.environ), patch.object(display.os, "umask"),
              patch.object(display, "_agent", side_effect=subprocess.CalledProcessError(1, "secret")),
              patch("sys.stdout", new=io.StringIO()) as stdout):
            self.assertEqual(display.main(["status"]), 1)
            result = json.loads(stdout.getvalue())
            self.assertFalse(result["ready"] or result["headless"])
            self.assertNotIn("secret", result["detail"])

    def test_resume_checks_approved_cert_and_signed_unit_before_starting(self):
        self.session()
        display.validate(publish=True)
        root = Path.home()/"addon"
        live = root/"installed"
        for profile in ("deck", "deck-oled"):
            (live/profile).mkdir(mode=0o700, parents=True)
        unit = Path.home()/"unit"
        for p in (unit, live/addon.SERVICE, live/"SHA256SUMS", live/"deck/peer.pem"):
            addon.put(p, b"fixture")
        self.enterContext(patch.multiple(addon, LIVE=live, ROOT=root, UNIT=unit,
                                        DISABLED=live/"disabled", PINNED={"manifest":addon.digest(live/"SHA256SUMS")}))
        check = self.enterContext(patch.object(addon, "verify_payload"))
        service = self.enterContext(patch.object(addon, "service", return_value=False))
        self.enterContext(patch.object(addon, "idle", return_value=True))
        self.enterContext(patch.object(display.time, "sleep"))
        self.assertIn("Pair", display.resume(addon))
        service.assert_not_called()
        addon.put(live/"deck/paired", addon.digest(live/"deck/peer.pem").encode())
        addon.put(live/"deck/steam-view", b"wrong")
        with self.assertRaises(display.Unavailable):
            display.resume(addon)
        service.assert_not_called()
        (live/"deck/steam-view").unlink()
        service.side_effect = [False, True, True]
        self.assertIn("Reconnect", display.resume(addon))
        self.assertEqual([args[0][0] for args in service.call_args_list], ["is-active", "start", "is-active"])
        self.assertEqual(check.call_count, 3)
        addon.put(addon.DISABLED, b"off")
        self.assertIn("enable", display.resume(addon))
        self.assertEqual(check.call_count, 3)
