"""Portable agent lifecycle. No real network, Steam profiles or systemd."""
import json
from pathlib import Path
import stat
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

if __package__:
    from . import test_portal_addon_install as fixtures
else:
    import test_portal_addon_install as fixtures

addon = fixtures.addon


class EligibilityTests(unittest.TestCase):
    def setUp(self):
        self.release = dict(ID="bazzite", VARIANT_ID="bazzite-deck-nvidia")
        self.os_name = self.enterContext(patch.object(addon.platform, "system", return_value="Linux"))
        self.arch = self.enterContext(patch.object(addon.platform, "machine", return_value="x86_64"))
        self.enterContext(patch.object(addon.platform, "freedesktop_os_release", return_value=self.release))
        self.uid = self.enterContext(patch.object(addon.os, "getuid", return_value=1000))
        self.enterContext(patch.object(addon.os, "geteuid", return_value=1000))
        self.access = self.enterContext(patch.object(addon.os, "access", return_value=True))
        self.gpu, self.version, self.sock = Mock(), Mock(), Mock()
        self.sock.parent = Path("/nonexistent-qa-socket-directory")
        self.gpu.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFCHR)
        self.version.read_text.return_value = "NVRM version: NVIDIA Linux driver"
        self.sock.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFSOCK, st_uid=1000)
        self.enterContext(patch.multiple(addon, PINNED={"portable": True}, DRIVER=self.version,
                                        NVIDIA=self.gpu, GAMESCOPE=self.sock))
        self.enterContext(patch.object(Path, "exists", return_value=False))
        self.enterContext(patch.object(Path, "is_symlink", return_value=False))

    def test_bazzite_requires_nvidia_gaming_image_and_device_access(self):
        self.assertTrue(addon.supported())
        self.assertEqual(addon.model(), addon.BAZZITE)
        for field, value in (("ID", "fedora"), ("VARIANT_ID", "bazzite-nvidia"),
                             ("VARIANT_ID", "bazzite-deck"), ("VARIANT_ID", "")):
            with patch.dict(self.release, {field: value}):
                self.assertFalse(addon.supported())
        for flag, value in ((self.os_name, "Windows"), (self.uid, 0), (self.arch, "aarch64"),
                            (self.access, False), (self.version.read_text, "nouveau"),
                            (self.gpu.lstat, SimpleNamespace(st_mode=stat.S_IFREG))):
            with patch.object(flag, "return_value", value):
                self.assertFalse(addon.supported())
        self.gpu.lstat.side_effect = FileNotFoundError
        self.assertFalse(addon.supported())

    def test_steamos_still_requires_known_hardware(self):
        self.release.update(ID="steamos")
        for hardware in addon.MODELS:
            with patch.object(Path, "read_text", side_effect=hardware):
                self.assertTrue(addon.supported())
        for model in (("Generic", "Desktop"), addon.BAZZITE):
            with patch.object(Path, "read_text", side_effect=model):
                self.assertFalse(addon.supported())

    def test_stale_or_unowned_socket_does_not_grant_gaming_mode(self):
        with patch.object(addon.subprocess, "run") as run:
            self.sock.lstat.return_value.st_uid = 1001
            self.assertFalse(addon.gaming_mode())
            run.assert_not_called()
            self.sock.lstat.return_value.st_uid = 1000
            run.side_effect = subprocess.CalledProcessError(1, ["pgrep"])
            self.assertFalse(addon.gaming_mode())
            run.side_effect = None
            run.return_value.stdout = b"GAMESCOPE_FOCUSED_APP: no such atom"
            self.assertFalse(addon.gaming_mode())
            run.return_value.stdout = b"GAMESCOPE_FOCUSED_APP(CARDINAL) = 769\n"
            self.assertTrue(addon.gaming_mode())
            self.assertEqual(run.call_args.args[0][0], "/usr/bin/xprop")


class PortableInstallTests(unittest.TestCase):
    def setUp(self):
        f = self.f = fixtures.PortalInstallTests()
        self.addCleanup(f.doCleanups)
        f.setUp()
        addon.package().unlink()
        for p in f.keys.iterdir():
            p.unlink()
        f.keys.rmdir()
        self.model = ("VALVE", "GALILEO")
        self.tiles = []
        settings = patch.multiple(addon, model=lambda: self.model,
                                  shortcut=lambda action: self.tiles.append(action) or "pending",
                                  CATALOG=addon.BASE / "portal-release.json")
        settings.start()
        self.addCleanup(settings.stop)
        which = patch.object(addon.shutil, "which", return_value="/usr/bin/qml6")
        which.start()
        self.addCleanup(which.stop)
        f.bundle("0.1.0-beta.1", portable=True)
        addon.put(addon.CATALOG, json.dumps(f.bind).encode())
        self.assertEqual(addon.release(), f.bind)

    def enroll(self, profile="deck", marker="remote-paired"):
        folder = addon.LIVE / profile
        for name, value in (("token", b"a"*64), ("peer.pem", self.f.peer), ("address", b"192.168.1.25"),
                            (marker, fixtures.sha(self.f.peer).encode())):
            addon.put(folder / name, value)

    def snapshot(self):
        return {p: p.read_bytes() for p in addon.LIVE.rglob("*") if p.is_file()}

    def test_only_registered_install_refreshes_grid_not_status_or_disable(self):
        with (patch.object(addon, "shortcut", return_value="registered"),
              patch.object(addon, "refresh_shortcut_art") as art):
            addon.apply("enable")
            addon.status()
            addon.apply("disable")
            art.assert_called_once_with()
        with patch.object(addon, "refresh_shortcut_art") as art:
            addon.apply("enable")
            art.assert_not_called()

    def test_new_device_has_no_grants_and_no_legacy_dependency(self):
        for model, profile, role in [(("VALVE", "GALILEO"), "machine", "handheld"),
                                     (("LENOVO", "83N0"), "machine", "handheld"),
                                     (("VALVE", "FREMONT"), "deck-oled", "host")]:
            with self.subTest(model=model):
                self.model = model
                self.assertEqual(addon.status()["role"], role)
                result = addon.apply("enable")
                self.assertTrue(result["enabled"] and result["installed"])
                self.assertIn("Accept the Steam prompt", result["detail"])
                self.assertEqual(addon.PAD.read_bytes(), self.f.stock)
                self.assertFalse(self.f.active or self.f.enabled)
                keys = [p for p in addon.LIVE.glob("*/private.key")]
                expected = {"deck", profile} if role == "host" else {"deck", profile, "bazzite"}
                self.assertEqual({p.parent.name for p in keys}, expected)
                self.assertEqual(len({p.read_bytes() for p in keys}), len(expected))
                self.assertTrue(all(p.stat().st_mode & 0o777 == 0o600 for p in keys))
                self.assertFalse({"token", "address", "paired", "remote-paired", "controller.pin",
                                  "peer.pem", "steam-view"} & {p.name for p in self.snapshot()})
                addon.LIVE.rename(addon.ROOT / model[1])
                addon.UNIT.unlink()
        self.assertEqual(self.tiles.count("ensure"), 3)

    def test_kde_staging_but_only_enable_in_gaming_mode_with_signed_nv_host(self):
        self.model = addon.BAZZITE
        with patch.object(addon, "gaming_mode", return_value=False) as active:
            state = addon.status()
            self.assertTrue(state["supported"])
            self.assertEqual(state["role"], "host")
            self.assertFalse(state["available"])
            self.assertIn("Gaming Mode", state["detail"])
            with self.assertRaises(ValueError):
                addon.apply("enable")
            active.return_value = True
            with self.assertRaises((ValueError, FileNotFoundError)):
                addon.apply("enable")  # No NVIDIA host in the old package.
            self.assertFalse(addon.LIVE.exists())
            self.f.bundle("0.1.0-beta.33", {"deck/host-nv": b"test NV host"}, portable=True)
            with patch.object(addon.shutil, "which", return_value=None):
                enabled = addon.apply("enable")
            self.assertTrue(enabled["enabled"])
            self.assertIn("Bazzite NVIDIA", enabled["detail"])
            self.assertNotIn("Steam Machine", enabled["detail"])
            self.assertEqual({p.parent.name for p in addon.LIVE.glob("*/private.key")}, {"deck", "deck-oled"})
            active.return_value = False
            self.assertFalse(addon.apply("disable")["enabled"])

    def test_bazzite_upgrade_restarts_paired_host_without_changing_autostart(self):
        self.model = addon.BAZZITE
        nv = {"deck/host-nv": b"test NV host"}
        with patch.object(addon, "gaming_mode", return_value=True):
            self.f.bundle("0.1.0-beta.33", nv, portable=True)
            addon.apply("enable")
            self.enroll("deck-oled", "paired")
            for autostart, version in ((False, "0.1.0-beta.34"), (True, "0.1.0-beta.35")):
                with self.subTest(autostart=autostart):
                    self.f.active, self.f.enabled = True, autostart
                    self.f.actions.clear()
                    self.f.bundle(version, nv, portable=True)
                    self.assertEqual(addon.apply("enable")["version"], version)
                    self.assertTrue(self.f.active)
                    self.assertEqual(self.f.enabled, autostart)
                    self.assertLess(self.f.actions.index("stop"), self.f.actions.index("start"))
                    self.assertNotIn("disable" if autostart else "enable", self.f.actions)
                    self.assertEqual((addon.LIVE / "deck-oled/paired").read_text(), fixtures.sha(self.f.peer))

    def test_gaming_mode_loss_during_install_rolls_back(self):
        self.model = addon.BAZZITE
        self.f.bundle("0.1.0-beta.33", {"deck/host-nv": b"test NV host"}, portable=True)
        with patch.object(addon, "gaming_mode", side_effect=[True, False]):
            with self.assertRaises(ValueError):
                addon.apply("enable")
        self.assertFalse(addon.LIVE.exists() or addon.UNIT.exists())

    def test_private_setup_uses_only_validated_display_and_never_adds_a_kde_tile(self):
        self.model = addon.BAZZITE
        self.f.bundle("0.1.0-beta.34", {"deck/host-nv": b"private game host"}, portable=True)
        self.enterContext(patch.object(addon, "GAMESCOPE", addon.BASE / "gamescope-0"))
        state = dict(headless=True, ready=False, busy=False, detail="Run local setup")
        check = self.enterContext(patch.object(addon, "display_status", return_value=state))
        result = addon.status()
        self.assertTrue(result["headless"])
        self.assertFalse(result["available"])
        with self.assertRaises(ValueError):
            addon.apply("enable")
        (addon.BASE / addon.PRIVATE_DISPLAY).mkdir(mode=0o700)
        check.return_value = {}
        self.assertFalse(addon.gaming_mode())
        self.assertTrue(addon.status()["busy"])
        state["ready"] = True
        check.return_value = state
        self.assertTrue(addon.apply("enable")["enabled"])
        self.assertFalse(self.tiles)
        self.enroll("deck-oled", "paired")
        self.f.active = True
        state.update(ready=False, busy=True)
        with self.assertRaises(ValueError):
            addon.apply("disable")
        self.assertTrue(self.f.active)
        state.update(ready=True, busy=False)
        for startup in (False, True):
            self.f.enabled = startup
            self.assertFalse(addon.apply("disable")["enabled"])
            self.assertFalse(self.f.active or self.f.enabled)
            self.assertTrue(addon.apply("enable")["enabled"])
            self.assertTrue(self.f.active)
            self.assertEqual(startup, self.f.enabled)
        self.assertFalse(self.tiles)

    def test_invalid_display_status_never_grants_private_access(self):
        addon.put(addon.BASE / "portal_display.py", b"fake")
        with patch.object(addon.subprocess, "run") as run:
            for out in (b"bad", b"{}", b'{"headless":true,"ready":true,"busy":0,"detail":"bad"}'):
                run.return_value = SimpleNamespace(stdout=out, returncode=0)
                self.assertEqual(addon.display_status(), {})
            state = dict(headless=True, ready=True, busy=False, detail="OK")
            run.return_value = SimpleNamespace(stdout=json.dumps(state), returncode=1)
            self.assertEqual(addon.display_status(), {})
            run.return_value.returncode = 0
            self.assertEqual(addon.display_status(), state)
            self.assertEqual(run.call_args.args[0][-1], "status")

    def test_only_running_verified_steam_machine_compositor_removes_controller_notice(self):
        self.model = ("VALVE", "FREMONT")
        binary = addon.BASE / "gamescope"
        process = addon.BASE / "123"
        process.mkdir()
        (process/"exe").symlink_to(binary)
        self.enterContext(patch.multiple(addon, PROC=addon.BASE, COMPOSITOR=binary, CAPTURE=fixtures.sha(b"valid")))
        self.assertTrue(addon.status()["controller_only"])
        addon.put(binary, b"wrong")
        with patch.object(addon, "run", return_value=SimpleNamespace(stdout=b"123")):
            self.assertFalse(addon.compatible_compositor())
            addon.put(binary, b"valid")
            self.assertTrue(addon.compatible_compositor())
            binary.replace(addon.BASE/"different")
            self.assertFalse(addon.compatible_compositor())
        with patch.object(addon, "compatible_compositor", return_value=True):
            self.assertNotIn("controller_only", addon.status())
        self.model = ("VALVE", "GALILEO")
        self.assertNotIn("controller_only", addon.status())

    def test_startup_is_independent_of_approval_and_disable_keeps_peers(self):
        self.model = ("VALVE", "FREMONT")
        addon.apply("enable")
        addon.put(addon.BASE / "portal_startup.py", b"# fixture")
        options = {"status": "off"}
        def action(verb):
            if verb != "status":
                options["status"] = {"enable": "pending", "disable": "off"}[verb]
            return options["status"]
        with patch.object(addon, "startup", side_effect=action):
            self.assertNotIn("streaming_startup", addon.status())
            self.f.enabled = True
            self.assertNotIn("streaming_startup", addon.status())
            self.enroll("deck", "paired")
            self.enroll("deck-oled", "paired")
            before = self.snapshot()
            self.assertEqual(addon.status()["streaming_startup"], "off")
            self.f.stream = True
            with self.assertRaises(ValueError):
                addon.apply("startup-enable")
            self.f.stream = False
            self.assertEqual(addon.apply("startup-enable")["streaming_startup"], "pending")
            self.assertEqual(self.snapshot(), before)
            self.assertTrue(self.f.enabled)
            self.assertEqual(addon.apply("startup-disable")["streaming_startup"], "off")
            self.assertEqual(self.snapshot(), before)
            addon.apply("startup-enable")
            self.assertFalse(addon.apply("disable")["enabled"])
            self.assertEqual(options["status"], "off")
            for name in ("deck", "deck-oled"):
                path = addon.LIVE / name / "paired"
                self.assertEqual(path.read_bytes(), before[path])

    def test_startup_never_accepts_handheld_or_changed_receiver(self):
        addon.apply("enable")
        with patch.object(addon, "startup", return_value="off") as helper:
            with self.assertRaises(ValueError):
                addon.apply("startup-enable")
            helper.assert_not_called()
            self.model = ("VALVE", "FREMONT")
            self.f.enabled = True
            self.enroll("deck", "paired")
            addon.put(addon.UNIT, b"local customization")
            self.assertNotIn("streaming_startup", addon.status())
            with self.assertRaises(ValueError):
                addon.apply("startup-enable")

    def test_handheld_adds_bazzite_without_touching_existing_pairings(self):
        self.f.bundle("0.1.0-beta.32", portable=True)
        addon.apply("enable")
        # Prior portable installers had no Bazzite profile.
        extra = addon.LIVE / "bazzite"
        for file in extra.iterdir():
            file.unlink()
        extra.rmdir()
        self.enroll("machine")
        self.enroll("deck")
        existing = {p: data for p, data in self.snapshot().items() if p.parent.name in ("machine", "deck")}
        self.f.bundle("0.1.0-beta.33", {"deck/host-nv": b"test NV host"}, portable=True)
        self.assertTrue(addon.apply("enable")["enabled"])
        self.assertEqual({p.name for p in extra.iterdir()}, {"private.key", "local.pem"})
        self.assertNotEqual((extra / "private.key").read_bytes(), (addon.LIVE / "machine/private.key").read_bytes())
        for p, data in existing.items():
            self.assertEqual(p.read_bytes(), data)
        self.enroll("bazzite")
        saved = self.snapshot()
        addon.apply("disable")
        addon.apply("enable")
        self.assertEqual(saved, self.snapshot())
        self.assertFalse(list(addon.ROOT.glob("installed.previous.*")))
        (extra / "private.key").unlink()
        with self.assertRaises(FileNotFoundError):
            addon.apply("enable")

    def test_bazzite_profile_is_never_seeded_or_allowed_to_host(self):
        self.f.bundle("0.1.0-beta.33", {"bazzite/preloaded": b"reject"}, portable=True)
        with self.assertRaises(ValueError):
            addon.apply("enable")
        self.f.bundle("0.1.0-beta.33", portable=True)
        addon.apply("enable")
        self.enroll("bazzite", marker="paired")
        with self.assertRaises(ValueError):
            addon.apply("enable")

    def test_cached_reenable_and_update_preserve_independent_grants(self):
        self.model = ("VALVE", "FREMONT")
        addon.apply("enable")
        self.enroll("deck-oled", "paired")
        self.enroll("deck", "paired")
        addon.put(addon.LIVE / "deck/steam-view", fixtures.sha(self.f.peer).encode())
        self.f.enabled = self.f.active = True
        saved = self.snapshot()
        self.assertFalse(addon.apply("disable")["enabled"])
        self.assertTrue(addon.apply("enable")["enabled"])
        self.assertEqual(self.snapshot(), saved)
        self.f.bundle("0.1.0-beta.2", portable=True)
        self.assertTrue(addon.status()["update_available"])
        self.assertEqual(addon.apply("enable")["version"], "0.1.0-beta.2")
        self.assertTrue(self.f.enabled and self.f.active)
        self.assertFalse(list(addon.ROOT.glob("installed.previous.*")))
        self.assertEqual(list(addon.ROOT.glob("bundle-*.tar")), [addon.package()])
        self.assertFalse((addon.LIVE / "deck-oled/steam-view").exists())
        for path, data in saved.items():
            if path.parent.name in addon.PROFILES:
                self.assertEqual(path.read_bytes(), data)

    def test_failed_update_restores_files_and_unit(self):
        addon.apply("enable")
        self.enroll()
        saved = self.snapshot()
        unit = addon.UNIT.read_bytes()
        self.f.bundle("0.1.0-beta.2", portable=True)
        self.f.fail_once = "daemon-reload"
        with self.assertRaises(subprocess.CalledProcessError):
            addon.apply("enable")
        self.assertEqual(self.snapshot(), saved)
        self.assertEqual(addon.UNIT.read_bytes(), unit)
        self.assertEqual(self.tiles.count("ensure"), 1)

    def test_update_does_not_discard_unmanaged_files(self):
        addon.apply("enable")
        addon.put(addon.LIVE / "custom.txt", b"keep me")
        self.f.bundle("0.1.0-beta.2", portable=True)
        addon.apply("enable")
        [backup] = addon.ROOT.glob("installed.previous.*")
        self.assertEqual((backup / "custom.txt").read_bytes(), b"keep me")

    def test_partial_download_is_discarded(self):
        addon.package().unlink()
        def interrupted(args, **kwargs):
            self.assertEqual(args[-1], "https://downloads.couchside.tv/portal/0.1.0-beta.1/Couchside-Portal.tar")
            Path(args[-2]).write_bytes(b"partial")
            raise subprocess.TimeoutExpired(args, 45)
        with patch.object(addon.subprocess, "run", side_effect=interrupted):
            with self.assertRaises(subprocess.TimeoutExpired):
                addon.apply("enable")
        self.assertEqual([p.name for p in addon.ROOT.iterdir()], ["addon.lock"])
        self.assertFalse(addon.UNIT.exists())
        self.assertFalse(self.tiles)

    def test_invalid_download_versions_cannot_change_source(self):
        with patch.object(addon.subprocess, "run") as network:
            for version in ("latest", "../release", "0.1.0-beta.1/other", "0.1.0-beta.2?x=1"):
                with patch.dict(addon.PINNED, version=version), self.assertRaises(ValueError):
                    addon.get_package()
            network.assert_not_called()

    def test_storage_and_busy_checks_before_fetch(self):
        addon.package().unlink()
        with patch.object(addon, "enough_space", return_value=False):
            self.assertFalse(addon.status()["available"])
            with self.assertRaises(ValueError):
                addon.apply("enable")
        self.f.stream = True
        self.assertTrue(addon.status()["busy"])
        with self.assertRaises(ValueError):
            addon.apply("enable")
        self.assertFalse(addon.LIVE.exists())

    def test_preserve_identity_on_partial_grant_and_broken_profile(self):
        addon.apply("enable")
        self.enroll()
        self.f.bundle("0.1.0-beta.2", portable=True)
        for path in ("deck/token", "machine/private.key"):
            field = addon.LIVE / path
            original = field.read_bytes()
            field.unlink()
            before = self.snapshot()
            with self.assertRaises((ValueError, OSError)):
                addon.apply("enable")
            self.assertEqual(before, self.snapshot())
            addon.put(field, original)

    def test_seeded_archive_and_dangling_service_link_are_refused(self):
        self.f.bundle("0.1.0-beta.2", {"deck/token": b"invalid"}, portable=True)
        with self.assertRaises(ValueError):
            addon.apply("enable")
        self.f.bundle("0.1.0-beta.2", portable=True)
        addon.UNIT.symlink_to(addon.BASE / "missing")
        with self.assertRaises(ValueError):
            addon.apply("enable")
        self.assertTrue(addon.UNIT.is_symlink())
        self.assertFalse(addon.LIVE.exists())
