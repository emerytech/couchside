"""Steam Machine startup consent and rollback in a disposable home. No system services run."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

REAL_RUN = subprocess.run


spec = importlib.util.spec_from_file_location("startup", Path(__file__).resolve().parents[1] /
                                             "agent/portal_startup.py")
startup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup)

SESSION = b"""#!/bin/bash
if [[ "$free_disk_space_megs" -lt "$minimum_free_disk_space_needed_megs" ]]; then
    rm -rf --one-file-system -- "$game_folder"
fi

export GAMESCOPE_STATS="$stats"
exec gamescope --xwayland-count 2 -e -R "$socket" -T "$stats"
"""
IMAGE = b"fixture compositor"
FIRST = "11111111-1111-4111-8111-111111111111"
SECOND = "22222222-2222-4222-8222-222222222222"
THIRD = "33333333-3333-4333-8333-333333333333"


def digest(data):
    return hashlib.sha256(data).hexdigest()


class StartupTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        paths = {k: root / v.relative_to("/") for k, v in vars(startup).items()
                 if k.isupper() and isinstance(v, Path)}
        paths["BINARY"] = paths["STORE"] / digest(IMAGE) / "gamescope"
        self.enterContext(patch.multiple(startup, **paths, UID=os.getuid(), CANDIDATE=digest(IMAGE)))
        for path in (startup.HOME, startup.HOME / ".local", startup.AGENT, startup.ROOT, startup.LIVE,
                     startup.LIVE / "deck", startup.UNITS, startup.RUN):
            path.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.source = startup.AGENT / "portal-gamescope"
        self.source.write_bytes(IMAGE)
        self.pairing = startup.LIVE / "peer-registration"
        self.pairing.write_bytes(b"existing pairing")
        startup.HELPER.write_bytes(b"# fixture\n")
        manifest = b""
        for name in ("deck/capture_check.py", "deck/portal_device.py", startup.HOST):
            data = (name + "\n").encode()
            (startup.LIVE / name).write_bytes(data)
            manifest += f"{digest(data)}  {name}\n".encode()
        (startup.LIVE / "SHA256SUMS").write_bytes(manifest)
        (startup.AGENT / "portal-release.json").write_text(json.dumps(dict(portable=True, manifest=digest(manifest))))

        self.boot = self.enterContext(patch.object(startup, "boot", return_value=FIRST))
        self.clock = self.enterContext(patch.object(startup, "now", return_value=100 * 10**9))
        self.hosting = self.enterContext(patch.object(startup, "hosting", return_value=True))
        self.check_platform = startup.platform_check
        self.platform = self.enterContext(patch.object(startup, "platform_check"))
        self.stock = self.enterContext(patch.object(startup, "stock_check", return_value=SESSION))
        self.xattr = self.enterContext(patch.object(os, "listxattr", return_value=[], create=True))
        self.same = self.enterContext(patch.object(os.path, "samefile", return_value=True))
        self.enterContext(patch.object(startup.time, "sleep", side_effect=self.advance))
        self.enterContext(patch.object(startup.time, "monotonic_ns", return_value=100 * 10**9))
        exists = os.path.lexists
        self.enterContext(patch.object(os.path, "lexists", side_effect=lambda path:
                          False if str(path) == "/tmp/steamos-short-session-tracker" else exists(path)))
        self.enterContext(patch.object(startup.sp, "check_output", side_effect=AssertionError("Unexpected command")))
        self.run = self.enterContext(patch.object(startup.sp, "run", side_effect=self.run_command))
        self.user = self.enterContext(patch.object(startup, "user", side_effect=self.manager))
        self.pid = 0
        self.extra_drop = ""
        self.probe_result = 0
        self.launcher = "active"
        self.launcher_since = 1
        self.finishing = "inactive"

    def advance(self, seconds):
        self.clock.return_value += (seconds + 90) * 10**9

    def run_command(self, cmd, **kw):
        if cmd == ["/usr/bin/bash", "-n"]:
            self.assertNotIn(b"rm -rf", kw["input"])
        elif cmd[0] == "/usr/bin/sha256sum":
            self.assertEqual(kw["cwd"], startup.LIVE)
            self.assertIn("--check", cmd)
        else:
            self.assertEqual(cmd[0], "/usr/bin/python3")
            self.assertEqual(cmd[-1], "capture_check.py")
            self.assertEqual(kw["cwd"], startup.LIVE / "deck")
            self.assertFalse(startup.DROP.exists(), "Capture attempted before selector cleanup")
            return subprocess.CompletedProcess(cmd, self.probe_result)
        return subprocess.CompletedProcess(cmd, 0)

    def manager(self, *args):
        if args == ("daemon-reload",):
            return ""
        if args[:2] == ("show", "steam-launcher.service"):
            return f"ActiveState={self.launcher}\nActiveEnterTimestampMonotonic={self.launcher_since}"
        if args[:2] == ("show", "couchside-portal-finish.service"):
            return self.finishing
        self.assertEqual(args[:2], ("show", startup.UNIT))
        return "\n".join((f"MainPID={self.pid}", "ActiveState=" + ("active" if self.pid else "inactive"),
                          "FragmentPath=" + startup.BASE + startup.UNIT, "NeedDaemonReload=no",
                          "DropInPaths=" + startup.CLEAN + self.extra_drop,
                          "ExecStart={ path=" + startup.STOCK + " ; argv[]=fixture ; }"))

    def prepare(self):
        startup.enable()
        self.boot.return_value = SECOND
        startup.prepare()
        self.assertEqual(startup.state(), dict(boot=SECOND, phase="trying"))
        self.assertEqual(startup.DROP.read_bytes(), startup.drop_in())
        self.assertTrue(startup.TICKET.exists())

    def test_opt_in_is_delayed_one_use_and_repeats_only_after_healthy_boot(self):
        self.assertEqual(startup.status(), "off")
        self.assertFalse(startup.BINARY.exists())
        startup.enable()
        self.assertEqual(startup.status(), "pending")
        self.assertEqual(len(startup.hooks()), 4)
        self.assertEqual(stat.S_IMODE(startup.BINARY.stat().st_mode), 0o700)
        self.assertEqual(startup.BINARY.read_bytes(), IMAGE)
        startup.prepare()
        self.assertFalse(startup.TICKET.exists() or startup.DROP.exists())
        self.boot.return_value = SECOND
        startup.prepare()
        self.assertEqual(startup.status(), "pending")
        self.user.reset_mock()
        script = startup.select()
        self.user.assert_not_called()
        self.assertNotIn(b"rm -rf", script)
        self.assertIn(b'exec ' + os.fsencode(startup.BINARY) + b' --xwayland-count 2', script)
        self.assertFalse(startup.TICKET.exists())
        with self.assertRaises((OSError, RuntimeError)):
            startup.select()
        self.pid = 256
        startup.finish()
        self.assertFalse(startup.DROP.exists())
        self.assertEqual(startup.status(), "ready")
        self.same.assert_any_call(startup.BINARY, "/proc/256/exe")
        startup.prepare()
        self.assertFalse(startup.TICKET.exists())
        self.pid = 0
        self.boot.return_value = THIRD
        startup.prepare()
        self.assertTrue(startup.TICKET.exists())
        startup.disable()
        startup.disable()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists() or startup.STATE.exists())
        self.assertEqual(startup.hooks(), [])
        self.assertEqual(startup.BINARY.read_bytes(), IMAGE)
        self.assertEqual(self.pairing.read_bytes(), b"existing pairing")
        self.assertEqual(startup.status(), "off")

    def test_saved_services_are_optional_and_selector_has_stock_fallback(self):
        startup.enable()
        for verb, order in (("prepare", "Before"), ("finish", "After")):
            name = f"couchside-portal-{verb}.service"
            path = startup.UNITS / name
            self.assertEqual((startup.WANTS / name).resolve(), path)
            unit = path.read_text()
            self.assertIn(f"{order}={startup.UNIT}\n", unit)
            self.assertIn(f"ExecStart=/usr/bin/python3 -IB {startup.HELPER} {verb}\n", unit)
            self.assertNotIn("Restart=", unit)
        self.assertFalse((startup.UNITS / (startup.UNIT + ".d")).exists())
        selector = startup.drop_in().decode()
        self.assertIn("ExecStart=:/usr/bin/bash -c ", selector)
        self.assertIn(f"{startup.HELPER} select", selector)
        self.assertTrue(selector.endswith(f"; exec {startup.STOCK}'\n"))

    def test_selector_preserves_last_continued_line_through_command_substitution(self):
        # Reproduce SteamOS's exact trailing "-O '*',eDP-1 \\" and two LFs.
        ending = b" \\\n\t-O '*',eDP-1 \\\n\n"
        self.stock.return_value = SESSION.rstrip() + ending
        self.prepare()
        script = startup.select()
        self.assertIn(ending, script.rstrip(b"\n"))
        # Run the actual drop-in command with a harmless argv recorder and
        # a fixture selector. Never run Gamescope or a real SteamOS session.
        startup.BINARY.write_text('#!/bin/bash\nprintf "%s\\n" "$@"\n')
        startup.BINARY.chmod(0o700)
        startup.HELPER.write_text("import sys\nsys.stdout.buffer.write(" + repr(script) + ")\n")
        cmd = startup.drop_in().decode().split(" -c '", 1)[1].rsplit("'", 1)[0]
        cmd = cmd.replace("/usr/bin/python3", sys.executable).replace(startup.STOCK, "/bin/false")
        cmd = cmd.replace("/usr/bin/bash", "/bin/bash")
        result = REAL_RUN(["/bin/bash", "-c", cmd], check=True, capture_output=True, env={})
        self.assertEqual(result.stdout.splitlines(), [b"--xwayland-count", b"2", b"-e", b"-R",
                                                      b"", b"-T", b"", b"-O", b"*,eDP-1"])

    def test_expired_ticket_is_consumed_before_any_retry(self):
        self.prepare()
        self.clock.return_value += 30 * 10**9
        with self.assertRaises(RuntimeError):
            startup.select()
        self.assertFalse(startup.TICKET.exists())
        startup.cleanup()
        self.assertEqual(startup.status(), "fallback")
        self.boot.return_value = THIRD
        startup.prepare()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        startup.enable()  # Explicit retry still waits for another boot.
        self.assertEqual(startup.status(), "pending")
        startup.prepare()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())

    def test_cross_boot_and_changed_binary_cannot_spend_ticket(self):
        self.prepare()
        self.boot.return_value = THIRD
        with self.assertRaises(RuntimeError):
            startup.select()
        self.assertFalse(startup.TICKET.exists())
        self.boot.return_value = SECOND
        startup.write(startup.TICKET, str(self.clock.return_value).encode())
        startup.BINARY.write_bytes(b"different")
        with self.assertRaises(RuntimeError):
            startup.select()
        self.assertFalse(startup.TICKET.exists())

    def test_failed_capture_keeps_fallback_and_next_boot_stock(self):
        self.prepare()
        startup.select()
        self.pid = 876
        self.probe_result = 1
        with self.assertRaises(RuntimeError):
            startup.finish()
        self.assertEqual(startup.status(), "fallback")
        self.pid = 0
        self.boot.return_value = THIRD
        startup.prepare()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        self.assertEqual(startup.state()["phase"], "trying")

    def test_network_late_never_enables_host_or_restarts_live_connections(self):
        profile = startup.LIVE / "deck"
        (profile / "paired").write_bytes(b"fixture")
        (profile / "address").write_text("192.168.10.5")
        (startup.UNITS / startup.HOST).write_bytes((startup.LIVE / startup.HOST).read_bytes())
        props = dict(UnitFileState="enabled", FragmentPath=str(startup.UNITS / startup.HOST),
                     DropInPaths="", NeedDaemonReload="no", ActiveState="inactive")
        changes = []
        def systemctl(*args):
            if args[:2] == ("show", startup.HOST):
                return "\n".join(k + "=" + v for k, v in props.items())
            changes.append(args)
        self.user.side_effect = systemctl
        with patch.object(startup, "command", return_value="[]") as addresses:
            self.assertFalse(startup.receiver())
            addresses.return_value = json.dumps([{"addr_info": [
                dict(scope="global", local="192.168.10.45", prefixlen=24)]}])
            for field, value in (("UnitFileState", "disabled"), ("ActiveState", "active"),
                                 ("DropInPaths", "custom.conf"), ("NeedDaemonReload", "yes")):
                with patch.dict(props, {field: value}):
                    self.assertTrue(startup.receiver())
            self.assertFalse(changes)
            self.assertTrue(startup.receiver())
            self.assertEqual(changes, [("--no-block", "start", startup.HOST)])

    def test_unstable_steam_never_probes_and_retry_waits_for_monitor(self):
        self.prepare()
        startup.select()
        startup.cleanup()
        self.finishing = "active"
        self.assertEqual(startup.status(), "pending")
        with self.assertRaises(RuntimeError):
            startup.enable()
        self.run.reset_mock()
        self.launcher_since = 35_000_001  # Steam has been up for just under 65 seconds.
        self.assertFalse(startup.healthy())
        self.launcher_since = 35_000_000
        self.launcher = "inactive"
        self.assertFalse(startup.healthy())
        self.run.assert_not_called()
        self.launcher = "active"
        self.assertTrue(startup.healthy())
        self.run.assert_called_once()
        self.finishing = "inactive"
        self.assertEqual(startup.status(), "fallback")

    def test_concurrent_disable_during_probe_cannot_restore_choice(self):
        self.prepare()
        startup.select()
        self.pid = 825
        def disable_while_checking():
            startup.disable()
            return True
        with patch.object(startup, "healthy", side_effect=disable_while_checking):
            startup.finish()
        self.assertFalse(startup.STATE.exists() or startup.hooks())
        self.assertEqual(startup.status(), "off")

    def test_boot_never_waits_for_package_lock(self):
        startup.enable()
        self.boot.return_value = SECOND
        with startup.boot_lock(), patch.object(startup.os, "umask"), self.assertRaises(BlockingIOError):
            startup.main("prepare")
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        self.assertEqual(startup.state()["phase"], "pending")

    def test_stock_process_never_passes_readiness(self):
        self.prepare()
        self.pid = 321
        self.same.return_value = False
        with self.assertRaises(RuntimeError):
            startup.finish()
        self.assertEqual(startup.status(), "fallback")
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())

    def test_replaced_session_stops_health_monitor_early(self):
        self.prepare()
        startup.select()
        self.pid = 123
        def replaced():
            self.pid = 234
            return False
        with patch.object(startup, "healthy", side_effect=replaced) as probe:
            with self.assertRaisesRegex(RuntimeError, "session changed"):
                startup.finish()
            probe.assert_called_once()
        self.assertEqual(startup.status(), "fallback")

    def test_rejects_unsafe_candidates_before_installation(self):
        for content, mode, attrs in ((b"changed", 0o600, []), (IMAGE, 0o622, []),
                                     (IMAGE, 0o600, ["security.capability"])):
            self.source.write_bytes(content)
            self.source.chmod(mode)
            self.xattr.return_value = attrs
            with self.assertRaises(RuntimeError):
                startup.enable()
            self.assertFalse(startup.BINARY.exists() or startup.STATE.exists() or startup.hooks())

    def use_fixture_platform(self):
        dmi = startup.HOME / "dmi"
        dmi.mkdir()
        (dmi / "sys_vendor").write_text("Valve\n")
        model = dmi / "product_name"
        model.write_text("Fremont\n")
        self.enterContext(patch.object(startup, "__file__", str(startup.HELPER)))
        self.enterContext(patch.object(startup, "Path", side_effect=lambda value:
                          dmi if value == "/sys/class/dmi/id" else Path(value)))
        self.enterContext(patch.object(startup.platform, "machine", return_value="x86_64"))
        release = self.enterContext(patch.object(startup.platform, "freedesktop_os_release",
                                                return_value={"ID": "steamos"}))
        free = self.enterContext(patch.object(startup, "free_mb", return_value=2048))
        self.platform.side_effect = self.check_platform
        return release, model, free

    def test_retry_after_one_short_session_is_scheduled_only_after_stable_recovery(self):
        self.use_fixture_platform()
        self.prepare()
        startup.select()
        startup.cleanup()
        tracker = startup.TRACKER
        tracker.parent.mkdir(parents=True, exist_ok=True)
        tracker.write_bytes(b"frog\nfrog\n")
        self.assertEqual(startup.status(), "incompatible")
        tracker.write_bytes(b"frog\n")
        self.launcher_since = 35_000_001
        self.assertEqual(startup.status(), "incompatible")
        self.launcher_since = 35_000_000
        self.assertEqual(startup.status(), "fallback")
        self.assertFalse(startup.healthy())
        startup.enable()
        self.assertEqual(startup.status(), "pending")
        self.boot.return_value = THIRD
        with self.assertRaisesRegex(RuntimeError, "Unsafe session"):
            startup.prepare()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        self.assertEqual(tracker.read_bytes(), b"frog\n")
        tracker.unlink()  # simulate SteamOS cleanup on a normal shutdown
        startup.prepare()
        self.assertTrue(startup.TICKET.exists())

    def test_platform_requires_steam_machine_enabled_portal_and_free_space(self):
        release, model, free = self.use_fixture_platform()
        self.assertEqual(startup.status(), "off")
        release.return_value = {"ID": "bazzite"}
        self.assertFalse(startup.status())
        release.return_value = {"ID": "steamos"}
        model.write_text("Galileo\n")
        self.assertFalse(startup.status())
        model.write_text("Fremont\n")
        free.return_value = 2047
        self.assertFalse(startup.status())
        free.return_value = 2048
        (startup.LIVE / "disabled").touch()
        with self.assertRaises(RuntimeError):
            startup.enable()
        self.assertFalse(startup.STATE.exists() or startup.hooks() or startup.BINARY.exists())

    def test_runtime_symlink_cannot_redirect_override_creation(self):
        startup.enable()
        self.boot.return_value = SECOND
        unrelated = startup.HOME / "unrelated"
        unrelated.mkdir()
        (startup.RUN / "systemd").symlink_to(unrelated, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            startup.prepare()
        self.assertEqual(list(unrelated.iterdir()), [])
        self.assertFalse(startup.TICKET.exists())

    def test_turning_off_host_prevents_selection_without_erasing_the_preference(self):
        startup.enable()
        self.boot.return_value = SECOND
        self.hosting.return_value = False
        startup.prepare()
        self.assertFalse(startup.TICKET.exists() or startup.DROP.exists())
        self.assertEqual(startup.state(), {"boot": FIRST, "phase": "pending"})
        self.assertEqual(self.pairing.read_bytes(), b"existing pairing")

    def test_active_session_is_never_replaced(self):
        startup.enable()
        self.boot.return_value = SECOND
        self.pid = 601
        self.user.reset_mock()
        with self.assertRaises(RuntimeError):
            startup.prepare()
        self.assertTrue(all(call.args[0] == "show" for call in self.user.call_args_list))
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())

    def test_invalid_stock_or_foreign_unit_settings_prevent_arming(self):
        self.stock.return_value = SESSION.replace(b"exec gamescope", b"exec changed")
        with self.assertRaises(RuntimeError):
            startup.enable()
        self.stock.return_value = SESSION
        self.extra_drop = " /unrecognized.conf"
        with self.assertRaises(RuntimeError):
            startup.enable()
        self.assertFalse(startup.hooks() or startup.STATE.exists())
        self.extra_drop = ""
        startup.enable()
        self.boot.return_value = SECOND
        self.stock.side_effect = RuntimeError("Changed package")
        with self.assertRaises(RuntimeError):
            startup.prepare()
        self.assertEqual(startup.status(), "incompatible")
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        startup.disable()
        self.assertFalse(startup.hooks())

    def test_catalog_before_phone_update_does_not_consume_launch_attempt(self):
        startup.enable()
        catalog = startup.AGENT / "portal-release.json"
        approved = catalog.read_bytes()
        catalog.write_text(json.dumps(dict(portable=True, manifest=digest(b"new release"))))
        self.boot.return_value = SECOND
        before = startup.state()
        with self.assertRaisesRegex(RuntimeError, "Portal update required"):
            startup.prepare()
        self.assertEqual(startup.state(), before)
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())
        catalog.write_bytes(approved)
        self.boot.return_value = THIRD
        startup.prepare()
        self.assertEqual(startup.state(), {"boot": THIRD, "phase": "trying"})
        self.assertTrue(startup.TICKET.exists())

    def test_modified_probe_cannot_authorize_startup(self):
        startup.enable()
        self.boot.return_value = SECOND
        (startup.LIVE / "deck/capture_check.py").write_bytes(b"modified")
        with self.assertRaises(RuntimeError):
            startup.prepare()
        self.assertFalse(startup.DROP.exists() or startup.TICKET.exists())

    def test_occupied_paths_are_not_replaced_or_removed(self):
        first = next(iter(startup.units()))
        first.write_bytes(b"custom service")
        for action in (startup.enable, startup.disable):
            with self.assertRaises(RuntimeError):
                action()
        self.assertEqual(first.read_bytes(), b"custom service")
        first.unlink()
        startup.WANTS.mkdir(mode=0o700, exist_ok=True)
        link = startup.WANTS / first.name
        link.symlink_to(self.pairing)
        for action in (startup.enable, startup.disable):
            with self.assertRaises(RuntimeError):
                action()
        self.assertEqual(os.readlink(link), str(self.pairing))
        link.unlink()
        startup.DROP.parent.mkdir(parents=True, exist_ok=True)
        startup.DROP.write_bytes(b"unrelated override")
        with self.assertRaises(RuntimeError):
            startup.disable()
        self.assertEqual(startup.DROP.read_bytes(), b"unrelated override")

    def test_foreign_ticket_preserves_state_and_override(self):
        self.prepare()
        original = startup.state()
        startup.TICKET.write_bytes(b"custom data")
        with self.assertRaises(RuntimeError):
            startup.disable()
        self.assertEqual(startup.TICKET.read_bytes(), b"custom data")
        self.assertEqual(startup.DROP.read_bytes(), startup.drop_in())
        self.assertEqual(startup.state(), original)
        self.assertEqual(len(startup.hooks()), 4)

    def test_enable_rolls_back_new_hooks_if_reload_fails(self):
        reloads = []
        def fail_once(*args):
            if args == ("daemon-reload",):
                reloads.append(args)
                if len(reloads) == 1:
                    raise subprocess.CalledProcessError(1, args)
            return self.manager(*args)
        self.user.side_effect = fail_once
        with self.assertRaises(subprocess.CalledProcessError):
            startup.enable()
        self.assertFalse(startup.STATE.exists() or startup.hooks())
        self.assertEqual(len(reloads), 2)

    def test_unsafe_state_is_never_followed(self):
        startup.STATE.symlink_to(self.pairing)
        with self.assertRaises((RuntimeError, OSError)):
            startup.enable()
        with self.assertRaises((RuntimeError, OSError)):
            startup.disable()
        self.assertTrue(startup.STATE.is_symlink())
        self.assertEqual(self.pairing.read_bytes(), b"existing pairing")


if __name__ == "__main__":
    unittest.main()
