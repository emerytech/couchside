"""Exercise the actual controller pairing client against a local TLS endpoint."""
import hashlib
import http.server
import json
from pathlib import Path
import ssl
import tempfile
import threading
import unittest
from unittest.mock import patch

from py_modules import link, pairing, receivers
from py_modules.discovery import Target
from py_modules.pairing import _post as post


class Pairing(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = self.temp/"first-run"
        self.cert = link.identity(self.temp/"receiver")
        self.target = Target("Steam Machine", "192.168.2.8", 8788, "a"*64)
        self.card = dict(cert=self.cert.decode(), bluetooth="", routes=[
            {"address": self.target.ip, "route": "Ethernet"}])
        self.request = self.enterContext(patch.object(pairing, "_post"))
        self.enterContext(patch.object(pairing.bluetooth_link, "local_address", return_value=""))
        self.verify = self.enterContext(patch.object(link, "verify_receiver"))
        self.request.return_value = dict(ok=True, session="2"*64)

    def test_first_and_second_pc(self):
        choices = receivers.Choices(self.root)
        self.assertEqual(choices.items, [])
        for pc in (self.target, Target("Bazzite", "192.168.2.9", 8788, "b"*64)):
            self.request.return_value = dict(ok=True, session="2"*64)
            session = pairing.begin(self.root, pc)
            start = self.request.call_args.args[1]
            self.assertEqual(set(start), {"action", "digest"})
            self.assertRegex(session.check, r"^[A-F0-9]{4} [A-F0-9]{4}$")
            self.request.return_value = dict(ok=True, card=self.card, backend="steam")
            pin = pairing.finish(session, "012345")
            finish = self.request.call_args.args[1]
            self.assertEqual(set(finish), {"action", "pin", "peer", "session"})
            self.assertFalse(finish["peer"]["routes"])
            self.assertEqual(hashlib.sha256(json.dumps(finish["peer"], sort_keys=True,
                             separators=(",", ":")).encode()).hexdigest(), start["digest"])
            choices.reload(pin)
            self.assertEqual(choices.current.name, pc.name)
            self.assertEqual(choices.current.host, pc.ip)
            self.assertEqual(self.verify.call_args.kwargs["identity_root"], self.root)
            self.card.update(cert=link.identity(self.temp/"second").decode(),
                             routes=[{"address": "192.168.2.9", "route": "LAN"}])
        self.assertEqual(len(choices.items), 2)
        self.assertEqual(receivers.Choices(self.root).current.name, "Steam Machine")
        self.assertFalse((self.root/"last-paired").exists())
        self.assertFalse((choices.current.folder/"private.key").exists())

    def test_bad_pin_cancel_expiry(self):
        session = pairing.begin(self.root, self.target)
        with self.assertRaises(pairing.RetryPin):
            pairing.finish(session, "1")
        self.assertEqual(self.request.call_count, 1)
        pairing.cancel(session)
        self.request.assert_called_with(self.target, {"action": "cancel", "session": "2"*64})
        self.request.return_value = {}
        with self.assertRaises(ValueError):
            pairing.begin(self.root, self.target)
        self.assertFalse((self.root/"peer.pem").exists())

    def test_failed_verification_never_saves_a_pin(self):
        session = pairing.begin(self.root, self.target)
        self.request.return_value = dict(ok=True, card=self.card, backend="steam")
        self.verify.side_effect = ConnectionError()
        with self.assertRaisesRegex(ValueError, "48762"):
            pairing.finish(session, "012345")
        self.assertFalse((self.root/"peer.pem").exists())
        self.assertFalse((self.root/"host").exists())
        self.card["routes"][0]["address"] = "192.168.2.10"
        with self.assertRaisesRegex(ValueError, "address"):
            pairing.finish(session, "012345")
        self.verify.assert_called_once()

    def test_mismatched_receiver_cert_never_receives_a_request(self):
        calls = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                calls.append(self.path)
                self.rfile.read(int(self.headers["Content-Length"]))
                data = b'{"ok":false,"error":"pin"}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(self.temp/"receiver/local.pem", self.temp/"receiver/private.key")
        server = self.enterContext(http.server.HTTPServer(("127.0.0.1", 0), Handler))
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(server.shutdown)
        fp = hashlib.sha256(ssl.PEM_cert_to_DER_cert(self.cert.decode())).hexdigest()
        for fingerprint, error in (("0"*64, ValueError), (fp, pairing.RetryPin)):
            target = Target("PC", "127.0.0.1", server.server_port, fingerprint)
            with self.assertRaises(error):
                post(target, {"action": "finish", "pin": "000000"})
        self.assertEqual(calls, ["/api/controller-pair"])
