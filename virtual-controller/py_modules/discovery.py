# SPDX-License-Identifier: AGPL-3.0-only
"""Find nearby Couchside agents. A discovery result never grants trust."""
import asyncio
from dataclasses import dataclass
from http.client import HTTPException, parse_headers
from io import BytesIO
from ipaddress import IPv4Address, IPv4Network
import json
import re
import socket

from . import routes

_PORT = 8787
_PROBE = b"COUCHSIDE_DISCOVER?"
_PRIVATE = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
_LIMIT = 16
_MAX_BYTES = 4096


@dataclass(frozen=True)
class Target:
    name: str
    ip: str
    port: int  # HTTPS only
    fp: str


def _interfaces():
    # routes._links excludes VPNs and bridges and orders Ethernet before Wi-Fi.
    return [(nic, name) for nic, _, name in routes._links()
            if nic.network.prefixlen <= 30 and any(nic.network.subnet_of(n) for n in _PRIVATE)]


def _peer(ip, nic, own):
    return (ip in nic.network and ip not in own and
            ip not in (nic.network.network_address, nic.network.broadcast_address))


def _metadata(data, key):
    if not isinstance(data, dict):
        return None
    name = data.get(key)
    version = data.get("version")
    port = data.get("tls_port")
    fp = data.get("tls_fp")
    if (isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?", name)
            and isinstance(version, str) and re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,6}){2}", version)
            and type(port) is int and 1 <= port <= 65535 and port != _PORT
            and isinstance(fp, str) and re.fullmatch("[a-fA-F0-9]{64}", fp)):
        return name.lower(), version, port, fp.lower()
    return None


async def _broadcast(nic, device, own):
    """Accept replies only from local sources on the probe port. Ignore advertised IPs."""
    found = {}
    loop = asyncio.get_running_loop()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.setblocking(False)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            routes._pin(sock, device)
            sock.bind((str(nic.ip), 0))
            for wait in (.35, .55):
                try:
                    async with asyncio.timeout(wait):
                        await loop.sock_sendto(sock, _PROBE, (str(nic.network.broadcast_address), _PORT))
                        for _ in range(32):
                            raw, (ip, port) = await loop.sock_recvfrom(sock, 2049)
                            if port != _PORT or len(raw) > 2048 or not _peer(IPv4Address(ip), nic, own):
                                continue
                            try:
                                advert = json.loads(raw)
                            except (ValueError, RecursionError):
                                continue
                            meta = _metadata(advert, "name")
                            if (meta and advert.get("couchside") is True and
                                    type(advert.get("port")) is int and advert["port"] == _PORT):
                                found.setdefault(ip, meta)
                                if len(found) >= _LIMIT:
                                    return found
                except TimeoutError:
                    continue
    except OSError:
        pass  # e.g. the dock was disconnected during discovery
    return found


async def _ping(ip, source):
    """Read the agent's fixed-size JSON reply, without redirects, proxies or credentials."""
    reader, writer = await asyncio.open_connection(ip, _PORT, family=socket.AF_INET,
                                                   local_addr=(source, 0), limit=_MAX_BYTES)
    try:
        writer.write(f"GET /api/ping HTTP/1.1\r\nHost: {ip}:{_PORT}\r\nConnection: close\r\n\r\n".encode())
        await writer.drain()
        header = await reader.readuntil(b"\r\n\r\n")
        status, rest = header.split(b"\r\n", 1)
        if status.split()[:2] != [b"HTTP/1.1", b"200"]:
            return None
        headers = parse_headers(BytesIO(rest))
        sizes = headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in headers or headers.get_content_type() != "application/json"
                or len(sizes) != 1 or not re.fullmatch("[0-9]{1,4}", sizes[0])
                or int(sizes[0]) > _MAX_BYTES):
            return None
        return json.loads(await reader.readexactly(int(sizes[0])))
    finally:
        writer.close()


async def _check(ip, source, advert=None):
    try:
        async with asyncio.timeout(1.2):
            data = await _ping(ip, source)
    except (OSError, ValueError, HTTPException, EOFError, asyncio.LimitOverrunError, RecursionError):
        return None
    meta = _metadata(data, "host")
    if (not meta or (advert is not None and meta != advert)
            or data.get("app") != "couchside-agent" or data.get("ok") is not True
            or data.get("ip") != ip or type(data.get("controller_pairing")) is not int
            or data["controller_pairing"] != 1):
        return None
    host, _, port, fp = meta
    name = re.sub("[-_]+", " ", host).title()[:42].strip()
    return Target(name, ip, port, fp)


async def _discover(links):
    own = {nic.ip for nic, _ in links}
    replies = await asyncio.gather(*(_broadcast(nic, name, own) for nic, name in links[:4]))
    # gather preserves interface order, even if Wi-Fi answers first. Only the
    # authenticated pairing card can tell us which *receiver* interface is wired.
    jobs = [(ip, str(nic.ip), meta) for (nic, _), answers in zip(links, replies)
            for ip, meta in answers.items()]
    targets = {}
    for pc in await asyncio.gather(*(_check(*job) for job in jobs[:_LIMIT])):
        if pc:
            targets.setdefault(pc.fp, pc)
    return sorted(targets.values(), key=lambda pc: (pc.name, pc.ip))


def discover() -> list[Target]:
    """Probe connected private LANs once. Call from the launcher's background worker."""
    return asyncio.run(_discover(_interfaces()))


def manual(ip: str) -> Target:
    """Probe a single local IPv4 literal when broadcasts are filtered."""
    if not isinstance(ip, str):
        raise ValueError("Enter the PC's local IPv4 address.")
    try:
        peer = IPv4Address(ip.strip())
    except ValueError:
        raise ValueError("Enter the PC's local IPv4 address.") from None
    links = _interfaces()
    own = {nic.ip for nic, _ in links}
    sources = [str(nic.ip) for nic, _ in links if _peer(peer, nic, own)]
    if not sources:
        raise ValueError("Enter another PC's address on this home network.")
    for source in sources[:2]:
        pc = asyncio.run(_check(str(peer), source))
        if pc:
            return pc
    raise ValueError("No compatible receiver found. Check the PC's address and update Couchside.")
