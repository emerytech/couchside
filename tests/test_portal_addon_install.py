"""Exercise the Portal installer with signed fixtures, no hardware or live services."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "portal_addon_fixture", Path(__file__).resolve().parents[1] / "agent/portal_addon.py")
addon = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(addon)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class PortalInstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        root, unit, pad = base / "portal-beta", base / "systemd" / addon.SERVICE, base / "pad" / "Wi-Fi Pad"
        live = root / "installed"
        self.keys = root / "handheld-identity"
        for directory in (root, unit.parent, pad.parent, self.keys):
            directory.mkdir(mode=0o700)
        self.stock = b"original controller"
        self.bind = dict(host="fixture", model="83N0", original_pad=sha(self.stock), role="handheld")
        self.active = self.enabled = self.stream = False
        self.fail_once = None
        self.actions = []
        self.real_run = addon.run
        overrides = patch.multiple(
            addon, BASE=base, PINNED=self.bind, ROOT=root, LIVE=live, UNIT=unit,
            PAD=pad, DISABLED=live / "disabled", supported=lambda: True, run=self.command)
        overrides.start()
        self.addCleanup(overrides.stop)
        sleep = patch.object(addon.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)
        addon.put(pad, self.stock, 0o700)
        for key in ("private.key", "local.pem"):
            addon.put(self.keys / key, b"test-only " + key.encode())

        # Only the installer and local OpenSSL/SHA tools ever see this ephemeral fixture.
        self.key = base / "test.key"
        self.real_run("openssl", "genpkey", "-algorithm", "ED25519", "-out", self.key)
        self.pub = self.real_run("openssl", "pkey", "-in", self.key, "-pubout").stdout
        self.peer = self.real_run("openssl", "req", "-new", "-x509", "-key", self.key,
                                  "-subj", "/CN=test-fixture", "-days", "1").stdout
        self.bundle("1")

    def command(self, *args, cwd=None, check=True):
        code, output = 0, b""
        if args[0] == "systemctl":
            self.assertEqual(args[1], "--user")
            action = args[2]
            self.actions.append(action)
            if action == self.fail_once:
                self.fail_once = None
                raise subprocess.CalledProcessError(1, args)
            if action == "is-active":
                code = int(not (args[3] == addon.SERVICE and self.active))
            elif action == "is-enabled":
                code = int(not self.enabled)
            elif action in ("enable", "disable"):
                self.enabled = action == "enable"
            elif action in ("start", "stop"):
                self.active = action == "start"
            else:
                self.assertEqual(action, "daemon-reload")
        elif args[0] == "ss":
            output = b"established" if self.stream else b""
        elif args[0] in ("openssl", "sha256sum"):
            return self.real_run(*args, cwd=cwd, check=check)
        elif args[0] == "/usr/bin/python3":
            # Do not import the real controller modules or run a staged program.
            self.assertTrue(cwd.is_relative_to(addon.ROOT))
        else:
            self.fail(f"Unexpected external command: {args[0]}")
        if code and check:
            raise subprocess.CalledProcessError(code, args)
        return subprocess.CompletedProcess(args, code, stdout=output)

    def bundle(self, version, extra=None, corrupt=None, *, portable=False):
        files = {
            "controller.pin": b"fixture controller",
            "portal-addon.json": json.dumps({"host": "fixture", "version": version}).encode(),
            "launcher.sh": b"launcher-" + version.encode(),
            addon.SERVICE: b"service-" + version.encode(),
        }
        for profile in addon.PROFILES:
            files[profile + "/token"] = b"test-" + profile.encode()
            files[profile + "/peer.pem"] = self.peer
        if portable:
            files = {name: files[name] for name in ("launcher.sh", addon.SERVICE)}
            files["portal-addon.json"] = json.dumps(dict(version=version, portable=True)).encode()
            files["deck/deck_service.py"] = b"# fixture\n"
            self.bind.clear()
            self.bind["portable"] = True
        files.update(extra or {})
        manifest = "".join(f"{sha(data)}  {name}\n" for name, data in files.items()).encode()
        source = addon.BASE / "manifest"
        source.write_bytes(manifest)
        signature = self.real_run("openssl", "pkeyutl", "-sign", "-inkey", self.key,
                                  "-rawin", "-in", source).stdout
        files.update({"release.pub": self.pub, "SHA256SUMS": manifest, "SHA256SUMS.sig": signature})
        if corrupt:
            files[corrupt] += b"altered"
        data = io.BytesIO()
        with tarfile.open(mode="w:", fileobj=data) as archive:
            for name, content in files.items():
                member = tarfile.TarInfo(name)
                member.size = len(content)
                member.mode = 0o700 if name in ("launcher.sh", "deck/host-nv") else 0o600
                archive.addfile(member, io.BytesIO(content))
        raw = data.getvalue()
        self.bind.update(version=version, archive=sha(raw), size=len(raw), key=sha(self.pub),
                         manifest=sha(manifest))
        addon.put(addon.package(), raw)

    def paired(self):
        addon.apply("enable")
        for profile in addon.PROFILES:
            for field in ("paired", "remote-paired", "steam-view"):
                addon.put(addon.LIVE / profile / field, sha(self.peer).encode())
        self.enabled = self.active = True

    def assert_paired(self):
        for profile in addon.PROFILES:
            folder = addon.LIVE / profile
            for field in ("paired", "remote-paired", "steam-view"):
                self.assertEqual((folder / field).read_bytes(), sha(self.peer).encode())
            for field in ("private.key", "local.pem"):
                self.assertEqual((folder / field).read_bytes(), (self.keys / field).read_bytes())
            self.assertEqual((folder / "token").read_bytes(), b"test-" + profile.encode())
        self.assertEqual((addon.LIVE / "controller.pin").read_bytes(), b"fixture controller")

    def test_unsupported_or_missing_bundle_offers_no_install(self):
        with patch.object(addon, "supported", return_value=False):
            self.assertFalse(addon.status()["supported"])
            with self.assertRaises(ValueError):
                addon.apply("enable")
        addon.package().unlink()
        self.assertFalse(addon.status()["available"])
        with self.assertRaises(ValueError):
            addon.apply("enable")
        self.assertFalse(addon.LIVE.exists())
        self.assertEqual(self.actions, [])

    def test_first_legion_install_does_not_enable_unpaired_host(self):
        initial = addon.status()
        self.assertTrue(initial["available"])
        self.assertFalse(initial["installed"])
        self.assertFalse(initial["enabled"])
        self.assertIn("Stable Wi-Fi", initial["detail"])
        result = addon.apply("enable")
        self.assertTrue(result["installed"] and result["enabled"])
        self.assertFalse(result["update_available"])
        self.assertEqual(addon.PAD.read_bytes(), b"launcher-1")
        self.assertEqual(addon.UNIT.read_bytes(), b"service-1")
        self.assertFalse(self.enabled or self.active)
        self.assertNotIn("start", self.actions)
        for profile in addon.PROFILES:
            self.assertFalse((addon.LIVE / profile / "paired").exists())

    def test_deck_install_leaves_virtual_controller_alone(self):
        self.bind["model"] = "Galileo"
        result = addon.apply("enable")
        self.assertTrue(result["enabled"])
        self.assertEqual(addon.PAD.read_bytes(), self.stock)

    def test_migrate_registered_preview_without_repairing(self):
        self.paired()
        (addon.LIVE / "portal-addon.json").unlink()
        self.assertFalse(addon.status()["installed"])
        self.bundle("2")
        result = addon.apply("enable")
        self.assertEqual(result["version"], "2")
        self.assertTrue(result["enabled"])
        self.assertTrue(self.enabled and self.active)
        self.assert_paired()

    def test_enable_disable_and_upgrade_preserve_identity_and_pairings(self):
        self.paired()
        self.bundle("2")
        self.assertTrue(addon.status()["update_available"])
        updated = addon.apply("enable")
        self.assertEqual(updated["version"], "2")
        self.assertFalse(updated["update_available"])
        self.assertTrue(self.enabled and self.active)
        self.assert_paired()
        addon.package().unlink()  # disabling is local, even if no upgrade is available
        disabled = addon.apply("disable")
        self.assertTrue(disabled["installed"])
        self.assertFalse(disabled["enabled"])
        self.assertFalse(self.enabled or self.active)
        self.assert_paired()
        self.bundle("2")
        self.assertTrue(addon.apply("enable")["enabled"])
        self.assertTrue(self.enabled and self.active)
        self.assert_paired()

    def test_active_stream_and_launcher_lock_block_changes(self):
        self.paired()
        self.stream = True
        self.assertTrue(addon.status()["busy"])
        with self.assertRaises(ValueError):
            addon.apply("disable")
        self.stream = False
        with addon.lock(addon.LIVE / "launcher.lock"):
            self.assertTrue(addon.status()["busy"])
            with self.assertRaises(ValueError):
                addon.apply("enable")
        self.assertTrue(self.enabled and self.active)
        self.assert_paired()

    def test_changed_archive_signature_or_payload_rejected_before_swap(self):
        self.paired()
        self.bundle("2")
        raw = addon.package().read_bytes()
        addon.put(addon.package(), b"!" + raw[1:])
        with self.assertRaises(ValueError):
            addon.apply("enable")
        for field in ("SHA256SUMS.sig", "launcher.sh"):
            with self.subTest(field=field):
                self.bundle("2", corrupt=field)
                with self.assertRaises(subprocess.CalledProcessError):
                    addon.apply("enable")
        self.assertEqual(addon.PAD.read_bytes(), b"launcher-1")
        self.assertNotIn("stop", self.actions)
        self.assert_paired()

    def test_unexpected_archive_names_or_embedded_identity_rejected(self):
        for field in ("../outside", "deck/private.key", "deck/paired", "machine/steam-view"):
            with self.subTest(field=field):
                self.bundle("1", extra={field: b"unexpected"})
                with self.assertRaises(ValueError):
                    addon.apply("enable")
        self.assertFalse(addon.LIVE.exists())
        self.assertEqual(addon.PAD.read_bytes(), self.stock)
        self.assertFalse(addon.UNIT.exists())

    def test_changed_pairing_credentials_are_not_silently_replaced(self):
        self.paired()
        for field in ("controller.pin", "deck/token", "machine/peer.pem"):
            with self.subTest(field=field):
                self.bundle("2", extra={field: b"changed"})
                with self.assertRaises(ValueError):
                    addon.apply("enable")
                self.assertTrue(self.enabled and self.active)
                self.assert_paired()

    def test_locally_modified_shortcut_or_unit_preserved(self):
        self.paired()
        for path in (addon.PAD, addon.UNIT):
            with self.subTest(path=path):
                old = path.read_bytes()
                addon.put(path, b"user change")
                with self.assertRaises(ValueError):
                    addon.apply("enable")
                self.assertEqual(path.read_bytes(), b"user change")
                addon.put(path, old)
        self.assertNotIn("stop", self.actions)

    def test_failed_service_start_restores_previous_install_and_service(self):
        self.paired()
        self.bundle("2")
        self.fail_once = "start"
        with self.assertRaises(subprocess.CalledProcessError):
            addon.apply("enable")
        self.assertTrue(self.enabled and self.active)
        self.assertEqual(addon.UNIT.read_bytes(), b"service-1")
        self.assertEqual(addon.PAD.read_bytes(), b"launcher-1")
        self.assertEqual(addon.status()["version"], "1")
        self.assertTrue(addon.status()["update_available"])
        self.assert_paired()

    def test_disable_failure_retains_enabled_marker_and_running_service(self):
        self.paired()
        self.fail_once = "disable"
        with self.assertRaises(subprocess.CalledProcessError):
            addon.apply("disable")
        self.assertTrue(self.enabled and self.active)
        self.assertTrue(addon.status()["enabled"])
        self.assertFalse(addon.DISABLED.exists())
        self.assert_paired()

    def test_reenable_failure_keeps_disabled_marker_and_original_package(self):
        self.paired()
        addon.apply("disable")
        self.bundle("2")
        self.fail_once = "start"
        with self.assertRaises(subprocess.CalledProcessError):
            addon.apply("enable")
        self.assertFalse(self.enabled or self.active)
        self.assertFalse(addon.status()["enabled"])
        self.assertEqual(addon.status()["version"], "1")
        self.assertEqual(addon.DISABLED.read_bytes(), b"restore-host")
        self.assert_paired()

    def test_failed_initial_reload_restores_stock(self):
        self.fail_once = "daemon-reload"
        with self.assertRaises(subprocess.CalledProcessError):
            addon.apply("enable")
        self.assertFalse(addon.LIVE.exists())
        self.assertFalse(addon.UNIT.exists())
        self.assertEqual(addon.PAD.read_bytes(), self.stock)
        self.assertFalse(self.enabled or self.active)

    def test_repeated_reload_failure_still_restores_legion_launcher(self):
        def fail_reload(*args, **kwargs):
            if args == ("systemctl", "--user", "daemon-reload"):
                self.fail_once = "daemon-reload"
            return self.command(*args, **kwargs)

        for upgrade in (False, True):
            with self.subTest(upgrade=upgrade):
                if upgrade:
                    self.paired()
                    self.bundle("2")
                old_pad = addon.PAD.read_bytes()
                self.actions.clear()
                with patch.object(addon, "run", fail_reload), self.assertRaises(subprocess.CalledProcessError):
                    addon.apply("enable")
                self.assertEqual(self.actions.count("daemon-reload"), 2)
                self.assertEqual(addon.PAD.read_bytes(), old_pad)
                self.assertEqual(addon.PAD.stat().st_mode & 0o777, 0o700)
                self.assertEqual(addon.LIVE.exists(), upgrade)
                self.assertEqual(addon.UNIT.exists(), upgrade)
                if upgrade:
                    self.assertEqual(addon.UNIT.read_bytes(), b"service-1")
                    self.assert_paired()


if __name__ == "__main__":
    unittest.main()
