"""Launch a synthetic sender UI, or render a static frame with --png FILE."""
import argparse
import math
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from py_modules.launcher import _draw, run

HOST = "steam-machine.local"


def sample(t, route="Wi-Fi"):
    bluetooth = route == "Bluetooth"
    hz = 124.5 if bluetooth else 498.3
    return dict(phase="live", handshakes=6, heartbeats=2, frames=int(t*hz), rumble_available=True,
                route=route, hz=hz, rtt_ms=12.1 if bluetooth else 4.3,
                buttons=0x00200002, lx=int(31000*math.sin(t)), ly=int(31000*math.cos(t)),
                rpx=int(24000*math.sin(t/2)), rpy=int(24000*math.cos(t/2)),
                rp_pressure=8192, rt=202)


def demo(stop, update, transport, pads):
    t0 = time.monotonic()
    if stop.wait(0.8):
        return
    update(dict(phase="capturing"))
    if stop.wait(0.6):
        return
    while not stop.wait(0.01):
        update(sample(time.monotonic() - t0, "Bluetooth" if transport == "bluetooth" else "Wi-Fi"))


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--png")
    args.add_argument("--phase", default="live")
    args.add_argument("--route", choices=("Wi-Fi", "Bluetooth", "Ethernet", "LAN"), default="Wi-Fi")
    args.add_argument("--unpaired", action="store_true")
    args.add_argument("--handheld", default="Steam Deck OLED")
    args.add_argument("--unsupported", action="store_true")
    args.add_argument("--height", choices=(720, 800), type=int, default=720)
    opt = args.parse_args()
    model = None if opt.unsupported else opt.handheld
    if opt.png:
        try:
            import cairo
        except ImportError:
            import cairocffi as cairo
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1280, opt.height)
        state = sample(123.4, opt.route) if opt.phase == "live" else dict(
            phase=opt.phase, error="Could not reach the Steam Machine. Check your network and try again.")
        _draw(cairo.Context(surface), 1280, opt.height, HOST, state,
              transport="bluetooth" if opt.route == "Bluetooth" else "wifi",
              bluetooth_available=not opt.unpaired, handheld_name=model)
        surface.write_to_png(opt.png)
    else:
        run(HOST, demo, bluetooth_available=not opt.unpaired, handheld_name=model)
