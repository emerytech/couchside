# SPDX-License-Identifier: AGPL-3.0-only
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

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
