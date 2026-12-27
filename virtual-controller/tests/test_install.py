"""Exercise the real SSH payloads in a private local directory."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import install


class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temp) / install.CONF
        self.root.mkdir(parents=True)

        def local(host, command, data=None):
            return subprocess.check_output(["sh", "-ec", "umask 077; "+command],
                                           input=data, cwd=temp, stderr=subprocess.PIPE)
        self.enterContext(patch.object(install, "remote", side_effect=local))

    def test_register_keeps_original_pairing_and_is_idempotent(self):
        first = install.register("box", b"first")
        self.assertEqual(first, "bluetooth")
        (self.root/first).write_text("existing")
        second = install.register("box", b"second")
        self.assertRegex(second, r"^handhelds/[a-f0-9]{64}\.bluetooth$")
        self.assertEqual(second, install.register("box", b"second"))
        self.assertEqual(first, install.register("box", b"first"))
        self.assertEqual((self.root/first).read_text(), "existing")
        self.assertEqual((self.root/"peer.pem").read_bytes(), b"first")
        self.assertEqual((self.root/second).with_suffix(".pem").read_bytes(), b"second")
        self.assertEqual(len(list((self.root/"handhelds").glob("*.pem"))), 1)

    def test_sender_refuses_unintended_receiver_change(self):
        install.pair("handheld", b"existing")
        with self.assertRaises(subprocess.CalledProcessError):
            install.pair("handheld", b"another")
        self.assertEqual((self.root/"peer.pem").read_bytes(), b"existing")


class DependencyTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        agent = self.home/".local/opt/couchside/couchsided.py"
        agent.parent.mkdir(parents=True)
        agent.touch()
        self.enterContext(patch.dict(os.environ, HOME=str(self.home)))
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.home)
        self.account = SimpleNamespace(pw_uid=os.getuid(), pw_dir=str(self.home), pw_name="player")
        self.enterContext(patch("pwd.getpwuid", return_value=self.account))
        self.enterContext(patch("sys.argv", ["-", "sender"]))
        self.enterContext(patch("subprocess.check_output", return_value=b"OpenSSL 3.5.0"))
        self.run = self.enterContext(patch("subprocess.run", return_value=SimpleNamespace(returncode=0)))
        self.printed = self.enterContext(patch("builtins.print"))
        self.namespace = dict(system_id=lambda: "bazzite", account_supported=lambda user: user is self.account,
                              detect=lambda: SimpleNamespace(key="go2", name="Legion Go 2"))
        self.which = self.enterContext(patch("shutil.which", side_effect=lambda name:
                                             name if name != "steamos-add-to-steam" else None))

    def test_native_steam_allows_bazzite_preflight_without_steamos_helper(self):
        self.enterContext(patch.dict(sys.modules, {"gi": Mock(), "gi.repository": Mock(), "cairo": Mock()}))
        exec(install._CHECK, self.namespace)
        result = json.loads(self.printed.call_args.args[0])
        self.assertEqual((result["model"], result["system"]), ("Legion Go 2", "bazzite"))
        self.assertTrue(any(c.args[0] == "steam" for c in self.which.call_args_list))
        self.run.side_effect = lambda command, **kwargs: SimpleNamespace(
            returncode=int(command[-1] == "inputplumber.service"))
        with self.assertRaisesRegex(SystemExit, "Bazzite Deck 44"):
            exec(install._CHECK, self.namespace)
        self.which.side_effect = lambda name: None if name in ("steam", "steamos-add-to-steam") else name
        with self.assertRaisesRegex(SystemExit, "native Steam client"):
            exec(install._CHECK, self.namespace)

    def test_wrong_user_cwd_and_symlinked_directories_fail_before_commands(self):
        with patch.dict(self.namespace, account_supported=lambda user: False), self.assertRaises(SystemExit):
            exec(install._CHECK, self.namespace)
        with patch.object(Path, "cwd", return_value=self.home.parent), self.assertRaises(SystemExit):
            exec(install._CHECK, self.namespace)
        (self.home/".config").symlink_to(self.home)
        with self.assertRaisesRegex(SystemExit, "Unexpected link"):
            exec(install._CHECK, self.namespace)
        self.run.assert_not_called()


class PairedInstallTests(unittest.TestCase):
    def test_setup_and_update_in_two_isolated_homes(self):
        # Run the shipped shell payloads, key generation, exchange, and actual
        # TLS session on loopback. Never contact a real host, Steam or systemd.
        import socket
        import threading
        from py_modules import link
        base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        homes = {name: base/name for name in ("handheld", "machine")}
        for home in homes.values():
            agent = home/".local/opt/couchside/couchsided.py"
            agent.parent.mkdir(parents=True)
            agent.touch()
        (base/"python3").symlink_to(sys.executable)
        steam = base/"steamos-add-to-steam"
        steam.write_text('#!/bin/sh\nset -eu\nmkdir -p .steam/steam/userdata/1/config\n'
                         'cp "$1" .steam/steam/userdata/1/config/shortcuts.vdf\necho registered >> calls\n')
        steam.chmod(0o700)

        def payload(host, command, data=None):
            home = homes[host]
            if "systemctl --user" in command:
                return b"inactive"
            if "pad.py endpoints" in command:
                return b'{"routes":[],"bluetooth":""}'
            shell = "set -eu; umask 077; "
            env = dict(os.environ, HOME=str(home), PATH=str(base)+os.pathsep+os.environ["PATH"])
            script = command.replace("/usr/bin/python3", "python3")
            return subprocess.check_output(["sh", "-c", shell+script], input=data, env=env, cwd=home)

        sender = homes["handheld"]/install.CONF
        receiver = homes["machine"]/install.CONF
        info = dict(pin="", boot="handheld")
        machine = dict(identity="", boot="machine")
        with patch.object(install, "remote", side_effect=payload), \
                patch.object(install, "preflight", return_value=machine), patch("builtins.print"):
            install.setup("handheld", "machine", "box.local", info)
            original = (receiver/"local.pem").read_bytes()
            desktop = homes["handheld"]/".local/share/applications/couchside-virtual-controller.desktop"
            self.assertIn(f"Icon={homes['handheld']/install.BASE}/controller-icon.png", desktop.read_text())
            cfg = homes["handheld"]/".steam/steam/userdata/1/config"
            appid = 0x92000801
            vdf = (b"\0shortcuts\0\x000\0\x02appid\0" + struct.pack("<I", appid)
                   + b'\x01Exe\0"' + os.fsencode(desktop) + b'"\0\x08\x08')
            (cfg/"shortcuts.vdf").write_bytes(vdf)
            (sender/"shortcut-requested").unlink()
            for conf in (sender, receiver):
                (conf/"output").write_text("standard")
            info["pin"] = machine["identity"] = hashlib.sha256(original).hexdigest()
            install.setup("handheld", "machine", "box.local", info)
            for conf in (sender, receiver):
                self.assertEqual((conf/"output").read_text(), "steam")
        self.assertEqual((homes["handheld"]/"calls").read_text(), "registered\n")
        self.assertEqual((cfg/"shortcuts.vdf").read_bytes(), vdf)
        self.assertEqual((cfg/f"grid/{appid}p.png").read_bytes(),
                         (install.HERE/"controller-portrait.png").read_bytes())
        self.assertEqual((sender/"peer.pem").read_bytes(), original)
        self.assertEqual((receiver/"peer.pem").read_bytes(), (sender/"local.pem").read_bytes())
        self.assertNotEqual((sender/"private.key").read_bytes(), (receiver/"private.key").read_bytes())
        for home in homes.values():
            root = home/install.BASE
            self.assertTrue(os.access(root/"Wi-Fi Pad", os.X_OK))
            self.assertTrue(os.access(root/"disable-receiver.sh", os.X_OK))
            self.assertEqual((root/"NOTICE").read_bytes(), (install.HERE/"NOTICE").read_bytes())
        stop = threading.Event()
        with socket.create_server(("127.0.0.1", 0)) as listener:
            def no_controller(*args):
                raise AssertionError("A handshake should never create a controller")
            thread = threading.Thread(target=link.serve, daemon=True,
                                      args=(listener, receiver, stop, no_controller, True))
            thread.start()
            with socket.create_connection(listener.getsockname()) as raw:
                with link.connect(raw, sender, False, link.context(sender, False)) as sock:
                    sock.settimeout(2)
                    self.assertEqual(sock.recv(1), b"P")
            thread.join(2)
            self.assertFalse(thread.is_alive())


class LocalHandheldTests(unittest.TestCase):
    def setUp(self):
        self.output = self.enterContext(patch("builtins.print"))
        self.run = self.enterContext(patch.object(subprocess, "run"))
        self.call = self.enterContext(patch.object(subprocess, "check_output", side_effect=self.command))
        self.prompt = self.enterContext(patch("builtins.input", return_value="y"))
        self.active = False
        self.fail_receiver = False
        self.pin = ""
        self.slot = b"primary"
        self.commands = []
        self.target = "deck@steam-machine.local"
        self.info = {"model": "Legion Go 2", "identity": "", "boot": "handheld"}

    def command(self, argv, *, input=None, cwd=None):
        local = argv[0] == "/bin/sh"
        if local:
            self.assertEqual(argv[:2], ["/bin/sh", "-c"])
            self.assertEqual(cwd, Path.home())
        else:
            self.assertEqual(argv[0], "/usr/bin/ssh")
            self.assertEqual(argv[-2], self.target)
            self.assertIn("ProxyCommand=false", argv)
            self.assertIn("StrictHostKeyChecking=yes", argv)
        script = argv[-1]
        self.commands.append((local, script, input))
        if "/usr/bin/python3 -IB -" in script:
            compile(input, "<preflight>", "exec")
            self.assertIn(b"def system_id(", input)
            self.assertIn(b"def account_supported(", input)
            if local:
                self.assertIn(b"def detect(", input)
                return install.json.dumps(dict(self.info, pin=self.pin)).encode()
            if self.fail_receiver:
                raise subprocess.CalledProcessError(1, argv)
            return b'{"boot":"receiver","identity":"","pin":"","system":"bazzite"}'
        if "pad.py identity" in script:
            self.assertIn(b"py_modules/handheld.py", input)
            self.assertIn("chmod 700 'Wi-Fi Pad' enable-receiver.sh disable-receiver.sh", script)
            payload = b"AQID" if local else b"BAUG"
            return b"-----BEGIN CERTIFICATE-----\n" + payload + b"\n-----END CERTIFICATE-----\n"
        if "mktemp .new-peer" in script:
            return self.slot
        if "pad.py endpoints" in script:
            return b'{"routes": [], "bluetooth": "untrusted $(touch /never)"}'
        if "systemctl --user is-active" in script:
            return b"active" if self.active else b"inactive"
        return b""

    def launch(self):
        install.main(["--local-handheld", "steam-machine.local"])

    def test_one_verified_connection_and_explicit_first_enable(self):
        self.launch()
        master, enable, cleanup = [c.args[0] for c in self.run.call_args_list]
        self.assertIn("-M", master)
        self.assertIn("StrictHostKeyChecking=ask", master)
        self.assertIn("BatchMode=no", master)
        self.assertIn("-t", enable)
        self.assertEqual(enable[-1], f"~/{install.BASE}/enable-receiver.sh")
        self.assertEqual(cleanup[-3:], ["-O", "exit", "deck@steam-machine.local"])
        sock = master[master.index("-S")+1]
        self.assertFalse(Path(sock).parent.exists())
        for cmd in [enable, cleanup] + [c.args[0] for c in self.call.call_args_list
                                        if c.args[0][0] != "/bin/sh"]:
            self.assertEqual(cmd[cmd.index("-S")+1], sock)
        self.prompt.assert_called_once()
        self.assertIn("/dev/uhid", str(self.output.call_args_list))
        self.assertIn("sudo", str(self.output.call_args_list))
        self.assertIn("sender", self.commands[0][1])
        self.assertIn("receiver", self.commands[1][1])
        scripts = [cmd for _, cmd, _ in self.commands]
        self.assertFalse(any("daemon-reload" in cmd or ".config/systemd" in cmd for cmd in scripts))
        self.assertFalse(any("$(touch" in cmd for cmd in scripts))
        self.assertTrue(any(local and data == b"steam-machine.local\n"
                            for local, _, data in self.commands))

    def test_mixed_systems_keep_login_out_of_the_controller_host(self):
        self.info["system"] = "steamos"
        self.target = "player-two@steam-machine.local"
        install.main(["--local-handheld", self.target])
        for call in self.run.call_args_list:
            self.assertIn(self.target, call.args[0])
        self.assertTrue(any(data == b"steam-machine.local\n" for _, _, data in self.commands))
        self.assertFalse(any(data == (self.target + "\n").encode() for _, _, data in self.commands))
        self.assertIn("SteamOS", str(self.output.call_args_list))
        self.assertIn("Bazzite", str(self.output.call_args_list))

    def test_active_receiver_offers_restart(self):
        self.active = True
        self.launch()
        self.assertIn("Restart", self.prompt.call_args.args[0])
        self.assertIn("disconnects", str(self.output.call_args_list))
        self.assertTrue(self.run.call_args_list[1].args[0][-1].endswith(" --restart"))

    def test_declining_skips_activation(self):
        self.prompt.return_value = ""
        self.launch()
        self.assertEqual(self.run.call_count, 2)  # master and cleanup only
        self.assertIn("ssh -t deck@steam-machine.local", str(self.output.call_args_list))

    def test_cancelled_setup_closes_control_socket(self):
        self.fail_receiver = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.launch()
        self.assertEqual(len(self.commands), 2)
        self.assertIn("exit", self.run.call_args.args[0])
        self.prompt.assert_not_called()

    def test_existing_pin_checked_before_staging(self):
        self.pin = "different"
        with self.assertRaisesRegex(RuntimeError, "Existing pairing kept"):
            self.launch()
        self.assertEqual(len(self.commands), 2)
        self.prompt.assert_not_called()

    def test_remote_cannot_supply_a_path(self):
        self.slot = b"../anything"
        with self.assertRaisesRegex(RuntimeError, "registration"):
            self.launch()
        self.assertFalse(any("anything" in cmd for _, cmd, _ in self.commands))
        self.prompt.assert_not_called()

    def test_supported_model_checked_before_contacting_receiver(self):
        self.call.side_effect = subprocess.CalledProcessError(1, ["preflight"])
        with self.assertRaises(subprocess.CalledProcessError):
            self.launch()
        self.run.assert_not_called()

    def test_reject_ambiguous_or_unsafe_arguments(self):
        with patch("sys.stderr"):
            for args in (["deck@@foo"], ["root@foo"], ["@foo"], ["-oProxyCommand=bad@host"],
                         ["u@127.0.0.1"], ["u;id@host"], ["u@host;id"], ["a" * 33 + "@host"],
                         ["host;id"], ["-V"], ["127.0.0.1"], ["1.2.3.456"],
                         ["foo", "other"], ["host", "--host", "other"]):
                with self.subTest(args=args), self.assertRaises(SystemExit):
                    install.main(["--local-handheld", *args])
        self.run.assert_not_called()
        self.call.assert_not_called()

    def test_ipv4_and_existing_trusted_alias_workflow(self):
        self.assertTrue(install._hostname("192.168.3.5"))
        self.call.side_effect = None
        self.call.return_value = b'{"model":"Legion Go"}'
        with patch.object(install, "setup") as setup:
            install.main(["sender-alias", "deck@receiver", "--host", "box.local"])
        setup.assert_called_once_with("sender-alias", "deck@receiver", "box.local",
                                      {"model": "Legion Go"})
        self.assertIn("BatchMode=yes", self.call.call_args.args[0])
        self.run.assert_not_called()
