"""Disposable pairing fixtures and a loopback-only HTTPS listener."""
import hashlib
import http.client
import json
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

if __package__:
    from .test_addon_confirmation import cs
else:
    from test_addon_confirmation import cs


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir="/tmp")))
        self.screen = self.enterContext(socket.socket(socket.AF_UNIX))
        self.screen.bind(str(self.root / "gamescope-0"))
        self.source = "192.0.2.29"
        self.proof = "a" * 64
        self.enterContext(patch.multiple(cs, _HEADLESS_PATH=str(self.root), _ADDON_ACTIVE=set(),
                                        _HEADLESS_SETUP=None, _HEADLESS_CHALLENGE=None, _HEADLESS_PERMISSION=None,
                                        _PORTAL_PRIVATE=False, _ADDON_REQUEST=None))
        self.grant = dict(source=self.source, screen=cs._headless_screen(), until=cs._headless_now()+300,
                          digest=hashlib.sha256(self.proof.encode()).hexdigest())
        cs._HEADLESS_PERMISSION = self.grant
        self.host = dict(cs._portal_snapshot(True), installed=True, enabled=True, role="host", headless=True)
        self.enterContext(patch.object(cs, "_portal_snapshot", return_value=self.host))
        self.enterContext(patch.object(cs, "_addon_in_use", return_value=False))
        self.enterContext(patch.object(cs, "_other_remote_active", return_value=False))
        self.command = self.enterContext(patch.object(cs, "_headless_process"))

    def terminal(self):
        client, server = socket.socketpair()
        self.addCleanup(client.close)
        client.settimeout(3)
        def run():
            with server:
                try:
                    cs._portal_privacy_session(server)
                except OSError:
                    pass
        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 1)
        self.addCleanup(client.close)
        client.sendall(b"H")
        buf = b""
        while len(buf) < 8:
            data = client.recv(8-len(buf))
            if not data:
                break
            buf += data
        return client, buf.decode()

    def claim(self, digits):
        return cs._headless_action({"action":"authorize", "code": digits}, self.source)

    def https_endpoint(self):
        cert, key = self.root / "cert.pem", self.root / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt",
                        "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", key, "-out", cert], check=True, capture_output=True)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        client = ssl.create_default_context(cafile=cert)
        handler = type("TestHandler", (cs.Handler,), dict(token="fixture", mock=False, port=8787))
        server = cs.BoundedThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.addCleanup(server.server_close)
        server.socket = tls.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        threading.Thread(target=server.serve_forever, args=(.05,), daemon=True).start()
        self.addCleanup(server.shutdown)

        def post(body, token="fixture"):
            headers = {"Content-Type": "application/json"}
            if token is not None:
                headers["Authorization"] = "Bearer " + token
            conn = http.client.HTTPSConnection("127.0.0.1", server.server_port, timeout=5, context=client)
            try:
                conn.request("POST", "/api/addons/headless", json.dumps(body), headers)
                response = conn.getresponse()
                if response.status != 401:
                    self.assertEqual(response.getheader("Cache-Control"), "no-store")
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        return post

    def test_https_headless_dispatch_auth_and_unknown_fields(self):
        post = self.https_endpoint()
        terminal, digits = self.terminal()
        authorize = dict(action="authorize", code=digits)
        for token in (None, "wrong"):
            self.assertEqual(post(authorize, token)[0], 401)
        status, grant = post(authorize)
        self.assertEqual((status, grant["state"]), (200, "authorized"))
        self.assertEqual(terminal.recv(1), b"Y")

        # Both actions are eligible. Even a valid setup grant cannot bypass
        # bearer auth or make the handler accept extra fields.
        self.host.update(update_available=True)
        install = dict(action="install", proof=grant["proof"])
        pair = dict(action="pair", proof=grant["proof"], profile="deck-oled", steam=True)
        with patch.object(cs, "_portal_command", return_value=dict(self.host, update_available=False)) as cmd:
            for body in (install, pair):
                for token in (None, "wrong"):
                    self.assertEqual(post(body, token)[0], 401)
                self.assertEqual(post(dict(body, extra=True))[0], 400)
                self.assertIsNone(cs._ADDON_REQUEST)
                self.assertIsNone(cs._HEADLESS_SETUP)
                cmd.assert_not_called()
                self.command.assert_not_called()

            self.assertEqual(post(install), (202, {"state": "installing"}))
            self.wait(lambda: cs._ADDON_REQUEST["state"] == "approved")
            cmd.assert_called_once_with("enable")

        self.stub_pairing()
        status, result = post(pair)
        self.assertEqual((status, result["state"]), (202, "waiting"))
        self.wait(lambda: cs._HEADLESS_SETUP["state"] == "code")
        self.command.assert_called_once_with("deck-oled", True)
        session = dict(session=result["session"], proof=grant["proof"])
        self.assertEqual(post(dict(session, action="poll")),
                         (200, {"state": "code", "check": "1234 ABCD", "pin": "123456"}))
        self.assertEqual(post(dict(session, action="cancel")), (200, {"state": "expired"}))
        self.wait(lambda: not cs._remote_paused())

    def test_grant_requires_local_display_and_private_terminal(self):
        self.assertEqual(self.claim("01234567")[1], 403)
        with patch.object(cs.secrets, "randbelow", return_value=123):
            client, code = self.terminal()
        self.assertEqual(code, "00000123")
        self.assertIsNone(cs._headless_grant(self.source))
        self.assertTrue(cs._remote_paused())
        public = cs.addon_status()
        self.assertTrue(public["setup_ready"])
        self.assertNotIn(code, json.dumps(public))
        self.assertNotIn("proof", public)
        self.assertEqual(cs.addon_request("portal", True, 8787, self.source)[1], 409)
        self.assertEqual(self.claim("123")[1], 403)
        self.assertEqual(self.claim("99999999")[1], 403)
        result, status = self.claim(code)
        self.assertEqual(status, 200)
        self.assertEqual(client.recv(1), b"Y")
        self.assertFalse(cs._remote_paused())
        self.assertFalse(cs.addon_status()["setup_ready"])
        self.assertEqual(set(result), {"proof", "expires_in", "state"})
        self.assertEqual(result["expires_in"], 900)
        self.assertEqual(self.claim(code)[1], 403)
        self.assertEqual(cs._headless_grant(self.source), hashlib.sha256(result["proof"].encode()).hexdigest())
        self.assertNotIn(result["proof"], json.dumps(cs.addon_status()))
        self.assertNotIn(result["proof"], str(cs._HEADLESS_PERMISSION))
        self.assertEqual(cs.addon_request("portal", True, 8787, self.source)[1], 409)

    def test_exhausted_attempts_timeout_cancel_and_stream_start(self):
        for reason in ("attempts", "cancel", "expiry", "external"):
            client, code = self.terminal()
            self.assertTrue(code)
            if reason == "attempts":
                for n in range(5):
                    self.assertEqual(self.claim("00000001" if code == "00000000" else "00000000")[1], 403)
                self.assertEqual(self.claim(code)[1], 403)
            if reason == "cancel":
                client.close()
            if reason == "expiry":
                cs._HEADLESS_CHALLENGE["until"] = 0
                self.assertEqual(self.claim(code)[1], 403)
            if reason == "external":
                with patch.object(cs, "_other_remote_active", return_value=True):
                    self.assertEqual(self.claim(code)[1], 403)
                    self.wait(lambda: not cs._remote_paused())
            self.wait(lambda: not cs._remote_paused())
            self.assertFalse(cs.addon_status()["setup_ready"])
            self.assertIsNone(cs._headless_grant(self.source))

    def test_cli_denied_for_screens_or_when_media_cannot_drain(self):
        with patch.dict(self.host, headless=False):
            self.assertEqual(self.terminal()[1], "")
        self.wait(lambda: not cs._remote_paused())
        with patch.object(cs, "_drain_remote_sockets", side_effect=lambda _: cs._addon_drain_failed()):
            self.assertEqual(self.terminal()[1], "")
        self.wait(lambda: not cs._remote_paused())

    def test_disable_without_archive_and_no_silent_reenable(self):
        self.host.update(available=False)
        with patch.object(cs, "_portal_command", return_value=dict(self.host, enabled=False)) as cmd:
            self.assertEqual(self.action("disable"), ({"state":"installing"}, 202))
            self.wait(lambda: cs._ADDON_REQUEST["state"] == "approved")
            cmd.assert_called_once_with("disable")
            self.assertEqual(self.action("install")[1], 409)
    def action(self, action, **fields):
        return cs._headless_action(dict(dict(action=action, proof=self.proof), **fields), self.source)

    def test_bound_to_socket_source_and_expiry(self):
        self.assertEqual(cs._headless_grant(self.source), self.grant["digest"])
        self.assertIsNone(cs._headless_grant("192.0.2.30"))
        for changes in [dict(screen=None), dict(until=0)]:
            with patch.dict(self.grant, changes):
                self.assertIsNone(cs._headless_grant(self.source))
        self.assertEqual(self.action("install", proof="b"*64)[1], 403)
        self.root.chmod(0o755)
        self.assertIsNone(cs._headless_grant(self.source))
        self.root.chmod(0o700)
        (self.root / "gamescope-0").unlink()
        self.assertIsNone(cs._headless_grant(self.source))

    def test_actions_are_narrow(self):
        for command, params in [("install", {"enabled": False}), ("disable", {"profile":"deck"}),
                                ("pair", {"profile": "machine", "steam": True}),
                                ("pair", {"profile": "deck", "steam": 1})]:
            self.assertEqual(self.action(command, **params)[1], 400)
        for flag, value in [("busy", True), ("role", "handheld"), ("available", False)]:
            with patch.dict(self.host, {flag: value}):
                self.assertEqual(self.action("pair", profile="deck", steam=True)[1], 409)
        self.command.assert_not_called()

    def test_install_once(self):
        self.host.update(enabled=False, installed=False)
        with patch.object(cs, "_portal_command", return_value=dict(self.host, installed=True, enabled=True)) as cmd:
            self.assertEqual(self.action("install"), ({"state":"installing"}, 202))
            self.wait(lambda: cs._ADDON_REQUEST["state"] == "approved")
            cmd.assert_called_once_with("enable")
            self.assertEqual(self.action("install")[1], 429)

    def wait(self, ok):
        for _ in range(160):
            if ok():
                return
            time.sleep(.02)
        self.fail("setup worker timed out")

    def stub_pairing(self):
        self.command.side_effect = lambda *_: subprocess.Popen(
            [sys.executable, "-u", "-c", "print('WAITING\\nCHECK 1234 ABCD\\nPIN 123456'); input() if False else __import__('sys').stdin.read()"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def begin(self):
        self.stub_pairing()
        data, code = self.action("pair", profile="deck-oled", steam=True)
        self.assertEqual(code, 202)
        self.wait(lambda: cs._HEADLESS_SETUP["state"] == "code")
        self.command.assert_called_with("deck-oled", True)
        return data["session"]

    def test_session_proof_and_automatic_recovery(self):
        session = self.begin()
        self.assertTrue(cs._remote_paused())
        self.assertEqual(self.action("poll", session="d"*64)[1], 403)
        self.assertEqual(self.action("poll", session=session, proof="d"*64)[1], 403)
        self.assertNotIn("pin", cs.addon_status())
        self.assertEqual(self.action("poll", session=session)[0]["check"], "1234 ABCD")
        self.assertEqual(self.action("pair", profile="deck", steam=False)[1], 409)
        cs._HEADLESS_SETUP["last"] -= 12
        self.assertEqual(self.action("poll", session=session)[0], {"state":"expired"})
        self.wait(lambda: not cs._remote_paused())
        self.assertIsNone(cs._HEADLESS_SETUP["pin"])

    def test_cancel_and_local_revocation(self):
        for revoke in (False, True):
            session = self.begin()
            if revoke:
                cs._HEADLESS_PERMISSION = None
                self.assertEqual(self.action("poll", session=session)[1], 403)
            else:
                self.assertEqual(self.action("cancel", session=session)[0], {"state":"expired"})
            self.wait(lambda: not cs._remote_paused())
            self.assertIsNone(cs._HEADLESS_SETUP["pin"])
