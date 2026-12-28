#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Couchside Virtual Controller for SteamOS."""
import argparse
from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import signal
import socket
import sys
import tempfile
import threading
import time

from py_modules import link, bluetooth_link, routes, handheld


def _output(root):
    """Only an explicit local choice may enable the standard gamepad."""
    try:
        with (root / "output").open("rb") as config:
            selected = config.read(10)
    except FileNotFoundError:
        return "steam"
    if selected in (b"standard", b"standard\n"):
        return "standard"
    if selected in (b"steam", b"steam\n"):
        return "steam"
    raise SystemExit("Invalid controller output. Choose steam or standard.")


def _receiver(root, *, wait_for_seat=False):
    if _output(root) == "standard":
        if not os.access("/dev/uinput", os.W_OK):
            raise SystemExit("Standard gamepad needs write access to /dev/uinput on this Steam Machine.")
        from py_modules.standard import Controller
    else:
        # At Bazzite login the user manager may start before udev assigns
        # the active seat. Wait briefly without opening a network listener.
        retries = 120 if wait_for_seat and handheld.system_id() == "bazzite" else 0
        while not os.access("/dev/uhid", os.R_OK | os.W_OK):
            if not retries:
                raise SystemExit("Wi-Fi Pad needs read/write access to /dev/uhid on this Steam Machine.")
            retries -= 1
            time.sleep(.25)
        from py_modules.sc2 import Controller
    return Controller


def _keyboard(root, serial):
    """Gamepad pairing by itself never grants permission to type."""
    permission = root / "keyboard-peer"
    def allowed():
        try:
            return (permission.is_file() and not permission.is_symlink()
                    and permission.read_bytes() == (serial + "\n").encode("ascii"))
        except OSError:
            return False

    if not allowed():
        return None
    from py_modules.standard import Keyboard
    return Keyboard(allowed)


def _allow_keyboard(root, fingerprint):
    allowed = {serial for serial, _ in link._peers(root, True).values()}
    if fingerprint not in allowed:
        raise SystemExit("Choose a paired handheld's certificate fingerprint.")
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as out:
        out.write((fingerprint + "\n").encode("ascii"))
    os.replace(out.name, root / "keyboard-peer")


class InteractivePad:
    """Merge local touchscreen gestures with the selected controller only."""

    def __init__(self, pad, surface):
        self.pad, self.surface = pad, surface

    def read(self):
        return self.surface.apply(self.pad.read())

    def take_key(self):
        return self.surface.take_key()

    def discard_keys(self):
        self.surface.keys.clear()

    @property
    def rumble_available(self):
        return getattr(self.pad, "rumble_available", False)

    @property
    def rumble_percent(self):
        if not getattr(self.surface, "rumble_enabled", True):
            return 0
        return getattr(self.surface, "rumble_percent", 100)

    def rumble(self, strong, weak):
        self.pad.rumble(strong, weak)


class CheckDevice:
    """Neutral-only network check. Never opens /dev/uhid or grabs input."""
    handshakes = heartbeats = 0
    serial = "network-check"

    def __init__(self, *_):
        self.count = 0

    def __enter__(self):
        return self

    def __exit__(self, *args):
        print("Neutral frames:", self.count, flush=True)

    def pump(self):
        pass

    def send(self, state):
        if state != link.NEUTRAL:
            raise ValueError("Expected neutral input only")
        self.count += 1

    def read(self):
        self.count += 1
        return link.NEUTRAL


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["identity", "receive", "check-server",
                                           "neutral", "launch", "devices", "endpoints",
                                           "allow-keyboard", "disable-keyboard"])
    parser.add_argument("--peer", help="SHA-256 of the paired handheld's local.pem")
    parser.add_argument("--config", type=Path, default=link.CONFIG)
    parser.add_argument("--host")
    parser.add_argument("--transport", choices=("wifi", "bluetooth"), default="wifi")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--seconds", type=int, choices=range(1,61), default=12)
    args = parser.parse_args()
    root = args.config
    if args.action == "allow-keyboard":
        _allow_keyboard(root, args.peer)
        return
    if args.action == "disable-keyboard":
        (root / "keyboard-peer").unlink(missing_ok=True)
        return
    if args.action == "endpoints":
        print(json.dumps(dict(routes=routes.addresses(), bluetooth=bluetooth_link.local_address())))
        return
    if args.action == "identity":
        sys.stdout.buffer.write(link.identity(root))
        return
    if args.action == "devices":
        from py_modules import legion
        profile = handheld.detect()
        print(json.dumps(dict(model=profile.name if profile else None,
                              devices=legion.devices() if profile else [])))
        return
    stop = threading.Event()
    if args.action in ("receive", "check-server"):
        factory = _receiver(root, wait_for_seat=not args.once) if args.action == "receive" else CheckDevice
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: stop.set())
        with ExitStack() as stack:
            listener = stack.enter_context(socket.create_server(("0.0.0.0", link.PORT), backlog=2))
            print("Listening on TCP", link.PORT, flush=True)
            radio = None
            if args.action == "receive":
                try:
                    radio = stack.enter_context(bluetooth_link.listen())
                    print("Listening on Bluetooth RFCOMM", bluetooth_link.CHANNEL, flush=True)
                except OSError as exc:
                    print("Bluetooth unavailable:", exc, flush=True)
            keys = (lambda serial: _keyboard(root, serial)) if args.action == "receive" else None
            link.serve(listener, root, stop, factory, once=args.once, radio=radio, keyboard_factory=keys)
        return
    if args.action == "neutral":
        host = args.host or (root / "host").read_text().strip()
        started = None
        latest = {}
        def report(state):
            nonlocal started
            latest.update(state)
            if state.get("phase") != "live":
                return
            if started is None:
                started = time.monotonic()
            if time.monotonic() - started >= args.seconds:
                stop.set()
        link.send(host, root, stop, report, CheckDevice, transport=args.transport)
        print(latest)
        if latest.get("rtt_ms") is None:
            raise SystemExit("No receiver acknowledgements")
        return

    from py_modules import launcher, legion
    profile = handheld.detect()
    choices = None
    # Previously released agents omit new modules when installing the tarball.
    # Command-line host overrides retain the original single-pair semantics.
    if not args.host and (Path(__file__).parent/"py_modules/receivers.py").is_file():
        from py_modules.receivers import Choices
        choices = Choices(root)
        host = choices.current.host if choices.items else ""
    else:
        host = args.host or (root / "host").read_text().strip()

    def start(cancel, update, transport, surface):
        if profile is None or handheld.detect() != profile:
            raise RuntimeError("Unrecognized handheld. No controls have been captured.")

        @contextmanager
        def source():
            pads = legion.devices()
            if not pads:
                raise RuntimeError(f"No built-in controls found for {profile.name}. Check the controller connection.")
            if len(pads) != 1:
                raise RuntimeError("Multiple built-in controllers detected. Disconnect extra controllers first.")
            update(dict(device=profile.name))
            with legion.Pad(pads[0]["path"]) as pad:
                yield InteractivePad(pad, surface)

        try:
            if choices:
                choices.validate()
                pc = choices.current
                link.send(pc.host, pc.folder, cancel, update, source, transport=transport, identity_root=root)
            else:
                link.send(host, root, cancel, update, source, transport=transport)
        except legion.UserExit:
            return
    selected = choices.current.folder if choices and choices.items else root
    launcher.run(host, start, bluetooth_available=bluetooth_link.available(link.bluetooth_address(selected)),
                 handheld_name=profile.name if profile else None, output=_output(selected), choices=choices)


if __name__ == "__main__":
    main()
