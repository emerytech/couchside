# SPDX-License-Identifier: AGPL-3.0-only
"""Paired point-to-point Couchside controller transport, independent of Decky."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import select
import socket
import ssl
import struct
import subprocess
import tempfile
import time

from . import routes

PORT = 48762
FRAME = struct.Struct("!I38s")
ACK = struct.Struct("!III")
NEUTRAL = bytes(38)
WIFI_HZ = 500
BLUETOOTH_HZ = 125
TICK = 1 / WIFI_HZ
RELEASE = .120
TIMEOUT = .500
CONFIG = Path.home() / ".config/couchside/wifi-pad"
PROTOCOL = "couchside-wifi-pad/2"
LEGACY = "couchside-wifi-pad/1"


def identity(root):
    """Only certificates leave the device. Reinstallation reuses the same pair."""
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    key, cert = root / "private.key", root / "local.pem"
    if not key.exists() and not cert.exists():
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            subprocess.run(["openssl", "req", "-x509", "-newkey", "ec",
                            "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
                            "-keyout", tmp+"/key", "-out", tmp+"/cert", "-days", "1825",
                            "-subj", "/CN=Couchside Wi-Fi Pad",
                            "-addext", "basicConstraints=critical,CA:FALSE",
                            "-addext", "keyUsage=critical,digitalSignature"],
                           check=True, stderr=subprocess.PIPE)
            os.chmod(tmp+"/key", 0o600)
            os.replace(tmp+"/key", key)
            os.replace(tmp+"/cert", cert)
    if not key.is_file() or not cert.is_file():
        raise RuntimeError("Incomplete Wi-Fi Pad identity. Restore the key and certificate together.")
    return cert.read_bytes()


def _peers(root, server):
    # Keep the original peer.pem for existing installations. Only the receiver
    # can accept additional devices, each explicitly paired by phone or CLI.
    paths = [root/"peer.pem"]
    if server:
        paths.extend(sorted((root/"handhelds").glob("*.pem")))
    result = {}
    for path in paths:
        pem = path.read_bytes()
        der = ssl.PEM_cert_to_DER_cert(pem.decode("ascii"))
        address = root/"bluetooth" if path == paths[0] else path.with_suffix(".bluetooth")
        try:
            radio = address.read_text().strip().upper()
        except OSError:
            radio = ""
        result[der] = (hashlib.sha256(pem).hexdigest(), radio)
    return result


def context(root, server, peers=None):
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if server else ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    ctx.load_cert_chain(root/"local.pem", root/"private.key")
    for cert in peers if peers is not None else _peers(root, server):
        ctx.load_verify_locations(cadata=cert)
    ctx.set_alpn_protocols([PROTOCOL, LEGACY])
    if server:
        ctx.num_tickets = 0
    return ctx


def connect(raw, root, server, ctx, peers=None):
    raw.settimeout(3)
    if raw.family in (socket.AF_INET, socket.AF_INET6):
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    sock = ctx.wrap_socket(raw, server_side=server)
    try:
        if peers is None:
            peers = _peers(root, server)
        if sock.selected_alpn_protocol() not in (PROTOCOL, LEGACY) or sock.getpeercert(True) not in peers:
            raise ConnectionError("This device is not paired with Wi-Fi Pad")
        sock.settimeout(RELEASE)
        return sock
    except BaseException:
        sock.close()
        raise


def receive(sock, buf, fmt, wait):
    if not sock.pending() and not select.select([sock], [], [], max(0,wait))[0]:
        return None
    chunk = sock.recv(fmt.size-len(buf))
    if not chunk:
        raise ConnectionError("The other device disconnected")
    buf.extend(chunk)
    if len(buf) != fmt.size:
        return None
    data = fmt.unpack(buf)
    buf.clear()
    return data


def relay(sock, controller, stop):
    """Require in-order full states. Never expose a peer-supplied HID report."""
    buf, expected = bytearray(), 1
    last = time.monotonic()
    start, count = last, 0
    sock.sendall(b"R")
    while not stop.is_set():
        controller.pump()
        packet = receive(sock, buf, FRAME, .003)
        now = time.monotonic()
        # TCP can deliver a backlog of old presses when a stalled link recovers.
        # End the session at neutralization, even if a frame just arrived.
        if count and now - last > RELEASE:
            controller.send(NEUTRAL)
            raise TimeoutError("Input stalled. Reconnect to resume.")
        if now - last > TIMEOUT:
            raise TimeoutError("Input timed out")
        if packet:
            seq, state = packet
            if seq != expected:
                raise ValueError("Bad controller frame number")
            expected = (expected + 1) & 0xffffffff
            controller.send(state)
            count += 1
            if count == 1:
                start = now
            if count % 5000 == 0:
                print(f"Delivered {count} reports, {(count-1)/(now-start):.1f} Hz", flush=True)
            last = now
            sock.sendall(ACK.pack(seq, controller.handshakes, controller.heartbeats))


def _exact(sock, length):
    result = bytearray()
    while len(result) < length:
        data = sock.recv(length-len(result))
        if not data:
            raise ConnectionError("Incomplete route reply")
        result.extend(data)
    return bytes(result)


def read_hints(root):
    try:
        value = json.loads((root/"routes.json").read_bytes())
        if isinstance(value, list):
            return [x for x in value[:16] if isinstance(x, dict)
                    and isinstance(x.get("address"), str) and isinstance(x.get("route"), str)]
    except (OSError, ValueError):
        pass
    return []


def _route(sock, root, fallback):
    if sock.selected_alpn_protocol() == LEGACY:
        return fallback
    # Refresh the pinned peer's interface inventory after every successful
    # handshake. The next connection can recover a newly plugged-in cable.
    sock.sendall(b"Q")
    length, = struct.unpack("!H", _exact(sock, 2))
    if length > 4096:
        raise ValueError("Route reply too large")
    hints = json.loads(_exact(sock, length))
    if not isinstance(hints, list) or any(not isinstance(h, dict) for h in hints):
        raise ValueError("Invalid routes")
    if hints:
        try:
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
                out.write(json.dumps(hints).encode())
            os.replace(out.name, root/"routes.json")
        except OSError:
            pass  # Read-only config is fine, just keep the previous routes.
    for item in hints:
        if item.get("address") == sock.getpeername()[0]:
            return item.get("route", fallback)
    return fallback


def serve(listener, root, stop, factory, once=False, radio=None):
    listeners = [listener] if radio is None else [listener, radio]
    while not stop.is_set():
        ready, _, _ = select.select(listeners, [], [], .25)
        if not ready:
            continue
        incoming = ready[0]
        wireless = incoming is radio
        try:
            raw, addr = incoming.accept()
            with raw:
                peers = _peers(root, True)
                if wireless:
                    from . import bluetooth_link
                    if (not any(mac == addr[0].upper() for _, mac in peers.values())
                            or not bluetooth_link.available(addr[0])):
                        continue
                with connect(raw, root, True, context(root, True, peers), peers) as sock:
                    serial, mac = peers[sock.getpeercert(True)]
                    if wireless and mac != addr[0].upper():
                        raise ConnectionError("Bluetooth peer does not match its certificate")
                    sock.settimeout(10)
                    sock.sendall(b"P")
                    request = sock.recv(1)
                    if request == b"Q" and not wireless and sock.selected_alpn_protocol() == PROTOCOL:
                        hints = json.dumps(routes.addresses()[:16]).encode()
                        sock.sendall(struct.pack("!H", len(hints)) + hints)
                        request = sock.recv(1)
                    if request != b"S":
                        raise ValueError("Expected start of session")
                    sock.settimeout(RELEASE)
                    with factory(serial) as controller:
                        print("Connected", "Bluetooth" if wireless else sock.getsockname()[0],
                              controller.serial, flush=True)
                        try:
                            relay(sock, controller, stop)
                        finally:
                            print("Disconnected. Feature reads:", controller.handshakes,
                                  "host writes:", controller.heartbeats, flush=True)
        except (OSError, ValueError, RuntimeError) as exc:
            print("Controller link:", exc, flush=True)
        if once:
            return


def stream(sock, pad, stop, update, route="LAN"):
    sock.settimeout(3)
    sock.sendall(b"S")
    if sock.recv(1) != b"R":
        raise ConnectionError("Receiver could not create the controller. Check virtual input access on the Steam Machine.")
    sock.settimeout(RELEASE)
    tick = 1 / BLUETOOTH_HZ if route == "Bluetooth" else TICK
    seq, last_ack, buf = 0, 0, bytearray()
    window_start = next_send = time.monotonic()
    last_update, handshakes, heartbeats, window_count = 0, 0, 0, 0
    sent, rtt, hz = {}, None, 0.0
    while not stop.is_set():
        now = time.monotonic()
        if sent and now - next(iter(sent.values())) > TIMEOUT:
            raise TimeoutError("Steam Machine stopped acknowledging input")
        if now >= next_send:
            state = pad.read()
            if len(state) != 38:
                raise ValueError("Invalid controller state")
            seq = (seq + 1) & 0xffffffff
            sent[seq] = now
            sock.sendall(FRAME.pack(seq, state))
            # Absolute deadlines avoid accumulating scheduler jitter. Skip
            # missed periods rather than replay stale states in a burst.
            next_send = max(now + tick/2, next_send + tick)
            if now - window_start >= 1:
                hz = window_count / (now - window_start)
                window_start, window_count = now, 0
            window_count += 1
            if now - last_update >= .05:
                b, lx, ly, rx, ry, lt, rt = struct.unpack_from("<I4hBB", state)
                update(dict(phase="live", frames=seq, rtt_ms=rtt, handshakes=handshakes,
                            heartbeats=heartbeats, buttons=b, lx=lx, ly=ly, rx=rx, ry=ry,
                            lt=lt, rt=rt, route=route, hz=hz))
                last_update = now
        ack = receive(sock, buf, ACK, next_send - time.monotonic())
        if ack:
            n, handshakes, heartbeats = ack
            if n not in sent or n != (last_ack + 1) & 0xffffffff:
                raise ValueError("Invalid acknowledgement")
            last_ack = n
            sample = (time.monotonic() - sent.pop(n)) * 1000
            rtt = sample if rtt is None else .9*rtt + .1*sample


def _open(raw, root, ctx, route):
    with raw:
        sock = connect(raw, root, False, ctx)
        try:
            # With TLS 1.3 the first application byte also confirms the
            # server accepted our client certificate. Only then grab input.
            sock.settimeout(4)
            if sock.recv(1) != b"P":
                raise ConnectionError("Pairing was rejected")
            if route != "Bluetooth":
                route = _route(sock, root, route)
            return sock, route
        except BaseException:
            sock.close()
            raise


def bluetooth_address(root):
    try:
        return (root / "bluetooth").read_text().strip()
    except OSError:
        return ""


def dial(host, root, stop, port, transport):
    ctx = context(root, False)
    if transport == "bluetooth":
        from . import bluetooth_link
        raw = bluetooth_link.connect(bluetooth_address(root))
        return _open(raw, root, ctx, "Bluetooth")
    if transport != "wifi":
        raise ValueError("Unsupported transport")
    choices = routes.candidates(host, read_hints(root))
    if not choices:
        raise ConnectionError("No Steam Machine address found. Check the local network.")
    for i, item in enumerate(choices):
        if stop.is_set():
            raise ConnectionAbortedError("Connection cancelled")
        try:
            timeout = .45 if i+1 < len(choices) else 3
            raw = socket.create_connection((item["address"], port), timeout=timeout)
            return _open(raw, root, ctx, item["route"])
        except (OSError, ValueError):
            if i+1 == len(choices):
                raise


def send(host, root, stop, update, source, port=PORT, transport="wifi"):
    update(dict(phase="connecting"))
    sock, route = dial(host, root, stop, port, transport)
    with closing(sock):
        if stop.is_set():
            return
        update(dict(phase="capturing", route=route))
        with source() as pad:
            if not stop.is_set():
                stream(sock, pad, stop, update, route)
