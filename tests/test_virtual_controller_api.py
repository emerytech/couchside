#!/usr/bin/env python3
"""Real TLS agent requests and signed release staging. No devices or network access required."""
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agent"))
import couchsided as agent

API = "/api/virtual-controller"
UNIT = "couchside-wifi-pad.service"
PREPARE = {"action": "prepare", "role": "receiver"}
CARD = {"bluetooth": "", "routes": [{"route": "Ethernet", "address": "10.0.0.100"}],
        "cert": "-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n"}
PAIR = {"action": "pair", "role": "receiver", "peer": CARD, "backend": "standard"}


class Handler(agent.Handler):
    token = "test-phone"

    def _log(self, *args):
        pass


class Api(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        cert, key = folder / "cert", folder / "key"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", key, "-out", cert], check=True, capture_output=True)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        cls.client = ssl.create_default_context(cafile=cert)
        for secure in (False, True):
            server = agent.BoundedThreadingHTTPServer(("127.0.0.1", 0), Handler)
            if secure:
                server.socket = tls.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
                cls.https = server.server_port
            else:
                cls.http = server.server_port
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
            threading.Thread(target=server.serve_forever, args=(.05,), daemon=True).start()

    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.base = self.home / ".local/opt/couchside/wifi-pad"
        self.config = self.home / ".config/couchside/wifi-pad"
        self.enterContext(patch.object(agent, "_vc_home", return_value=self.home))
        self.enterContext(patch.object(agent, "_vc_env", return_value={}))
        self.model = self.enterContext(patch.object(agent, "_vc_model", return_value=None))
        self.backend = self.enterContext(patch.object(agent, "_vc_backend", return_value=("standard", True)))
        self.can_load = self.enterContext(patch.object(agent, "_vc_can_load_uhid", return_value=False))
        self.enterContext(patch.object(agent, "_vc_os", return_value="bazzite"))
        self.issues = self.enterContext(patch.object(agent, "_vc_setup_issues", return_value={}))
        self.active = self.enterContext(patch.object(agent, "_vc_active", return_value=False))
        self.stage = self.enterContext(patch.object(agent, "_vc_stage"))
        self.run = self.enterContext(patch.object(subprocess, "run"))
        self.launch = self.enterContext(patch.object(subprocess, "Popen"))

    def request(self, body=None, *, secure=True, token="test-phone", code=200, headers=None):
        conn = (http.client.HTTPSConnection("127.0.0.1", self.https, context=self.client, timeout=4)
                if secure else http.client.HTTPConnection("127.0.0.1", self.http, timeout=4))
        try:
            data = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
            conn.request("GET" if body is None else "POST", API, data,
                         {"Authorization": "Bearer " + token, **(headers or {})})
            response = conn.getresponse()
            reply = json.loads(response.read())
            self.assertEqual(code, response.status, reply)
            if code == 200:
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
            return reply
        finally:
            conn.close()

    def controller_setup(self):
        # The real HTTP/TLS servers run only on loopback. Simulate a LAN peer,
        # a receiver session, and a deterministic on-screen code for these tests.
        self.enterContext(patch.object(agent, "_CONTROLLER_PIN", None))
        self.enterContext(patch.object(agent, "PAIR_PIN", None))
        self.enterContext(patch.object(agent, "CONFIG_ERROR", None))
        self.enterContext(patch.object(Handler, "tls_info", {"port": self.https, "fp": "e" * 64}))
        self.enterContext(patch.object(agent.secrets, "randbelow", return_value=13579))
        self.clock = self.enterContext(patch.object(agent, "time", wraps=agent.time))
        self.clock.monotonic.return_value = 1000
        self.show = self.enterContext(patch.object(agent, "pair_show_on_box_url"))
        self.lan = self.enterContext(patch.object(agent, "_controller_lan", return_value=True))
        self.peer = dict(CARD, routes=[])
        canonical = json.dumps(self.peer, sort_keys=True, separators=(",", ":")).encode()
        self.start = dict(action="start", digest=hashlib.sha256(canonical).hexdigest())

    def unpaired(self, body=None, *, path="/api/controller-pair", secure=True, code=200, headers=None):
        # No Authorization header, even on requests expected to succeed.
        conn = (http.client.HTTPSConnection("127.0.0.1", self.https, context=self.client, timeout=4)
                if secure else http.client.HTTPConnection("127.0.0.1", self.http, timeout=4))
        try:
            data = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
            conn.request("GET" if body is None else "POST", path, data,
                         {"Content-Type": "application/json", **(headers or {})})
            response = conn.getresponse()
            raw = response.read().decode()
            self.assertEqual(response.status, code, raw)
            self.assertNotIn(Handler.token, raw)
            if path != "/api/ping" and code == 200:
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
            if path == "/controller-pair" and code == 200:
                return raw
            return json.loads(raw)
        finally:
            conn.close()

    def begin_controller(self):
        reply = self.unpaired(self.start)
        self.assertEqual(set(reply), {"ok", "session"})
        self.assertIs(reply["ok"], True)
        self.assertRegex(reply["session"], "^[0-9a-f]{64}$")
        return dict(action="finish", session=reply["session"], peer=self.peer, pin="013579")

    def test_controller_lan_and_discovery_capability(self):
        for ip in ("10.2.3.4", "172.16.0.1", "172.31.255.2", "192.168.5.7"):
            self.assertTrue(agent._controller_lan(ip))
        for ip in ("127.0.0.1", "8.8.8.8", "172.32.0.1", "169.254.2.2", "::1", "host.local"):
            self.assertFalse(agent._controller_lan(ip))
        self.controller_setup()
        def ping():
            return self.unpaired(path="/api/ping", secure=False)
        self.assertEqual(ping()["controller_pairing"], 1)
        for obj, key, value in ((Handler, "mock", True), (Handler, "tls_info", None),
                                (agent, "CONFIG_ERROR", "bad config")):
            with patch.object(obj, key, value):
                self.assertNotIn("controller_pairing", ping())
                self.unpaired(self.start, code=403)
        self.config.mkdir(parents=True)
        (self.config/"host").write_text("saved-pc.local")
        self.assertNotIn("controller_pairing", ping())
        self.unpaired(self.start, code=403)
        self.show.assert_not_called()
        self.stage.assert_not_called()

    def test_controller_pair_requires_https_private_lan_and_native_json(self):
        self.controller_setup()
        self.unpaired(self.start, secure=False, code=403)
        self.lan.return_value = False
        self.unpaired(self.start, headers={"X-Forwarded-For": "10.0.0.42"}, code=403)
        self.lan.assert_called_once_with("127.0.0.1")
        self.lan.return_value = True
        for header in ({"Origin": "https://example.com"}, {"Sec-Fetch-Site": "same-origin"}):
            self.unpaired(self.start, headers=header, code=403)
        for header in ({"Content-Type": "text/plain"}, {"Transfer-Encoding": "chunked"}):
            self.unpaired(self.start, headers=header, code=400)
        for body in (b"", b"{", b"\xff", b" " * 12289):
            self.unpaired(body, code=400)
        self.assertEqual(self.unpaired({})["error"], "expired")
        for body in ([], dict(self.start, digest="g" * 64), dict(self.start, digest=42),
                     dict(self.start, keyboard=True), dict(self.start, peer=CARD)):
            self.assertEqual(self.unpaired(body), {"ok": False, "error": "invalid"})
        self.request(dict(action="enroll-controller", role="receiver", peer=self.peer), code=400)
        self.assertIsNone(agent._controller_pin_state())
        self.show.assert_not_called()
        self.stage.assert_not_called()
        self.run.assert_not_called()

    def test_controller_pin_local_screen_only_and_no_phone_token_or_keyboard(self):
        self.controller_setup()
        finish = self.begin_controller()
        self.show.assert_called_once_with(f"http://localhost:{Handler.port}/controller-pair")
        self.assertIsNone(agent.pair_pin_active())
        self.assertEqual(self.unpaired(self.start), {"ok": False, "error": "busy"})
        self.show.assert_called_once()
        for path in ("/controller-pair", "/controller-pair/status"):
            self.unpaired(path=path, headers={"Host": "127.0.0.1.example.com"}, code=403)
            with patch.object(Handler, "_is_loopback", return_value=False):
                self.unpaired(path=path, headers={"Host": "localhost"}, code=403)
        page = self.unpaired(path="/controller-pair", secure=False)
        self.assertIn("013 579", page)
        self.assertNotIn(finish["session"], page)
        self.assertEqual(self.unpaired(path="/controller-pair/status"),
                         {"check": agent._controller_pin_state()[1]})
        for invalid in (dict(finish, keyboard=True), dict(finish, backend="steam"), dict(finish, pin=13579),
                        dict(finish, peer=CARD), dict(finish, peer=dict(self.peer, secret="x"))):
            self.assertEqual(self.unpaired(invalid), {"ok": False, "error": "invalid"})
        self.run.assert_not_called()
        self.stage.assert_not_called()
        self.active.return_value = True
        self.base.mkdir(parents=True)
        (self.base/"phone_setup.py").touch()
        self.run.side_effect = [subprocess.CompletedProcess([], 0, json.dumps(reply).encode()) for reply in
                                (dict(ok=True, card=CARD, token=Handler.token), dict(ok=True, active=True))]
        self.assertEqual(self.unpaired(finish), dict(ok=True, card=CARD, backend="standard"))
        self.assertEqual([json.loads(c.kwargs["input"]) for c in self.run.call_args_list],
                         [dict(PREPARE, backend="standard"), dict(PAIR, peer=self.peer)])
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.assertEqual(self.unpaired(path="/controller-pair/status"), {"check": None})
        self.assertNotIn("013 579", self.unpaired(path="/controller-pair"))
        self.stage.assert_not_called()  # Never replace a running receiver.
        self.launch.assert_not_called()

    def test_new_receiver_stages_after_pin_and_running_receiver_keeps_its_mode(self):
        self.controller_setup()
        self.backend.return_value = ("steam", True)
        self.base.mkdir(parents=True)
        (self.base/"phone_setup.py").touch()
        self.config.mkdir(parents=True)
        (self.config/"output").write_text("standard")
        for active, mode in ((False, "steam"), (True, "standard")):
            self.active.return_value = active
            self.stage.reset_mock()
            self.run.side_effect = [subprocess.CompletedProcess([], 0, json.dumps(reply).encode())
                                    for reply in (dict(ok=True, card=CARD), dict(ok=True, active=True))]
            finish = self.begin_controller()
            self.stage.assert_not_called()
            self.assertEqual(self.unpaired(finish), dict(ok=True, card=CARD, backend=mode))
            self.assertEqual(self.stage.call_count, int(not active))
            self.clock.monotonic.return_value += 16

    def test_controller_session_binding_cancellation_and_cooldown(self):
        self.controller_setup()
        finish = self.begin_controller()
        cancel = dict(action="cancel", session=finish["session"])
        self.assertEqual(self.unpaired(dict(cancel, session="other"))["error"], "expired")
        with patch.object(Handler, "tls_info", {"fp": "f" * 64}):
            self.assertEqual(self.unpaired(finish)["error"], "expired")
        wrong_host = agent._controller_pin(finish, "10.0.0.2", "e" * 64, Handler.port)
        self.assertEqual(wrong_host["error"], "expired")
        self.assertEqual(self.unpaired(cancel), {"ok": True})
        self.assertIsNone(agent._controller_pin_state())
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.assertEqual(self.unpaired(self.start)["error"], "busy")
        self.clock.monotonic.return_value += 16
        finish = self.begin_controller()
        other = dict(self.peer, bluetooth="01:02:03:04:05:06")
        self.assertEqual(self.unpaired(dict(finish, peer=other))["error"], "invalid")
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.run.assert_not_called()
        self.stage.assert_not_called()

    def test_controller_attempt_limit_expiration_and_failed_setup_consume_pin(self):
        self.controller_setup()
        finish = self.begin_controller()
        for expected in ["pin"] * 4 + ["expired"]:
            self.assertEqual(self.unpaired(dict(finish, pin="123456"))["error"], expected)
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.clock.monotonic.return_value += 16
        finish = self.begin_controller()
        self.clock.monotonic.return_value += 120
        self.assertIsNone(agent._controller_pin_state())
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.stage.assert_not_called()
        finish = self.begin_controller()
        self.stage.side_effect = agent._ControllerError("private installation details")
        self.assertEqual(self.unpaired(finish), {"ok": False, "error": "setup"})
        self.assertEqual(self.unpaired(finish)["error"], "expired")
        self.stage.assert_called_once_with(self.base)
        self.run.assert_not_called()

    def test_tls_and_auth_are_both_required(self):
        for body in (None, PREPARE, {"action": "enable-steam"}):
            self.request(body, token="wrong", code=401)
            self.request(body, secure=False, code=403)
        self.backend.assert_not_called()
        self.stage.assert_not_called()
        self.run.assert_not_called()

    def test_unknown_actions_fields_routes_and_large_bodies_have_no_effect(self):
        for body in ([], {}, b"{", {"action": "shell"}, {"action": "open", "appid": 1},
                     {"action": "enable-steam", "module": "uhid"},
                     {"action": "enable-steam", "role": "receiver"},
                     {"action": "enable-steam", "password": "ignored"},
                     {"action": "stop", "unit": UNIT}, dict(PREPARE, role="other"),
                     dict(PREPARE, url="https://example.com"), dict(PAIR, backend="auto"),
                     dict(PAIR, peer=dict(CARD, private="unexpected")),
                     dict(PAIR, peer=dict(CARD, cert="-----BEGIN PRIVATE KEY-----")),
                     dict(PAIR, peer=dict(CARD, bluetooth=True)),
                     dict(PAIR, peer=dict(CARD, routes=[dict(address="8.8.8.8", route="LAN")]))):
            self.request(body, code=400)
        # Refuse the declared length before reading any payload. Streaming a
        # body after the immediate response races TLS shutdown on macOS.
        self.request(b"", headers={"Content-Length": "16385"}, code=413)
        self.request(PREPARE, headers={"Transfer-Encoding": "chunked"}, code=400)
        self.backend.assert_not_called()
        self.stage.assert_not_called()
        self.run.assert_not_called()
        self.launch.assert_not_called()

    def test_status_never_installs_and_mock_never_runs(self):
        self.model.return_value = "Legion Go 2"
        self.assertEqual(self.request(), dict(ok=True, model="Legion Go 2", backend="standard",
                                              os="bazzite", setupIssues={}, canVerify=True, canSelectPC=False,
                                              canEnableSteam=False, savedBackend=None,
                                              canKeyboard=True, keyboardAccess=True, keyboardEnabled=False,
                                              active=False, autostart=False, installed=False, paired=False))
        modules = self.base / "py_modules"
        modules.mkdir(parents=True)
        (modules / "receivers.py").touch()
        self.assertTrue(self.request()["canSelectPC"])
        wants = self.home / ".config/systemd/user/default.target.wants"
        wants.mkdir(parents=True)
        (wants / UNIT).symlink_to(wants.parent / UNIT)
        with agent._VC_LOCK:
            self.assertTrue(self.request()["autostart"])
        with patch.object(Handler, "mock", True):
            self.assertFalse(self.request(PREPARE)["ok"])
        self.stage.assert_not_called()
        self.run.assert_not_called()

    def test_confirmed_driver_activation_is_fixed_and_rechecks_receiver_access(self):
        self.can_load.return_value = True
        self.assertTrue(self.request()["canEnableSteam"])
        self.run.assert_not_called()
        self.run.return_value = subprocess.CompletedProcess([], 0)
        self.backend.side_effect = [("standard", True), ("standard", True), ("steam", True)]
        with patch.object(agent.time, "sleep"):
            self.assertEqual(self.request({"action": "enable-steam"}), {"ok": True})
        self.run.assert_called_once_with(
            ["/usr/bin/sudo", "-n", "-k", "/usr/bin/modprobe", "--use-blacklist", "uhid"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd="/", env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"}, timeout=4)
        self.stage.assert_not_called()
        self.assertFalse(self.config.exists())
        self.backend.side_effect = None
        self.backend.return_value = ("steam", True)
        self.assertFalse(self.request()["canEnableSteam"])
        self.assertTrue(self.request({"action": "enable-steam"})["ok"])
        self.run.assert_called_once()

    def test_cannot_force_activation_on_active_unapproved_or_other_os_receiver(self):
        action = {"action": "enable-steam"}
        self.assertFalse(self.request(action)["ok"])
        self.can_load.return_value = True
        with patch.object(agent, "_vc_os", return_value="steamos"):
            self.assertFalse(self.request(action)["ok"])
        with patch.object(Handler, "mock", True):
            self.assertFalse(self.request(action)["ok"])
        self.active.return_value = True
        self.assertFalse(self.request(action)["ok"])
        self.active.return_value = False
        enabled = self.home / ".config/systemd/user/default.target.wants" / UNIT
        enabled.parent.mkdir(parents=True)
        enabled.symlink_to(enabled.parent.parent / UNIT)
        self.assertFalse(self.request(action)["ok"])
        self.run.assert_not_called()

    def test_failure_or_missing_seat_access_preserves_standard_pair(self):
        self.config.mkdir(parents=True)
        (self.config/"output").write_bytes(b"standard\n")
        (self.config/"peer.pem").write_bytes(b"unchanged")
        self.can_load.return_value = True
        with patch.object(agent.time, "sleep"):
            for code in (1, 0):
                self.run.return_value = subprocess.CompletedProcess([], code)
                self.assertFalse(self.request({"action": "enable-steam"})["ok"])
                self.assertEqual(self.request()["savedBackend"], "standard")
                self.assertEqual((self.config/"peer.pem").read_bytes(), b"unchanged")
        self.stage.assert_not_called()

    def test_restore_driver_only_for_enabled_paired_steam_output(self):
        self.config.mkdir(parents=True)
        mode = self.config/"output"
        unit = self.home/".config/systemd/user"/UNIT
        link = unit.parent/"default.target.wants"/UNIT
        link.parent.mkdir(parents=True)
        unit.touch()
        with patch.object(agent, "_vc_load_uhid") as load, patch.object(os.path, "lexists", return_value=False):
            mode.write_bytes(b"steam")
            agent._vc_restore_steam()
            link.symlink_to(unit)
            agent._vc_restore_steam()
            (self.config/"peer.pem").touch()
            for body in (b"standard", b"steam ", b"unknown"):
                mode.write_bytes(body)
                agent._vc_restore_steam()
            mode.unlink()
            mode.symlink_to(unit)
            agent._vc_restore_steam()
            load.assert_not_called()
            mode.unlink()
            mode.write_bytes(b"steam\n")
            self.assertEqual(self.request()["savedBackend"], "steam")
            agent._vc_restore_steam()
            load.assert_called_once_with()

    def test_setup_actions_use_fixed_argv_and_only_return_public_data(self):
        self.base.mkdir(parents=True)
        script = self.base / "phone_setup.py"
        script.touch()
        for body, result in ((PREPARE, {"ok": True, "card": CARD}),
                             (PAIR, {"ok": True, "active": True}),
                             ({"action": "stop"}, {"ok": True, "active": False})):
            self.run.return_value = subprocess.CompletedProcess([], 0,
                json.dumps(dict(result, extra="never relay")).encode(), b"private")
            self.assertEqual(self.request(body), result)
            self.assertEqual(self.run.call_args.args[0], ["/usr/bin/python3", "-IB", str(script)])
            expected = dict(body, backend="standard") if body == PREPARE else body
            self.assertEqual(json.loads(self.run.call_args.kwargs["input"]), expected)
        self.stage.assert_called_once_with(self.base)
        self.backend.assert_has_calls([call(), call()])
        self.launch.assert_not_called()

    def test_fail_closed_on_permission_changes_unsupported_models_and_busy_setup(self):
        self.backend.return_value = ("steam", True)
        self.assertFalse(self.request(PAIR)["ok"])
        self.backend.return_value = (None, False)
        self.assertFalse(self.request(PREPARE)["ok"])
        self.assertFalse(self.request(dict(PREPARE, role="handheld"))["ok"])
        with agent._VC_LOCK:
            self.assertFalse(self.request({"action": "stop"})["ok"])
        self.stage.assert_not_called()
        self.run.assert_not_called()

    def test_receiver_limits_do_not_block_a_supported_handheld(self):
        self.model.return_value = "Legion Go 2"
        self.backend.side_effect = agent._ControllerError("local")
        result = self.request()
        self.assertEqual(result["os"], "bazzite")
        self.assertIsNone(result["backend"])
        self.assertEqual(set(result["setupIssues"]), {"receiver"})
        self.assertFalse(result["keyboardAccess"])
        self.stage.assert_not_called()

    def test_authorize_revoke_and_verify_use_fixed_paired_actions(self):
        self.base.mkdir(parents=True)
        (self.base/"phone_setup.py").touch()
        self.config.mkdir(parents=True)
        self.model.return_value = "Legion Go 2"
        self.assertFalse(self.request({"action": "verify"})["ok"])
        for name in ("host", "peer.pem", "keyboard-peer"):
            (self.config/name).touch()
        self.assertTrue(self.request()["keyboardEnabled"])
        for invalid in ({"action": "verify", "host": "10.0.0.1"}, dict(PAIR, keyboard=1),
                        dict(PAIR, keyboard=True, role="handheld"), dict(PREPARE, keyboard=True),
                        {"action":"disable-keyboard", "user":"other"}):
            self.request(invalid, code=400)
        self.backend.return_value = ("steam", False)
        self.assertFalse(self.request(dict(PAIR, backend="steam", keyboard=True))["ok"])
        self.run.assert_not_called()
        self.backend.return_value = ("standard", True)
        for req, reply in ((dict(PAIR, keyboard=True), dict(ok=True, active=True, keyboard=True)),
                           ({"action":"verify"}, dict(ok=True))):
            self.run.return_value = subprocess.CompletedProcess([], 0, json.dumps(reply).encode(), b"")
            self.assertEqual(self.request(req), reply)
            self.assertEqual(json.loads(self.run.call_args.kwargs["input"]), req)
        self.stage.assert_not_called()

    def test_revoke_without_helper_preserves_pair_and_rejects_foreign_files(self):
        revoke = {"action": "disable-keyboard"}
        self.assertEqual(self.request(revoke), dict(ok=True, keyboard=False))
        self.assertFalse(self.config.exists())
        self.config.mkdir(parents=True)
        peer = self.config / "peer.pem"
        peer.write_text("pinned")
        grant = self.config / "keyboard-peer"
        for method in (grant.symlink_to, grant.hardlink_to):
            method(peer)
            self.assertFalse(self.request(revoke)["ok"])
            self.assertTrue(grant.samefile(peer))
            grant.unlink()
        grant.write_text("a" * 64 + "\n")
        fd = os.open(self.config, os.O_RDONLY | os.O_DIRECTORY)
        try:
            agent.fcntl.flock(fd, agent.fcntl.LOCK_EX)
            self.assertFalse(self.request(revoke)["ok"])
            self.assertTrue(grant.exists())
        finally:
            os.close(fd)
        for _ in range(2):
            self.assertEqual(self.request(revoke), dict(ok=True, keyboard=False))
            self.assertFalse(grant.exists())
        self.assertEqual(peer.read_text(), "pinned")
        self.stage.assert_not_called()
        self.run.assert_not_called()

    def test_bad_helper_output_and_missing_shortcut_do_not_report_success(self):
        self.model.return_value = "Steam Deck OLED"
        self.base.mkdir(parents=True)
        (self.base / "phone_setup.py").touch()
        for data in (b"invalid", b'{"ok":true,"shortcut":false}', b'{"ok":true,"secret":"private"}'):
            self.run.return_value = subprocess.CompletedProcess([], 0, data, b"private")
            reply = self.request(dict(PAIR, role="handheld"))
            self.assertFalse(reply["ok"])
            self.assertNotIn("private", str(reply))
        self.launch.assert_not_called()

    def test_open_requires_registered_executable_not_title(self):
        self.model.return_value = "Legion Go 2"
        folder = self.home / ".steam/steam/userdata/123/config"
        folder.mkdir(parents=True)
        self.config.mkdir(parents=True)
        for file in ("peer.pem", "host", "shortcut-requested"):
            (self.config / file).touch()
        def entry(aid, exe):
            return (b"\x02appid\x00" + struct.pack("<I", aid) + b"\x01appname\x00Couchside Virtual Controller\x00"
                    + b'\x01Exe\x00"' + str(exe).encode() + b'"\x00\x08')
        vdf = folder / "shortcuts.vdf"
        wrong = entry(46, self.base / "Wi-Fi Pad Extra")
        helper = self.base / "py_modules/artwork.py"
        helper.parent.mkdir(parents=True)
        helper.touch()
        vdf.write_bytes(wrong)
        self.assertFalse(self.request({"action": "open"})["ok"])
        self.launch.assert_not_called()
        self.run.assert_not_called()
        vdf.write_bytes(wrong * (agent.MAX_SHORTCUTS + 1) + entry(47, self.base / "Wi-Fi%20Pad"))
        with patch.object(agent, "SS_FIRST_LAUNCH_GAP_S", 0):
            self.run.side_effect = subprocess.TimeoutExpired("artwork", 3)
            self.assertTrue(self.request({"action": "open"})["ok"])
            self.assertEqual(self.run.call_args.args[0], ["/usr/bin/python3", "-IB", str(helper)])
            helper.unlink()  # Older packages still open.
            self.assertTrue(self.request({"action": "open"})["ok"])
        self.run.assert_called_once()
        self.assertEqual(self.launch.call_count, 3)
        for item in self.launch.call_args_list:
            self.assertEqual(item.args[0], ["steam", "steam://rungameid/%d" % agent._ss_gameid(47)])
        self.stage.assert_not_called()


class SystemSelection(unittest.TestCase):
    def test_account_policy_matches_signed_module_on_both_distros(self):
        import platform
        import runpy
        module = runpy.run_path(str(ROOT/"virtual-controller/py_modules/handheld.py"))
        for system, name, uid, path, accepted in (
                ("bazzite","player",1000,"/var/home/player",True),
                ("bazzite","player",1000,"/home/player",True),
                ("steamos","deck",1000,"/home/deck",True),
                ("steamos","player",1000,"/home/player",False),
                ("bazzite","root",0,"/root",False),
                ("bazzite","player",80,"/home/player",False),
                ("bazzite","player",1000,"/home/other",False),
                ("bazzite","player",1000,"/var/home/player/../other",False),
                ("fedora","player",1000,"/home/player",False)):
            user = SimpleNamespace(pw_uid=uid, pw_dir=path, pw_name=name)
            with self.subTest(system=system,name=name,home=path,uid=uid), \
                    patch.object(platform,"freedesktop_os_release",return_value={"ID":system}), \
                    patch.object(agent.sys,"platform","linux"), patch.object(agent,"UID",uid), \
                    patch.object(os,"getuid",return_value=uid),patch.object(os,"geteuid",return_value=uid), \
                    patch("pwd.getpwuid",return_value=user), patch.object(Path,"is_symlink",return_value=False), \
                    patch.object(Path,"is_dir",return_value=True),patch.object(Path,"stat",return_value=SimpleNamespace(st_uid=uid)), \
                    patch.object(Path,"resolve",return_value=Path(path)):
                self.assertEqual(module["system_id"]() or "linux", agent._vc_os())
                self.assertEqual(module["account_supported"](user), accepted)
                if accepted:
                    self.assertEqual(agent._vc_home(), Path(path))
                    with patch.object(os,"geteuid",return_value=0):
                        self.assertFalse(module["account_supported"](user))
                        with self.assertRaises(agent._ControllerError):
                            agent._vc_home()
                else:
                    with self.assertRaises(agent._ControllerError):
                        agent._vc_home()

    def test_receiver_does_not_require_handheld_stack_and_deck_can_use_native_input(self):
        with patch.object(agent, "_vc_env", return_value={}), patch.object(shutil, "which", return_value="ok"), \
                patch.object(subprocess, "run") as run:
            self.assertEqual(agent._vc_setup_issues(None, "bazzite"), {})
            run.assert_not_called()
            run.side_effect = lambda args, **kw: SimpleNamespace(returncode=int("inputplumber.service" in args))
            self.assertEqual(agent._vc_setup_issues("Steam Deck LCD", "bazzite"), {})
            result = agent._vc_setup_issues("Legion Go 2", "bazzite")
            self.assertIn("InputPlumber", result["sender"])
            self.assertNotIn("receiver", result)


class DriverPolicy(unittest.TestCase):
    def test_bazzite_needs_unmodified_stock_rule_missing_driver_and_existing_grant(self):
        policy = b'KERNEL=="uhid", TAG+="uaccess"\n'
        with patch.object(agent, "_vc_os", return_value="bazzite") as system, \
                patch.object(os.path, "lexists", return_value=False) as exists, \
                patch.object(os, "lstat", return_value=SimpleNamespace(st_mode=0o100644, st_uid=0)) as info, \
                patch("builtins.open", side_effect=lambda *_: io.BytesIO(policy)), \
                patch.object(os, "access", return_value=True), \
                patch.object(subprocess, "run") as probe, \
                patch.object(agent, "_sudo_nopasswd_allows", return_value=True) as granted:
            driver = b"insmod /lib/modules/6.18/kernel/drivers/hid/uhid.ko.zst \n"
            probe.return_value = subprocess.CompletedProcess([], 0, driver)
            self.assertTrue(agent._vc_can_load_uhid())
            granted.assert_called_once_with("/usr/bin/modprobe --use-blacklist uhid")
            self.assertIn("--dry-run", probe.call_args.args[0])
            for result in (b"", b"install /bin/false", b"insmod /tmp/uhid.ko", driver * 2):
                probe.return_value.stdout = result
                self.assertFalse(agent._vc_can_load_uhid())
            probe.return_value.stdout = driver
            granted.return_value = False
            self.assertFalse(agent._vc_can_load_uhid())
            granted.return_value = True
            for path in ("/sys/class/misc/uhid", "/etc/udev/rules.d/60-sunshine-ublue.rules",
                         "/run/udev/rules.d/60-sunshine-ublue.rules",
                         "/etc/modules-load.d/couchside-uhid.conf",
                         "/run/modules-load.d/couchside-uhid.conf"):
                exists.side_effect = lambda name: name == path
                self.assertFalse(agent._vc_can_load_uhid())
            exists.side_effect = None
            info.return_value.st_uid = 1000
            self.assertFalse(agent._vc_can_load_uhid())
            info.return_value.st_uid = 0
            policy = b'# ' + policy
            self.assertFalse(agent._vc_can_load_uhid())
            system.return_value = "steamos"
            self.assertFalse(agent._vc_can_load_uhid())


class Packaging(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.base = self.home / ".local/opt/couchside/wifi-pad"

    def test_pinned_keys_match_installer(self):
        installer = (ROOT / "install.sh").read_text()
        self.assertEqual(tuple(re.findall(r"RELEASE_PUBKEY_PEM(?:_BACKUP)?='-----BEGIN PUBLIC KEY-----\n(.*)\n", installer)),
                         agent._VC_KEYS)

    def test_verify_signed_package_cache_and_reject_tampering(self):
        archive = self.home / agent._VC_ASSET
        subprocess.run([sys.executable, "-I", ROOT / "scripts/package-virtual-controller.py", archive], check=True)
        key = self.home / "test.key"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", key], check=True)
        pub = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout"], text=True)
        self.enterContext(patch.object(agent, "_VC_KEYS", (agent._VC_KEYS[0], pub.splitlines()[1])))
        self.enterContext(patch.object(agent, "_VC_OPENSSL", shutil.which("openssl")))
        fetch = self.enterContext(patch.object(agent, "_vc_fetch", side_effect=lambda folder, name, limit: self.home/name))
        sums, sig = self.home / "SHA256SUMS", self.home / "SHA256SUMS.sig"
        row = hashlib.sha256(archive.read_bytes()).hexdigest() + "  " + archive.name + "\n"
        def sign(body):
            sums.write_text(body)
            subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", key, "-rawin", "-in", sums,
                            "-out", sig], check=True)
        sign(row)
        agent._vc_stage(self.base)
        for name in agent._VC_FILES:
            self.assertEqual((self.base/name).read_bytes(), (ROOT/"virtual-controller"/name).read_bytes())
        self.assertTrue(os.access(self.base/"Wi-Fi Pad", os.X_OK))
        fetch.reset_mock()
        agent._vc_stage(self.base)
        fetch.assert_not_called()
        # A same-version cache from the single-PC launcher is missing the selector.
        selector = "py_modules/receivers.py"
        (self.base/selector).unlink()
        agent._vc_stage(self.base)
        self.assertEqual((self.base/selector).read_bytes(), (ROOT/"virtual-controller"/selector).read_bytes())
        (self.base / ".app-version").unlink()
        (self.base / "pad.py").write_text("preserve")
        sig.write_bytes(bytes(64))
        with self.assertRaisesRegex(agent._ControllerError, "signature"):
            agent._vc_stage(self.base)
        sign(row * 2)
        with self.assertRaisesRegex(agent._ControllerError, "unique"):
            agent._vc_stage(self.base)
        sign(row)
        archive.write_bytes(archive.read_bytes() + b"unexpected")
        with self.assertRaisesRegex(agent._ControllerError, "match"):
            agent._vc_stage(self.base)
        self.assertEqual((self.base / "pad.py").read_text(), "preserve")

    def test_incomplete_or_unsafe_package_does_not_install(self):
        path = self.home / "test.tar.gz"
        for name in ("virtual-controller/pad.py", "virtual-controller/../escape", "/tmp/other"):
            with tarfile.open(path, "w:gz") as tar:
                member = tarfile.TarInfo(name)
                member.size = 4
                tar.addfile(member, io.BytesIO(b"file"))
            with patch.object(agent, "_vc_download", return_value=path), self.assertRaises(agent._ControllerError):
                agent._vc_stage(self.base)
            self.assertFalse(self.base.exists())

    def test_agent_and_module_model_names_agree(self):
        sys.path.insert(0, str(ROOT / "virtual-controller"))
        try:
            from py_modules import handheld
            for vendor, field, models in (("VALVE", "product_name", handheld._VALVE),
                                         ("LENOVO", "product_name", handheld._LENOVO),
                                         ("ASUSTEK COMPUTER INC.", "board_name", handheld._ASUS)):
                (self.home / "sys_vendor").write_text(vendor)
                for name, profile in models.items():
                    (self.home / field).write_text(name)
                    self.assertEqual(agent._vc_model(self.home), profile.name)
            (self.home / "sys_vendor").write_text("unknown")
            self.assertIsNone(agent._vc_model(self.home))
        finally:
            sys.path.pop(0)

    def test_user_manager_probe_prefers_steam_then_standard_then_neither(self):
        with patch.object(agent, "_vc_env", return_value={}), patch.object(subprocess, "run") as run:
            for stdout, expected in (("steam\n", ("steam",False)), ("both\n", ("steam",True)),
                                     ("standard\n", ("standard",True)), ("", (None,False))):
                run.return_value = subprocess.CompletedProcess([], 0, stdout)
                self.assertEqual(agent._vc_backend(), expected)
            argv = run.call_args.args[0]
            self.assertEqual(argv[:2], ["/usr/bin/systemd-run", "--user"])
            probe = argv[-1]
        for uhid, uinput, expected in ((True, True, "both"), (True, False, "steam"),
                                       (False, True, "standard"), (False, False, None)):
            with patch.object(os, "lstat", return_value=os.stat("/dev/null")), \
                    patch.object(os, "access", side_effect=lambda p, _: uhid if p == "/dev/uhid" else uinput), \
                    patch("builtins.print") as output:
                exec(probe, {})
                if expected:
                    output.assert_called_once_with(expected)
                else:
                    output.assert_not_called()


if __name__ == "__main__":
    unittest.main()
