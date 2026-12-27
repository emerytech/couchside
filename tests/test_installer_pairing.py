"""Exercise the installer's real QR section and SSH sender using only local fixtures."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = Path(os.environ.get('COUCHSIDE_TEST_INSTALLER', ROOT / 'install.sh')).read_text()
BANNER = INSTALLER.split('# (j) Verify + pairing info', 1)[1].split('# (k) Decky Loader manager', 1)[0]
PROBE = BANNER.split('# BEGIN LOCAL PAIRING PROBE', 1)[1].split('# END LOCAL PAIRING PROBE', 1)[0]
TOKEN = 'test+/=?&%#;value'
OK = {'app': 'couchside-agent', 'ok': True}


class Ping(http.server.BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            pass  # The fingerprint-only client closes immediately after TLS.

    def do_GET(self):
        self.server.requests.append((self.path, self.headers.get('Authorization')))
        if self.server.status is None:
            time.sleep(1.5)
            return
        self.send_response(self.server.status)
        if self.server.status == 302:
            self.send_header('Location', '/unexpected')
            self.end_headers()
            return
        self.end_headers()
        self.wfile.write(json.dumps(self.server.payload).encode())

    def log_message(self, *args):
        pass


class PairingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cert, key = cls.root / 'server.pem', cls.root / 'key.pem'
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                        '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'],
                       check=True, capture_output=True)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        cls.fp = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
        cls.http = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Ping)
        cls.https = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Ping)
        cls.https.socket = ctx.wrap_socket(cls.https.socket, server_side=True)
        for server in [cls.http, cls.https]:
            server.requests = []
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
            threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.config = cls.root / 'config.json'
        cls.token = cls.root / 'token'
        cls.token.write_text(TOKEN + '\n')
        cls.helper = {}
        exec(PROBE, cls.helper)
        cls.renderer = cls.root / 'qrencode'
        cls.renderer.write_text('#!/bin/sh\n[ "$#" = 2 ] && [ -n "$QR_FILE" ] || exit 2\ncat > "$QR_FILE"\n')
        cls.renderer.chmod(0o700)

    def setUp(self):
        self.http.status = 200
        self.http.payload = dict(OK, tls_port=self.https.server_port, tls_fp=self.fp.upper())
        self.http.requests.clear()
        self.https.requests.clear()
        self.config.write_text(json.dumps({'port': self.http.server_port}))
        self.output = self.root / 'url'
        self.output.unlink(missing_ok=True)
        self.env = dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'],
                        CONFIG_FILE=str(self.config), TOKEN_FILE=str(self.token), QR_FILE=str(self.output),
                        INSTALL_DIR=str(self.root), PAIR_SCRIPT='/no-tutorial', NO_OPEN='1',
                        FRESH_TOKEN='0', SHOW_TOKEN='0', http_proxy='http://127.0.0.1:1',
                        HTTP_PROXY='http://127.0.0.1:1', NO_PROXY='', no_proxy='')

    def probe(self):
        return self.helper['local_pair_url'](self.config, self.token)

    def banner(self):
        code = 'set -euo pipefail\nsay() { echo "$*"; }\nnote() { echo "$*"; }\n'
        res = subprocess.run(['bash'], input=code + BANNER + '\necho continued\n',
                             env=self.env, capture_output=True, text=True, timeout=14, check=True)
        self.assertIn('continued', res.stdout)
        return res.stdout + res.stderr

    def test_live_tls_and_encoding(self):
        output = self.banner()
        self.assertNotIn('test+', output)
        self.assertIn('Couchside agent is running on ', output)
        self.assertIn(f'.local:{self.http.server_port}\n', output)
        self.assertNotIn('token=', output)
        url = urlsplit(self.output.read_text())
        self.assertEqual((url.scheme, url.netloc, url.path, url.query), ('https', 'couchside.tv', '/pair', ''))
        vals = parse_qs(url.fragment)
        self.assertEqual(vals['token'], [TOKEN])
        self.assertEqual(vals['port'], [str(self.http.server_port)])
        self.assertEqual(vals['tlsport'], [str(self.https.server_port)])
        self.assertEqual(vals['fp'], [self.fp])
        self.assertEqual(self.http.requests, [('/api/ping', None)])
        self.assertEqual(self.https.requests, [])

    def test_opt_out_requires_explicit_false(self):
        self.http.payload = dict(OK)
        for tls in [None, {}, {'enabled': 0}, {'enabled': True}, {'enabled': 'false'}]:
            self.config.write_text(json.dumps({'port': self.http.server_port, 'tls': tls}))
            with self.assertRaises(ValueError):
                self.probe()
        self.config.write_text(json.dumps({'port': self.http.server_port, 'tls': {'enabled': False}}))
        self.assertNotIn('tlsport=', self.probe())
        self.env['SHOW_TOKEN'] = '1'
        output = self.banner()
        self.assertIn(TOKEN, output)
        self.assertIn(self.output.read_text(), output)
        self.http.payload['tls_port'] = self.https.server_port
        with self.assertRaises(ValueError):
            self.probe()

    def test_unavailable_continues_without_link_or_auto_open(self):
        self.http.payload = dict(OK)
        self.env.update(SHOW_TOKEN='1', FRESH_TOKEN='1', NO_OPEN='0', PAIR_SCRIPT='/bin/true')
        output = self.banner()
        self.assertIn('Pairing QR unavailable', output)
        self.assertNotIn('Couchside agent is running on', output)
        self.assertIn(TOKEN, output)
        self.assertNotIn('token=', output)
        self.assertNotIn('opened the pairing tutorial', output)
        self.assertFalse(self.output.exists())

    def test_invalid_or_mismatched_live_details(self):
        healthy = self.http.payload
        for extra in [{'tls_port': 65536}, {'tls_port': True}, {'tls_port': '8788'},
                      {'tls_fp': 'abc'}, {'tls_fp': '00' * 32}, {'ok': False},
                      {'app': 'other'}, {'config_ok': False}, {'extra': 'x' * 9000}]:
            self.http.payload = dict(healthy, **extra)
            with self.assertRaises(ValueError):
                self.probe()
        self.http.payload = healthy
        self.http.requests.clear()
        for port in [0, True, -1, '1234@example.com', 65536]:
            self.config.write_text(json.dumps({'port': port}))
            with self.assertRaises(ValueError):
                self.probe()
        self.assertEqual(self.http.requests, [])

    def test_redirect_rejected(self):
        self.http.status = 302
        with self.assertRaises(ValueError):
            self.probe()
        self.assertEqual(self.http.requests, [('/api/ping', None)])

    def test_unresponsive_agent_times_out(self):
        self.http.status = None
        with self.assertRaises(socket.timeout):
            self.probe()

    def test_renderer_fallbacks_keep_text_private(self):
        self.env['QR_FILE'] = ''  # qrencode fails
        output = self.banner()
        self.assertIn('No terminal QR renderer', output)
        self.assertIn('--show-token', output)
        self.env['INSTALL_DIR'] = str(ROOT / 'agent')
        rendered = self.banner()
        self.assertNotIn('No terminal QR renderer', rendered)
        self.assertGreater(len(rendered), len(output) + 200)
        self.assertNotIn('token=', output + rendered)
        self.assertNotIn(TOKEN, output + rendered)

    def test_ssh_helper_renders_on_the_box(self):
        # Run the exact stdin sent to SSH with the two box paths mapped to temp files.
        ssh = self.root / 'ssh'
        ssh.write_text('''#!/usr/bin/env python3
import os, sys
assert sys.argv[-4:] == ["fixture@desk", "python3", "-I", "-"]
assert "--" in sys.argv
program = sys.stdin.read().replace("/var/lib/couchside/config.json", os.environ["CONFIG_FILE"])
program = program.replace("/etc/couchside/token", os.environ["TOKEN_FILE"])
exec(program)
''')
        ssh.chmod(0o700)
        res = subprocess.run(['bash', ROOT / 'agent/show-qr.sh', 'fixture@desk'], env=self.env,
                             capture_output=True, text=True, timeout=12, check=True)
        self.assertNotIn('token=', res.stdout + res.stderr)
        self.assertNotIn(TOKEN, res.stdout + res.stderr)
        self.assertGreater(len(res.stdout), 200)
        self.assertEqual(self.http.requests, [('/api/ping', None)])


if __name__ == '__main__':
    unittest.main()
