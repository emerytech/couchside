"""Run the detached installer against a private helper socket and fake sudo."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import unittest

SRC = (Path(__file__).resolve().parents[1] / 'install.sh').read_text()
SECTION = SRC[SRC.index('_cs_restart_with_helper() {'):SRC.index('# (d) Token:')]
SOCKET = '/run/couchside/helper.sock'
GRANT = '-n systemctl restart --no-block couchside.service'


class PhoneUpdate(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.requests = []
        self.address = str(self.root / 'helper.sock')
        self.assertEqual(SECTION.count(SOCKET), 1)

    def listen(self, reply):
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(srv.close)
        srv.bind(self.address)
        if reply is None:  # A stale socket file after helper removal.
            srv.close()
            return
        srv.listen(1)
        srv.settimeout(5)

        def serve():
            conn, _ = srv.accept()
            with conn, conn.makefile('rb') as reader:
                self.requests.append(reader.readline(256))
                if reply:
                    conn.sendall(reply)

        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 6)

    def drive(self, *, can_sudo=False, active=True, token='canonical', privileged=False):
        if token:
            (self.root / token).write_text('fixture')
        script = """
set -euo pipefail
TOKEN_FILE="$PWD/canonical"
STATE_DIR="$PWD"
note() { echo "$*"; }
say() { echo "$*"; }
die() { echo "$*" >&2; exit 1; }
_cs_optout_flags() { echo ' -s -- --no-sudoers'; }
_cs_quick_path_damage_note() { echo checked; }
_cs_cleanup() { echo cleaned; }
systemctl() { [ "$*" = "is-active --quiet couchside.service" ] && [ "$ACTIVE" = yes ]; }
sudo() { echo "$*" >>sudo-called; [ "$ALLOW" = yes ]; }
""" + SECTION.replace(SOCKET, self.address) + '\necho CONTINUE_SETUP\n'
        return subprocess.run(['bash'], cwd=self.root, text=True, input=script,
                              capture_output=True, timeout=15, start_new_session=True,
                              env=dict(os.environ, ACTIVE='yes' if active else 'no',
                                       ALLOW='yes' if can_sudo else 'no',
                                       CAN_PRIVILEGE='1' if privileged else '0'))

    def test_helper_without_sudo(self):
        self.listen(b'{"ok":true,"detail":""}\n')
        run = self.drive(token='token')
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('helper queued', run.stdout)
        self.assertIn('cleaned', run.stdout)
        self.assertNotIn('CONTINUE_SETUP', run.stdout)
        self.assertEqual([json.loads(r) for r in self.requests],
                         [{'verb': 'unit.restart', 'arg': 'couchside'}])
        self.assertFalse((self.root / 'sudo-called').exists())

    def test_absent_helper_uses_only_exact_grant(self):
        run = self.drive(can_sudo=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((self.root / 'sudo-called').read_text(), GRANT + '\n')
        self.assertNotIn('CONTINUE_SETUP', run.stdout)

    def test_stale_socket_no_grant_reports_recovery(self):
        self.listen(None)
        run = self.drive()
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual((self.root / 'sudo-called').read_text(), GRANT + '\n')
        self.assertIn('Restart service', run.stdout)
        self.assertIn('--no-sudoers', run.stdout)
        self.assertNotIn('queued', run.stdout)

    def test_refusal_or_uncertain_reply_never_retries(self):
        for reply in (b'{"ok":false,"error":"not authorized"}\n', b'{"ok":1}\n',
                      b'{"ok":true}', b'garbage\n', b'', b'null\n'):
            with self.subTest(reply=reply):
                self.listen(reply)
                run = self.drive(can_sudo=True)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('Restart unconfirmed', run.stdout)
                self.assertFalse((self.root / 'sudo-called').exists())
                self.assertNotIn('CONTINUE_SETUP', run.stdout)
                Path(self.address).unlink()

    def test_missing_or_rejected_signature_stops_before_install(self):
        gate = SRC[SRC.index('    curl -fsSL "$AGENT_SIG_URL"'):SRC.index('    # Hash every fetched file')]
        self.assertLess(SRC.index(gate), SRC.index('say "Installing daemon to $INSTALL_DIR"'))
        for fetch, verify in ((1, 0), (0, 1), (0, 2), (0, 0)):
            with self.subTest(fetch=fetch, verify=verify):
                script = """
set -euo pipefail
WORK_DIR="$PWD"
AGENT_SIG_URL=fixture
curl() { return "$FETCH"; }
verify_release_sig() { return "$VERIFY"; }
die() { exit 1; }
note() { :; }
""" + gate + '\necho VERIFIED\n'
                run = subprocess.run(['bash'], cwd=self.root, text=True, input=script,
                                     capture_output=True, timeout=5,
                                     env=dict(os.environ, FETCH=str(fetch), VERIFY=str(verify)))
                self.assertEqual(run.returncode == 0, fetch == verify == 0)
                self.assertEqual('VERIFIED' in run.stdout, fetch == verify == 0)

    def test_unattended_update_preserves_optional_tiles(self):
        tty = SRC[SRC.index('installer_has_tty() {'):SRC.index('ask_yn() {')]
        gate = SRC[SRC.index('WANT_SCREENSAVER=1'):SRC.index('# Opt-in remote-desktop module')]
        script = """
set -euo pipefail
unset COUCHSIDE_PLAYER COUCHSIDE_SCREENSAVER
INSTALL_DIR="$HOME/.local/opt/couchside"
SCREENSAVER_DEST_NAME="Couchside Screensaver"
SCREENSAVER_DEST_LEGACY=couchside-screensaver.sh
PLAYER_DEST_NAME="Couchside Player"
ask_yn() { exit 88; }
""" + tty + gate + '\necho "$WANT_SCREENSAVER $WANT_PLAYER"\n'
        agent = self.root / '.local/opt/couchside'
        player = self.root / '.local/opt/couchside-player'
        agent.mkdir(parents=True)
        player.mkdir()
        (agent / 'couchsided.py').touch()
        for saver, tile in ((0, 0), (1, 0), (0, 1), (1, 1)):
            with self.subTest(saver=saver, tile=tile):
                for path, chosen in ((agent / 'Couchside Screensaver', saver),
                                     (player / 'Couchside Player', tile)):
                    if chosen:
                        path.touch()
                    elif path.exists():
                        path.unlink()
                run = subprocess.run(['bash'], cwd=self.root, input=script, text=True,
                                     capture_output=True, timeout=5, start_new_session=True,
                                     env=dict(os.environ, HOME=str(self.root)))
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(run.stdout.strip(), f'{saver} {tile}')

    def test_non_update_paths_do_not_request_restart(self):
        for args in (dict(token=None), dict(active=False), dict(privileged=True)):
            with self.subTest(args=args):
                run = self.drive(**args)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(run.stdout.strip(), 'CONTINUE_SETUP')
                self.assertFalse((self.root / 'sudo-called').exists())


if __name__ == '__main__':
    unittest.main()
