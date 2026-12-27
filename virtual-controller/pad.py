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


def _receiver(root):
    if _output(root) == "standard":
        if not os.access("/dev/uinput", os.W_OK):
            raise SystemExit("Standard gamepad needs write access to /dev/uinput on this Steam Machine.")
        from py_modules.standard import Controller
    else:
        if not os.access("/dev/uhid", os.R_OK | os.W_OK):
            raise SystemExit("Wi-Fi Pad needs read/write access to /dev/uhid on this Steam Machine.")
        from py_modules.sc2 import Controller
    return Controller


class InteractivePad:
    """Merge local touchscreen gestures with the selected controller only."""

    def __init__(self, pad, surface):
        self.pad, self.surface = pad, surface

    def read(self):
        return self.surface.apply(self.pad.read())

    @property
    def rumble_available(self):
        return getattr(self.pad, "rumble_available", False)

    @property
    def rumble_enabled(self):
        return self.surface.rumble_enabled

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
                                           "neutral", "launch", "devices", "endpoints"])
    parser.add_argument("--config", type=Path, default=link.CONFIG)
    parser.add_argument("--host")
    parser.add_argument("--transport", choices=("wifi", "bluetooth"), default="wifi")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--seconds", type=int, choices=range(1,61), default=12)
    args = parser.parse_args()
    root = args.config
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
        factory = _receiver(root) if args.action == "receive" else CheckDevice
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
            link.serve(listener, root, stop, factory, once=args.once, radio=radio)
        return
    host = args.host or (root / "host").read_text().strip()
    if args.action == "neutral":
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
            link.send(host, root, cancel, update, source, transport=transport)
        except legion.UserExit:
            return
    launcher.run(host, start, bluetooth_available=bluetooth_link.available(link.bluetooth_address(root)),
                 handheld_name=profile.name if profile else None, output=_output(root))


if __name__ == "__main__":
    main()
