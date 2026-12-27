#!/usr/bin/env python3
"""Exercise the shipped installer offer with isolated files and no privilege changes."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / 'install.sh').read_text()
OFFER = SOURCE.split('offer_ports_optin() {', 1)[1].split('\n}\noffer_ports_optin', 1)[0]
OFFER = 'offer_ports_optin() {' + OFFER + '\n}\n'

class PortsOptin(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.choice = self.root / '.local/state/couchside/addons/ports.json'
        self.choice.parent.mkdir(parents=True)
        cli = self.root / 'cli'
        cli.write_text('#!/bin/bash\nprintf "%s\\n" "$*" >> "$QA_ROOT/calls"\nexit "${QA_CLI_RC:-0}"\n')
        cli.chmod(0o755)

    def run_offer(self, **values):
        env = dict(os.environ, HOME=str(self.root), QA_ROOT=str(self.root), QA_TTY='1', QA_STEAM='1', QA_YES='0')
        env.update(values)
        script = '''
set -e
CLI="$QA_ROOT/cli"
PORTS_MARKER="$QA_ROOT/enabled"
PORTS_DECLINED="$QA_ROOT/declined"
say() { :; }; note() { :; }
decky_steam_root_present() { [ "$QA_STEAM" = 1 ]; }
decky_have_tty() { [ "$QA_TTY" = 1 ]; }
ask_yn() { echo asked >> "$QA_ROOT/asked"; [ "$QA_YES" = 1 ]; }
sudo() {
 if [ "$1" = install ]; then
  shift; while [ "$#" -gt 2 ]; do shift; done
  cp "$1" "$2"
 else "$@"; fi
}
''' + OFFER + '\noffer_ports_optin\n'
        result = subprocess.run(['bash', '-c', script], env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unattended_does_not_grant_or_record_decline(self):
        self.run_offer(QA_TTY='0', QA_YES='1')
        for name in ['asked', 'calls', 'declined', 'enabled']:
            self.assertFalse((self.root / name).exists(), name)

    def test_no_steam_no_offer(self):
        self.run_offer(QA_STEAM='0')
        self.assertFalse((self.root / 'asked').exists())

    def test_existing_choices_are_preserved(self):
        for name in ['enabled', 'declined']:
            marker = self.root / name; marker.touch()
            self.run_offer(QA_YES='1')
            self.assertFalse((self.root / 'asked').exists())
            self.assertTrue(marker.exists()); marker.unlink()

    def test_app_choice_skips_offer_and_uninstall_clears_only_consent_and_log(self):
        sentinel = self.choice.with_name('keep.json')
        sentinel.touch()
        for choice in ('true', 'false'):
            self.choice.write_text('{"enabled":' + choice + '}')
            self.run_offer(QA_YES='1')
            self.assertFalse((self.root / 'asked').exists())
            self.assertTrue(self.choice.exists())
        cleanup = next(line for line in SOURCE.splitlines()
                       if line.strip().startswith('rm -f "${HOME}/.cache/couchside/ports-install.log"'))
        subprocess.run(['bash', '-c', cleanup], env=dict(os.environ, HOME=str(self.root)), check=True)
        self.assertFalse(self.choice.exists())
        self.assertTrue(sentinel.exists())

    def run_cli(self, verb, deny=False):
        # Exercise only the shipped allow-ports case, using a fake sudo and fake /etc.
        block = SOURCE.split('\n  allow-ports)\n', 1)[1].split('\n    ;;\n', 1)[0]
        block = block.replace('/etc/couchside', '$HOME/markers')
        script = '''
set -u
confirm_tty() { return 0; }
sudo() {
  [ "$QA_DENY" = 0 ] || return 1
  if [ "$1" = install ]; then cp "${8}" "${9}"; else "$@"; fi
}
''' + block
        return subprocess.run(['bash', '-c', script, 'cli', 'allow-ports', verb],
                              env=dict(os.environ, HOME=str(self.root), QA_DENY=str(int(deny))),
                              capture_output=True, text=True)

    def test_cli_on_off_override_an_app_choice_and_status_matches_it(self):
        self.choice.write_text('{"enabled":false}')
        result = self.run_cli('on')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.choice.exists())
        self.assertIn('app: on', self.run_cli('status').stdout)
        self.choice.write_text('{"enabled":false}')
        self.assertIn('app: off', self.run_cli('status').stdout)
        self.choice.write_text('{"enabled":true}')
        self.assertEqual(self.run_cli('off').returncode, 0)
        self.assertFalse(self.choice.exists())
        self.assertIn('app: off', self.run_cli('status').stdout)

    def test_cli_failure_preserves_app_choice_and_never_reports_success(self):
        self.choice.write_text('{"enabled":false}')
        for verb in ('on', 'off'):
            result = self.run_cli(verb, deny=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('Port installs from the app:', result.stdout)
            self.assertTrue(self.choice.exists())

    def test_decline_is_remembered(self):
        self.run_offer()
        self.assertTrue((self.root / 'declined').exists())
        self.run_offer(QA_YES='1')
        self.assertEqual((self.root / 'asked').read_text().splitlines(), ['asked'])
        self.assertFalse((self.root / 'calls').exists())

    def test_yes_delegates_to_existing_confirmed_cli(self):
        self.run_offer(QA_YES='1')
        self.assertEqual((self.root / 'calls').read_text(), 'allow-ports on\n')
        self.assertFalse((self.root / 'enabled').exists())
        self.assertFalse((self.root / 'declined').exists())

    def test_cli_failure_does_not_abort_base_install_or_stamp_choice(self):
        self.run_offer(QA_YES='1', QA_CLI_RC='1')
        self.assertFalse((self.root / 'declined').exists())
        self.assertFalse((self.root / 'enabled').exists())

if __name__ == '__main__': unittest.main()
