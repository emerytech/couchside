#!/usr/bin/env python3
"""Local PIN consent, remote privacy barrier, bounded recovery. No real grants."""
import importlib.util
import http.client
import io
import json
import os
from pathlib import Path
import socket
import select
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location('addon_agent', Path(__file__).resolve().parents[1]/'agent/couchsided.py')
cs = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = cs
SPEC.loader.exec_module(cs)

class LocalWindow:
    """Wire client for the optional add-on. No runtime install needed."""
    def __init__(self, path):
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(.5)
        self.socket.connect(path)
        self.socket.sendall(b"P")
        self.active = False

    def ready(self):
        if select.select([self.socket], [], [], 0)[0]:
            if self.active or self.socket.recv(1) != b"Y":
                raise OSError("Privacy unavailable")
            self.active = True
        if self.active:
            self.socket.sendall(b".")
        return self.active

    def show_pin(self):
        self.socket.sendall(b"S")
        if self.socket.recv(1) != b"Y":
            raise OSError("Approval unavailable")

    def close(self):
        self.socket.close()


class ConsentTests(unittest.TestCase):
    def setUp(self):
        self.p = patch.multiple(cs, _ADDON_REQUEST=None, _ADDON_MOCK_ENABLED=False,
                                _ADDON_COOLDOWN=0, _ADDON_ACTIVE=set())
        self.p.start()
        self.addCleanup(self.p.stop)
        self.pop = patch.object(cs, 'pair_show_on_box_url')
        self.shown = self.pop.start()
        self.addCleanup(self.pop.stop)
        self.helper = patch.object(cs, '_portal_command', side_effect=self.helper_run)
        self.run_helper = self.helper.start()
        self.addCleanup(self.helper.stop)
        self.preflight = patch.object(cs, '_addon_in_use', return_value=False)
        self.busy = self.preflight.start()
        self.addCleanup(self.preflight.stop)
        self.enabled = False

    def helper_run(self, action):
        if action != 'status':
            self.enabled = action == 'enable'
        return dict(cs._portal_snapshot(True), enabled=self.enabled, installed=self.enabled)

    def start(self, enabled=True):
        data, code = cs.addon_request('portal', enabled, 8787, 'phone')
        self.assertEqual(code, 202)
        self.assertNotIn('pin', data)
        self.assertNotIn('nonce', data)
        self.shown.assert_called_with('http://localhost:8787/addons/confirm')
        return cs._ADDON_REQUEST['pin']

    def wait_for(self, expected):
        deadline = time.monotonic() + 2
        while cs._ADDON_REQUEST['state'] == 'installing' and time.monotonic() < deadline:
            time.sleep(.005)
        self.assertEqual(cs._ADDON_REQUEST['state'], expected)

    def test_approve_once_then_disable(self):
        for enabled in (True, False):
            pin = self.start(enabled)
            self.assertTrue(cs.addon_paused())
            self.assertNotEqual(self.enabled, enabled)
            self.assertEqual(cs.addon_verify(pin, 'different')[1], 403)
            self.assertEqual(cs.addon_status()['attempts_remaining'], 5)
            result, code = cs.addon_verify(pin, 'phone')
            self.assertEqual(code, 202)
            self.assertEqual(result['state'], 'installing')
            self.assertEqual(cs.addon_verify(pin, 'phone')[1], 409)
            self.wait_for('approved')
            self.assertEqual(cs.addon_status()['enabled'], enabled)
            self.assertFalse(cs.addon_paused())
        self.assertEqual([c.args[0] for c in self.run_helper.call_args_list
                          if c.args[0] != 'status'], ['enable', 'disable'])

    def test_cooldown_and_expiry(self):
        with patch.object(cs, '_ADDON_COOLDOWN', 150):
            self.start()
            self.assertEqual(cs.addon_decide(cs._ADDON_REQUEST['nonce'], False)[1], 200)
            data, code = cs.addon_request('portal', True, 8787, 'phone')
            self.assertEqual(code, 429)
            self.assertGreater(data['retry_after'], 0)

    def test_install_does_not_hold_privacy_lock(self):
        entered, resume = threading.Event(), threading.Event()
        def slow(action):
            if action != 'status':
                entered.set()
                resume.wait(3)
            return self.helper_run(action)
        self.run_helper.side_effect = slow
        try:
            result, code = cs.addon_verify(self.start(), 'phone')
            self.assertEqual(code, 202)
            self.assertTrue(entered.wait(1))
            self.assertFalse(cs.addon_paused())
            self.assertEqual(cs.addon_status()['state'], 'installing')
            self.assertEqual(cs.addon_request('portal', True, 8787, 'phone')[1], 409)
        finally:
            resume.set()
        self.wait_for('approved')

    def test_busy_before_or_during_consent(self):
        self.busy.return_value = True
        self.assertEqual(cs.addon_request('portal', True, 8787, 'phone')[1], 409)
        self.shown.assert_not_called()
        self.busy.return_value = False
        pin = self.start()
        self.busy.return_value = True
        self.assertEqual(cs.addon_verify(pin, 'phone')[1], 202)
        self.wait_for('failed')
        self.assertFalse(self.enabled)
        self.assertFalse(cs.addon_paused())

    def test_missing_payload_only_blocks_enable(self):
        self.enabled = True
        self.run_helper.side_effect = lambda action: dict(self.helper_run(action), available=False)
        self.assertEqual(cs.addon_request('portal', True, 8787, 'phone')[1], 409)
        self.assertEqual(cs.addon_verify(self.start(False), 'phone')[1], 202)
        self.wait_for('approved')
        self.assertFalse(self.enabled)

    def startup_host(self, **fields):
        host = dict(cs._portal_snapshot(True), role='host', enabled=True, installed=True,
                    streaming_startup='off', controller_only=True)
        host.update(fields)
        self.run_helper.side_effect = lambda action: cs._portal_fields(host)
        return host

    def addon_body(self, body, endpoint='request', secure=True):
        # Exercise the handler's bounded JSON parser without a socket or installer.
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        h = object.__new__(cs.Handler)
        h.mock, h.port, h.client_address = False, 8787, ('phone', 5000)
        h.connection = Mock(spec=ssl.SSLSocket) if secure else object()
        h.headers = http.client.HTTPMessage()
        h.headers['Content-Length'] = str(len(raw))
        h.rfile, h._send = io.BytesIO(raw), Mock()
        h._addon_api('/api/addons/' + endpoint, time.monotonic())
        h._send.assert_called_once()
        return h._send.call_args.args[:2]

    def test_startup_strict_request_and_verify_fields(self):
        valid = dict(id='portal', enabled=True, startup=True)
        self.assertEqual(self.addon_body(valid, secure=False)[0], 403)
        self.assertEqual(self.addon_body(dict(valid, id='other'))[0], 404)
        for body in (dict(valid, enabled=False), dict(valid, enabled=1), dict(valid, action='enable'),
                     dict(id='portal', startup=True), dict(valid, startup=None), dict(valid, startup='false'),
                     dict(valid, startup=0), dict(valid, startup=[]),
                     b'{"id":"portal","enabled":true,"startup":true,"startup":false}'):
            self.assertEqual(self.addon_body(body)[0], 400, body)
        self.assertEqual(self.addon_body(dict(id='portal', pin='000001', startup=True), 'verify')[0], 400)
        self.run_helper.assert_not_called()
        self.shown.assert_not_called()

    def test_startup_requires_eligible_host_and_explicit_state(self):
        host = self.startup_host()
        for changes in (dict(supported=False), dict(installed=False), dict(enabled=False),
                        dict(headless=True), dict(role='handheld')):
            with patch.dict(host, changes):
                self.assertNotIn('streaming_startup', cs.addon_status())
                self.assertEqual(cs.addon_request('portal', True, 8787, 'phone', startup=True)[1], 409)
        for state in ('off', 'pending', 'ready', 'fallback', 'incompatible'):
            with patch.dict(host, streaming_startup=state):
                self.assertEqual(cs.addon_status()['streaming_startup'], state)
                for startup in (True, False):
                    allowed = state in (('off', 'fallback') if startup else
                                        ('pending', 'ready', 'fallback', 'incompatible'))
                    self.assertEqual(cs._addon_check(host, True, local_screen=True, startup=startup) is None,
                                     allowed, (state, startup))
                    self.assertIsNotNone(cs._addon_check(host, True, startup=startup))
        for state in (None, True, 'unknown', ['off']):
            with self.assertRaises(ValueError):
                cs._portal_fields(dict(host, streaming_startup=state))
        del host['streaming_startup']
        for startup in (True, False):
            self.assertEqual(cs.addon_request('portal', True, 8787, 'phone', startup=startup)[1], 409)
        self.shown.assert_not_called()

    def test_startup_pin_bound_to_action_and_source(self):
        host = self.startup_host()
        actions = []
        def apply(action):
            if action != 'status':
                actions.append(action)
                host['streaming_startup'] = {'startup-enable': 'pending', 'startup-disable': 'off'}[action]
            return cs._portal_fields(host)
        self.run_helper.side_effect = apply
        for startup, expected in ((True, 'pending'), (False, 'off')):
            host['available'] = startup  # Unavailable install media must not trap an enabled user.
            code, public = self.addon_body(dict(id='portal', enabled=True, startup=startup))
            self.assertEqual(code, 202)
            self.assertTrue(public['requested_enabled'] and public['remote_paused'])
            self.assertIs(public['requested_startup'], startup)
            self.assertIs(cs.addon_status()['requested_startup'], startup)
            pin = cs._ADDON_REQUEST['pin']
            self.assertNotIn('pin', public)
            self.assertNotIn('nonce', public)
            page = cs.render_addon_confirmation()
            for phrase in (pin, 'future boots', 'stock', 'No automatic reboot', 'sharing permissions',
                           'checked local copy' if startup else 'Portal stays enabled'):
                self.assertIn(phrase, page)
            self.assertEqual(cs.addon_verify(pin, 'other')[1], 403)
            wrong = '000001' if pin != '000001' else '000002'
            self.assertEqual(cs.addon_verify(wrong, 'phone')[1], 403)
            self.assertEqual(cs.addon_status()['attempts_remaining'], 4)
            self.assertEqual(cs.addon_request('portal', False, 8787, 'phone')[1], 409)
            self.assertNotEqual(host['streaming_startup'], expected)
            code, applying = self.addon_body(dict(id='portal', pin=pin), 'verify')
            self.assertEqual(code, 202)
            self.assertIs(applying['requested_startup'], startup)
            self.assertEqual(cs.addon_verify(pin, 'phone')[1], 409)
            self.wait_for('approved')
            status = cs.addon_status()
            self.assertTrue(status['enabled'])
            self.assertEqual(status['streaming_startup'], expected)
            self.assertNotIn('requested_startup', status)
        self.assertEqual(actions, ['startup-enable', 'startup-disable'])

    def test_startup_rechecks_eligibility_after_drain_and_pin(self):
        host = self.startup_host()
        def request():
            return cs.addon_request('portal', True, 8787, 'phone', startup=True)[1]
        for field in (dict(busy=True), dict(available=False)):
            with patch.dict(host, field):
                self.assertEqual(request(), 409)
        with patch.object(cs, '_drain_remote_sockets', side_effect=lambda _: host.update(busy=True)):
            self.assertEqual(request(), 409)
        self.shown.assert_not_called()
        host['busy'] = False
        for changes in (dict(busy=True), dict(available=False), dict(headless=True),
                        dict(enabled=False), dict(streaming_startup='incompatible'), {}):
            self.assertEqual(request(), 202)
            with patch.dict(host, changes):
                if not changes:
                    del host['streaming_startup']
                self.assertEqual(cs.addon_verify(cs._ADDON_REQUEST['pin'], 'phone')[1], 202)
                self.wait_for('failed')
                self.assertFalse(cs.addon_paused())
        self.assertTrue(all(c.args == ('status',) for c in self.run_helper.call_args_list))

    def test_startup_requires_confirmed_result_and_preserves_legacy_action(self):
        host = self.startup_host()
        for startup, result, expected in ((True, 'ready', 'approved'), (True, None, 'failed'),
                                          (True, 'fallback', 'failed'), (False, 'ready', 'failed'),
                                          (False, None, 'approved')):
            host['streaming_startup'] = 'fallback'
            def helper(action):
                data = dict(host)
                if action != 'status':
                    if result is None:
                        del data['streaming_startup']
                    else:
                        data['streaming_startup'] = result
                return cs._portal_fields(data)
            self.run_helper.side_effect = helper
            self.assertEqual(cs.addon_request('portal', True, 8787, 'phone', startup=startup)[1], 202)
            self.assertEqual(cs.addon_verify(cs._ADDON_REQUEST['pin'], 'phone')[1], 202)
            self.wait_for(expected)
        self.run_helper.side_effect = lambda action: cs._portal_fields(host)
        code, legacy = self.addon_body(dict(id='portal', enabled=True))
        self.assertEqual(code, 202)
        self.assertNotIn('requested_startup', legacy)
        self.assertEqual(cs.addon_verify(cs._ADDON_REQUEST['pin'], 'phone')[1], 202)
        self.wait_for('approved')
        self.assertEqual(self.run_helper.call_args.args, ('enable',))

    def test_game_stream_or_other_pin_blocks(self):
        self.preflight.stop()
        with patch.multiple(cs, _running_game=lambda: None, pair_pin_active=lambda: None,
                            _stream_data_bound=lambda: False, _controller_pin_state=lambda: None,
                            _proc_net_rows=lambda paths: []):
            self.assertFalse(cs._addon_in_use())
            for func, ret in [('_running_game', {'appid': 789}),
                              ('pair_pin_active', ('123456', 10)),
                              ('_stream_data_bound', True),
                              ('_controller_pin_state', ('123456', 'ok', 10)),
                              ('_proc_net_rows', [(19781, 'loopback', 55322, '01')]),
                              ('_proc_net_rows', [(51233, 'loopback', 48762, '01')])]:
                with patch.object(cs, func, return_value=ret):
                    self.assertTrue(cs._addon_in_use(), func)
                    self.assertEqual(cs.addon_request('portal', True, 8787, 'phone')[1], 409)
        self.shown.assert_not_called()

    def test_helper_must_be_packaged_file_and_uses_fixed_cli(self):
        self.helper.stop()
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            helper = base / 'portal_addon.py'
            helper.write_text('')
            with patch.object(cs, '__file__', str(base/'couchsided.py')), \
                    patch.object(cs.sys, 'platform', 'linux'), \
                    patch.object(cs, '_vc_env', return_value={}), \
                    patch.object(cs.subprocess, 'run') as run:
                helper.chmod(0o666)
                with self.assertRaises(ValueError):
                    cs._portal_command('status')
                helper.unlink()
                helper.symlink_to(__file__)
                with self.assertRaises(ValueError):
                    cs._portal_command('status')
                helper.unlink()
                helper.write_text('')
                helper.chmod(0o600)
                for action in ('unexpected', 'startup', 'startup-enable --now', 'startup-reboot'):
                    with self.assertRaises(ValueError):
                        cs._portal_command(action)
                run.assert_not_called()
                run.return_value.returncode = 0
                payload = dict(self.helper_run('status'), injected='never expose')
                run.return_value.stdout = json.dumps(payload).encode()
                self.assertNotIn('injected', cs._portal_command('status'))
                self.assertEqual(run.call_args.args[0], ['/usr/bin/python3', '-IB', str(helper.resolve()), 'status'])
                self.assertEqual(run.call_args.kwargs['timeout'], 5)
                for action in ('startup-enable', 'startup-disable'):
                    cs._portal_command(action)
                    self.assertEqual(run.call_args.args[0], ['/usr/bin/python3', '-IB', str(helper.resolve()), action])

    def test_failed_write_resumes(self):
        pin = self.start()
        def fail(action):
            if action == 'enable':
                raise OSError('secret detail')
            return self.helper_run('status')
        self.run_helper.side_effect = fail
        self.assertEqual(cs.addon_verify(pin, 'phone')[1], 202)
        self.wait_for('failed')
        self.assertFalse(cs.addon_paused())
        self.assertNotIn('secret detail', cs.addon_status()['detail'])
        self.assertFalse(self.enabled)

    def test_decline_and_no_local_approve(self):
        self.start()
        nonce = cs._ADDON_REQUEST['nonce']
        self.assertEqual(cs.addon_decide('é',False)[1],403)
        self.assertEqual(cs.addon_decide(nonce, True)[1],403)
        self.assertTrue(cs.addon_paused())
        self.assertEqual(cs.addon_decide(nonce,False)[1],200)
        self.assertFalse(cs.addon_paused())
        self.assertFalse(self.enabled)
    def test_attempt_limit_and_replay(self):
        pin = self.start()
        wrong = '111111' if pin != '111111' else '222222'
        for i in range(5):
            self.assertEqual(cs.addon_verify(wrong,'phone')[1],403)
        self.assertFalse(cs.addon_paused())
        self.assertEqual(cs.addon_verify(pin,'phone')[1],409)
        self.assertFalse(self.enabled)
    def test_expiry_without_browser_or_phone_polling(self):
        with patch.object(cs,'_ADDON_TTL',0.08):
            pin = self.start()
            time.sleep(0.15)
            self.assertEqual(cs._ADDON_REQUEST['state'],'expired')
            self.assertIsNone(cs._ADDON_REQUEST['pin'])
            self.assertFalse(cs.addon_paused())
            self.assertEqual(cs.addon_verify(pin,'phone')[1],409)
    def test_validation_and_duplicate(self):
        for addon, enabled, code in [('arbitrary',True,404),('portal','yes',400),([],True,404)]:
            self.assertEqual(cs.addon_request(addon,enabled,8787,'phone')[1],code)
        self.start()
        self.assertEqual(cs.addon_request('portal',True,8787,'phone')[1],409)
    def test_unknown_routes_close_without_consuming_a_body(self):
        port = self.server()
        for verb in ("POST", "DELETE"):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            try:
                c.request(verb, "/unused", headers={"Content-Length": "1"})
                r = c.getresponse()
                self.assertEqual(r.status, 404)
                r.read()
                self.assertFalse(c.sock.recv(1))
            finally:
                c.close()

    def test_approval_drains_pending_enrollment_without_issuing_a_phone_pin(self):
        port = self.server()
        with patch.object(cs, 'pair_pin_start') as mint, socket.create_connection(('127.0.0.1', port), timeout=3) as conn:
            conn.sendall(b'POST /api/pair/start HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n')
            for _ in range(150):
                with cs._ADDON_CONDITION:
                    if any(getattr(h, '_approval_body_pending', False) for h in cs._ADDON_ACTIVE):
                        break
                time.sleep(.01)
            else:
                self.fail('test handler did not reach the enrollment read')
            self.start()
            self.assertFalse(conn.recv(1))
            self.assertFalse(cs._ADDON_ACTIVE)
            mint.assert_not_called()

    def test_remote_handler_drained_before_pin(self):
        entered=threading.Event(); cleaned=threading.Event()
        left,right=socket.socketpair()
        self.addCleanup(left.close); self.addCleanup(right.close)
        class Fake:
            command='GET'; path='/ws/screen'; connection=left
            @cs.addon_remote_guard
            def run(self):
                entered.set()
                left.recv(1)
                self.cleanup_state=cs._ADDON_REQUEST['state']
                self.cleanup_pin=cs._ADDON_REQUEST['pin']
                cleaned.set()
        h=Fake(); thread=threading.Thread(target=h.run);thread.start()
        self.assertTrue(entered.wait(1)); self.start();thread.join(1)
        self.assertTrue(cleaned.is_set())
        self.assertEqual(h.cleanup_state,'preparing');self.assertIsNone(h.cleanup_pin)
        self.assertEqual(len(cs._ADDON_ACTIVE),0)
    def test_gamepad_messages_refused_without_emit(self):
        self.start()
        h=object.__new__(cs.Handler)
        self.assertFalse(h._gamepad_message(None,{},b'{"t":"kt","text":"secret"}'))

    def privacy(self):
        runtime = tempfile.TemporaryDirectory()
        self.addCleanup(runtime.cleanup)
        path = str(Path(runtime.name) / 'lease.sock')
        listener = socket.socket(socket.AF_UNIX)
        self.addCleanup(listener.close)
        listener.bind(path)
        listener.listen(1)
        listener.settimeout(1)
        guard = patch.object(cs, '_other_remote_active', return_value=False)
        self.external = guard.start()
        self.addCleanup(guard.stop)
        def accept():
            with listener.accept()[0] as client:
                try:
                    cs._portal_privacy_session(client)
                except OSError:
                    pass
        self.agent = threading.Thread(target=accept,daemon=True)
        self.agent.start()
        self.addCleanup(self.agent.join, 2)
        lease = LocalWindow(path)
        self.addCleanup(lease.close)
        return lease

    def wait_privacy(self, lease):
        deadline = time.monotonic()+2
        while time.monotonic() < deadline:
            if lease.ready():
                return
            time.sleep(.005)
        self.fail("Privacy acknowledgment missing")

    def test_portal_lease_waits_for_screen_teardown_and_resumes_on_eof(self):
        port = self.server()
        left, right = socket.socketpair()
        self.addCleanup(left.close)
        self.addCleanup(right.close)
        started, cleaning, release = threading.Event(), threading.Event(), threading.Event()
        class Screen:
            path = '/ws/screen'
            connection = left
            @cs.addon_remote_guard
            def run(self):
                started.set()
                left.recv(1)
                cleaning.set()
                release.wait(2)
        stream = threading.Thread(target=Screen().run, daemon=True)
        stream.start()
        self.assertTrue(started.wait(1))
        lease = self.privacy()
        self.assertTrue(cleaning.wait(1))
        self.assertFalse(lease.ready())
        self.assertTrue(cs._remote_paused())
        self.assertFalse(cs.addon_paused())
        self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],423)
        release.set()
        stream.join(1)
        self.wait_privacy(lease)
        self.assertFalse(cs._ADDON_ACTIVE)
        self.assertTrue(cs.addon_status()['remote_paused'])
        self.assertEqual(cs.addon_request('portal',True,8787,'phone')[1],409)
        self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],423)
        self.assertFalse(object.__new__(cs.Handler)._gamepad_message(None,{},b'{"t":"kt","text":"secret"}'))
        lease.close()
        self.agent.join(1)
        self.assertFalse(cs._remote_paused())
        self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],200)

    def test_portal_lease_deadman_recovers_without_window(self):
        with patch.object(cs, '_PORTAL_HEARTBEAT', .15):
            lease = self.privacy()
            self.wait_privacy(lease)
            self.assertTrue(cs._remote_paused())
            self.agent.join(1)
            self.assertFalse(cs._remote_paused())
            with self.assertRaises(OSError):
                lease.ready()

    def test_portal_window_ignores_missed_heartbeats_while_pin_still_valid(self):
        with patch.object(cs, '_PORTAL_HEARTBEAT', .15):
            lease = self.privacy()
            self.wait_privacy(lease)
            lease.show_pin()
            time.sleep(.2)
            self.assertTrue(cs._remote_paused())
            lease.close()
            self.agent.join(1)
            self.assertFalse(cs._remote_paused())

    def test_portal_lease_rejects_concurrent_addon_confirmation(self):
        self.start()
        lease = self.privacy()
        self.agent.join(1)
        with self.assertRaises(OSError):
            lease.ready()
        self.assertTrue(cs.addon_paused())
        self.assertFalse(cs._PORTAL_PRIVATE)

    def test_portal_lease_lost_on_independent_stream_stays_paused_until_unmapped(self):
        lease = self.privacy()
        self.wait_privacy(lease)
        self.external.return_value = True
        with self.assertRaises(OSError):
            self.wait_for_revocation(lease)
        self.assertTrue(cs._remote_paused())
        lease.close()
        self.agent.join(1)
        self.assertFalse(cs._remote_paused())

    def wait_for_revocation(self, lease):
        deadline = time.monotonic() + 1
        while time.monotonic() < deadline:
            lease.ready()
            time.sleep(.005)
    def test_active_gamepad_reaped_then_reconnect_after_expiry(self):
        port=self.server()
        def connect():
            c=socket.create_connection(('127.0.0.1',port),timeout=2)
            c.sendall(("GET /ws/gamepad?token=test-token&name=fixture HTTP/1.1\r\n"
                       "Host: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                       "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
            data=c.recv(4096)
            self.assertIn(b'101 Switching Protocols',data)
            deadline=time.monotonic()+2
            while not cs.GAMEPAD_SESSIONS and time.monotonic()<deadline:time.sleep(.005)
            self.assertTrue(cs.GAMEPAD_SESSIONS)
            return c
        c=connect();self.addCleanup(c.close)
        with patch.object(cs,'_ADDON_TTL',0.15):
            self.assertEqual(self.request(port,'POST','/api/addons/request',{'id':'portal','enabled':True})[0],202)
            self.assertFalse(cs.GAMEPAD_SESSIONS)
            self.assertIsNone(cs.GAMEPAD_HOLDER)
            self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],423)
            time.sleep(.2)
            # This gate evaluates expiry even with no browser alive.
            self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],200)
        c2=connect();c2.close()
        deadline=time.monotonic()+2
        while cs.GAMEPAD_SESSIONS and time.monotonic()<deadline:time.sleep(.005)
        self.assertFalse(cs.GAMEPAD_SESSIONS)

    def server(self,mock=True):
        h=type('TestHandler',(cs.Handler,),dict(token='test-token',token_file=None,mock=mock,port=8787))
        server=ThreadingHTTPServer(('127.0.0.1',0),h)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        return server.server_address[1]
    def request(self,port,method,path,body=None,token=True,host=None):
        c=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
        headers={'Content-Type':'application/json'}
        if token:headers['Authorization']='Bearer test-token'
        if host:headers['Host']=host
        c.request(method,path,json.dumps(body) if body is not None else None,headers)
        r=c.getresponse();data=r.read();c.close();return r.status,data
    def test_secure_approval_in_gaming_mode(self):
        self.pop.stop()
        with tempfile.TemporaryDirectory() as folder:
            cert, key = Path(folder)/"cert", Path(folder)/"key"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-days", "1", "-subj", "/CN=localhost", "-addext",
                            "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
                           check=True, capture_output=True)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(cert, key)
            client = ssl.create_default_context(cafile=cert)
        handler = type("TestHandler", (cs.Handler,), dict(token="fixture", mock=False, port=8787))
        server = cs.BoundedThreadingHTTPServer(("127.0.0.1", 0), handler)
        server.socket = tls.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, args=(.05,), daemon=True).start()

        def call(path, request=None):
            c = http.client.HTTPSConnection("127.0.0.1", server.server_port, timeout=4, context=client)
            try:
                body = json.dumps(request) if request else None
                c.request("POST" if body else "GET", "/api/addons/" + path, body,
                          {"Authorization": "Bearer fixture", "Content-Type": "application/json"})
                r = c.getresponse()
                self.assertEqual(r.getheader("Cache-Control"), "no-store")
                return r.status, json.loads(r.read())
            finally:
                c.close()

        opened = threading.Event()
        with patch.object(cs, "_couchmode_session", return_value="gamescope"), \
                patch.object(cs.subprocess, "run", side_effect=lambda *a, **k: opened.set()) as launch:
            self.assertEqual(call("portal")[1]["state"], "idle")
            self.assertEqual(call("request", {"id":"portal", "enabled":True, "extra":1})[0], 400)
            code, info = call("request", {"id":"portal", "enabled":True})
            self.assertEqual(code, 202)
            self.assertEqual(info["state"], "pending")
            self.assertTrue(opened.wait(1))
            launch.assert_called_once_with(["steam", "-ifrunning",
                                           "steam://openurl/http://localhost:8787/addons/confirm"],
                                          timeout=10)
            pin = cs._ADDON_REQUEST["pin"]
            self.assertNotIn(pin, json.dumps(info))
            self.assertNotIn(cs._ADDON_REQUEST["nonce"], json.dumps(info))
            code, result = call("verify", {"id":"portal", "pin":"éééééé"})
            self.assertEqual((code, result["attempts_remaining"]), (403, 4))
            self.assertEqual(call("verify", {"id":"portal", "pin":pin})[0], 202)
            self.wait_for("approved")
            self.assertTrue(call("portal")[1]["enabled"])

    def test_plaintext_rejected_without_side_effects(self):
        port = self.server(mock=False)
        for method, path, payload in [
                ('POST', '/api/addons/request', {'id':'portal','enabled':True}),
                ('POST', '/api/addons/verify', {'id':'portal','pin':'000000'}),
                ('POST', '/api/addons/headless', {'action':'authorize','code':'00000000'}),
                ('GET', '/api/addons/portal', None)]:
            self.assertEqual(self.request(port, method, path, payload)[0], 403)
        self.run_helper.assert_not_called()
        self.shown.assert_not_called()

    def test_http_auth_privacy_pause_restore_and_local_host(self):
        port=self.server()
        self.assertEqual(self.request(port,'POST','/api/addons/request',{'id':'portal','enabled':True},False)[0],401)
        self.assertEqual(self.request(port,'POST','/api/addons/verify',{'pin':'123456'},False)[0],401)
        self.assertEqual(self.request(port,'POST','/api/addons/request',{'id':'portal','enabled':True})[0],202)
        pin=cs._ADDON_REQUEST['pin']
        for path in ['/api/screen/frame','/ws/gamepad','/ws/screen','/ws/h264','/ws/webrtc','/air-mouse']:
            self.assertEqual(self.request(port,'GET',path)[0],423,path)
        self.assertEqual(self.request(port,'POST','/api/action',{})[0],423)
        status, remote = self.request(port,'GET','/api/addons/portal')
        self.assertEqual(status,200)
        self.assertNotIn('pin', json.loads(remote))
        self.assertNotIn('nonce', json.loads(remote))
        status,data=self.request(port,'GET','/addons/confirm',host='remote.example')
        self.assertEqual(status,403);self.assertNotIn(pin.encode(),data)
        status,data=self.request(port,'GET','/addons/confirm')
        self.assertEqual(status,200);self.assertIn(pin.encode(),data)
        self.assertEqual(self.request(port,'POST','/api/addons/confirm',{'nonce':cs._ADDON_REQUEST['nonce'],'approve':False},host='remote.example')[0],403)
        self.assertEqual(json.loads(self.request(port, 'GET', '/api/pair/status')[1]), {'active':True})
        self.assertEqual(self.request(port,'POST','/api/addons/verify',{'id':'other','pin':pin})[0],404)
        self.assertEqual(self.request(port,'POST','/api/addons/verify',{'id':'portal','pin':pin})[0],202)
        self.wait_for('approved')
        self.assertEqual(json.loads(self.request(port, 'GET', '/api/pair/status')[1]), {'active':False})
        self.run_helper.assert_not_called()
        self.shown.assert_not_called()
        self.assertEqual(self.request(port,'GET','/api/screen/frame')[0],200)
        self.assertFalse(cs.addon_paused())
        self.assertEqual(self.request(port,'GET','/air-mouse')[0],200)
        self.assertIn(b'id="pin">------</div>', self.request(port,'GET','/addons/confirm')[1])

if __name__=='__main__':unittest.main()
