"""Exercise both ends of the actual TLS link without hardware."""
import contextlib
import io
from pathlib import Path
import socket
import tempfile
import threading
import time
import unittest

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

    def test_unpaired_cannot_capture_or_create(self):
        with self.server() as (host,port):
            with self.assertRaises(OSError):
                link.send(host,self.other,self.stop,lambda s:None,lambda:self.pad,port)
        self.assertFalse(self.pad.open or self.hid.open)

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
