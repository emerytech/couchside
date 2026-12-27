"""Exercise both ends of the actual TLS link without hardware."""
import contextlib
import io
from pathlib import Path
import socket
import struct
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

from py_modules import link


class Dummy:
    handshakes = 3
    heartbeats = 1
    serial = "test"

    def __init__(self):
        self.states = []
        self.open = self.closed = False

    def __enter__(self):
        self.open = True
        return self

    def __exit__(self, *exc):
        self.closed = True

    def pump(self):
        pass

    def send(self, state):
        self.states.append(state)

    def read(self):
        return bytes(range(38))


class LinkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.local, self.remote, self.other = [Path(temp.name)/x for x in ("a","b","c")]
        for root in (self.local, self.remote, self.other):
            link.identity(root)
        (self.local/"peer.pem").write_bytes(link.identity(self.remote))
        (self.remote/"peer.pem").write_bytes(link.identity(self.local))
        (self.other/"peer.pem").write_bytes(link.identity(self.remote))
        self.pad, self.hid = Dummy(), Dummy()
        self.stop = threading.Event()

    @contextlib.contextmanager
    def server(self):
        with socket.create_server(("127.0.0.1", 0)) as listener:
            thread = threading.Thread(target=link.serve, daemon=True,
                args=(listener,self.remote,self.stop,lambda serial:self.hid, True))
            with contextlib.redirect_stdout(io.StringIO()):
                thread.start()
                try:
                    yield listener.getsockname()
                finally:
                    thread.join(2)
                    self.stop.set()
                    self.assertFalse(thread.is_alive())

    def test_stream_ack_and_cleanup(self):
        seen = []
        cancel = threading.Event()
        def status(s):
            if s.get("rtt_ms") is not None:
                seen.append(s)
                cancel.set()
        with self.server() as (host,port):
            timer = threading.Timer(2, cancel.set)
            timer.start()
            try:
                link.send(host,self.local,cancel,status,lambda:self.pad,port)
            finally:
                timer.cancel()
        self.assertEqual(seen[0]["handshakes"],3)
        self.assertEqual(self.hid.states[0],bytes(range(38)))
        self.assertTrue(self.pad.closed and self.hid.closed)

    def test_live_trackpads_keep_signed_positions_and_unsigned_pressure(self):
        state = struct.pack("<I4hBB4hHH6h", 0x02600010, -3, 4, 7, -8, 18, 234,
                            -32768, 32767, 1234, -5678, 65535, 8192, *range(6))
        sock, pad = Mock(), Mock()
        sock.selected_alpn_protocol.return_value = link.PROTOCOL
        sock.recv.return_value = b"R"
        pad.read.return_value = state
        updates = []
        def display(snapshot):
            updates.append(snapshot)
            self.stop.set()
        with patch.object(link, "receive", return_value=None), \
             patch.object(link.time, "monotonic", return_value=100.):
            link.stream(sock, pad, self.stop, display)
        self.assertEqual(sock.sendall.call_args.args[0], link.ECHO_FRAME.pack(1, 0, state))
        self.assertEqual(len(updates), 1)
        expected = dict(buttons=0x02600010, lx=-3, ly=4, rx=7, ry=-8, lt=18, rt=234,
                        lpx=-32768, lpy=32767, rpx=1234, rpy=-5678,
                        lp_pressure=65535, rp_pressure=8192)
        self.assertEqual({key: updates[0][key] for key in expected}, expected)

    def test_unpaired_cannot_capture_or_create(self):
        with self.server() as (host,port):
            with self.assertRaises(OSError):
                link.send(host,self.other,self.stop,lambda s:None,lambda:self.pad,port)
        self.assertFalse(self.pad.open or self.hid.open)

    def test_rumble_and_touch_share_the_paired_stream(self):
        from pad import InteractivePad
        from py_modules.launcher import TouchPads
        surface = TouchPads()
        surface.gesture("finger", "begin", 790, 366)
        self.pad.read = lambda: link.NEUTRAL
        self.pad.rumble_available = True
        played = []
        cancel = threading.Event()
        self.hid.rumble_state = lambda: (18765, 7384)

        def vibrate(*pair):
            played.append(pair)
            if pair != (0, 0):
                surface.rumble_enabled = False
            else:
                cancel.set()
        self.pad.rumble = vibrate
        timer = threading.Timer(2, cancel.set)
        timer.start()
        try:
            with self.server() as (host,port):
                source = lambda: contextlib.nullcontext(InteractivePad(self.pad, surface))
                link.send(host, self.local, cancel, lambda s: None, source, port)
        finally:
            timer.cancel()
        self.assertEqual(played, [(18765, 7384), (0, 0), (0, 0)])
        self.assertEqual(link._visual_input(self.hid.states[0])["buttons"], 0x02000000)
        self.assertTrue(self.hid.closed)

    def test_v3_pair_and_non_rumbling_receiver_keep_ordinary_acks(self):
        self.pad.rumble_available = True
        self.pad.rumble = Mock()
        for version in (link.V3, link.PROTOCOL):
            self.stop.clear()
            with self.server() as addr:
                ctx = link.context(self.local, False)
                ctx.set_alpn_protocols([version])
                with socket.create_connection(addr) as raw, link.connect(raw,self.local,False,ctx) as sock:
                    self.assertEqual(sock.recv(1), b"P")
                    route, _ = link._route(sock, self.local)
                    cancel = threading.Event()
                    trace = []
                    def done(state):
                        trace.append(state)
                        if state.get("rtt_ms") is not None:
                            cancel.set()
                    link.stream(sock, self.pad, cancel, done, route)
                    self.assertFalse(trace[-1]["rumble_available"])
        self.pad.rumble.assert_not_called()

    def test_motor_ack_freshness_expiry_and_teardown(self):
        for route in ("Bluetooth", "Ethernet"):
            now = [100.]
            sock = Mock()
            sock.selected_alpn_protocol.return_value = link.PROTOCOL
            sock.recv.return_value = b"V"
            self.pad.rumble_available = True
            self.pad.rumble = Mock()
            def ack(s, buf, fmt, wait):
                self.assertIs(fmt, link.MOTOR_ACK)
                n = sock.sendall.call_count - 1
                if n == 4:
                    raise BrokenPipeError
                now[0] += .095 if n == 2 else max(0, wait)
                return n, 3, 1, 12000 + n, 100
            with patch.object(link.time, "monotonic", side_effect=lambda: now[0]), \
                 patch.object(link, "receive", side_effect=ack), self.assertRaises(BrokenPipeError):
                link.stream(sock, self.pad, self.stop, lambda s: None, route)
            self.assertEqual(sock.sendall.call_args_list[0].args[0], b"V")
            expected = link.FRAME if route == "Bluetooth" else link.ECHO_FRAME
            self.assertEqual(len(sock.sendall.call_args_list[1].args[0]), expected.size)
            self.assertEqual([call.args for call in self.pad.rumble.call_args_list],
                             [(12001, 100), (0, 0), (12003, 100), (0, 0)])

    def test_stalled_link_neutralizes_then_removes(self):
        with self.server() as addr:
            with socket.create_connection(addr) as raw:
                with link.connect(raw,self.local,False,link.context(self.local,False)) as sock:
                    self.assertEqual(sock.recv(1),b"P")
                    sock.sendall(b"S")
                    self.assertEqual(sock.recv(1),b"R")
                    packet = link.FRAME.pack(1,self.pad.read())
                    sock.sendall(packet[:3])
                    time.sleep(.01)
                    sock.sendall(packet[3:])
                    sock.settimeout(2)
                    self.assertTrue(sock.recv(link.ACK.size))
                    self.assertEqual(sock.recv(1), b"")
                    self.assertEqual(self.hid.states,[self.pad.read(),link.NEUTRAL])
        self.assertTrue(self.hid.closed)

    def test_late_frame_never_replays_a_press_after_stall(self):
        from unittest.mock import Mock, patch
        frames = [(1, self.pad.read()), (2, bytes([255])*38)]
        with patch.object(link, "receive", side_effect=frames), \
                patch.object(link.time, "monotonic", side_effect=[0, .002, .004 + link.RELEASE]):
            with self.assertRaisesRegex(TimeoutError, "stalled"):
                link.relay(Mock(), self.hid, self.stop)
        self.assertEqual(self.hid.states, [self.pad.read(), link.NEUTRAL])

    def test_reordered_frame_rejected(self):
        with self.server() as addr:
            with socket.create_connection(addr) as raw:
                with link.connect(raw,self.local,False,link.context(self.local,False)) as sock:
                    sock.recv(1)
                    sock.sendall(b"S")
                    sock.recv(1)
                    sock.sendall(link.FRAME.pack(2,self.pad.read()))
                    self.assertEqual(sock.recv(1),b"")
        self.assertTrue(self.hid.closed)
        self.assertFalse(self.hid.states)

    def test_scan_neutralizes_and_discards_every_pre_ack_press(self):
        keys = b"\x01" + bytes(37)
        late = b"\x02" + bytes(37)
        fresh = b"\x04" + bytes(37)
        frames = [(1,0,keys), None, (2,1,late), (3,1,late), (4,2,fresh)]
        def read(*args):
            if len(frames) == 1:
                self.stop.set()
            return frames.pop(0)
        sock = Mock()
        with patch.object(link, "receive", side_effect=read), \
             patch.object(link.time, "monotonic", side_effect=[0,.002,.123,.180,.181,.188]):
            link.relay(sock, self.hid, self.stop, echo=True)
        self.assertEqual(self.hid.states, [keys,link.NEUTRAL,fresh])
        self.assertEqual([link.ACK.unpack(i.args[0])[0] for i in sock.sendall.call_args_list[1:]],
                         [1,2,3,4])

    def test_second_stall_expires_old_echo_and_no_fresh_input_times_out(self):
        state = self.pad.read()
        frames = [(1,0,state), (2,1,state), (3,2,state), (4,2,state), (5,3,state)]
        with patch.object(link,"receive",side_effect=frames), \
             patch.object(link.time,"monotonic",side_effect=[0,.002,.13,.31,.341,.51]):
            with self.assertRaisesRegex(TimeoutError,"timed out"):
                link.relay(Mock(), self.hid, self.stop, echo=True)
        self.assertEqual(self.hid.states, [state,link.NEUTRAL])

    def test_protocol_two_falls_back_to_ordinary_frames(self):
        with self.server() as addr:
            ctx = link.context(self.local, False)
            ctx.set_alpn_protocols([link.V2, link.LEGACY])
            with socket.create_connection(addr) as raw, link.connect(raw,self.local,False,ctx) as sock:
                self.assertEqual(sock.selected_alpn_protocol(), link.V2)
                self.assertEqual(sock.recv(1), b"P")
                route, _ = link._route(sock,self.local)
                cancel = threading.Event()
                def finish(state):
                    if state.get("rtt_ms") is not None:
                        cancel.set()
                link.stream(sock,self.pad,cancel,finish,route)
        self.assertEqual(self.hid.states[0],self.pad.read())

    def test_ethernet_unavailable_then_refresh_hints(self):
        from unittest.mock import patch
        choices = [{"address":"192.0.2.1", "route":"Ethernet"},
                   {"address":"127.0.0.1", "route":"Wi-Fi"}]
        fresh = [{"address":"192.0.2.2", "route":"Ethernet"}, choices[1]]
        connect_local = socket.create_connection
        attempts = []
        def connect(address, timeout):
            attempts.append(address[0])
            if address[0] == "192.0.2.1":
                raise TimeoutError
            return connect_local(address, timeout)
        with self.server() as (host,port), patch.object(link.routes,"candidates",return_value=choices), \
             patch.object(link.routes,"addresses",return_value=fresh), \
             patch.object(socket,"create_connection",side_effect=connect):
            sock, route = link.dial(host,self.local,self.stop,port,"wifi")
            with sock:
                self.assertEqual(route,"Wi-Fi")
                self.assertEqual(attempts,["192.0.2.1","127.0.0.1"])
                self.assertEqual(link.read_hints(self.local),fresh)

    def test_reselect_newly_discovered_ethernet_before_capture(self):
        from unittest.mock import patch
        from ipaddress import IPv4Interface
        # First handshake discovers the new adapter. Both simulated NICs
        # terminate on the same pinned loopback TLS server.
        wifi = {"address":"127.0.0.1", "route":"Wi-Fi"}
        wired = {"address":"192.0.2.22", "route":"Ethernet"}
        first = [wired, dict(wifi, reselect=True)]
        second = [dict(wifi, route="Ethernet")]
        sender = [(IPv4Interface("192.0.2.3/24"), "Wi-Fi", "wlan0")]
        attempts = []
        saved = socket.create_connection
        def create(addr, timeout):
            attempts.append(addr[0])
            self.assertFalse(self.pad.open or self.hid.open)
            return saved(("127.0.0.1", addr[1]), timeout)
        with self.server() as (host,port), patch.object(link.routes,"_links",return_value=sender), \
                patch.object(link.routes,"addresses",side_effect=[first,second]), \
                patch.object(socket,"create_connection",side_effect=create):
            sock, route = link.dial("192.0.2.77",self.local,self.stop,port,"wifi")
            with sock:
                self.assertEqual(route, "Ethernet")
                self.assertEqual(attempts, ["192.0.2.77","192.0.2.22"])
                self.assertEqual(link.read_hints(self.local), second)
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
        self.assertTrue(self.hid.closed)

    def test_new_wired_route_unreachable_retries_known_wifi_exactly_once(self):
        from unittest.mock import patch
        from ipaddress import IPv4Interface
        wifi = {"address":"127.0.0.1", "route":"Wi-Fi"}
        wired = {"address":"192.0.2.22", "route":"Ethernet"}
        fresh = [wired, dict(wifi, reselect=True)]
        sender = [(IPv4Interface("192.0.2.3/24"), "Wi-Fi", "wlan0")]
        attempts = []
        saved = socket.create_connection
        def create(addr, timeout):
            attempts.append(addr[0])
            if addr[0] == wired["address"]:
                self.assertLess(timeout, 1)
                raise TimeoutError
            return saved(("127.0.0.1",addr[1]), timeout)
        with self.server() as (host,port), patch.object(link.routes,"_links",return_value=sender), \
                patch.object(link.routes,"addresses",return_value=fresh), \
                patch.object(socket,"create_connection",side_effect=create):
            sock, route = link.dial("192.0.2.77",self.local,self.stop,port,"wifi")
            with sock:
                self.assertEqual(route, "Wi-Fi")
                self.assertEqual(attempts, ["192.0.2.77","192.0.2.22","192.0.2.77"])
                self.assertEqual(link.read_hints(self.local), [wired,wifi])
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
        self.assertTrue(self.hid.closed)

    def test_stale_ethernet_hint_is_not_authoritative(self):
        from unittest.mock import patch
        old = [{"address":"127.0.0.1", "route":"Ethernet"}]
        with self.server() as (host,port), patch.object(link.routes,"candidates",return_value=old), \
                patch.object(link.routes,"addresses",return_value=[]):
            sock, route = link.dial(host,self.local,self.stop,port,"wifi")
            with sock:
                self.assertEqual(route, "LAN")

    def test_failed_dock_tries_local_wifi_before_changing_receiver_address(self):
        from unittest.mock import patch
        wired = {"address":"192.0.2.1", "route":"Ethernet"}
        wifi = {"address":"192.0.2.2", "route":"Wi-Fi"}
        dock = ("eth0","192.0.2.3")
        radio = ("wlan0","192.0.2.4")
        attempts = []
        def open_sender(target, path, timeout):
            attempts.append((target[0], path))
            if path == dock:
                raise TimeoutError
            self.assertFalse(self.pad.open or self.hid.open)
            return socket.create_connection(("127.0.0.1", target[1]), timeout)
        with self.server() as (_,port), \
                patch.object(link.routes,"candidates",return_value=[wired,wifi]), \
                patch.object(link.routes,"addresses",return_value=[dict(wired, address="127.0.0.1")]), \
                patch.object(link.routes,"sender_paths",return_value=[dock, radio, None]), \
                patch.object(link.routes,"open_sender",side_effect=open_sender):
            sock, route = link.dial("machine.local",self.local,self.stop,port,"wifi")
            with sock:
                self.assertEqual(route, "Ethernet")
                self.assertEqual(attempts, [(wired["address"],dock), (wired["address"],radio)])
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
        self.assertTrue(self.hid.closed)

    def test_legacy_client_can_still_start_without_route_exchange(self):
        with self.server() as addr:
            ctx = link.context(self.local,False)
            ctx.set_alpn_protocols([link.LEGACY])
            with socket.create_connection(addr) as raw, link.connect(raw,self.local,False,ctx) as sock:
                self.assertEqual(sock.selected_alpn_protocol(), link.LEGACY)
                self.assertEqual(sock.recv(1), b"P")
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
        self.assertTrue(self.hid.closed)

    def test_live_ethernet_loss_switches_once_with_no_recapture(self):
        ethernet, wifi = Mock(), Mock()
        ethernet.getpeername.return_value = ("192.0.2.22", link.PORT)
        ethernet.getsockname.return_value = ("192.0.2.123", 12345)
        updates, attempts = [], []
        source = Mock(return_value=self.pad)
        threads = []
        def connect_wifi(*args):
            threads.append(threading.get_ident())
            return wifi, "Wi-Fi"

        def stream(sock, pad, stop, report, route, **kwargs):
            attempts.append(route)
            self.assertIs(pad, self.pad)
            self.assertTrue(pad.open and not pad.closed)
            if sock is ethernet:
                threads.append(threading.get_ident())
                report(dict(phase="live", route=route, rtt_ms=2))
                raise BrokenPipeError
            threads.append(threading.get_ident())
            ethernet.close.assert_called()
            self.assertIs(sock, wifi)
            self.assertEqual(updates[-1]["phase"], "switching")
            self.assertEqual(updates[-1]["buttons"], 0)
            for key in ("lpx", "lpy", "rpx", "rpy", "lp_pressure", "rp_pressure"):
                self.assertEqual(updates[-1][key], 0)
            self.assertLess(kwargs["start_timeout"], 1)
        with patch.object(link, "dial", return_value=(ethernet,"Ethernet")), \
             patch.object(link, "stream", side_effect=stream), \
             patch.object(link.routes, "wired_source", return_value=False), \
             patch.object(link, "_wifi_peer", side_effect=connect_wifi) as fallback:
            link.send("box",self.local,self.stop,updates.append,source)
        self.assertEqual(attempts, ["Ethernet", "Wi-Fi"])
        self.assertNotEqual(threads[0], threads[1])
        self.assertEqual(threads[1], threads[2])
        self.assertTrue(self.pad.closed)
        source.assert_called_once_with()
        fallback.assert_called_once_with(self.local,link.PORT,"192.0.2.22",None)
        wifi.close.assert_called_once()

    def test_exit_during_fallback_closes_late_socket_without_starting(self):
        pending = threading.Event()
        release = threading.Event()
        closed = threading.Event()
        wifi = Mock()
        wifi.close.side_effect = closed.set
        def wait(*args):
            pending.set()
            release.wait(2)
            return wifi, "Wi-Fi"
        def exit_on_read():
            self.assertTrue(pending.wait(1))
            self.stop.set()
        with patch.object(link,"_wifi_peer", side_effect=wait), \
             patch.object(self.pad,"read",side_effect=exit_on_read), \
             patch.object(link,"stream") as stream:
            try:
                link._switch_to_wifi(self.local,link.PORT,"192.0.2.22",None,self.pad,self.stop,Mock())
            finally:
                release.set()
            self.assertTrue(closed.wait(1))
            stream.assert_not_called()
            wifi.sendall.assert_not_called()

    def test_wifi_fallback_uses_local_verified_peer_and_keeps_saved_routes(self):
        wifi = {"address":"127.0.0.1", "route":"Wi-Fi"}
        with self.server() as (_,port), patch.object(link.routes,"candidates",return_value=[wifi]) as choices, \
                patch.object(link.routes,"addresses",return_value=[wifi]):
            sock, route = link._wifi_peer(self.local, port, "192.0.2.22", None)
            with sock:
                self.assertEqual(route, "Wi-Fi")
                choices.assert_called_once_with("",[],local_only=True)
                self.assertFalse(self.hid.open)
                self.assertFalse((self.local/"routes.json").exists())
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
                sock.sendall(link.FRAME.pack(1,link.NEUTRAL))
                self.assertEqual(link.ACK.unpack(link._exact(sock,link.ACK.size))[0], 1)
        self.assertTrue(self.hid.closed)
        self.assertEqual(self.hid.states, [link.NEUTRAL])

    def test_undocking_reaches_the_same_wired_only_receiver(self):
        wired = {"address":"127.0.0.1", "route":"Ethernet"}
        radio = ("wlan0", "192.0.2.4")
        def open_sender(target, path, timeout):
            self.assertEqual(target[0], "192.0.2.22")
            self.assertEqual(path, radio)
            return socket.create_connection(("127.0.0.1", target[1]), timeout)
        with self.server() as (_,port), patch.object(link.routes,"undock_path",return_value=radio), \
                patch.object(link.routes,"open_sender",side_effect=open_sender), \
                patch.object(link.routes,"addresses",return_value=[wired]):
            sock, route = link._wifi_peer(self.local, port, "192.0.2.22", "192.0.2.3")
            with sock:
                self.assertEqual(route, "Ethernet")
                self.assertFalse(self.hid.open)
                sock.sendall(b"S")
                self.assertEqual(sock.recv(1), b"R")
        self.assertTrue(self.hid.closed)

    def test_no_retry_on_initial_failure_other_transports_or_user_cancel(self):
        for route,live,stop in [("Ethernet",False,False),("Ethernet",True,True),
                                ("Bluetooth",True,False),("Wi-Fi",True,False)]:
            self.stop.clear()
            sock = Mock()
            sock.getpeername.return_value = ("192.0.2.22",link.PORT)
            sock.getsockname.return_value = ("192.0.2.123",12345)
            def lost(sock,pad,cancel,report,route):
                if live:
                    report(dict(phase="live",route=route,rtt_ms=2))
                if stop:
                    cancel.set()
                raise TimeoutError
            with patch.object(link,"dial",return_value=(sock,route)), \
                 patch.object(link,"stream",side_effect=lost), patch.object(link,"_wifi_peer") as retry:
                with contextlib.nullcontext() if stop else self.assertRaises(TimeoutError):
                    link.send("box",self.local,self.stop,Mock(),lambda:self.pad,
                              transport="bluetooth" if route == "Bluetooth" else "wifi")
                retry.assert_not_called()
                self.assertTrue(self.pad.closed)

    def test_bluetooth_uses_direct_tls_and_no_lan_lookup(self):
        from unittest.mock import patch
        from py_modules import bluetooth_link
        with self.server() as addr, patch.object(link.routes, "candidates") as lan, \
                patch.object(bluetooth_link, "connect", side_effect=lambda peer:socket.create_connection(addr)):
            sock,route=link.dial("unused",self.local,self.stop,link.PORT,"bluetooth")
            with sock:
                self.assertEqual(route,"Bluetooth")
                self.assertEqual(sock.version(),"TLSv1.3")
                lan.assert_not_called()

    def test_transport_cadence(self):
        from unittest.mock import patch, Mock
        for route,rate in (("Bluetooth",125),("Ethernet",500),("Wi-Fi",500)):
            now = [100.]
            observed = []
            cancel = threading.Event()
            sock = Mock()
            sock.recv.return_value = b"R"
            def ack(sock,buf,fmt,wait):
                now[0] += max(0, wait)
                if now[0] > 101.1:
                    cancel.set()
                return sock.sendall.call_count-1, 3, 1
            with patch.object(link.time, "monotonic", side_effect=lambda: now[0]), \
                 patch.object(link,"receive",side_effect=ack):
                link.stream(sock,self.pad,cancel,observed.append,route)
            self.assertAlmostEqual(observed[-1]["hz"],rate,delta=.01)

    def test_multiple_handheld_pins_keep_distinct_identities(self):
        import hashlib
        extra = self.remote / "handhelds"
        extra.mkdir()
        second = extra / "second.pem"
        second.write_bytes(link.identity(self.other))
        second.with_suffix(".bluetooth").write_text("02:AB:CD:EF:00:02")
        peers = link._peers(self.remote, True)
        self.assertEqual(len(peers), 2)
        self.assertEqual(len(link._peers(self.remote, False)), 1)
        for handheld in (self.other, self.local):
            self.stop.clear()
            with self.subTest(handheld=handheld), self.server() as addr:
                with socket.create_connection(addr) as raw:
                    with link.connect(raw,handheld,False,link.context(handheld,False)) as sock:
                        self.assertEqual(sock.recv(1),b"P")
                        sock.sendall(b"S")
                        self.assertEqual(sock.recv(1),b"R")
            der = link.ssl.PEM_cert_to_DER_cert(link.identity(handheld).decode())
            self.assertEqual(peers[der][0],hashlib.sha256(link.identity(handheld)).hexdigest())
        second.unlink()
        self.assertEqual(len(link._peers(self.remote, True)), 1)
