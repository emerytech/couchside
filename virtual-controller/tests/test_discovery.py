# SPDX-License-Identifier: AGPL-3.0-only
"""Controller discovery uses only the official advert and a bounded, read-only ping."""
import asyncio
from ipaddress import IPv4Interface
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from py_modules import discovery as d

ETH = IPv4Interface("192.168.23.4/24")
WIFI = IPv4Interface("192.168.23.5/24")
HOST = "192.168.23.41"
ALT = "192.168.23.42"
FP = "de" * 32
META = dict(version="2.9.146", tls_port=8788, tls_fp=FP)
PING = dict(META, ok=True, host="steam-machine", app="couchside-agent",
            ip=HOST, controller_pairing=1)
ADVERT = dict(META, name="steam-machine", host="steam-machine.local", port=8787, couchside=True)
PC = d.Target("Steam Machine", HOST, 8788, FP)


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.links = self.enterContext(patch.object(d.routes, "_links",
            return_value=[(ETH, "Ethernet", "eth0"), (WIFI, "Wi-Fi", "wlan0")]))
        self.connect = self.enterContext(patch.object(d.asyncio, "open_connection"))

    def test_automatic_selection_prefers_wired_and_deduplicates_interfaces(self):
        other = dict(ADVERT, name="living-room", tls_fp="a"*64)
        third = "192.168.23.50"
        def offers(nic, device, own):
            self.assertEqual(own, {ETH.ip, WIFI.ip})
            if device == "eth0":
                return {HOST: d._metadata(ADVERT, "name")}
            return {ALT: d._metadata(ADVERT, "name"), third: d._metadata(other, "name")}

        async def reply(ip, source):
            if ip == HOST:
                self.assertEqual(source, str(ETH.ip))
                await asyncio.sleep(.01)  # Wired reply arrives later.
            if ip == third:
                return dict(PING, host="living-room", ip=ip, tls_fp=other["tls_fp"])
            return dict(PING, ip=ip)

        with patch.object(d, "_broadcast", side_effect=offers), patch.object(d, "_ping", side_effect=reply):
            self.assertEqual(d.discover(), [d.Target("Living Room", third, 8788, "a"*64), PC])

    def test_manual_uses_only_private_local_literals_and_excludes_all_own_ips(self):
        self.links.return_value.append((IPv4Interface("8.8.8.1/24"), "Wi-Fi", "wlan1"))
        for raw in (None, False, 1234, b"1234", "", "box.local", "10.7.8.9", "192.168.23.0",
                    "192.168.23.255", "8.8.8.8", "127.0.0.1", "169.254.2.3",
                    "239.0.0.1", "::1", str(ETH.ip), str(WIFI.ip), HOST+":8787", HOST+"\nGET /"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                d.manual(raw)
        self.connect.assert_not_called()

    def test_manual_real_message_parsing_and_fallback_on_unreachable_dock(self):
        body = json.dumps(PING).encode()
        head = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body)
        reader = AsyncMock()
        reader.readuntil.return_value = head
        reader.readexactly.return_value = body
        writer = MagicMock(drain=AsyncMock())
        self.connect.side_effect = [TimeoutError(), (reader, writer)]
        self.assertEqual(d.manual("  " + HOST + "  "), PC)
        self.assertEqual(self.connect.await_args.args, (HOST, 8787))
        self.assertEqual(self.connect.await_args.kwargs["local_addr"], (str(WIFI.ip), 0))
        writer.write.assert_called_once_with(
            b"GET /api/ping HTTP/1.1\r\nHost: 192.168.23.41:8787\r\nConnection: close\r\n\r\n")
        writer.close.assert_called_once()
        reader.readexactly.assert_awaited_once_with(len(body))

    def test_no_redirects_unbounded_bodies_or_untrusted_advert_metadata(self):
        writer = MagicMock(drain=AsyncMock())
        reader = AsyncMock()
        self.connect.return_value = (reader, writer)
        for header in (b"HTTP/1.1 301 Moved\r\nLocation: http://localhost/\r\n\r\n",
                       b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 9999\r\n\r\n",
                       b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n"):
            reader.readuntil.return_value = header
            with self.assertRaises(ValueError):
                d.manual(HOST)
        reader.readexactly.assert_not_awaited()
        with patch.object(d, "_ping") as ping:
            meta = d._metadata(ADVERT, "name")
            for change in (dict(app="another-agent"), dict(host="bazzite"), dict(version="2.9.147"),
                           dict(controller_pairing=True), dict(controller_pairing=0), dict(tls_fp="b"*64),
                           dict(tls_port=9080), dict(ip=ALT), dict(ok=1)):
                ping.return_value = dict(PING, **change)
                with self.subTest(change=change):
                    self.assertIsNone(asyncio.run(d._check(HOST, str(ETH.ip), meta)))
            for change in (dict(host="bad\nhost"), dict(host=""), dict(host="."), dict(version="bad"),
                           dict(tls_fp="z"*64), dict(tls_port=True), dict(tls_port=0), dict(tls_port=65536),
                           dict(tls_port=8787), dict(tls_fp="1"), dict(host="name"*17)):
                ping.return_value = dict(PING, **change)
                with self.subTest(change=change), self.assertRaises(ValueError):
                    d.manual(HOST)
            for field in (*META, "host", "controller_pairing", "ok", "ip", "app"):
                ping.return_value = PING.copy()
                del ping.return_value[field]
                with self.subTest(field=field), self.assertRaises(ValueError):
                    d.manual(HOST)

    def test_no_eligible_interfaces_no_contacts(self):
        self.links.return_value = [(IPv4Interface("172.16.1.4/32"), "Ethernet", "eth0")]
        with patch.object(d, "_broadcast") as send:
            self.assertEqual(d.discover(), [])
            send.assert_not_awaited()
        self.connect.assert_not_called()

    def test_udp_sources_only_no_redirects_no_self_no_malformed_packets(self):
        async def run():
            loop = asyncio.get_running_loop()
            raw = json.dumps(dict(ADVERT, ip=ALT)).encode()
            packets = [(raw, (ip, 8787)) for ip in
                       ("8.8.8.8", "192.168.21.51", "192.168.23.255", str(ETH.ip), str(WIFI.ip))]
            packets += [(raw, (ALT, 8888)), (b"{", (ALT, 8787)), (b"[]"*2000, (ALT, 8787)),
                        (b"null", (ALT, 8787)), (json.dumps(dict(ADVERT, port=80)).encode(), (ALT, 8787)),
                        (raw, (HOST, 8787)), (raw, (HOST, 8787)), TimeoutError(), TimeoutError()]
            with patch.object(d.socket, "socket") as factory, patch.object(d.routes, "_pin"), \
                    patch.object(loop, "sock_sendto") as send, \
                    patch.object(loop, "sock_recvfrom", side_effect=packets):
                found = await d._broadcast(ETH, "eth0", {WIFI.ip, ETH.ip})
                self.assertEqual(found, {HOST: d._metadata(ADVERT, "name")})
                self.assertEqual(send.await_count, 2)
                self.assertEqual(send.await_args.args[1:], (b"COUCHSIDE_DISCOVER?", ("192.168.23.255", 8787)))
                factory.return_value.__enter__.return_value.bind.assert_called_once_with((str(ETH.ip), 0))
        asyncio.run(run())

    def test_contact_cap_respected(self):
        answers = {f"192.168.23.{i}": d._metadata(ADVERT, "name") for i in range(50,100)}
        with patch.object(d, "_broadcast", return_value=answers), patch.object(d, "_ping", side_effect=OSError) as ping:
            self.assertEqual(d.discover(), [])
            self.assertEqual(ping.await_count, d._LIMIT)
