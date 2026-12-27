#!/usr/bin/env python3
"""The Windows `gamepad` capability must reflect an ACTUAL ViGEmBus connect, not
just the ViGEmClient.dll loading.

Run: python3 tests/test_win_gamepad_cap.py

WHY THIS EXISTS (client crash, 2026-09-17). The installer drops ViGEmClient.dll
next to the agent, but the ViGEmBus *driver* (a kernel driver — signing/reboot/
admin) can fail to install silently. The old cap probe, `vigem_available()`, only
checked that the DLL loads, so a driver-less box reported `gamepad: true`. The
app trusts that cap to open the pad, the agent's `vigem_connect` then fails
0xE0000001, and the phone app wedged in a render loop (a persistent "Something
went wrong / Maximum update depth exceeded" that survived restarts). The fix:
`vigem_ready()` probes a real connect (cached), and real_status re-computes the
cap live so a driver that appears/disappears after startup heals without a
restart. Per CLAUDE.md §4 this is the safety-critical gamepad path, so the probe
is exercised in BOTH directions with a control (the plain DLL check).

Pure stdlib, no pytest — same style as the other agent tests.
"""
import base64
import http.client
import importlib.util
import json
import os
import socket
import threading
import time
import unittest
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
AGENT = os.path.join(HERE, "..", "agent", "win", "couchsided-win.py")
spec = importlib.util.spec_from_file_location("couchsided_win", AGENT)
cw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cw)

PASS = "  \033[32mPASS\033[0m"
FAIL = "  \033[31mFAIL\033[0m"
_fail = []


def check(cond, label):
    print((PASS if cond else FAIL) + "  " + label)
    if not cond:
        _fail.append(label)


def _raise(*_a, **_k):
    raise RuntimeError("vigem_connect failed (0x%08X): is the ViGEmBus driver "
                       "installed?" % 0xE0000001)


def test_vigem_ready_reflects_the_bus_not_the_dll():
    print("gamepad cap: vigem_ready() = real bus connect, both directions + cache")
    orig = cw._load_vigem
    try:
        # BUS DOWN (the reported bug: DLL present, driver missing) -> connect
        # raises -> cap False. The whole point: no false positive.
        cw._GAMEPAD_CAP.update(at=0.0, ok=None)
        cw._load_vigem = _raise
        check(cw.vigem_ready() is False,
              "bus down (vigem_connect raises 0xE0000001) -> gamepad False")

        # CONTROL, the other direction: a real connect succeeds -> cap True. So
        # this cannot pass by always returning False.
        cw._GAMEPAD_CAP.update(at=0.0, ok=None)
        cw._load_vigem = lambda: (object(), object())
        check(cw.vigem_ready() is True, "bus up (connect ok) -> gamepad True")

        # Cached within the TTL: a transient failure right after a success does
        # NOT flip the cap (and, symmetrically, we do not reconnect on every
        # status poll — /api/status must never block on the bus).
        cw._load_vigem = _raise
        check(cw.vigem_ready() is True,
              "a transient failure within the TTL keeps the cached True")

        # ...but once the TTL has elapsed, it re-probes and heals to the truth.
        cw._GAMEPAD_CAP["at"] = 0.0  # force-expire
        check(cw.vigem_ready() is False, "after the TTL expires it re-probes (heals)")
    finally:
        cw._load_vigem = orig
        cw._GAMEPAD_CAP.update(at=0.0, ok=None)


def test_never_raises_even_if_probe_explodes():
    print("gamepad cap: vigem_ready never raises (status path is reachability-critical)")
    orig = cw._load_vigem
    try:
        cw._GAMEPAD_CAP.update(at=0.0, ok=None)
        cw._load_vigem = lambda: (_ for _ in ()).throw(OSError("access violation"))
        try:
            v = cw.vigem_ready()
            check(v is False, "an unexpected exception degrades to False, not a raise")
        except Exception as e:  # noqa: BLE001
            check(False, "vigem_ready raised: %r" % e)
    finally:
        cw._load_vigem = orig
        cw._GAMEPAD_CAP.update(at=0.0, ok=None)


def test_cap_wiring_in_source():
    print("gamepad cap: set_caps + real_status wire vigem_ready, not vigem_available")
    src = open(AGENT, encoding="utf-8").read()
    check('"gamepad": safe(vigem_ready)' in src,
          "set_caps computes gamepad from vigem_ready()")
    check('gamepad=vigem_ready()' in src,
          "real_status re-probes gamepad live (self-healing)")
    # The DLL-only check must no longer back the cap. It may still exist (as a
    # cheap hint) but must not be the gamepad source in set_caps.
    check('"gamepad": safe(vigem_available)' not in src,
          "the DLL-only vigem_available() no longer backs the gamepad cap")


# Exercise the real loopback protocol in both Windows distribution channels.
# Only the Win32 and ViGEm backends are synthetic.
class Device:
    name = 'synthetic-pad'
    created = []

    def __init__(self):
        self.events = []
        self.destroyed = 0
        type(self).created.append(self)

    def emit(self, events):
        self.events.extend(events)

    def destroy(self):
        self.destroyed += 1


class Mouse(Device):
    created = []


class Keyboard(Device):
    created = []


class Client:
    def __init__(self, port, query):
        self.sock = socket.create_connection(('127.0.0.1', port), timeout=2)
        self.file = self.sock.makefile('rb')
        self.sock.sendall(('GET /ws/gamepad?%s HTTP/1.1\r\nHost: localhost\r\n'
            'Upgrade: websocket\r\nConnection: Upgrade\r\n'
            'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n' %
            (query, base64.b64encode(b'0123456789abcdef').decode())).encode())
        self.status = int(self.file.readline().split()[1])
        while self.file.readline() not in (b'\r\n', b''):
            pass

    def recv(self):
        header = self.file.read(2)
        if not header:
            return None
        size = header[1] & 127
        if size == 126:
            size = int.from_bytes(self.file.read(2), 'big')
        elif size == 127:
            size = int.from_bytes(self.file.read(8), 'big')
        body = self.file.read(size)
        return json.loads(body) if header[0] & 15 == 1 else {'opcode': header[0] & 15}

    def send(self, data):
        body = json.dumps(data).encode()
        mask = b'abcd'
        length = bytes([128 | len(body)]) if len(body) < 126 else b'\xfe' + len(body).to_bytes(2, 'big')
        self.sock.sendall(b'\x81' + length + mask + bytes(c ^ mask[i % 4] for i, c in enumerate(body)))

    def barrier(self):
        self.send({'t': 'ping'})
        return self.recv()

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.file.close()
        self.sock.close()


class InputOnlyTests(unittest.TestCase):
    def setUp(self):
        cw.GAMEPAD_SESSIONS.clear()
        cw.GAMEPAD_HOLDER = None
        for cls in (Device, Mouse, Keyboard):
            cls.created.clear()
        self.patches = [patch.object(cw, 'ViGEmGamepad', Device),
                        patch.object(cw, 'WinMouse', Mouse), patch.object(cw, 'WinKeyboard', Keyboard),
                        patch.object(cw, '_input_reachable', return_value=True),
                        patch.object(cw, '_process_privilege', return_value={'elevated': False, 'uiaccess': False}),
                        patch.object(cw, '_foreground_is_elevated', return_value=False)]
        for p in self.patches:
            p.start()
        class Handler(cw.Handler):
            token = 'synthetic-test-token'
            mock = False
        self.server = cw.QuietThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.clients = []

    def wait_for(self, predicate):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(.005)
        self.fail('session lifecycle did not settle')

    def connect(self, query='mode=input&handoff=ask&name=Desktop', token=True):
        c = Client(self.server.server_port, ('token=synthetic-test-token&' if token else '') + query)
        self.clients.append(c)
        return c

    def tearDown(self):
        for c in self.clients:
            c.close()
        self.wait_for(lambda: not cw.GAMEPAD_SESSIONS)
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)
        for p in reversed(self.patches):
            p.stop()

    def test_input_works_without_driver_and_never_allocates_pad(self):
        with patch.object(cw, 'ViGEmGamepad', side_effect=RuntimeError('driver missing')) as pad:
            c = self.connect()
            self.assertEqual(c.status, 101)
            self.assertEqual(c.recv(), {'t': 'hello', 'dev': 'input', 'text': 'unicode', 'mode': 'input'})
            c.send({'t': 'm', 'dx': 7, 'dy': -3})
            c.send({'t': 'mb', 'k': 'l', 'v': 1})
            c.send({'t': 'mw', 'dy': 1})
            c.send({'t': 'kt', 'text': 'synthetic QA'})
            c.send({'t': 'k', 'key': 'enter'})
            self.assertEqual(c.barrier(), {'t': 'pong'})
            self.assertTrue(Mouse.created[0].events)
            self.assertTrue(Keyboard.created[0].events)
            pad.assert_not_called()
            with cw.GAMEPAD_LOCK:
                entry = cw.GAMEPAD_HOLDER
            c.close()
            self.wait_for(lambda: cw.GAMEPAD_HOLDER is None and Mouse.created[0].destroyed)
            self.assertIn(('btn', 'l', 0), Mouse.created[0].events)
            self.assertEqual(Mouse.created[0].destroyed, 1)
            # Stale held state cannot cause a disconnected input client to emit.
            before = list(Mouse.created[0].events)
            entry['held'] = True
            h = object.__new__(cw.Handler)
            h.mock = True
            self.assertTrue(h._gamepad_message(None, entry, b'{"t":"mb","k":"l","v":1}'))
            self.assertEqual(Mouse.created[0].events, before)

    def test_default_and_explicit_gamepad_keep_legacy_hello_and_driver_failure(self):
        for mode in ('', 'mode=gamepad&'):
            c = self.connect(mode + 'name=Phone')
            self.assertEqual(c.recv(), {'t': 'hello', 'dev': 'synthetic-pad',
                                       'text': 'unicode', 'no_pad': False,
                                       'camera_keys': ['w', 'a', 's', 'd']})
            c.send({'t': 'b', 'k': 'a', 'v': 1})
            self.assertEqual(c.barrier(), {'t': 'pong'})
            self.assertEqual(Device.created[-1].events, [('btn', 'a', 1)])
            c.close()
            self.wait_for(lambda: not cw.GAMEPAD_SESSIONS)
        with patch.object(cw, 'ViGEmGamepad', side_effect=RuntimeError('missing')):
            c = self.connect('name=OldPhone')
            self.assertEqual(c.recv()['t'], 'err')
            self.assertEqual(c.recv()['opcode'], 8)
            self.wait_for(lambda: cw.GAMEPAD_HOLDER is None)

    def test_auth_and_invalid_mode_refused_before_upgrade(self):
        for query, token, status in [('mode=input', False, 401),
                ('mode=unknown', True, 400), ('mode=', True, 400),
                ('mode=input&mode=gamepad', True, 400),
                ('nopad=1&mode=gamepad', True, 400), ('nopad=1&nopad=0', True, 400)]:
            c = self.connect(query, token)
            self.assertEqual(c.status, status)
        self.assertFalse(cw.GAMEPAD_SESSIONS)
        self.assertFalse(Device.created or Mouse.created or Keyboard.created)

    def test_controller_and_mode_change_messages_are_rejected(self):
        for msg in ({'t': 'b', 'k': 'a', 'v': 1}, {'t': 't', 'k': 'lt', 'v': 255},
                    {'t': 's', 'k': 'l', 'x': 1, 'y': 1}, {'t': 'mode', 'mode': 'gamepad'}):
            c = self.connect()
            self.assertEqual(c.recv()['mode'], 'input')
            c.send(msg)
            self.assertEqual(c.recv()['t'], 'err')
            self.assertEqual(c.recv()['opcode'], 8)
            self.wait_for(lambda: not cw.GAMEPAD_SESSIONS)
        self.assertFalse(Device.created)

    def test_waiter_disconnect_keeps_holder_dragging(self):
        holder = self.connect()
        self.assertEqual(holder.recv()['mode'], 'input')
        holder.send({'t': 'mb', 'k': 'l', 'v': 1})
        self.assertEqual(holder.barrier(), {'t': 'pong'})
        mouse = cw.GAMEPAD_HOLDER['mouse']
        waiter = self.connect('name=Phone&handoff=ask')
        self.assertEqual(waiter.recv()['t'], 'waiting')
        self.assertEqual(holder.recv()['t'], 'control_request')
        self.assertEqual(waiter.barrier(), {'t': 'pong'})  # waiter devices created
        waiting_mouse = Mouse.created[1]
        waiter.close()
        self.wait_for(lambda: waiting_mouse.destroyed)
        self.assertEqual(waiting_mouse.events, [])  # SendInput releases are global
        self.assertIs(cw.GAMEPAD_HOLDER['mouse'], mouse)
        self.assertEqual(mouse.events, [('btn', 'l', 1)])
        holder.close()
        self.wait_for(lambda: cw.GAMEPAD_HOLDER is None and mouse.destroyed)
        self.assertEqual(mouse.events.count(('btn', 'l', 0)), 1)

    def test_mixed_handoff_deny_grant_force_and_disconnect_promotion(self):
        phone = self.connect('name=Phone')
        self.assertEqual(phone.recv()['dev'], 'synthetic-pad')
        desktop = self.connect()
        self.assertEqual(desktop.recv()['t'], 'waiting')
        self.assertEqual(phone.recv()['t'], 'control_request')
        desktop.send({'t': 'kt', 'text': 'not holder'})
        self.assertEqual(desktop.barrier(), {'t': 'pong'})
        self.assertFalse(any(k.events for k in Keyboard.created))
        phone.send({'t': 'deny'})
        self.assertEqual(desktop.recv()['t'], 'denied')
        desktop.send({'t': 'request'})
        self.assertEqual(phone.recv()['t'], 'control_request')
        phone.send({'t': 'grant'})
        self.assertEqual(phone.recv()['t'], 'released')
        self.assertEqual(desktop.recv()['mode'], 'input')
        self.assertEqual(Device.created[0].destroyed, 1)
        desktop.send({'t': 'mb', 'k': 'l', 'v': 1})
        self.assertEqual(desktop.barrier(), {'t': 'pong'})
        mouse = cw.GAMEPAD_HOLDER['mouse']
        phone.send({'t': 'force'})
        self.assertEqual(desktop.recv()['t'], 'released')
        self.assertEqual(phone.recv()['dev'], 'synthetic-pad')
        self.assertIn(('btn', 'l', 0), mouse.events)
        # A default takeover is still deliberate and replaces the holder.
        takeover = self.connect('mode=input&name=Takeover')
        self.assertEqual(phone.recv()['t'], 'released')
        self.assertEqual(takeover.recv()['mode'], 'input')
        desktop.send({'t': 'request'})
        self.assertEqual(takeover.recv()['t'], 'control_request')
        takeover.close()
        self.assertEqual(desktop.recv()['mode'], 'input')
        self.assertIs(cw.GAMEPAD_HOLDER['mouse'], mouse)
        self.assertEqual(len(Device.created), 2)

    def test_handoff_waits_for_inflight_mouse_down_before_release(self):
        desktop = self.connect()
        self.assertEqual(desktop.recv()['mode'], 'input')
        phone = self.connect('name=Phone&handoff=ask')
        self.assertEqual(phone.recv()['t'], 'waiting')
        self.assertEqual(desktop.recv()['t'], 'control_request')
        entered, finish, force_started = threading.Event(), threading.Event(), threading.Event()
        mouse = cw.GAMEPAD_HOLDER['mouse']
        emit = mouse.emit
        control = cw.Handler._handle_control
        def slow_emit(events):
            if events == [('btn', 'l', 1)]:
                entered.set()
                if not finish.wait(2):
                    raise RuntimeError('test release timed out')
            emit(events)
        def observed_control(handler, entry, t):
            force_started.set()
            return control(handler, entry, t)
        with patch.object(mouse, 'emit', side_effect=slow_emit), patch.object(
                cw.Handler, '_handle_control', observed_control):
            try:
                desktop.send({'t': 'mb', 'k': 'l', 'v': 1})
                self.assertTrue(entered.wait(2))
                phone.send({'t': 'force'})
                self.assertTrue(force_started.wait(2))
                # Force arrived while emission is blocked, but cannot release
                # a button before the old holder's in-flight down is finished.
                self.assertNotIn(('btn', 'l', 0), mouse.events)
            finally:
                finish.set()
            self.assertEqual(desktop.recv()['t'], 'released')
            self.assertEqual(phone.recv()['dev'], 'synthetic-pad')
        self.assertLess(mouse.events.index(('btn', 'l', 1)), mouse.events.index(('btn', 'l', 0)))
        before = list(mouse.events)
        desktop.send({'t': 'mb', 'k': 'l', 'v': 1})
        self.assertEqual(desktop.barrier(), {'t': 'pong'})
        self.assertEqual(mouse.events, before)

    def test_native_input_creation_failure_is_closed(self):
        with patch.object(cw, 'WinKeyboard', side_effect=RuntimeError('no keyboard')):
            c = self.connect()
            self.assertEqual(c.recv()['t'], 'err')
            self.assertEqual(c.recv()['opcode'], 8)
            self.wait_for(lambda: cw.GAMEPAD_HOLDER is None)
        self.assertFalse(Device.created)
        self.assertIn(('btn', 'l', 0), Mouse.created[0].events)

    def test_driver_disappears_during_grant_and_input_waiter_recovers(self):
        desktop = self.connect()
        self.assertEqual(desktop.recv()['mode'], 'input')
        phone = self.connect('name=Phone&handoff=ask')
        self.assertEqual(phone.recv()['t'], 'waiting')
        self.assertEqual(desktop.recv()['t'], 'control_request')
        with patch.object(cw, 'ViGEmGamepad', side_effect=RuntimeError('driver missing')):
            desktop.send({'t': 'grant'})
            self.assertEqual(desktop.recv()['t'], 'released')
            self.assertEqual(phone.recv()['t'], 'err')
            self.assertEqual(desktop.recv()['mode'], 'input')
            self.assertEqual(desktop.barrier(), {'t': 'pong'})
        self.assertFalse(Device.created)

    def test_heartbeat_and_idle_reap_release_buttons(self):
        c = self.connect()
        self.assertEqual(c.recv()['mode'], 'input')
        c.send({'t': 'mb', 'k': 'l', 'v': 1})
        self.assertEqual(c.barrier(), {'t': 'pong'})
        mouse = cw.GAMEPAD_HOLDER['mouse']
        cw._gamepad_keepalive_tick()
        self.assertEqual(c.recv()['opcode'], cw.WS_OP_PING)
        # A recv timeout uses the same finally cleanup as EOF. Inject it at
        # the real receive boundary, after waking the blocked current read.
        with patch.object(cw, 'ws_recv_frame', return_value=None):
            self.assertEqual(c.barrier(), {'t': 'pong'})
            self.wait_for(lambda: cw.GAMEPAD_HOLDER is None and mouse.destroyed)
        self.assertIn(('btn', 'l', 0), mouse.events)
        self.assertEqual(mouse.destroyed, 1)

    def test_nopad_camera_lease_and_handoff(self):
        with patch.object(cw, 'ViGEmGamepad', side_effect=RuntimeError('missing')) as pad:
            c = self.connect('nopad=1')
            hello = c.recv()
            self.assertEqual(hello['dev'], 'keyboard only')
            self.assertTrue(hello['no_pad'])
            self.assertEqual(hello['camera_keys'], ['w', 'a', 's', 'd'])
            keyboard = Keyboard.created[0]
            for key in ('w', 'w', 'd'):
                c.send({'t': 'kh', 'key': key, 'v': 1})
            self.assertEqual(c.barrier(), {'t': 'pong'})
            self.assertEqual(keyboard.events, [('camera', 'w', 1), ('camera', 'd', 1)])
            self.wait_for(lambda: ('camera', 'w', 0) in keyboard.events)
            self.wait_for(lambda: ('camera', 'd', 0) in keyboard.events)
            c.send({'t': 'kh', 'key': 's', 'v': 1})
            self.assertEqual(c.barrier(), {'t': 'pong'})
            other = self.connect('mode=input')
            self.assertEqual(other.recv()['mode'], 'input')
            self.assertEqual(c.recv()['t'], 'released')
            self.assertEqual(keyboard.events[-2:], [('camera', 's', 1), ('camera', 's', 0)])
            c.send({'t': 'kh', 'key': 'a', 'v': 1})
            self.assertEqual(c.barrier(), {'t': 'pong'})
            self.assertNotIn(('camera', 'a', 1), keyboard.events)
            pad.assert_not_called()

    def test_disconnect_retries_blocked_camera_release_before_destroy(self):
        c = self.connect('nopad=1')
        self.assertTrue(c.recv()['no_pad'])
        keyboard = Keyboard.created[0]
        c.send({'t': 'kh', 'key': 'w', 'v': 1})
        self.assertEqual(c.barrier(), {'t': 'pong'})
        original = keyboard.emit
        denied = threading.Event()
        def once(events):
            if not denied.is_set():
                denied.set()
                raise OSError('temporarily blocked')
            original(events)
        keyboard.emit = once
        c.close()
        self.wait_for(lambda: keyboard.destroyed == 1)
        self.assertTrue(denied.is_set())
        self.assertEqual(keyboard.events, [('camera', 'w', 1), ('camera', 'w', 0)])
        self.assertFalse(cw._CAMERA_KEY_ENTRIES)

    def test_camera_privilege_guard_and_validation(self):
        c = self.connect('nopad=1')
        self.assertTrue(c.recv()['no_pad'])
        keyboard = Keyboard.created[0]
        frame = {'t': 'kh', 'key': 'w', 'v': 1}
        with patch.object(cw, '_foreground_is_elevated', return_value=True):
            c.send(frame)
            self.assertEqual(c.recv()['t'], 'blocked')
            self.assertFalse(keyboard.events)
        c.send(frame)
        self.assertEqual(c.recv()['t'], 'resumed')
        c.send(dict(frame, v=0))
        self.assertEqual(c.barrier(), {'t': 'pong'})
        self.assertEqual(keyboard.events, [('camera', 'w', 1), ('camera', 'w', 0)])
        for update in ({'key': 'q'}, {'key': []}, {'v': True}, {'v': 2}):
            with self.assertRaises(ValueError):
                cw.keyboard_events(dict(frame, **update))
        c.send(dict(frame, key='q'))
        self.assertEqual(c.recv()['t'], 'err')
        self.assertEqual(c.recv()['opcode'], 8)

    def test_air_mouse_local_page_and_authenticated_fixed_launch(self):
        def request(method, route, host='localhost', auth=False):
            conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=2)
            headers = {'Host': host}
            if auth:
                headers['Authorization'] = 'Bearer synthetic-test-token'
            try:
                conn.request(method, route, headers=headers)
                response = conn.getresponse()
                return response.status, response.read()
            finally:
                conn.close()
        code, html = request('GET', '/air-mouse')
        self.assertEqual(code, 200)
        self.assertIn(b'Air Mouse setup', html)
        self.assertNotIn(b'synthetic-test-token', html)
        self.assertEqual(request('GET', '/air-mouse', host='other.invalid')[0], 403)
        route = '/api/air-mouse/show'
        with patch.object(cw.os, 'startfile', create=True) as start, \
                patch.object(cw, '_BOX_POP_AT', [float('-inf')]):
            self.assertEqual(request('POST', route)[0], 401)
            start.assert_not_called()
            self.assertEqual(request('POST', route + '?url=other', auth=True)[0], 200)
            self.assertEqual(request('POST', route, auth=True)[0], 429)
            start.assert_called_once_with('http://localhost:%d/air-mouse' % cw.Handler.port)

    def test_input_capability_is_independent_of_vigem(self):
        with patch.object(cw, 'vigem_ready', return_value=False):
            cw.set_caps(False)
            self.assertFalse(cw.CAPS['gamepad'])
            self.assertTrue(cw.CAPS['input_only'])
        cw.set_caps(True)
        self.assertTrue(cw.CAPS['input_only'])


class WindowsScriptUpdateTests(unittest.TestCase):
    def test_powershell_channel_retains_the_signed_agent_feed(self):
        base = "https://github.com/emerytech/couchside/releases/latest/download/"
        self.assertEqual(cw._UPDATE_INSTALL_PS1, "https://couchside.tv/install.ps1")
        self.assertEqual(cw._UPDATE_LATEST_VER_URL, base + "agent-version-win.txt")
        self.assertEqual(cw._UPDATE_RELEASE_API,
                         "https://api.github.com/repos/emerytech/couchside/releases/latest")
        with patch.object(cw, "_update_cache", {"data": None, "at": 0.0}), \
                patch.object(cw, "_http_text", side_effect=[
                    cw.VERSION + "\n", json.dumps({"tag_name": "agent-v9.9.9"})]):
            result = cw.update_check(force=True)
        self.assertEqual(result["installed"], cw.VERSION)
        self.assertEqual(result["latest"], cw.VERSION)
        self.assertFalse(result["available"])


if __name__ == "__main__":
    test_vigem_ready_reflects_the_bus_not_the_dll()
    test_never_raises_even_if_probe_explodes()
    test_cap_wiring_in_source()
    print()
    if _fail:
        print("FAILED: %d" % len(_fail))
        for f in _fail:
            print("  - " + f)
        raise SystemExit(1)
    print("all Windows gamepad-cap tests passed")
    unittest.main()
