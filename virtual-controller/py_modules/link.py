# SPDX-License-Identifier: AGPL-3.0-only
"""Paired point-to-point Couchside controller transport, independent of Decky."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, suppress
import hashlib
import inspect
from ipaddress import IPv4Address, IPv4Network
import json
import os
from pathlib import Path
import select
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import time

from . import routes

PORT = 48762
FRAME = struct.Struct("!I38s")
# Echo the last host acknowledgement sampled before reading this input.
# The receiver can discard a TCP backlog after a scan without clock sync.
ECHO_FRAME = struct.Struct("!II38s")
ACK = struct.Struct("!III")
# Negotiated separately so older builds, standard gamepads and diagnostics
# keep the original ACK. Only bounded motor strengths travel back to the pad.
MOTOR_ACK = struct.Struct("!IIIHH")
# Only after a paired receiver accepts keyboard input. A tap is a single
# character, never a raw HID code, modifier mask or persistent key state.
KEY_FRAME = struct.Struct("!IIB38s")
KEY_ACK = struct.Struct("!IIIHHB")  # Motors (or zeros), keyboard still available.
KEY_TICK = .050
KEY_FRESH = .080
NEUTRAL = bytes(38)
WIFI_HZ = 500
BLUETOOTH_HZ = 125
TICK = 1 / WIFI_HZ
RELEASE = .120
TIMEOUT = .500
CONFIG = Path.home().resolve() / ".config/couchside/wifi-pad"
PROTOCOL = "couchside-wifi-pad/5"
V4 = "couchside-wifi-pad/4"
V3 = "couchside-wifi-pad/3"
V2 = "couchside-wifi-pad/2"
LEGACY = "couchside-wifi-pad/1"
PROTOCOLS = (PROTOCOL, V4, V3, V2, LEGACY)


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


def context(root, server, peers=None, *, identity_root=None):
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if server else ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    # A handheld shares its own identity across PCs, never a receiver pin.
    own = identity_root or root
    ctx.load_cert_chain(own/"local.pem", own/"private.key")
    for cert in peers if peers is not None else _peers(root, server):
        ctx.load_verify_locations(cadata=cert)
    ctx.set_alpn_protocols(list(PROTOCOLS))
    if server:
        ctx.num_tickets = 0
    return ctx


def connect(raw, root, server, ctx, peers=None, timeout=3):
    raw.settimeout(timeout)
    if raw.family in (socket.AF_INET, socket.AF_INET6):
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    sock = ctx.wrap_socket(raw, server_side=server)
    try:
        if peers is None:
            peers = _peers(root, server)
        if sock.selected_alpn_protocol() not in PROTOCOLS or sock.getpeercert(True) not in peers:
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


def _valid_tap(code):
    # Backspace, Tab, Enter, Escape, four arrows and printable US ASCII.
    return type(code) is int and (code in (8, 9, 13) or 27 <= code <= 126)


def relay(sock, controller, stop, *, echo=False, motors=False, keyboard=None):
    """Require in-order full states. Never expose a peer-supplied HID report."""
    buf, expected = bytearray(), 1
    last = time.monotonic()
    start, count = last, 0
    paused = False
    challenge, issued = None, 0.
    feedback = getattr(controller, "rumble_state", None) if motors else None
    # A fixed-size ring timestamps ACKs in the receiver's own clock. A key
    # must echo a recent actual ACK even on Bluetooth or right after a stall.
    keyed = keyboard is not None
    frame = KEY_FRAME if keyed else ECHO_FRAME if echo else FRAME
    if keyed:
        recent = [(None, 0.)] * 128
        budget, previous = 2., last  # Allow two adjacent taps across network jitter.
        sock.sendall(b"B" if feedback else b"K")
    else:
        sock.sendall(b"V" if feedback else b"R")

    def acknowledge(seq, stalled=False):
        if keyed:
            recent[seq % len(recent)] = (seq, now)
            levels = feedback() if feedback and not stalled else (0, 0)
            sock.sendall(KEY_ACK.pack(seq, controller.handshakes, controller.heartbeats,
                                      *levels, keyboard is not None))
        elif feedback:
            levels = (0, 0) if stalled else feedback()
            sock.sendall(MOTOR_ACK.pack(seq, controller.handshakes, controller.heartbeats, *levels))
        else:
            sock.sendall(ACK.pack(seq, controller.handshakes, controller.heartbeats))

    while not stop.is_set():
        controller.pump()
        packet = receive(sock, buf, frame, .003)
        now = time.monotonic()
        # TCP can deliver a backlog of old presses when a stalled link recovers.
        # Neutralize at the original deadline, even if a frame just arrived.
        if count and not paused and now - last > RELEASE:
            controller.send(NEUTRAL)
            if not echo:
                raise TimeoutError("Input stalled. Reconnect to resume.")
            paused = True
            challenge = None
        if now - last > TIMEOUT:
            raise TimeoutError("Input timed out")
        if packet:
            seq, state = packet[0], packet[-1]
            if seq != expected:
                raise ValueError("Bad controller frame number")
            expected = (expected + 1) & 0xffffffff
            if paused:
                # Only accept samples taken after a post-stall ACK went
                # back to the handheld. Expire the challenge if the radio
                # stalls again. Sequence arithmetic also handles uint32 wrap.
                if challenge is None or now - issued > RELEASE:
                    challenge, issued = seq, now
                age = (seq - packet[1]) & 0xffffffff
                if not 0 < age <= ((seq - challenge) & 0xffffffff):
                    acknowledge(seq, stalled=True)
                    continue
                paused = False
            controller.send(state)
            if keyboard is not None and packet[2] and _valid_tap(packet[2]) and not stop.is_set():
                ack, stamp = recent[packet[1] % len(recent)]
                budget = min(2., budget + (now - previous) / KEY_TICK)
                previous = now
                if ack == packet[1] and now - stamp < KEY_FRESH and budget >= 1:
                    budget -= 1
                    try:
                        keyboard.tap(packet[2])
                    except (OSError, RuntimeError, ValueError):
                        # Keep framing and controller feedback alive. Do not
                        # retry a possibly delivered tap or log its contents.
                        keyboard = None
            count += 1
            if count == 1:
                start = now
            if count % 5000 == 0:
                print(f"Delivered {count} reports, {(count-1)/(now-start):.1f} Hz", flush=True)
            last = now
            acknowledge(seq)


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


def _route(sock, root, *, remember=True):
    if sock.selected_alpn_protocol() == LEGACY:
        return "LAN", []
    # Refresh the pinned peer's interface inventory after every successful
    # handshake. The next connection can recover a newly plugged-in cable.
    sock.sendall(b"Q")
    length, = struct.unpack("!H", _exact(sock, 2))
    if length > 4096:
        raise ValueError("Route reply too large")
    hints = json.loads(_exact(sock, length))
    if not isinstance(hints, list) or len(hints) > 16 or any(not isinstance(h, dict) for h in hints):
        raise ValueError("Invalid routes")
    address = sock.getpeername()[0]
    current = next((item for item in hints if item.get("address") == address), {})
    route = current.get("route")
    # Only a new receiver can hand off this handshake without creating a
    # controller. Never trust a cached redirect flag on a later connection.
    retry = current.pop("reselect", False) is True and route == "Wi-Fi"
    if hints and remember:
        try:
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
                out.write(json.dumps(hints).encode())
            os.replace(out.name, root/"routes.json")
        except OSError:
            pass  # Read-only config is fine, just keep the previous routes.
    if route not in ("Ethernet", "Wi-Fi"):
        route = "LAN"
    return route, hints if retry else []


def serve(listener, root, stop, factory, once=False, radio=None, keyboard_factory=None):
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
                    # Resolve from the local destination address, never a
                    # peer-supplied device name. No network queries per frame.
                    endpoints = [] if wireless else routes.addresses(sock)[:16]
                    # If an interface dies right after binding, don't block
                    # the next (Wi-Fi) dial for the full capture timeout.
                    version = sock.selected_alpn_protocol()
                    modern = not wireless and version != LEGACY
                    sock.settimeout(1 if modern else 10)
                    sock.sendall(b"P")
                    request = sock.recv(1)
                    if not request:
                        # The phone's connectivity check stops here, before
                        # requesting capture, a controller or a keyboard.
                        if once:
                            return
                        continue
                    if request == b"Q" and modern:
                        hints = json.dumps(endpoints).encode()
                        sock.sendall(struct.pack("!H", len(hints)) + hints)
                        sock.settimeout(10)
                        request = sock.recv(1)
                        if request == b"E" and any(item.get("reselect") for item in endpoints):
                            # Reselect before capture. No input has been sent.
                            continue
                    # K requests a keyboard, B requests both keyboard and
                    # vibration. Each capability may be declined separately.
                    keys = version == PROTOCOL and request in (b"K", b"B")
                    motors = (keys and request == b"B") or (version in (PROTOCOL, V4) and request == b"V")
                    echo = not wireless and (keys or motors or
                                              (version in (PROTOCOL, V4, V3) and request == b"F"))
                    if request != b"S" and not echo and not motors and not keys:
                        raise ValueError("Expected start of session")
                    sock.settimeout(RELEASE)
                    with factory(serial) as controller, ExitStack() as outputs:
                        keyboard = None
                        if keys and keyboard_factory is not None and controller.serial != "network-check":
                            with suppress(OSError, RuntimeError, ValueError):
                                target = keyboard_factory(serial)
                                if target is not None:
                                    keyboard = outputs.enter_context(target)
                        print("Connected", "Bluetooth" if wireless else sock.getsockname()[0],
                              controller.serial, flush=True)
                        try:
                            relay(sock, controller, stop, echo=echo, motors=motors, keyboard=keyboard)
                        finally:
                            print("Disconnected. Feature reads:", controller.handshakes,
                                  "host writes:", controller.heartbeats, flush=True)
        except (OSError, ValueError, RuntimeError) as exc:
            print("Controller link:", exc, flush=True)
        if once:
            return


def _visual_input(state):
    """Decode the controls for the local diagram, leaving the IMU tail out."""
    (buttons, lx, ly, rx, ry, lt, rt, lpx, lpy, rpx, rpy,
     lp_pressure, rp_pressure) = struct.unpack_from("<I4hBB4hHH", state)
    return dict(buttons=buttons, lx=lx, ly=ly, rx=rx, ry=ry, lt=lt, rt=rt,
                lpx=lpx, lpy=lpy, rpx=rpx, rpy=rpy,
                lp_pressure=lp_pressure, rp_pressure=rp_pressure)


def stream(sock, pad, stop, update, route="LAN", *, start_timeout=3):
    sock.settimeout(start_timeout)
    version = sock.selected_alpn_protocol()
    echo = route != "Bluetooth" and version in (PROTOCOL, V4, V3)
    request = version in (PROTOCOL, V4) and getattr(pad, "rumble_available", False) is True
    # Require an explicit method, not a dynamic __getattr__ proxy.
    take_key = None
    if version == PROTOCOL and inspect.getattr_static(pad, "take_key", None) is not None:
        if callable(pad.take_key):
            take_key = pad.take_key
    if take_key is not None:
        sock.sendall(b"B" if request else b"K")
    else:
        sock.sendall(b"V" if request else b"F" if echo else b"S")
    response = sock.recv(1)
    motors = response in (b"B", b"V")
    keys = response in (b"B", b"K")
    if (response not in (b"R", b"V", b"B", b"K") or (motors and not request)
            or (keys and take_key is None)):
        raise ConnectionError("Receiver could not create the controller. Check virtual input access on the Steam Machine.")
    sock.settimeout(RELEASE)
    try:
        _samples(sock, pad, stop, update, route, echo, motors, take_key if keys else None)
    finally:
        # Includes user exit, capture failure and handoff to another socket.
        if motors:
            pad.rumble(0, 0)


def _rumble_percent(pad):
    if not getattr(pad, "rumble_enabled", True):
        return 0
    percent = getattr(pad, "rumble_percent", 100)
    return max(0, min(100, percent)) if isinstance(percent, int) else 100


def _samples(sock, pad, stop, update, route, echo, motors, take_key=None):
    keyboard_available = take_key is not None
    discard = getattr(pad, "discard_keys", None) if keyboard_available else None
    ack_format = KEY_ACK if keyboard_available else MOTOR_ACK if motors else ACK
    next_key, fresh_until = 0., 0.
    playing, refreshed = (0, 0), 0.
    applied_percent = None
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
            if take_key is not None:
                code = 0
                if now >= fresh_until and discard is not None:
                    discard()
                elif keyboard_available and next_key <= now < fresh_until and not stop.is_set():
                    tap = take_key()
                    if _valid_tap(tap):
                        code = tap
                        next_key = now + KEY_TICK
                sock.sendall(KEY_FRAME.pack(seq, last_ack, code, state))
            else:
                sock.sendall(ECHO_FRAME.pack(seq, last_ack, state) if echo else FRAME.pack(seq, state))
            # Absolute deadlines avoid accumulating scheduler jitter. Skip
            # missed periods rather than replay stale states in a burst.
            next_send = max(now + tick/2, next_send + tick)
            if now - window_start >= 1:
                hz = window_count / (now - window_start)
                window_start, window_count = now, 0
            window_count += 1
            if now - last_update >= .05:
                update(dict(phase="live", frames=seq, rtt_ms=rtt, handshakes=handshakes,
                            rumble_available=motors and pad.rumble_available,
                            keyboard_available=keyboard_available,
                            heartbeats=heartbeats, route=route, hz=hz, **_visual_input(state)))
                last_update = now
        ack = receive(sock, buf, ack_format, next_send - time.monotonic())
        if ack:
            n, handshakes, heartbeats = ack[:3]
            if n not in sent or n != (last_ack + 1) & 0xffffffff:
                raise ValueError("Invalid acknowledgement")
            last_ack = n
            now = time.monotonic()
            sent_at = sent.pop(n)
            sample = (now - sent_at) * 1000
            rtt = sample if rtt is None else .9*rtt + .1*sample
            if keyboard_available:
                keyboard_available = ack[-1] == 1
                if discard is not None and (not keyboard_available or now >= fresh_until):
                    discard()
                fresh_until = sent_at + KEY_FRESH
            if motors:
                # Never replay a backlog after a radio stall. Coalesce rapid
                # changes and renew sustained effects, but never delay stops.
                percent = _rumble_percent(pad)
                if sample < 80 and not stop.is_set() and percent:
                    # ACK levels are unsigned 16-bit values. Scale locally so
                    # changing the menu never changes the negotiated protocol.
                    levels = ((ack[3] * percent + 50) // 100, (ack[4] * percent + 50) // 100)
                else:
                    levels = (0, 0)
                if levels == (0, 0):
                    if playing != levels:
                        pad.rumble(0, 0)
                        playing = levels
                elif (playing == (0, 0) or percent != applied_percent or now - refreshed >= .045 or
                      (levels != playing and now - refreshed >= .012)):
                    pad.rumble(*levels)
                    playing, refreshed, applied_percent = levels, now, percent
        elif motors and playing != (0, 0) and not _rumble_percent(pad):
            # A local mute must take effect even while waiting for the host.
            pad.rumble(0, 0)
            playing = (0, 0)


def _open(raw, root, ctx, route, *, alternate=False, remember=True):
    with raw:
        sock = connect(raw, root, False, ctx, timeout=1 if alternate else 3)
        try:
            # With TLS 1.3 the first application byte also confirms the
            # server accepted our client certificate. Only then grab input.
            sock.settimeout(1 if alternate else 4)
            if sock.recv(1) != b"P":
                raise ConnectionError("Pairing was rejected")
            if route == "Bluetooth":
                return sock, route, []
            return sock, *_route(sock, root, remember=remember)
        except BaseException:
            sock.close()
            raise


def verify_receiver(root, *, identity_root=None):
    """Confirm both pins and the receiver's LAN listener without starting play."""
    networks = tuple(IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
    host = (root/"host").read_text().strip()
    ctx = context(root, False, identity_root=identity_root)
    deadline = time.monotonic() + 6
    for item in routes.candidates(host, read_hints(root)):
        ip = IPv4Address(item["address"])
        if not any(ip in net for net in networks):
            continue
        for path in routes.sender_paths(str(ip)):
            if time.monotonic() >= deadline:
                raise TimeoutError("Receiver check timed out")
            try:
                with routes.open_sender((str(ip), PORT), path, .65) as raw, \
                        connect(raw, root, False, ctx, timeout=1) as sock:
                    sock.settimeout(1)
                    if sock.recv(1) == b"P":
                        return
            except OSError:
                continue
    raise ConnectionError("No paired receiver answered")


def bluetooth_address(root):
    try:
        return (root / "bluetooth").read_text().strip()
    except OSError:
        return ""


def dial(host, root, stop, port, transport, *, identity_root=None):
    ctx = context(root, False, identity_root=identity_root)
    if transport == "bluetooth":
        from . import bluetooth_link
        raw = bluetooth_link.connect(bluetooth_address(root))
        sock, route, _ = _open(raw, root, ctx, "Bluetooth")
        return sock, route
    if transport != "wifi":
        raise ValueError("Unsupported transport")
    choices = routes.candidates(host, read_hints(root))
    if not choices:
        raise ConnectionError("No Steam Machine address found. Check the local network.")
    attempted = set()
    reselected = False
    while choices:
        if stop.is_set():
            raise ConnectionAbortedError("Connection cancelled")
        item = choices.pop(0)
        attempted.add(item["address"])
        # Exhaust the handheld's paths to the wired receiver before trying
        # a different receiver address.
        paths = routes.sender_paths(item["address"])
        for i, path in enumerate(paths):
            if stop.is_set():
                raise ConnectionAbortedError("Connection cancelled")
            alternate = bool(choices) or i+1 < len(paths)
            try:
                raw = routes.open_sender((item["address"], port), path, .45 if alternate else 3)
                sock, route, fresh = _open(raw, root, ctx, item["route"], alternate=alternate)
                break
            except (OSError, ValueError):
                if not alternate:
                    raise
        else:
            continue
        if fresh and not reselected:
            # A dock may have appeared since pairing. Give a newly discovered
            # wired address one try, then go straight back to this known-good
            # connection. Do all this before grabbing the handheld controls.
            wired = routes.new_ethernet(item["address"], fresh, attempted)
            if wired:
                reselected = True
                with sock, suppress(OSError):
                    sock.sendall(b"E")
                choices[:0] = [wired, item]
                continue
        return sock, route


def _wifi_peer(root, port, old_address, dock, *, identity_root=None):
    """Authenticate one local Wi-Fi endpoint. Only the owner can start input."""
    deadline = time.monotonic() + .85
    ctx = context(root, False, identity_root=identity_root)
    if dock:
        path = routes.undock_path(dock, old_address)
        if path:
            # The handheld lost the cable. Its paired receiver can still
            # be wired, even if it has no wireless interface at all.
            try:
                raw = routes.open_sender((old_address, port), path, .4)
                sock, route, _ = _open(raw, root, ctx, "LAN", alternate=True, remember=False)
                return sock, route
            except (OSError, ValueError):
                # Both cables may have been unplugged. Try the receiver's radio.
                pass
    for peer in routes.candidates("", read_hints(root), local_only=True):
        if peer["route"] != "Wi-Fi" or peer["address"] == old_address:
            continue
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            raw = socket.create_connection((peer["address"], port), timeout=min(.4, remaining))
            sock, route, _ = _open(raw, root, ctx, "Wi-Fi", alternate=True, remember=False)
        except (OSError, ValueError):
            continue
        if route == "Wi-Fi":
            return sock, route
        sock.close()
    raise ConnectionError("No paired Wi-Fi receiver available.")


def _switch_to_wifi(root, port, address, dock, pad, stop, update, *, identity_root=None):
    """One bounded attempt within this capture. Never grab controls again."""
    update(dict(phase="switching", route="Wi-Fi", keyboard_available=False, **_visual_input(NEUTRAL)))
    # Handshake off the input thread. Poll and discard controls during the
    # gap so the guards and escape gestures stay live even on a dead network.
    # Keep all TLS I/O for the replacement socket on its new thread. On
    # SteamOS a read there can otherwise inherit the old stream's EPIPE
    # when we switch back to the thread that lost its Ethernet connection.
    ready, proceed = threading.Event(), threading.Event()
    allowed = False

    def reconnect():
        sock, route = _wifi_peer(root, port, address, dock, identity_root=identity_root)
        with closing(sock):
            ready.set()
            proceed.wait()
            if allowed and not stop.is_set():
                stream(sock, pad, stop, update, route, start_timeout=.35)

    pool = ThreadPoolExecutor(max_workers=1)
    future = pool.submit(reconnect)
    pool.shutdown(wait=False)
    deadline = time.monotonic() + .85
    try:
        while not ready.wait(.008):
            if stop.is_set():
                return
            if future.done():
                return future.result()
            pad.read()
            if time.monotonic() >= deadline:
                raise TimeoutError
        # Only one thread may read the pad. A late or cancelled handshake
        # only closes its socket, and cannot start a receiver or grab input.
        allowed = not stop.is_set() and time.monotonic() < deadline
        if not allowed and not stop.is_set():
            raise TimeoutError
    finally:
        proceed.set()
    future.result()


def send(host, root, stop, update, source, port=PORT, transport="wifi", *, identity_root=None):
    update(dict(phase="connecting"))
    sock, route = dial(host, root, stop, port, transport, identity_root=identity_root)
    with closing(sock):
        if stop.is_set():
            return
        address, dock = sock.getpeername()[0], None
        if transport == "wifi" and not address.startswith("127."):
            local = sock.getsockname()[0]
            if routes.wired_source(local):
                dock = local
        if stop.is_set():
            return
        update(dict(phase="capturing", route=route))
        with source() as pad:
            if stop.is_set():
                return
            live = False

            def report(state):
                nonlocal live
                live = state.get("rtt_ms") is not None
                update(state)

            try:
                stream(sock, pad, stop, report, route)
            except OSError:
                if stop.is_set():
                    return
                if not live or (route != "Ethernet" and not dock) or address.startswith("127."):
                    raise
                sock.close()
                try:
                    _switch_to_wifi(root, port, address, dock, pad, stop, update, identity_root=identity_root)
                except OSError as exc:
                    if not stop.is_set():
                        raise ConnectionError("Lost the connection to the Steam Machine. "
                                              "Check your network and try again.") from exc
