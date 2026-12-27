"""Tray QR tests with loopback servers, synthetic credentials and no desktop."""
import ctypes
import http.server
import importlib.machinery
import importlib.util
import json
import os
import pathlib
import socket
import sys
import threading
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

WIN = pathlib.Path(__file__).resolve().parents[1] / "agent" / "win"
loader = importlib.machinery.SourceFileLoader("tray", str(WIN / "couchside-tray.pyw"))
tray = importlib.util.module_from_spec(importlib.util.spec_from_loader("tray", loader))
with patch.dict(sys.modules, {"tkinter": MagicMock()}), \
        patch.object(ctypes, "windll", MagicMock(), create=True), \
        patch.object(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE, create=True):
    loader.exec_module(tray)
spec = importlib.util.spec_from_file_location("win", WIN / "couchsided-win.py")
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)

TOKEN = "test=only&+/ #"
HOST = socket.gethostname().split(".")[0]
BASE = dict(ok=True, app="couchside-agent", version="0.4.18-win", host=HOST)
SECURE = dict(BASE, tls_port=17321, tls_fp="ab" * 32, tls_spki="cd" * 32)


class TrayTests(unittest.TestCase):
    def setUp(self):
        for module in (tray, win):
            self.enterContext(patch.object(module, "_pair_lan_ip", return_value="192.0.2.10"))

    def serve(self, handler):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        return server.server_port

    def test_matches_live_agent_qr_including_rotation_and_custom_ports(self):
        port = self.serve(win.Handler)
        with patch.object(win, "TLS_ADVERT", None):
            # Both --no-tls and HTTPS startup failure give the same modern ping.
            ping = tray.ping_agent(port)
            self.assertIsNotNone(ping)
            self.assertIsNone(tray.build_pair_url(TOKEN, port, ping))
            for fp in ("ab" * 32, "fe" * 32):
                win.TLS_ADVERT = dict(port=17321, fp=fp, spki="cd" * 32)
                url = tray.build_pair_url(TOKEN, port, tray.ping_agent(port))
                self.assertEqual(url, win.build_pair_url(TOKEN, port))
                self.assertEqual(urlsplit(url).query, "")
                fields = parse_qs(urlsplit(url).fragment)
                self.assertEqual(fields["token"], [TOKEN])
                self.assertEqual(fields["fp"], [fp])
                self.assertEqual(fields["tlsport"], ["17321"])
                self.assertGreater(tray._qr.build_qr(url).get_module_count(), 0)

    def test_legacy_only_before_windows_tls(self):
        for version in ("0.1.0-win", "0.3.9-win", "0.4.12-win"):
            url = tray.build_pair_url(TOKEN, 8787, dict(BASE, version=version))
            self.assertNotIn("tlsport", url)
            self.assertNotIn("&fp=", url)
        for version in ("0.4.13-win", "0.4.14-win", "0.4.15-rc1-win", "1.0.0-win"):
            self.assertIsNone(tray.build_pair_url(TOKEN, 8787, dict(BASE, version=version)))

    def test_bad_security_metadata_never_creates_legacy_link(self):
        for fields in (dict(tls_port=1234), dict(tls_fp="00" * 32), dict(tls_spki="01" * 32),
                       dict(SECURE, tls_disabled=True), dict(SECURE, tls_spki=None),
                       dict(SECURE, tls_fp="g" * 64), dict(SECURE, tls_fp="ab" * 31),
                       dict(SECURE, tls_fp=123), dict(SECURE, tls_fp=None),
                       *(dict(SECURE, tls_port=p) for p in (True, -1, 0, 8787, 65536, "443"))):
            ping = dict(BASE, **fields)
            for version in ("0.4.12-win", "0.4.18-win"):
                self.assertIsNone(tray.build_pair_url(TOKEN, 8787, dict(ping, version=version)))
        self.assertIsNone(tray.build_pair_url(TOKEN, 8787, None))

    def test_direct_loopback_only_no_credentials_no_redirects(self):
        requests = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                requests.append((self.path, self.headers))
                self.send_response(status)
                self.send_header("Location", "http://127.0.0.1:%d/other" % port)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        port = self.serve(Handler)
        with patch.dict(os.environ, {"http_proxy": "http://127.0.0.1:1", "no_proxy": ""}):
            valid = json.dumps(SECURE).encode()
            status, body = 200, valid
            self.assertEqual(tray.ping_agent(port), SECURE)
            for status, body in [(302, valid), (200, b"{}"), (200, valid + b" " * 4096),
                                 (200, valid[:-1] + b', "tls_port": 123}'),
                                 (200, b"{"), (200, json.dumps(dict(BASE, ok=1)).encode()),
                                 (200, json.dumps(dict(BASE, host="wrong." + HOST)).encode()),
                                 (200, json.dumps(dict(BASE, app="other")).encode()),
                                 (200, json.dumps(dict(BASE, version="0.3.9")).encode())]:
                before = len(requests)
                self.assertIsNone(tray.ping_agent(port))
                self.assertEqual(len(requests), before + 1)
        for path, headers in requests:
            self.assertEqual(path, "/api/ping")
            self.assertEqual(headers["Host"], "127.0.0.1:%d" % port)
            self.assertNotIn("Authorization", headers)
            self.assertNotIn("Cookie", headers)

    def test_background_poll_clears_stale_codes_and_ignores_late_results(self):
        app = tray.TrayApp.__new__(tray.TrayApp)
        app.root, app._update_icon = MagicMock(), MagicMock()
        app.port, app.token, app.running, app.poll_id = 8787, TOKEN, True, 0
        panel = app.panel = tray.Panel(app)
        panel.win, panel.qr_canvas, panel.qr_url = MagicMock(), MagicMock(), None
        panel._sync, panel._render_pairinfo, panel.pair_button = MagicMock(), MagicMock(), MagicMock()
        self.enterContext(patch.object(tray, "read_port", return_value=8787))
        token = self.enterContext(patch.object(tray, "read_token", return_value=TOKEN))
        thread = self.enterContext(patch.object(tray.threading, "Thread"))
        ping = self.enterContext(patch.object(tray, "ping_agent", return_value=SECURE))
        self.enterContext(patch.object(tray._qr, "build_qr"))

        def poll():
            before = ping.call_count
            app.poll_now()
            self.assertEqual(before, ping.call_count)
            timeout = app.root.after.call_args.args[1]
            thread.call_args.kwargs["target"]()
            return timeout, app.root.after.call_args.args[1]

        timeout, complete = poll()
        complete()
        timeout()
        self.assertIn("tlsport=17321", panel.qr_url)
        _, old = poll()
        ping.return_value = None
        poll()[1]()
        old()
        self.assertIsNone(panel.qr_url)
        panel.qr_canvas.delete.assert_called_with("all")
        panel.pair_button.configure.assert_called_with(state="disabled")
        ping.return_value = BASE
        poll()[1]()
        self.assertIsNone(panel.qr_url)
        panel.pair_button.configure.assert_called_with(state="normal")
        ping.return_value = SECURE
        timeout, complete = poll()
        timeout()
        complete()
        self.assertIsNone(panel.qr_url)
        _, old = poll()
        app.invalidate_pairing()
        old()
        self.assertIsNone(panel.qr_url)
        token.side_effect = [TOKEN, "rotated"]
        poll()[1]()
        self.assertIsNone(panel.qr_url)


if __name__ == "__main__":
    unittest.main()
