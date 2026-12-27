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
                result.append((local, route, name))
    return sorted(result, key=lambda item: _PRIORITY[item[1]])


def _usable(ip):
    return not (ip.is_loopback or ip.is_unspecified or ip.is_link_local
                or ip.is_multicast or ip.is_reserved)


def _pin(sock, name):
    """Constrain both directions of just this TCP connection on Linux."""
    option = getattr(socket, "SO_BINDTODEVICE", None)
    if option is None:
        return False
    try:
        device = name.encode()
        sock.setsockopt(socket.SOL_SOCKET, option, device + b"\0")
        return sock.getsockopt(socket.SOL_SOCKET, option, 16).rstrip(b"\0") == device
    except OSError:
        # Older kernels may require privileges. A hot-unplug can also race
        # discovery. Keep a working OS route without claiming it is wired.
        return False


def sender_paths(address):
    """Try a dock on the peer's LAN first, falling back on that same LAN.

    A Wi-Fi-only handheld keeps its normal OS path. The final ordinary
    socket also covers hot-unplug and kernels that disallow device binding.
    """
    peer = IPv4Address(address)
    if peer.is_loopback:
        return [None]
    matches = [(local, kind, name) for local, kind, name in _links() if peer in local.network]
    if not matches or matches[0][1] != "Ethernet":
        return [None]
    return [(name, str(local.ip)) for local, _, name in matches] + [None]


def wired_source(address):
    return any(kind == "Ethernet" and str(local.ip) == address for local, kind, _ in _links())


def undock_path(source, address):
    """Keep the same receiver if the handheld lost its own dock."""
    current = _links()
    if any(str(local.ip) == source and kind == "Ethernet" for local, kind, _ in current):
        return None
    peer = IPv4Address(address)
    for local, kind, name in current:
        if kind == "Wi-Fi" and peer != local.ip and peer in local.network:
            return name, str(local.ip)
    return None


def open_sender(target, path, timeout):
    if path is None:
        return socket.create_connection(target, timeout=timeout)
    name, source = path
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        if not _pin(sock, name):
            raise OSError("Could not bind controller socket to the selected interface")
        sock.bind((source, 0))
        sock.connect(target)
        return sock
    except BaseException:
        sock.close()
        raise


def addresses(receiver=None) -> list[dict]:
    """List current NICs and optionally pin a newly authenticated connection.

    Linux may route replies from a wired IP out over Wi-Fi. A binding on
    the accepted socket leaves discovery, Bluetooth and the wildcard listener
    untouched, and naturally follows DHCP and docking changes on reconnect.
    """
    current = receiver.getsockname()[0] if receiver is not None else None
    result = {}
    for local, route, name in _links():
        ip = str(local.ip)
        if ip in result:
            continue
        if ip == current and not _pin(receiver, name):
            route = "LAN"
        result[ip] = dict(address=ip, route=route)
    # Advertise a pre-capture retry only on the live Wi-Fi handshake. The
    # endpoint list used for phone pairing stays in its original format.
    if (result.get(current, {}).get("route") == "Wi-Fi" and
            any(item["route"] == "Ethernet" for item in result.values())):
        result[current]["reselect"] = True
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


def candidates(host: str, hints: list[dict], *, local_only=False) -> list[dict]:
    """Rank IPs only. The caller must still verify the pair's TLS identity."""
    host = host.strip()
    try:
        literal = IPv4Address(host)
    except ValueError:
        literal = None
    if literal and literal.is_loopback:
        # A local diagnostic must never fall back to a live paired device.
        return [dict(address=str(literal), route="LAN")]

    links = [local for local, _, _ in _links()]
    own = {local.ip for local in links}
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

    resolved = [literal] if literal else []
    if host and not literal:
        resolved = _resolve(host, .25 if routes else 2)
    for ip in resolved:
        if _usable(ip) and ip not in own:
            routes.setdefault(ip, "LAN")

    def shared(ip):
        return any(ip in local.network for local in links)

    def priority(ip):
        # A cached address on a previous network shouldn't delay the usable
        # Wi-Fi endpoint. Fresh DNS answers can reflect changed DHCP leases.
        return (not shared(ip), routes[ip] != "Ethernet", ip not in resolved,
                _PRIORITY[routes[ip]])

    return [dict(address=str(ip), route=routes[ip]) for ip in sorted(routes, key=priority)
            if not local_only or shared(ip)]


def new_ethernet(connected, hints, attempted):
    """Pick an untried local wired endpoint. Keep loopback diagnostics local."""
    if IPv4Address(connected).is_loopback:
        return None
    for item in candidates("", hints, local_only=True):
        if item["route"] == "Ethernet" and item["address"] not in attempted:
            return item
    return None
