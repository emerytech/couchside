# SPDX-License-Identifier: AGPL-3.0-only
"""Select receiver endpoints, without changing either device's routing table."""
from ipaddress import IPv4Address, IPv4Interface
import json
from pathlib import Path
import socket
import subprocess
import threading

_NET = Path("/sys/class/net")
_PRIORITY = {"Ethernet": 0, "Wi-Fi": 1, "LAN": 2}


def _links():
    try:
        rows = json.loads(subprocess.check_output(
            ["ip", "-j", "-4", "address", "show", "up"],
            stderr=subprocess.DEVNULL, timeout=.5))
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    result = []
    for row in rows:
        name = row["ifname"]
        path = _NET / name
        # Only directly attached NICs. Bridges, tun/tap and container
        # endpoints can also have global-scope IPv4 addresses.
        if (row.get("operstate") != "UP" or "LOWER_UP" not in row["flags"]
                or "POINTOPOINT" in row["flags"] or not (path / "device").exists()):
            continue
        try:
            if (path / "type").read_text().strip() != "1":  # ARPHRD_ETHER
                continue
        except OSError:
            continue  # A dock may have been unplugged since the ip snapshot.
        wireless = ((path / "wireless").exists() or (path / "phy80211").exists()
                    or name.startswith("wl"))
        route = "Wi-Fi" if wireless else "Ethernet"
        for info in row.get("addr_info", ()):
            if (info.get("family") != "inet" or info.get("scope") != "global"
                    or info.get("deprecated") or info.get("tentative")):
                continue
            try:
                local = IPv4Interface(f"{info['local']}/{info['prefixlen']}")
            except (ValueError, KeyError):
                continue
            if _usable(local.ip):
                result.append((local, route))
    return sorted(result, key=lambda item: _PRIORITY[item[1]])


def _usable(ip):
    return not (ip.is_loopback or ip.is_unspecified or ip.is_link_local
                or ip.is_multicast or ip.is_reserved)


def addresses() -> list[dict]:
    """Current physical receiver addresses in preferred order."""
    result = {}
    for local, route in _links():
        result.setdefault(local.ip, dict(address=str(local.ip), route=route))
    return list(result.values())


def _resolve(host, timeout):
    # NSS can take several seconds to give up on .local. Keep that off the
    # critical path when we already have endpoints from the paired machine.
    done = threading.Event()
    result = []

    def lookup():
        try:
            for name in (host, host[:-6] if host.lower().endswith(".local") else ""):
                if not name:
                    break
                try:
                    rows = socket.getaddrinfo(name, None, socket.AF_INET, socket.SOCK_STREAM)
                except (OSError, UnicodeError):
                    continue
                result.extend(IPv4Address(addr[0]) for *_, addr in rows)
                if result:
                    break
        finally:
            done.set()

    threading.Thread(target=lookup, daemon=True).start()
    return result if done.wait(timeout) else []


def candidates(host: str, hints: list[dict]) -> list[dict]:
    """Rank IPs only. The caller must still verify the pair's TLS identity."""
    host = host.strip()
    try:
        literal = IPv4Address(host)
    except ValueError:
        literal = None
    if literal and literal.is_loopback:
        # A local diagnostic must never fall back to a live paired device.
        return [dict(address=str(literal), route="LAN")]

    links = _links()
    own = {local.ip for local, _ in links}
    routes = {}
    for item in hints:
        if not isinstance(item, dict) or not isinstance(item.get("address"), str):
            continue
        try:
            ip = IPv4Address(item["address"])
        except ValueError:
            continue
        route = item.get("route")
        if isinstance(route, str) and route in _PRIORITY and _usable(ip) and ip not in own:
            if ip not in routes or _PRIORITY[route] < _PRIORITY[routes[ip]]:
                routes[ip] = route

    resolved = [literal] if literal else _resolve(host, .25 if routes else 2)
    for ip in resolved:
        if _usable(ip) and ip not in own:
            routes.setdefault(ip, "LAN")

    def priority(ip):
        # A cached address on a previous network shouldn't delay the usable
        # Wi-Fi endpoint. Fresh DNS answers can reflect changed DHCP leases.
        shared = any(ip in local.network for local, _ in links)
        return (not shared, routes[ip] != "Ethernet", ip not in resolved,
                _PRIORITY[routes[ip]])

    return [dict(address=str(ip), route=routes[ip]) for ip in sorted(routes, key=priority)]
