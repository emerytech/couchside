# SPDX-License-Identifier: AGPL-3.0-only
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock, call, patch

from py_modules import routes


def hint(ip, kind="LAN"):
    return {"address": ip, "route": kind}


def dns(*ips):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0)) for ip in ips]


class RoutesTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.rows = []
        self.enterContext(patch.object(routes, "_NET", self.root))
        self.ip = self.enterContext(patch.object(routes.subprocess, "check_output"))
        self.ip.side_effect = lambda *a, **k: json.dumps(self.rows)
        self.resolve = self.enterContext(patch.object(routes.socket, "getaddrinfo"))
        self.resolve.side_effect = socket.gaierror
        self.wired = hint("192.168.20.2", "Ethernet")
        self.wifi = hint("192.168.20.3", "Wi-Fi")

    def nic(self, name, address, *, wireless=False, physical=True, prefix=24):
        path = self.root / name
        path.mkdir()
        if physical:
            (path / "device").mkdir()
        if wireless:
            (path / "phy80211").mkdir()
        (path / "type").write_text("1\n")
        self.rows.append({
            "ifname": name, "operstate": "UP", "flags": ["UP", "LOWER_UP"],
            "addr_info": [dict(family="inet", local=address, prefixlen=prefix, scope="global")],
        })
        return self.rows[-1]

    def test_only_active_physical_interfaces(self):
        self.nic("wireless_card", self.wifi["address"], wireless=True)
        self.nic("enp6s0", self.wired["address"])
        self.nic("br0", "172.16.0.1", physical=False)
        self.nic("eth1", "172.16.0.2")["flags"].remove("LOWER_UP")
        self.nic("tailscale0", "100.65.3.4", physical=False)["flags"].append("POINTOPOINT")
        self.nic("lo", "127.0.0.1", physical=False)
        self.nic("eth2", "192.168.20.9")["addr_info"][0]["deprecated"] = True
        self.nic("eth3", "192.168.20.11")["operstate"] = "DOWN"
        self.assertEqual(routes.addresses(), [self.wired, self.wifi])
        self.rows[1]["operstate"] = "DOWN"
        self.assertEqual(routes.addresses(), [self.wifi])

    def test_ethernet_first_even_if_mdns_returns_only_wifi(self):
        self.nic("wlan0", "192.168.20.4")
        self.resolve.side_effect = None
        self.resolve.return_value = dns("192.168.20.3", "192.168.20.3")
        self.assertEqual(routes.candidates("box.local", [self.wifi, self.wired]),
                         [self.wired, self.wifi])

    def test_receiver_binds_the_accepted_socket_to_the_destination_nic(self):
        self.nic("wlan0", self.wifi["address"])
        self.nic("enp6s0", self.wired["address"])
        sock = Mock()
        sock.getsockname.return_value = (self.wired["address"], 48762)
        sock.getsockopt.return_value = b"enp6s0\0"
        with patch.object(socket, "SO_BINDTODEVICE", 25, create=True):
            self.assertEqual(routes.addresses(sock), [self.wired, self.wifi])
            sock.setsockopt.assert_called_once_with(socket.SOL_SOCKET, 25, b"enp6s0\0")
            sock.getsockopt.assert_called_once_with(socket.SOL_SOCKET, 25, 16)
        self.assertEqual(routes.addresses(), [self.wired, self.wifi])

    def test_docking_and_unplug_refresh_without_a_listener_restart(self):
        self.nic("wifi_card", self.wifi["address"], wireless=True)
        sock = Mock()
        sock.getsockname.return_value = (self.wifi["address"], 48762)
        sock.getsockopt.return_value = b"wifi_card\0"
        with patch.object(socket, "SO_BINDTODEVICE", 25, create=True):
            self.assertEqual(routes.addresses(sock), [self.wifi])
            wired = self.nic("eth0", self.wired["address"])
            self.assertEqual(routes.addresses(sock), [self.wired, dict(self.wifi, reselect=True)])
            self.assertEqual(routes.addresses(), [self.wired, self.wifi])
            wired["flags"].remove("LOWER_UP")
            self.assertEqual(routes.addresses(sock), [self.wifi])
            sock.setsockopt.assert_called_with(socket.SOL_SOCKET, 25, b"wifi_card\0")

    def test_sender_uses_a_matching_dock_before_wifi_and_refreshes(self):
        self.nic("radio0", "192.168.20.4", wireless=True)
        self.nic("eth9", "10.0.2.4")
        target = self.wired["address"]
        self.assertEqual(routes.sender_paths(target), [None])
        dock = self.nic("enp4s0", "192.168.20.5")
        self.assertEqual(routes.sender_paths(target),
                         [("enp4s0","192.168.20.5"), ("radio0","192.168.20.4"), None])
        self.assertEqual(routes.sender_paths("127.0.0.1"), [None])
        dock["operstate"] = "DOWN"
        self.assertEqual(routes.sender_paths(target), [None])

    def test_undock_only_switches_after_losing_the_local_wired_link(self):
        radio = "192.168.20.4"
        wired = "192.168.20.5"
        target = self.wired["address"]
        self.nic("wlan0", radio)
        dock = self.nic("enp4s0", wired)
        self.assertTrue(routes.wired_source(wired))
        self.assertFalse(routes.wired_source(radio))
        self.assertIsNone(routes.undock_path(wired, target))
        dock["operstate"] = "DOWN"
        self.assertEqual(routes.undock_path(wired, target), ("wlan0", radio))
        self.assertIsNone(routes.undock_path(wired, "10.0.1.1"))
        self.assertIsNone(routes.undock_path(wired, radio))

    def test_sender_pins_device_and_source_before_connect(self):
        target = (self.wired["address"], 48762)
        with patch.object(socket, "SO_BINDTODEVICE", 25, create=True), \
                patch.object(socket, "socket") as factory:
            sock = factory.return_value
            sock.getsockopt.return_value = b"eth1\0"
            self.assertIs(routes.open_sender(target, ("eth1","192.168.20.5"), .45), sock)
            self.assertEqual(sock.mock_calls, [
                call.settimeout(.45), call.setsockopt(socket.SOL_SOCKET, 25, b"eth1\0"),
                call.getsockopt(socket.SOL_SOCKET, 25, 16), call.bind(("192.168.20.5", 0)),
                call.connect(target)])

    def test_sender_unavailable_interface_closes_socket_before_normal_fallback(self):
        target = (self.wired["address"], 48762)
        with patch.object(socket, "SO_BINDTODEVICE", 25, create=True), \
                patch.object(socket, "socket") as factory, patch.object(socket, "create_connection") as default:
            sock = factory.return_value
            sock.setsockopt.side_effect = PermissionError
            with self.assertRaises(OSError):
                routes.open_sender(target, ("eth1","192.168.20.5"), .45)
            sock.connect.assert_not_called()
            sock.close.assert_called_once()
            self.assertIs(routes.open_sender(target, None, 3), default.return_value)
            default.assert_called_once_with(target, timeout=3)

    def test_unpinned_ethernet_never_claims_a_wired_path(self):
        self.nic("wlan0", self.wifi["address"])
        self.nic("eth0", self.wired["address"])
        sock = Mock()
        sock.getsockname.return_value = (self.wired["address"], 48762)
        expected = [dict(self.wired, route="LAN"), self.wifi]
        with patch.object(socket, "SO_BINDTODEVICE", None, create=True):
            self.assertEqual(routes.addresses(sock), expected)
            sock.setsockopt.assert_not_called()
        with patch.object(socket, "SO_BINDTODEVICE", 25, create=True):
            sock.getsockopt.return_value = b"wlan0\0"
            self.assertEqual(routes.addresses(sock), expected)
            for error in (PermissionError(), OSError("adapter vanished")):
                sock.setsockopt.side_effect = error
                self.assertEqual(routes.addresses(sock), expected)
        self.assertEqual(routes.addresses(), [self.wired, self.wifi])

    def test_unrecognized_local_ip_does_not_pin_an_unrelated_nic(self):
        self.nic("eth0", self.wired["address"])
        sock = Mock()
        sock.getsockname.return_value = ("10.0.0.2", 48762)
        self.assertEqual(routes.addresses(sock), [self.wired])
        sock.setsockopt.assert_not_called()

    def test_reselection_only_considers_directly_attached_networks(self):
        self.nic("wlan0", "192.168.20.14")
        hints = [hint("10.0.2.3", "Ethernet"), self.wired, hint("127.0.0.1", "Ethernet"),
                 hint("192.168.20.14", "Ethernet"), self.wifi]
        self.assertEqual(routes.candidates("", hints, local_only=True), [self.wired, self.wifi])
        self.resolve.assert_not_called()

    def test_do_not_redirect_loopback_or_retry_an_unreachable_wire(self):
        self.nic("wlan0", "192.168.20.14")
        hints = [self.wired, self.wifi]
        self.assertIsNone(routes.new_ethernet("127.0.0.1", hints, set()))
        self.assertIsNone(routes.new_ethernet(self.wifi["address"], hints, {self.wired["address"]}))
        self.assertEqual(routes.new_ethernet(self.wifi["address"], hints, set()), self.wired)
        self.resolve.assert_not_called()

    @unittest.skipUnless(hasattr(socket, "SO_BINDTODEVICE"), "Linux interface binding")
    def test_already_accepted_linux_socket_can_be_pinned(self):
        with socket.create_server(("127.0.0.1", 0)) as server, socket.socket() as client:
            client.settimeout(2)
            client.connect(server.getsockname())
            conn, _ = server.accept()
            with conn:
                if not routes._pin(conn, "lo"):
                    self.skipTest("Current kernel restricts SO_BINDTODEVICE")
                self.assertEqual(server.getsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, 16), b"")
                conn.sendall(b"P")
                self.assertEqual(client.recv(1), b"P")

    def test_same_subnet_wifi_beats_wired_on_previous_network(self):
        self.nic("wlan0", "192.168.20.144", prefix=25)
        wifi = hint("192.168.20.150", "Wi-Fi")
        self.assertEqual(routes.candidates("box.local", [self.wired, wifi]), [wifi, self.wired])

    def test_renewed_dhcp_and_no_mdns(self):
        self.nic("wlan0", "192.168.20.4")
        new = hint("192.168.20.9")
        self.resolve.side_effect = [socket.gaierror, dns(new["address"])]
        self.assertEqual(routes.candidates("box.local", [self.wifi]), [new, self.wifi])
        self.assertEqual([c.args[0] for c in self.resolve.call_args_list], ["box.local", "box"])

    def test_bad_hints_and_sender_own_address_ignored(self):
        self.nic("wlan0", "192.168.20.4")
        hints = [None, {}, hint(None), hint("127.0.0.1"), hint("192.168.20.4"),
                 hint("224.0.0.1"), hint("::1"), hint("invalid"), hint("0.0.0.0"),
                 hint("192.168.20.99", []), self.wifi, self.wifi]
        self.assertEqual(routes.candidates("box.local", hints), [self.wifi])

    def test_unavailable_ip_command_and_literal_address(self):
        self.ip.side_effect = subprocess.TimeoutExpired("ip", .5)
        self.assertEqual(routes.addresses(), [])
        self.assertEqual(routes.candidates("10.2.3.4", []), [hint("10.2.3.4")])
        self.assertEqual(routes.candidates("127.0.0.1", [self.wired]), [hint("127.0.0.1")])
        self.resolve.assert_not_called()

    def test_dns_delay_cannot_block_cached_addresses(self):
        release = threading.Event()
        self.resolve.side_effect = lambda *args: dns(self.wifi["address"]) if release.wait(2) else []
        try:
            self.assertEqual(routes.candidates("box.local", [self.wired]), [self.wired])
        finally:
            release.set()

    def test_empty_when_no_hosts(self):
        self.assertEqual(routes.candidates("box.local", []), [])
