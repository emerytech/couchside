# SPDX-License-Identifier: AGPL-3.0-only
"""Real local controller identities and TLS with Steam and systemd simulated."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import ssl
import struct
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import phone_setup as setup
from py_modules import link


WIFI = {"address": "192.168.1.13", "route": "Wi-Fi"}
CABLE = {"address": "192.168.1.24", "route": "Ethernet"}
MAC = "02:01:02:03:04:05"


def verify_tls(handheld, receiver):
    # Authenticate with the exact files the launcher and receiver will use.
    pipes = [ssl.MemoryBIO(), ssl.MemoryBIO()]
    client = link.context(handheld, False).wrap_bio(pipes[0], pipes[1])
    server = link.context(receiver, True).wrap_bio(pipes[1], pipes[0], server_side=True)
    pending = [client, server]
    for _ in range(12):
        for side in pending[:]:
            try:
                side.do_handshake()
                pending.remove(side)
            except ssl.SSLWantReadError:
                pass
        if not pending:
            return
    raise AssertionError("TLS handshake never completed")


class PreflightTests(unittest.TestCase):
    def setUp(self):
        self.tools = self.enterContext(patch.object(setup.shutil, "which", return_value="found"))
        self.gi = Mock()
        self.enterContext(patch.dict(sys.modules, {"gi": self.gi, "cairo": Mock(), "gi.repository": Mock()}))
        self.run = self.enterContext(patch.object(subprocess, "run", return_value=Mock(returncode=0)))

    def test_steam_required_and_deck_can_run_without_inputplumber(self):
        setup.preflight(Mock(key="deck"))
        self.gi.require_version.assert_called_once_with("Gtk", "3.0")
        self.gi.require_foreign.assert_called_once_with("cairo")
        self.assertEqual(self.run.call_count, 1)
        self.assertEqual(self.run.call_args.args[0][-2:], ["-x", "steam"])
        self.run.return_value.returncode = 1
        with self.assertRaisesRegex(setup.SetupError, "Start Steam"):
            setup.preflight(Mock(key="deck"))

    def test_other_handhelds_require_inputplumber(self):
        self.run.side_effect = [Mock(returncode=0), Mock(returncode=3)]
        with patch.object(setup.handheld, "system_id", return_value="steamos"), \
                self.assertRaisesRegex(setup.SetupError, "Start InputPlumber"):
            setup.preflight(Mock(key="go2"))
        self.assertEqual(self.run.call_args.args[0][-1], "inputplumber.service")

    def test_bazzite_fallback_and_missing_inputplumber_guidance(self):
        self.tools.side_effect = lambda cmd: None if cmd == "steamos-add-to-steam" else "/usr/bin/" + cmd
        self.run.side_effect = [Mock(returncode=0), Mock(returncode=3)]
        with patch.object(setup.handheld, "system_id", return_value="bazzite"), \
                self.assertRaisesRegex(setup.SetupError, "Bazzite Deck 44"):
            setup.preflight(Mock(key="go2"))
        self.assertEqual(self.run.call_args.args[0][-1], "inputplumber.service")

    def test_steam_tool_choice_and_native_fallback_marker(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        marker = root/"addnonsteamgamefile"
        self.enterContext(patch.object(setup, "STEAM_MARKER", marker))
        desktop = Path("/var/home/alex/Steam Games/Controller.desktop")
        self.tools.return_value = "/bin/steamos-add-to-steam"
        self.assertEqual(setup.shortcut_command(desktop), ["/bin/steamos-add-to-steam", str(desktop)])
        self.assertFalse(marker.exists())
        self.tools.side_effect = lambda cmd: "/bin/steam" if cmd == "steam" else None
        expected = ["/bin/steam", "steam://addnonsteamgame/%2Fvar%2Fhome%2Falex%2FSteam%20Games%2FController.desktop"]
        self.assertEqual(setup.shortcut_command(desktop), expected)
        self.assertEqual(marker.read_bytes(), b"")
        self.assertEqual(setup.shortcut_command(desktop), expected)
        marker.write_bytes(b"foreign")
        with self.assertRaises(setup.SetupError):
            setup.shortcut_command(desktop)
        self.assertEqual(marker.read_bytes(), b"foreign")
        marker.rename(root/"elsewhere")
        marker.symlink_to(root/"elsewhere")
        with self.assertRaises(OSError):
            setup.shortcut_command(desktop)
        self.assertEqual((root/"elsewhere").read_bytes(), b"foreign")
        self.run.assert_not_called()

    def test_missing_sender_dependencies(self):
        self.tools.return_value = None
        with self.assertRaisesRegex(setup.SetupError, "steamos-add-to-steam"):
            setup.preflight(Mock(key="go2"))
        self.tools.return_value = "found"
        self.gi.require_foreign.side_effect = ImportError
        with self.assertRaisesRegex(setup.SetupError, "GTK 3"):
            setup.preflight(Mock(key="go2"))
        self.run.assert_not_called()


class InstalledSetupTests(unittest.TestCase):
    def test_bazzite_signed_in_home_alias_and_rejected_accounts(self):
        user = SimpleNamespace(pw_uid=1000, pw_name="alex", pw_dir="/home/alex")
        home = Path("/var/home/alex")
        base = home/".local/opt/couchside/wifi-pad"
        declared = Mock()
        declared.is_absolute.return_value = True
        declared.is_symlink.return_value = False
        declared.resolve.return_value = home
        self.enterContext(patch.object(setup, "Path", return_value=declared))
        self.enterContext(patch.object(Path, "is_dir", return_value=True))
        stat = self.enterContext(patch.object(Path, "stat", return_value=SimpleNamespace(st_uid=1000)))
        self.enterContext(patch.object(setup, "HERE", base))
        self.enterContext(patch.object(setup.pwd, "getpwuid", return_value=user))
        self.enterContext(patch.object(setup.handheld, "system_id", return_value="bazzite"))
        self.enterContext(patch.object(os, "umask"))
        self.enterContext(patch.dict(os.environ))
        self.enterContext(patch.object(os, "getuid", return_value=1000))
        euid = self.enterContext(patch.object(os, "geteuid", return_value=1000))
        handler = self.enterContext(patch.object(setup, "reply", return_value={"ok": True}))

        def invoke():
            stdin = SimpleNamespace(buffer=io.BytesIO(b'{"action":"prepare","role":"handheld"}'))
            with patch.object(sys, "stdin", stdin), patch.object(sys, "stdout", new=io.StringIO()) as out:
                setup.main()
                return json.loads(out.getvalue())["ok"]

        self.assertTrue(invoke())
        handler.assert_called_once_with({"action": "prepare", "role": "handheld"}, home)
        euid.return_value = 0
        self.assertFalse(invoke())
        euid.return_value = 1000
        declared.is_symlink.return_value = True
        self.assertFalse(invoke())
        declared.is_symlink.return_value = False
        stat.return_value = SimpleNamespace(st_uid=1001)
        self.assertFalse(invoke())
        handler.assert_called_once()


class PhoneSetupTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.sender = self.home("handheld")
        self.box = self.home("machine")
        self.unit = self.box.unit
        self.calls = []
        self.active = False
        self.access = True
        self.dropins = ""
        self.start = True
        self.register = True
        self.enterContext(patch.object(setup.routes, "addresses", return_value=[WIFI, CABLE]))
        self.enterContext(patch.object(setup.handheld, "detect", return_value=True))
        self.preflight = self.enterContext(patch.object(setup, "preflight"))
        self.enterContext(patch.object(shutil, "which", return_value="/usr/bin/steamos-add-to-steam"))
        self.enterContext(patch.object(setup.bluetooth_link, "local_address", return_value=MAC))
        self.real_run = subprocess.run
        self.enterContext(patch.object(subprocess, "run", side_effect=self.command))
        self.enterContext(patch.object(setup.time, "sleep"))
        self.hand = self.prepare(self.sender, "handheld")
        self.receiver = self.prepare(self.box, "receiver")
        self.calls.clear()

    def home(self, name):
        app = setup.Setup(self.temp/name)
        (app.base/"py_modules").mkdir(parents=True)
        (app.base/setup.UNIT).write_bytes((setup.HERE/setup.UNIT).read_bytes())
        (app.base/"pad.py").write_text("test")
        (app.base/"Wi-Fi Pad").write_text("launcher")
        (app.base/"Wi-Fi Pad").chmod(0o700)
        return app

    def command(self, args, **kwargs):
        if args[:2] == ["openssl", "req"]:
            return self.real_run(args, **kwargs)
        self.calls.append(args)
        self.assertNotIn("sudo", str(args))
        self.assertNotIn("ssh", str(args))
        rc, text = 0, ""
        if args[0] == "/usr/bin/steamos-add-to-steam":
            rc = 0 if self.register else 1
        elif args[0] == "/usr/bin/systemd-run":
            self.assertIn("--user", args)
            self.assertIn(args[-1], ("/dev/uhid", "/dev/uinput"))
            compile(args[-2], "<access test>", "exec")
            rc = 0 if self.access else 1
        elif args[:2] == ["/usr/bin/systemctl", "--user"]:
            if args[2] == "show":
                state = "loaded" if self.unit.exists() else "not-found"
                path = str(self.unit) if self.unit.exists() else ""
                active = "active" if self.active else "inactive"
                text = (f"LoadState={state}\nFragmentPath={path}\nDropInPaths={self.dropins}\n"
                        f"ActiveState={active}\n")
                rc = 0 if self.unit.exists() else 4
            elif args[2] in ("enable", "disable"):
                self.assertEqual(args[3:], ["--now", setup.UNIT])
                self.active = self.start and args[2] == "enable"
            else:
                self.assertEqual(args[2], "daemon-reload")
        else:
            self.fail("Unexpected command: " + repr(args))
        return subprocess.CompletedProcess(args, rc, stdout=text)

    def prepare(self, target, role):
        request = {"action": "prepare", "role": role}
        if role == "receiver":
            request["backend"] = "steam"
        response = setup.reply(request, target.home)
        self.assertTrue(response["ok"], response.get("error"))
        self.assertEqual(set(response["card"]), {"cert", "routes", "bluetooth"})
        self.assertNotIn("PRIVATE", json.dumps(response))
        return response["card"]

    def pair(self, role="receiver", backend="steam", peer=None, **options):
        target = self.sender if role == "handheld" else self.box
        card = self.receiver if role == "handheld" else self.hand
        return setup.reply(dict(action="pair", role=role, backend=backend,
                                peer=card if peer is None else peer, **options), target.home)

    def test_real_two_home_pair_and_retry(self):
        self.preflight.assert_called_once()
        self.assertEqual(self.prepare(self.sender, "handheld"), self.hand)
        self.assertNotEqual(self.hand["cert"], self.receiver["cert"])
        for _ in range(2):
            self.assertTrue(self.pair("handheld")["ok"])
            self.assertEqual(self.pair(), {"ok": True, "active": True})
        a, b = self.sender.config, self.box.config
        self.assertEqual((a/"peer.pem").read_bytes(), (b/"local.pem").read_bytes())
        self.assertEqual((b/"peer.pem").read_bytes(), (a/"local.pem").read_bytes())
        self.assertEqual(json.loads((a/"routes.json").read_bytes()), [CABLE, WIFI])
        self.assertEqual((a/"host").read_text().strip(), CABLE["address"])
        self.assertEqual((b/"bluetooth").read_text(), MAC)
        self.assertEqual((b/"output").read_text(), "steam")
        self.assertEqual(sum(c[0].endswith("steamos-add-to-steam") for c in self.calls), 1)
        self.assertFalse(any("restart" in str(c) for c in self.calls))
        verify_tls(a, b)

    def test_verification_uses_saved_pair_only_and_reports_firewall_hint(self):
        fresh = self.home("empty")
        with patch.object(link, "verify_receiver") as verify, \
                patch.object(link, "identity") as identity:
            check = {"action": "verify"}
            self.assertFalse(setup.reply({**check, "host": "other"}, fresh.home)["ok"])
            verify.assert_not_called()
            self.assertEqual(setup.reply(check, self.sender.home), {"ok": True})
            verify.assert_called_once_with(self.sender.config)
            for error in (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
                verify.side_effect = error("sensitive details")
                result = setup.reply(check, fresh.home)
                self.assertFalse(result["ok"])
                self.assertIn("48762", result["error"])
                self.assertNotIn("sensitive details", result["error"])
            identity.assert_not_called()
            self.assertFalse(list(fresh.config.iterdir()))
            self.assertFalse(self.calls)

    def test_keyboard_grant_is_opt_in_for_one_paired_handheld(self):
        from pad import _keyboard
        grant = self.box.config/"keyboard-peer"
        self.assertTrue(self.pair()["ok"])
        self.assertFalse(grant.exists())
        self.assertEqual(self.pair(keyboard=True), {"ok": True, "active": True, "keyboard": True})
        digest = hashlib.sha256(self.hand["cert"].encode()).hexdigest()
        self.assertEqual(grant.read_text(), digest+"\n")
        self.assertIsNotNone(_keyboard(self.box.config, digest))
        self.assertIn("/dev/uinput", [cmd[-1] for cmd in self.calls])
        second = self.prepare(self.home("other"), "handheld")
        self.assertTrue(self.pair(peer=second)["ok"])
        self.assertEqual(grant.read_text(), digest+"\n")
        self.assertTrue(self.pair(peer=second, keyboard=True)["ok"])
        other = hashlib.sha256(second["cert"].encode()).hexdigest()
        self.assertIsNone(_keyboard(self.box.config, digest))
        self.assertIsNotNone(_keyboard(self.box.config, other))

    def test_keyboard_rejects_extra_fields_or_invalid_types(self):
        for flag in (1, 0, "true", False, None, {}, []):
            self.assertFalse(self.pair(keyboard=flag)["ok"])
        self.assertFalse(self.pair("handheld", keyboard=True)["ok"])
        self.assertFalse(self.pair(keyboard=True, fingerprint="a"*64)["ok"])
        for req in ({"action": "prepare", "role": "receiver", "backend": "steam", "keyboard": True},
                    {"action": "disable-keyboard", "role": "receiver"}):
            self.assertFalse(setup.reply(req, self.box.home)["ok"])
        self.assertFalse((self.box.config/"keyboard-peer").exists())
        self.assertFalse(self.calls)

    def test_keyboard_never_granted_before_receiver_access_and_activation(self):
        grant = self.box.config/"keyboard-peer"
        with patch.object(setup, "backend_access", side_effect=[None, setup.SetupError()]):
            self.assertIn("/dev/uinput", self.pair(keyboard=True)["error"])
        self.assertFalse((self.box.config/"peer.pem").exists())
        self.assertFalse(grant.exists())
        self.start = False
        self.assertFalse(self.pair(keyboard=True)["ok"])
        self.assertFalse(grant.exists())
        self.start = True
        self.assertTrue(self.pair(backend="standard", keyboard=True)["keyboard"])

    def test_keyboard_does_not_remove_or_replace_foreign_links(self):
        outside = self.temp/"outside"
        outside.write_text("keep")
        grant = self.box.config/"keyboard-peer"
        for link_type in ("symlink_to", "hardlink_to"):
            getattr(grant, link_type)(outside)
            self.assertFalse(self.pair(keyboard=True)["ok"])
            self.assertTrue(grant.samefile(outside))
            self.assertEqual(outside.read_text(), "keep")
            grant.unlink()

    def test_bazzite_existing_desktop_registration_and_unit_aliases(self):
        alias = self.temp/"home"/"gamer"
        desktop = self.sender.desktop(create=True)
        original = desktop.read_bytes().replace(os.fsencode(self.sender.home), os.fsencode(alias))
        desktop.write_bytes(original)
        cfg = self.sender.home/".steam/steam/userdata/100/config"
        cfg.mkdir(parents=True)
        (cfg/"shortcuts.vdf").write_bytes(b'\x01Exe\0"' + os.fsencode(alias/".local/opt/couchside/wifi-pad/Wi-Fi Pad") + b'"\0')
        with patch.object(setup.handheld, "home_aliases", side_effect=lambda h: (h, alias)):
            self.assertTrue(self.pair("handheld")["ok"])
            self.assertEqual(desktop.read_bytes(), original)
            self.assertFalse(self.calls)
            self.assertTrue(self.pair()["ok"])
            enabled = self.unit.parent/"default.target.wants"/setup.UNIT
            enabled.parent.mkdir()
            alt = alias/".config/systemd/user"/setup.UNIT
            enabled.symlink_to(alt)
            with patch.object(setup, "ctl", return_value={"LoadState": "loaded", "ActiveState": "active",
                                                        "FragmentPath": str(alt)}):
                self.assertTrue(self.box.receiver())
                enabled.unlink()
                enabled.symlink_to(self.temp/"other"/setup.UNIT)
                with self.assertRaises(setup.SetupError):
                    self.box.receiver()

    def test_existing_cli_desktop_and_exact_steam_executables(self):
        desktop = self.sender.home/".local/share/applications/couchside-virtual-controller.desktop"
        desktop.parent.mkdir(parents=True)
        launcher = self.sender.base/"Wi-Fi Pad"
        entry = ('[Desktop Entry]\nType=Application\nName=Couchside Virtual Controller\n'
                 'Comment=Use this handheld as a Steam Controller over Wi-Fi or Bluetooth (Beta)\n'
                 f'Exec="{launcher}"\nTerminal=false\nCategories=Game;Utility;\n')
        desktop.write_text(entry)
        vdf = self.sender.home/".steam/steam/userdata/100/config/shortcuts.vdf"
        vdf.parent.mkdir(parents=True)
        for exe in (str(launcher), str(launcher).replace(" ", "%20"), str(desktop)):
            vdf.write_bytes(b'\x01Exe\0"' + exe.encode() + b'"\0')
            self.assertTrue(setup.registered(self.sender.home))
        self.assertTrue(self.pair("handheld")["shortcut"])
        self.assertEqual(desktop.read_text(), entry)
        self.assertFalse(self.calls)
        for exe in (str(launcher) + ".other", "/other/" + str(launcher), "Couchside Virtual Controller"):
            vdf.write_bytes(b"\x01appname\0Couchside Virtual Controller\0\x01exe\0" +
                            exe.encode() + b"\0\x01LaunchOptions\0" + str(launcher).encode() + b"\0")
            self.assertFalse(setup.registered(self.sender.home))
        self.assertTrue(self.pair("handheld")["shortcut"])
        self.assertEqual(self.calls[-1][0], "/usr/bin/steamos-add-to-steam")

    def test_phone_prepare_refreshes_existing_pair_with_bundled_art(self):
        self.assertTrue(self.pair("handheld")["ok"])
        old = self.sender.config/"peer.pem"
        original = old.read_bytes()
        cfg = self.sender.home/".steam/steam/userdata/100/config"
        cfg.mkdir(parents=True)
        appid = 0x92000801
        exe = self.sender.base/"Wi-Fi Pad"
        vdf = (b"\0shortcuts\0\x000\0\x02appid\0" + struct.pack("<I", appid)
               + b'\x01Exe\0"' + str(exe).encode() + b'"\0\x08\x08')
        (cfg/"shortcuts.vdf").write_bytes(vdf)
        for name in setup.artwork.SLOTS:
            src = setup.HERE/f"controller-{name}.png"
            shutil.copyfile(src, self.sender.base/src.name)
        self.calls.clear()
        self.assertEqual(self.prepare(self.sender, "handheld"), self.hand)
        self.assertFalse(self.calls)
        self.assertEqual(old.read_bytes(), original)
        self.assertEqual((cfg/"shortcuts.vdf").read_bytes(), vdf)
        desktop = self.sender.home/setup.artwork.DESKTOP
        self.assertIn(f"Icon={self.sender.base}/controller-icon.png", desktop.read_text())
        for name, suffix in setup.artwork.SLOTS.items():
            self.assertEqual((cfg/f"grid/{appid}{suffix}.png").read_bytes(),
                             (setup.HERE/f"controller-{name}.png").read_bytes())

    def test_missing_shortcut_can_be_requested_again_after_the_pending_window(self):
        self.assertTrue(self.pair("handheld")["ok"])
        self.assertTrue(self.pair("handheld")["ok"])
        self.assertEqual(len(self.calls), 1)
        stamp = self.sender.config/"shortcut-requested"
        setup.os.utime(stamp, (1, 1))
        self.assertTrue(self.pair("handheld")["ok"])
        self.assertEqual(len(self.calls), 2)

    def test_custom_desktop_is_not_overwritten(self):
        desktop = self.sender.home/".local/share/applications/couchside-virtual-controller.desktop"
        desktop.parent.mkdir(parents=True)
        desktop.write_text("Exec=custom")
        self.assertFalse(self.pair("handheld")["ok"])
        self.assertEqual(desktop.read_text(), "Exec=custom")

    def test_additional_receiver_pin_is_idempotent(self):
        second = self.prepare(self.home("second"), "handheld")
        for card in (self.hand, second, second):
            self.assertTrue(self.pair(peer=card)["ok"])
        self.assertEqual((self.box.config/"peer.pem").read_text(), self.hand["cert"])
        others = list((self.box.config/"handhelds").glob("*.pem"))
        self.assertEqual(len(others), 1)
        self.assertEqual(others[0].read_text(), second["cert"])
        self.assertEqual(others[0].with_suffix(".bluetooth").read_text(), MAC)

    def test_conflicting_pin_never_replaced(self):
        self.assertTrue(self.pair("handheld")["ok"])
        other = self.prepare(self.home("other"), "receiver")
        self.assertFalse(self.pair("handheld", peer=other)["ok"])
        self.assertEqual((self.sender.config/"peer.pem").read_text(), self.receiver["cert"])

    def test_second_pc_has_separate_pin_and_verification_without_replacing_default(self):
        self.assertTrue(self.pair("handheld")["ok"])
        root = self.sender.config
        before = {p.name:p.read_bytes() for p in root.iterdir() if p.is_file()}
        other = self.prepare(self.home("lounge"), "receiver")
        other["routes"] = [{"address": "10.0.0.12", "route": "Ethernet"}]
        for _ in range(2):
            self.assertTrue(self.pair("handheld", peer=other, backend="standard")["ok"])
        self.assertEqual({name:(root/name).read_bytes() for name in before}, before)
        extra, = (root/"receivers").iterdir()
        self.assertEqual((extra/"peer.pem").read_text(), other["cert"])
        self.assertEqual((extra/"output").read_text(), "standard")
        self.assertFalse((extra/"private.key").exists())
        with patch.object(link,"verify_receiver") as verify:
            self.assertTrue(setup.reply({"action":"verify"}, self.sender.home)["ok"])
            verify.assert_called_once_with(extra, identity_root=root)
            verify.reset_mock()
            self.assertTrue(self.pair("handheld")["ok"])
            self.assertTrue(setup.reply({"action":"verify"}, self.sender.home)["ok"])
            verify.assert_called_once_with(root)

    def test_existing_steam_session_not_downgraded(self):
        self.unit.parent.mkdir(parents=True)
        self.unit.write_bytes((self.box.base/setup.UNIT).read_bytes())
        self.active = True
        self.assertIn("Disable", self.pair(backend="standard")["error"])
        self.assertTrue(self.pair()["ok"])
        self.assertTrue(self.active)
        self.assertNotIn("disable", str(self.calls))

    def test_switch_only_after_disable_and_keep_pins(self):
        self.assertTrue(self.pair()["ok"])
        self.assertIn("Disable", self.pair(backend="standard")["error"])
        self.assertTrue(setup.reply({"action": "stop"}, self.box.home)["ok"])
        self.assertFalse(self.active)
        self.assertEqual((self.box.config/"peer.pem").read_text(), self.hand["cert"])
        self.assertTrue(self.pair(backend="standard")["ok"])
        self.assertEqual((self.box.config/"output").read_text(), "standard")
        self.assertIn("/dev/uinput", [c[-1] for c in self.calls])

    def test_receiver_update_refuses_to_interrupt(self):
        self.assertTrue(self.pair()["ok"])
        (self.box.base/"pad.py").write_text("updated")
        self.assertIn("Disable", self.pair()["error"])
        self.assertTrue(self.active)
        self.assertNotIn("restart", str(self.calls))

    def test_user_service_permissions_checked_before_trust(self):
        self.access = False
        self.assertIn("permissions", self.pair()["error"])
        self.assertFalse(self.unit.exists())
        self.assertFalse((self.box.config/"peer.pem").exists())
        self.assertFalse(self.active)

    def test_receiver_preflight_checks_access_before_generating_identity(self):
        other = self.home("without-permission")
        self.access = False
        result = setup.reply({"action": "prepare", "role": "receiver", "backend": "standard"}, other.home)
        self.assertIn("permissions", result["error"])
        self.assertEqual(self.calls[-1][-1], "/dev/uinput")
        self.assertFalse((other.config/"private.key").exists())

    def test_activation_failure_retries_without_losing_pin(self):
        self.start = False
        self.assertIn("Pairing saved", self.pair()["error"])
        self.assertEqual((self.box.config/"peer.pem").read_text(), self.hand["cert"])
        self.start = True
        self.assertTrue(self.pair()["ok"])

    def test_bazzite_allows_only_its_system_wide_stop_timeout(self):
        stock = "/usr/lib/systemd/user/service.d/10-timeout-abort.conf"
        self.dropins = stock
        with patch.object(setup.handheld, "system_id", return_value="steamos"):
            self.assertFalse(self.pair()["ok"])
        with patch.object(setup.handheld, "system_id", return_value="bazzite"):
            self.assertTrue(self.pair()["ok"])
            for custom in (stock + " /custom", stock.replace("/usr/lib", "/etc"), stock + ".bak"):
                self.dropins = custom
                self.assertFalse(self.pair()["ok"])
            self.dropins = stock
            self.assertTrue(setup.reply({"action": "stop"}, self.box.home)["ok"])

    def test_foreign_unit_dropins_or_links_are_rejected(self):
        self.unit.parent.mkdir(parents=True)
        self.unit.write_text("unrelated unit")
        self.assertFalse(self.pair()["ok"])
        self.assertFalse(setup.reply({"action": "stop"}, self.box.home)["ok"])
        self.assertEqual(self.unit.read_text(), "unrelated unit")
        self.unit.unlink()
        self.dropins = "/custom"
        self.assertFalse(self.pair()["ok"])
        self.dropins = ""
        self.unit.symlink_to(self.box.base/setup.UNIT)
        self.assertFalse(self.pair()["ok"])
        self.assertFalse(self.active)

    def test_untrusted_input_cannot_change_configuration(self):
        for key, value in (("cert", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"),
                           ("cert", self.hand["cert"] * 2), ("bluetooth", "../bad"),
                           ("file", "/tmp/fake"), ("routes", [dict(WIFI, route="Other")]),
                           ("routes", [dict(WIFI, address="127.0.0.1")]),
                           ("routes", [dict(WIFI, address="8.8.8.8")])):
            with self.subTest(key=key):
                self.assertFalse(self.pair(peer={**self.hand, key: value})["ok"])
        self.assertFalse(self.pair(peer=self.receiver)["ok"])
        self.assertFalse(self.pair(backend="unknown")["ok"])
        self.assertFalse((self.box.config/"peer.pem").exists())

    def test_no_overwrite_through_symlink(self):
        outside = self.temp/"outside"
        outside.write_text("unrelated")
        (self.sender.config/"routes.json").symlink_to(outside)
        self.assertFalse(self.pair("handheld")["ok"])
        self.assertEqual(outside.read_text(), "unrelated")
        self.assertFalse((self.sender.config/"peer.pem").exists())

    def test_prepare_rejects_a_mode_change_before_handheld_pairing(self):
        self.assertTrue(self.pair()["ok"])
        result = setup.reply({"action": "prepare", "role": "receiver", "backend": "standard"}, self.box.home)
        self.assertIn("Disable", result["error"])
        self.assertFalse((self.sender.config/"peer.pem").exists())

    def test_steam_registration_failure_keeps_desktop_but_does_not_pair(self):
        self.register = False
        result = self.pair("handheld")
        self.assertFalse(result["ok"])
        self.assertFalse((self.sender.config/"peer.pem").exists())
        self.assertTrue((self.sender.home/".local/share/applications/couchside-virtual-controller.desktop").is_file())

    def test_json_only_when_invoked_outside_installed_path(self):
        result = self.real_run([sys.executable, "-I", "-B", str(setup.HERE/"phone_setup.py")],
                               input=b'{"action":"prepare","role":"receiver"}', capture_output=True)
        self.assertEqual(result.returncode, 0)
        self.assertFalse(json.loads(result.stdout)["ok"])
