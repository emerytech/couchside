"""Time-limited receiver diagnostic. Sends only centered, released controls."""
import time
from pathlib import Path
from py_modules.sc2 import Controller

def probe(seconds=15):
    with Controller("Couchside neutral probe") as pad:
        print("Neutral probe", pad.serial, flush=True)
        start = time.monotonic()
        prev = None
        while time.monotonic() < start + seconds:
            pad.pump()
            pad.send(bytes(38))
            status = (pad.started, pad.handshakes, pad.heartbeats)
            if prev != status:
                print("Started, feature reads, lizard-off writes:", *status, flush=True)
                prev = status
            time.sleep(.004)
    print("Controller removed.")

if __name__ == "__main__":
    probe()
