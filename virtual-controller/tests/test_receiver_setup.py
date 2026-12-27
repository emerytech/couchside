# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the receiver setup in a fake home, with all system commands mocked."""
import os
from pathlib import Path
import runpy
import stat
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


HERE = Path(__file__).resolve().parents[1]


class ReceiverSetup(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        src = (HERE/"enable-receiver.sh").read_text().split("<<'PY'\n", 1)[1].rsplit("\nPY", 1)[0]
        self.setup = {"__name__": "setup"}
        exec(compile(src, "enable-receiver.sh", "exec"), self.setup)
        self.main = self.setup["main"]
        self.rule = self.home/self.setup["RULE"].name
        self.device = self.home/"uhid"
        self.device.touch()
        self.sysfs = self.home/"sysfs"
        self.sysfs.mkdir()
        (self.sysfs/"dev").write_text("10:239\n")
        self.setup.update(RULE=self.rule, DEVICE=self.device, SYSFS=self.sysfs)
        self.account = SimpleNamespace(pw_uid=1000, pw_name="deck", pw_dir=str(self.home))
        self.enterContext(patch("pwd.getpwuid", return_value=self.account))
        self.enterContext(patch("os.getuid", return_value=1000))
        self.enterContext(patch("os.geteuid", return_value=1000))
        self.platform = "steamos"
        self.access = False
        self.allowed = True
        self.aliases = (self.home,)
        settings = runpy.run_path(str(HERE/"py_modules/handheld.py"))["stock_service_settings"]
        self.enterContext(patch("platform.freedesktop_os_release", side_effect=lambda: {"ID": self.platform}))
        self.platform_loader = self.enterContext(patch("runpy.run_path", return_value={
            "stock_service_settings": settings,
            "account_supported": lambda account: self.allowed,
            "system_id": lambda: self.platform,
            "home_aliases": lambda home: self.aliases,
        }))
        self.uid = 0
        self.gid = 0
        self.mode = 0o600

        real_stat = Path.stat

        def fake_stat(path, **kwargs):
            info = real_stat(path, **kwargs)
            if path == self.rule:
                return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_nlink=info.st_nlink)
            if path == self.device and stat.S_ISREG(info.st_mode):
                return SimpleNamespace(st_uid=self.uid, st_gid=self.gid,
                                       st_mode=stat.S_IFCHR | self.mode, st_rdev=os.makedev(10, 239))
            if path in (self.home, self.helper):
                return SimpleNamespace(st_uid=1000, st_mode=info.st_mode, st_nlink=info.st_nlink)
            return info
        self.base = self.home/".local/opt/couchside/wifi-pad"
        self.helper = self.base/"py_modules/handheld.py"
        self.enterContext(patch.object(Path, "stat", fake_stat))
        self.enterContext(patch.object(Path, "lstat", lambda path: fake_stat(path, follow_symlinks=False)))
        self.enterContext(patch.object(subprocess, "run", side_effect=self.command))
        self.service = self.setup["SERVICE"]
        self.unit = self.home/".config/systemd/user"/self.service
        self.link = self.unit.parent/"default.target.wants"/self.service
        self.link.parent.mkdir(parents=True)
        self.helper.parent.mkdir(parents=True)
        self.helper.touch()
        self.template = (HERE/self.service).read_bytes()
        (self.base/self.service).write_bytes(self.template)
        (self.base/"pad.py").write_text("# sender")
        self.config = self.home/".config/couchside/wifi-pad"
        self.config.mkdir(parents=True)
        for name in ("peer.pem", "local.pem", "private.key"):
            (self.config/name).write_text(name)
        self.calls = []
        self.dropins = ""
        self.foreign = None
        self.active = False
        self.fail_start = False

    def command(self, args, **kwargs):
        self.calls.append(args)
        if args[0] == "/usr/bin/systemd-run":
            self.assertEqual(args[1:5], ["--user", "--quiet", "--wait", "--collect"])
            self.assertEqual(args[-1], str(self.device))
            compile(args[-2], "<access>", "exec")
            return SimpleNamespace(returncode=0 if self.access else 1)
        if args[0] == "/usr/bin/systemctl":
            self.assertEqual(args[1], "--user")
            if args[2] == "show":
                path = self.foreign or (str(self.unit) if self.unit.exists() else "")
                state = "loaded" if path else "not-found"
                return SimpleNamespace(returncode=0 if path else 4, stdout=(
                    f"LoadState={state}\nFragmentPath={path}\nDropInPaths={self.dropins}\n"))
            if args[2] == "daemon-reload":
                return
            self.assertEqual(args[-1], self.service)
            if args[2] == "enable":
                self.assertEqual(args[3], "--now")
                if not self.link.exists():
                    self.link.symlink_to(self.unit)
                self.active = not self.fail_start
            elif args[2] == "stop":
                self.active = False
            elif args[2] in ("is-active", "try-restart"):
                if not self.active:
                    raise subprocess.CalledProcessError(3, args)
            else:
                self.fail(args)
            return
        self.assertEqual(args[0], "/usr/bin/sudo")
        if args[1] == "-v":
            return
        self.assertEqual(args[1], "-n")
        if args[2] == "/usr/bin/dd":
            self.assertIn("conv=excl", args)
            self.assertIn("of="+str(self.rule), args)
            with self.rule.open("xb") as out:
                out.write(kwargs["input"])
        elif args[2] == "/usr/bin/udevadm":
            if args[3] == "trigger":
                self.assertEqual(args[4:], ["--action=change", "--settle", str(self.sysfs)])
                if self.rule.exists():
                    self.uid = self.account.pw_uid
            else:
                self.assertEqual(args[3:], ["control", "--reload-rules"])
        elif args[2] == "/usr/bin/chown":
            self.assertEqual(args[3:], ["--no-dereference", f"--from={self.account.pw_name}:root",
                                        "root:root", str(self.device)])
            self.uid = 0
        elif args[2] == "/usr/bin/rm":
            self.assertEqual(args[3:], ["--", str(self.rule)])
            self.rule.unlink()
        else:
            self.fail(args)

    def test_enable_disable_reenable_and_keep_pairing(self):
        self.main("--enable")
        self.assertTrue(self.active)
        self.assertEqual(self.uid, 1000)
        self.assertEqual(self.unit.read_bytes(), self.template)
        self.assertEqual(self.rule.read_text(),
                         'SUBSYSTEM=="misc", KERNEL=="uhid", OWNER="deck", MODE="0600"\n')
        self.calls.clear()
        self.main("--enable")
        self.main("--restart")
        self.assertTrue(any("try-restart" in call for call in self.calls))
        self.assertFalse(any("sudo" in call[0] for call in self.calls))
        self.main("--disable")
        self.assertFalse(self.active)
        self.assertEqual(self.uid, 0)
        for path in (self.rule, self.unit, self.link):
            self.assertFalse(os.path.lexists(path))
        self.calls.clear()
        self.main("--disable")
        self.assertFalse(any("sudo" in call[0] for call in self.calls))
        self.main("--enable")
        for path in self.config.iterdir():
            self.assertEqual(path.read_text(), path.name)
        self.assertTrue(self.active)

    def test_bazzite_uses_existing_uhid_access_without_admin_or_rule(self):
        self.platform = "bazzite"
        self.dropins = "/usr/lib/systemd/user/service.d/10-timeout-abort.conf"
        self.account.pw_name = "player"
        self.mode = 0o660
        self.access = True
        self.main("--enable")
        self.assertTrue(self.active)
        self.main("--restart")
        self.main("--disable")
        self.assertFalse(self.active)
        self.assertFalse(self.rule.exists())
        self.assertEqual(self.mode, 0o660)
        self.assertFalse(any("sudo" in cmd[0] for cmd in self.calls))

    def test_bazzite_custom_uhid_without_access_refused_before_changes(self):
        self.platform = "bazzite"
        self.account.pw_name = "player"
        self.mode = 0o660
        with self.assertRaisesRegex(SystemExit, "Custom"):
            self.main("--enable")
        self.assertFalse(self.unit.exists())
        self.assertFalse(self.rule.exists())
        self.assertFalse(any("sudo" in cmd[0] for cmd in self.calls))

    def test_bazzite_grant_and_revocation_belong_to_the_login(self):
        self.platform = "bazzite"
        self.account.pw_name = "player"
        self.main("--enable")
        original = self.rule.read_text()
        self.assertEqual(original, 'SUBSYSTEM=="misc", KERNEL=="uhid", OWNER="player", MODE="0600"\n')
        self.account.pw_name = "someone"
        with self.assertRaisesRegex(SystemExit, "Existing rule differs"):
            self.main("--disable")
        self.assertEqual(self.rule.read_text(), original)
        self.account.pw_name = "player"
        self.main("--disable")
        self.assertEqual(self.uid, 0)
        self.assertFalse(self.rule.exists())

    def test_root_unexpected_login_and_linked_module_refused(self):
        self.account.pw_uid = 0
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.platform_loader.assert_not_called()
        self.account.pw_uid = 1000
        self.allowed = False
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.allowed = True
        self.account.pw_name = 'p", MODE="0666'
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.account.pw_name = "deck"
        self.helper.unlink()
        self.helper.symlink_to(self.base/"pad.py")
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.assertFalse(self.calls)

    def test_systemd_links_may_use_verified_home_alias(self):
        self.platform = "bazzite"
        self.access = True
        self.main("--enable")
        alias = Path("/home/player")
        self.aliases = (self.home, alias)
        self.foreign = str(alias / self.unit.relative_to(self.home))
        self.link.unlink()
        self.link.symlink_to(self.foreign)
        self.main("--restart")
        self.aliases = (self.home,)
        with self.assertRaisesRegex(SystemExit, "autostart"):
            self.main("--disable")
        self.assertTrue(self.active)

    def test_conflicts_fail_before_changes(self):
        for path in (self.unit, self.link, self.rule):
            for kind in ("custom", "symlink"):
                with self.subTest(path=path, kind=kind):
                    if kind == "custom":
                        path.write_text("custom")
                    else:
                        path.symlink_to(self.home/"missing")
                    for action in ("--enable", "--disable", "--restart"):
                        with self.assertRaises(SystemExit):
                            self.main(action)
                    self.assertTrue(os.path.lexists(path))
                    path.unlink()
        self.assertFalse(any("sudo" in call[0] for call in self.calls))

    def test_other_service_or_dropins_not_touched(self):
        self.foreign = "/etc/systemd/user/" + self.service
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.foreign = None
        self.main("--enable")
        self.dropins = "/etc/systemd/user/service.d/custom.conf"
        self.calls.clear()
        for action in ("--disable", "--restart", "--enable"):
            with self.assertRaises(SystemExit):
                self.main(action)
        self.assertTrue(self.active)
        self.assertTrue(all("show" in call for call in self.calls))

    def test_nonstandard_permissions_never_overridden(self):
        self.uid = 1200
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.uid = 0
        self.main("--enable")
        self.mode = 0o660
        self.main("--disable")
        self.assertEqual(self.uid, 1000)
        self.assertFalse(self.rule.exists())

    def test_restart_does_not_start_inactive_or_invoke_sudo(self):
        self.unit.write_bytes(self.template)
        with self.assertRaises(subprocess.CalledProcessError):
            self.main("--restart")
        self.assertFalse(any("sudo" in call[0] or "try-restart" in call for call in self.calls))

    def test_failed_start_revokes_new_access(self):
        self.fail_start = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.main("--enable")
        self.assertEqual(self.uid, 0)
        self.assertFalse(self.rule.exists())
        self.assertFalse(os.path.lexists(self.link))

    def test_missing_pairing_and_unsafe_paths(self):
        peer = self.config/"peer.pem"
        peer.unlink()
        with self.assertRaises(SystemExit):
            self.main("--enable")
        peer.write_text("peer")
        self.device.unlink()
        self.device.symlink_to(peer)
        with self.assertRaises(SystemExit):
            self.main("--enable")
        self.link.parent.rmdir()
        self.link.parent.symlink_to(self.home)
        with self.assertRaises(SystemExit):
            self.main("--disable")
        self.assertFalse(any("sudo" in call[0] for call in self.calls))
