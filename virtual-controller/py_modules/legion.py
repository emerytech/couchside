# SPDX-License-Identifier: AGPL-3.0-only
"""Handheld input capture for ReversePuck's 38-byte state format.

On SteamOS, Steam consumes InputPlumber's virtual Deck at the HID layer.
EVIOCGRAB on Steam's downstream Xbox pad cannot suppress that. A small,
independent process temporarily changes *only* the detected handheld's targets,
then restores them when the sender closes its pipe, crashes or stops polling.
No profile, device permissions or service configuration are written.
"""
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import struct
import subprocess
import sys
import threading
import time
from collections import deque
from contextlib import ExitStack, contextmanager, suppress

if __package__:
    from . import handheld
else:
    # The isolated -IB guard has no package context. Load only our adjacent
    # profile module, without searching the working directory or PYTHONPATH.
    import importlib.util
    _spec = importlib.util.spec_from_file_location(
        "handheld", Path(__file__).resolve().with_name("handheld.py"))
    handheld = importlib.util.module_from_spec(_spec)
    sys.modules[_spec.name] = handheld
    _spec.loader.exec_module(handheld)

_STATE = struct.Struct("<I4hBB4hHH6h")
_EVENT = struct.Struct("@llHHi")  # struct input_event on SteamOS x86-64
_EVIOCGRAB = 0x40044590
_EV_FF, _FF_RUMBLE = 0x15, 0x50
_EVIOCSFF, _EVIOCRMFF = 0x40304580, 0x40044581
# x86-64 struct ff_effect: type, id, replay length (ms), strong and weak.
_EFFECT = struct.Struct("=Hh6xH4xHH28x")
_RUMBLE_MS = 100
_STICKS = 0x8020
_KEYS = {
    # xpad and InputPlumber map X to BTN_NORTH, Y to BTN_WEST.
    0x130: 1, 0x131: 2, 0x133: 4, 0x134: 8,
    0x136: 0x80000, 0x137: 0x200,  # bumpers
    0x13A: 0x4000, 0x13B: 0x40,  # select, start (OpenPuck/triton.h)
    0x13C: 0x10000, 0x13D: 0x8000, 0x13E: 0x20,
    0x220: 0x2000, 0x221: 0x400, 0x222: 0x1000, 0x223: 0x800,
    0x224: 0x20000, 0x225: 0x80, 0x226: 0x40000, 0x227: 0x100,
    # InputPlumber's xbox-elite output uses BTN_TRIGGER_HAPPY5..8.
    0x2C4: 0x80, 0x2C5: 0x100, 0x2C6: 0x20000, 0x2C7: 0x40000,
}
_ELITE = (0x045E, 0x0B00, "Microsoft X-Box One Elite 2 pad")
_TOUCH = (0, 0xFFFF, "InputPlumber Touchpad")
_HID = Path("/sys/class/hidraw")
_COMPOSITE = "org.shadowblip.Input.CompositeDevice"
_IP = "org.shadowblip.InputPlumber"
_GAMEPADS = {"deck-uhid", "deck", "xb360", "gamepad", "xbox-elite", "xbox-series",
             "ds5", "ds5-edge", "ds5-usb", "ds5-edge-usb", "ds5-bt", "ds5-edge-bt", "hori-steam"}
# Verify the sources behind InputPlumber's named composite, not just a
# Microsoft VID shared by many unrelated physical and virtual controllers.
_GO2 = {(0x17EF, pid) for pid in (0x61EB, 0x61EC, 0x61ED)}
_SOURCES = {
    "go2": _GO2,
    "go": _GO2 | {(0x17EF, pid) for pid in (0x6182, 0x6183, 0x6184)},
    "gos": {(0x1A86, 0xE310), (0x1A86, 0xE311)},
    "ally": {(0x0B05, 0x1ABE)},
    "allyx": {(0x0B05, 0x1B4C)},
    "deck": {(0x28DE, 0x1205)},
}


class UserExit(Exception):
    """The player requested a clean return to the handheld."""


def _source_id(path):
    try:
        if re.fullmatch(r"/dev/hidraw[0-9]+", path):
            dev = _HID / Path(path).name / "device"
            if "/virtual/" not in str(dev.resolve(strict=True)):
                data = (dev / "uevent").read_text()
                match = re.search(r"^HID_ID=0003:([0-9A-Fa-f]+):([0-9A-Fa-f]+)$", data, re.M)
                if match:
                    return tuple(int(n, 16) for n in match.groups())
        elif re.fullmatch(r"/dev/input/event[0-9]+", path):
            dev = Path("/sys/class/input") / Path(path).name / "device"
            if "/virtual/" not in str(dev.resolve(strict=True)):
                return (int((dev / "id/vendor").read_text(), 16),
                        int((dev / "id/product").read_text(), 16))
    except (OSError, ValueError):
        pass
    return None


def _events():
    for entry in sorted(Path("/sys/class/input").glob("event[0-9]*")):
        dev = entry / "device"
        try:
            ident = (int((dev / "id/vendor").read_text(), 16),
                     int((dev / "id/product").read_text(), 16),
                     (dev / "name").read_text().strip())
            yield "/dev/input/" + entry.name, ident, str(dev.resolve(strict=True))
        except OSError:
            continue  # hotplug


def devices():
    """Use the D-Bus composite as a stable handle across output changes."""
    profile = handheld.detect()
    if profile is None:
        return []
    snapshot = _snapshot(profile)
    if snapshot:
        return [{"path": snapshot[1], "name": profile.name}]
    if profile.key == "deck":
        from . import deck
        return [dict(item, path="deck:" + item["path"]) for item in deck.devices()]
    return []


def _bus(*args):
    proc = subprocess.run(
        ["/usr/bin/busctl", "--system", "--allow-interactive-authorization=no",
         "--timeout=1s", "--json=short", *args],
        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=2,
    )
    if proc.returncode:
        raise RuntimeError("InputPlumber: " + proc.stderr.strip()[:200])
    return proc.stdout


def _props(owner, path, interface, *names):
    out = _bus("get-property", owner, path, interface, *names)
    return [json.loads(line)["data"] for line in out.splitlines()]


def _targets(owner, obj):
    paths, = _props(owner, obj, _COMPOSITE, "TargetDevices")
    return [_props(owner, path, "org.shadowblip.Input.Target", "DeviceType")[0]
            for path in paths]


def _snapshot(profile):
    # Pin calls to this daemon instance so a restarted service is left alone.
    dbus = ("call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus")
    if not json.loads(_bus(*dbus, "NameHasOwner", "s", _IP))["data"][0]:
        return None
    owner = json.loads(_bus(*dbus, "GetNameOwner", "s", _IP))["data"][0]
    matches = []
    for obj in _bus("tree", "--list", owner).splitlines():
        if not re.fullmatch(r"/org/shadowblip/InputPlumber/CompositeDevice[0-9]+", obj):
            continue
        name, sources, mode = _props(owner, obj, _COMPOSITE, "Name", "SourceDevicePaths",
                                     "InterceptMode")
        if name != profile.composite:
            continue
        verified = [s for s in sources if _source_id(s) in _SOURCES[profile.key]]
        targets = _targets(owner, obj)
        if (mode != 0 or not verified or len(targets) != len(set(targets))
                or len(_GAMEPADS.intersection(targets)) != 1
                or set(targets) - _GAMEPADS - {"keyboard", "mouse", "touchpad"}):
            raise RuntimeError(f"Check {profile.name} controller mode in InputPlumber")
        matches.append((owner, obj, verified, targets))
    if len(matches) > 1:
        raise RuntimeError(f"Multiple {profile.name} input devices are active")
    return matches[0] if matches else None


def _set_targets(owner, obj, targets):
    _bus("call", owner, obj, _COMPOSITE, "SetTargetDevices", "as", str(len(targets)), *targets)


def _wait_targets(owner, obj, expected):
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        try:
            if sorted(_targets(owner, obj)) == sorted(expected):
                return
        except RuntimeError:
            pass  # target objects can disappear between D-Bus calls
        time.sleep(0.04)
    raise RuntimeError("InputPlumber did not activate " + ", ".join(expected))


@contextmanager
def _temporary_targets(profile, snapshot):
    owner, obj, sources, saved = snapshot
    temporary = ["xbox-elite", "touchpad"] if profile.touchpad else ["xbox-elite"]
    if sorted(saved) == sorted(temporary):
        yield
        return
    try:
        _set_targets(owner, obj, temporary)
        _wait_targets(owner, obj, temporary)
        yield
    finally:
        # Never retarget another controller that inherited the same object path.
        for attempt in range(3):
            try:
                name, active = _props(owner, obj, _COMPOSITE, "Name", "SourceDevicePaths")
                if (name != profile.composite or not any(
                        _source_id(s) in _SOURCES[profile.key] for s in set(active).intersection(sources))):
                    raise RuntimeError("Handheld was disconnected during capture")
                current = _targets(owner, obj)
                if sorted(current) != sorted(saved):
                    if not set(current) <= set(temporary + saved):
                        raise RuntimeError("Another app changed the controller profile")
                    _set_targets(owner, obj, saved)
                    _wait_targets(owner, obj, saved)
                break
            except (RuntimeError, OSError, subprocess.TimeoutExpired):
                if attempt == 2:
                    raise
                time.sleep(0.12)


def _capture_paths(profile, saved, before):
    # InputPlumber 0.78 exposes the target type but no evdev path. Only
    # reuse an existing node when this composite already owns that target
    # and it has exactly one matching virtual device. New targets must be
    # new sysfs devices, even if Linux recycled an event number.
    events = list(_events())
    paths = []
    for kind, ident in (("xbox-elite", _ELITE), ("touchpad", _TOUCH)):
        if kind == "touchpad" and not profile.touchpad:
            paths.append(None)
            continue
        reuse = kind in saved
        candidates = [dev for dev, found, real in events
                      if found == ident and real.startswith("/sys/devices/virtual/input/")
                      and (real in before) == reuse]
        if len(candidates) > 1:
            raise RuntimeError(f"Multiple virtual {kind} devices. Disconnect other gamepads.")
        if not candidates or not os.access(candidates[0], os.R_OK):
            return None
        paths.append(candidates[0])
    return paths


@contextmanager
def _go2_target_lock():
    # Shared with the agent's post-resume recovery. Never unlink a lock
    # file on release, as another opener could then lock a different inode.
    uid = os.getuid()
    fd = os.open("/run/user/%d/couchside-go2-target.lock" % uid,
                 os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_RDWR, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_nlink != 1:
            raise RuntimeError("Cannot safely lock the Legion Go 2 controller")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Legion Go 2 controller is busy. Try again shortly.") from None
        yield
    finally:
        os.close(fd)


def _guard(path):
    # Steam can signal an entire game scope. Let the transaction finish
    # instead of interrupting SetTargetDevices or its rollback midway.
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    profile = handheld.detect()
    with ExitStack() as stack:
        if profile and profile.key == "go2":
            stack.enter_context(_go2_target_lock())
        snapshot = _snapshot(profile) if profile else None
        if not snapshot or snapshot[1] != path:
            raise RuntimeError("Selected handheld controller is unavailable")
        before = {real for _, _, real in _events()}
        stack.enter_context(_temporary_targets(profile, snapshot))
        deadline = time.monotonic() + 2
        while True:
            if stopping:
                return
            paths = _capture_paths(profile, snapshot[3], before)
            if paths:
                break
            if time.monotonic() > deadline:
                raise RuntimeError("InputPlumber did not expose readable controller outputs")
            time.sleep(0.04)
        print(json.dumps(paths), flush=True)
        # The pipe is private to the sender. Closing it or missing four
        # consecutive heartbeats returns control to the local Steam client.
        deadline = time.monotonic() + 4
        while not stopping and time.monotonic() < deadline:
            if select.select([0], [], [], 0.25)[0]:
                if not os.read(0, 128):
                    break
                deadline = time.monotonic() + 4


@contextmanager
def _watch(path):
    with subprocess.Popen(
        [sys.executable, "-IB", os.path.abspath(__file__), "--guard", path],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True,
    ) as child:
        ready = False
        try:
            if not select.select([child.stdout], [], [], 8)[0]:
                raise RuntimeError("Timed out preparing the handheld controller")
            result = json.loads(child.stdout.readline() or b'"InputPlumber guard exited"')
            if isinstance(result, str):
                raise RuntimeError(result)
            ready = True
            yield child, result
        finally:
            child.stdin.close()
            # Don't kill the guard on a slow restore. It owns the rollback.
            if child.wait() and ready:
                raise RuntimeError("Controller restore failed. Restart InputPlumber.")


def _get(fd, code, size):
    buf = bytearray(size)
    fcntl.ioctl(fd, 0x80004500 | (size << 16) | code, buf)
    return buf


class GamescopeFocus:
    """Require Gamescope's foreground app, exact X window and internal display."""
    _PROPS = ("GAMESCOPE_FOCUSED_APP", "GAMESCOPE_FOCUSED_WINDOW", "GAMESCOPE_DISPLAY_IS_EXTERNAL")

    def __init__(self, proc, app, xid):
        self.proc = proc
        self.expected = {name.encode(): f"{name}(CARDINAL) = {value}".encode()
                         for name, value in zip(self._PROPS, (app, xid, 0))}
        self.matched = set()
        self.pending = b""

    @classmethod
    def open(cls, xid):
        app = os.environ.get("SteamAppId", "")
        if (type(xid) is not int or not 0 < xid <= 0xffffffff or
                not re.fullmatch("[0-9]{1,10}", app) or not 0 < int(app) <= 0xffffffff):
            return None
        try:
            proc = subprocess.Popen(
                ["/usr/bin/xprop", "-display", ":0", "-spy", "-root", *cls._PROPS],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError:
            return None
        guard = cls(proc, int(app), xid)
        try:
            os.set_blocking(proc.stdout.fileno(), False)
        except OSError:
            guard.close()
            return None
        return guard

    def active(self):
        if self.proc is None or self.proc.poll() is not None:
            return False
        # Drain queued changes before trusting the snapshot. Even a short
        # overlay between polls must interrupt the previous touch gesture.
        interrupted = False
        for _ in range(4):
            try:
                data = os.read(self.proc.stdout.fileno(), 4096)
            except BlockingIOError:
                return not interrupted and not self.pending and self.matched == self.expected.keys()
            except OSError:
                data = b""
            if not data:
                self.matched.clear()
                return False
            *lines, self.pending = (self.pending + data).split(b"\n")
            if len(self.pending) > 256:
                self.matched.clear()
                self.pending = b""
                return False
            for line in lines:
                # Deleted properties are printed as "NAME:  not found."
                name = re.split(br"[(:]", line, maxsplit=1)[0]
                if name not in self.expected:
                    self.matched.clear()
                    interrupted = True
                elif line != self.expected[name]:
                    self.matched.discard(name)
                    interrupted = True
                else:
                    self.matched.add(name)
        return False  # Backlog. Yield to GTK and check again on the next tick.

    def close(self):
        proc, self.proc = self.proc, None
        if proc is None:
            return
        proc.stdout.close()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=.2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


class ThumbScreen:
    """Snapshot the built-in Go 2 panel when Gamescope merges thumbs into one mouse."""
    _PANEL = (0x27C6, 0x0133, "GXTP6933:00 27C6:0133")
    _PATH = re.compile(r"/sys/devices/platform/AMDI0010:[0-9]+/i2c-[0-9]+/i2c-GXTP6933:00/"
                       r"0018:27C6:0133\.[0-9a-fA-F]+/input/input[0-9]+")
    _SLOTS = struct.Struct("=I10i")  # EVIOCGMTSLOTS: axis followed by ten signed values
    _X, _Y, _ID = 0x35, 0x36, 0x39
    _WIDTH, _HEIGHT = 19200, 12000

    def __init__(self, fd):
        self.fd = fd

    @classmethod
    def open(cls):
        """Return None on any mismatch. The normal GTK input path remains available."""
        try:
            profile = handheld.detect()
            if not profile or profile.key != "go2":
                return None
            paths = [path for path, ident, real in _events()
                     if ident == cls._PANEL and cls._PATH.fullmatch(real)]
            if len(paths) != 1 or not re.fullmatch(r"/dev/input/event[0-9]+", paths[0]):
                return None
            with ExitStack() as cleanup:
                fd = os.open(paths[0], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
                cleanup.callback(os.close, fd)
                # Recheck the opened node in case Linux recycled its event number.
                bus, vendor, product, _ = struct.unpack("=4H", _get(fd, 2, 8))
                name = _get(fd, 6, 128).split(b"\0")[0].decode(errors="replace").strip()
                if bus != 0x18 or (vendor, product, name) != cls._PANEL:
                    return None
                if not _get(fd, 0x09, 4)[0] & 2:  # INPUT_PROP_DIRECT
                    return None
                axes = int.from_bytes(_get(fd, 0x23, 8), "little")  # EVIOCGBIT(EV_ABS)
                if not axes & (1 << cls._ID):
                    return None
                for code, limit in ((0x2F, 9), (cls._X, cls._WIDTH), (cls._Y, cls._HEIGHT)):
                    if struct.unpack_from("=ii", _get(fd, 0x40 + code, 24), 4) != (0, limit):
                        return None
                panel = cls(fd)
                panel._slots(cls._ID)  # Confirm that slot queries work without a grab.
                cleanup.pop_all()
                return panel
        except OSError:
            return None

    def _slots(self, code):
        if self.fd is None:
            raise OSError("Touchscreen closed")
        buf = bytearray(self._SLOTS.size)
        struct.pack_into("=I", buf, 0, code)
        fcntl.ioctl(self.fd, 0x8000450A | (len(buf) << 16), buf)
        return self._SLOTS.unpack(buf)[1:]

    def points(self):
        ids = self._slots(self._ID)
        if max(ids) < 0:
            return {}
        xs, ys = self._slots(self._X), self._slots(self._Y)
        after = self._slots(self._ID)
        # A slot can be released or reassigned between the coordinate queries.
        return {key: (x/self._WIDTH, y/self._HEIGHT)
                for key, x, y, final in zip(ids, xs, ys, after)
                if key == final and key >= 0 and 0 <= x <= self._WIDTH and 0 <= y <= self._HEIGHT}

    def close(self):
        if self.fd is not None:
            fd, self.fd = self.fd, None
            os.close(fd)


def _scale(axis, trigger=False):
    value, low, high = axis
    value = max(low, min(value, high))
    if trigger:
        return round((value - low) * 255 / (high - low))
    center = (low + high + 1) // 2
    if value <= center:
        return round((value - center) * 32768 / (center - low))
    return round((value - center) * 32767 / (high - center))


class _Evdev:
    def __init__(self, stack, path, touch=False):
        if not re.fullmatch(r"/dev/input/event[0-9]+", path):
            raise RuntimeError("Invalid input path")
        self.fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        stack.callback(os.close, self.fd)  # close releases EVIOCGRAB even on errors
        _, vendor, product, _ = struct.unpack("4H", _get(self.fd, 2, 8))
        name = _get(self.fd, 6, 128).split(b"\0")[0].decode(errors="replace").strip()
        ident = (vendor, product, name)
        if ident != (_TOUCH if touch else _ELITE):
            raise RuntimeError("Controller changed during connection")
        self.axes = {i: None for i in ((0, 1) if touch else (0, 1, 2, 3, 4, 5, 16, 17))}
        self.dropped = False
        self.view_presses = deque(maxlen=3)
        self.snapshot()
        fcntl.ioctl(self.fd, _EVIOCGRAB, 1)

    def snapshot(self):
        self.keys = int.from_bytes(_get(self.fd, 0x18, 96), "little")
        for code in self.axes:
            value, lo, hi, *_ = struct.unpack("6i", _get(self.fd, 0x40 + code, 24))
            if hi <= lo:
                raise RuntimeError("Invalid controller calibration")
            self.axes[code] = [value, lo, hi]

    def pump(self):
        for _ in range(8):
            try:
                data = os.read(self.fd, 64 * _EVENT.size)
            except BlockingIOError:
                return
            if not data or len(data) % _EVENT.size:
                raise RuntimeError("Controller disconnected")
            for sec, usec, kind, code, value in _EVENT.iter_unpack(data):
                if kind == 0 and code == 3:  # SYN_DROPPED
                    self.dropped = True
                    self.view_presses.clear()
                elif self.dropped:
                    if kind == code == 0:
                        self.snapshot()
                        self.dropped = False
                elif kind == 1:
                    # Count BTN_SELECT edges, not frames or autorepeat. A quick
                    # click can begin and end in the same evdev read.
                    if code == 0x13A and value == 1 and not (self.keys & (1 << code)):
                        self.view_presses.append(sec * 1000000 + usec)
                        if (len(self.view_presses) == 3 and
                                0 <= self.view_presses[-1] - self.view_presses[0] <= 900000):
                            raise UserExit("Stopped by triple-clicking View")
                    self.keys = self.keys | (1 << code) if value else self.keys & ~(1 << code)
                elif kind == 3 and code in self.axes:
                    self.axes[code][0] = value


def _encode(pad, touch):
    buttons = 0
    for code, mask in _KEYS.items():
        if pad.keys & (1 << code):
            buttons |= mask
    dx, dy = pad.axes[16][0], pad.axes[17][0]
    buttons |= 0x1000 if dx < 0 else 0x800 if dx > 0 else 0
    buttons |= 0x2000 if dy < 0 else 0x400 if dy > 0 else 0
    lx, ly, rx, ry = (_scale(pad.axes[i]) for i in (0, 1, 3, 4))
    lt, rt = (_scale(pad.axes[i], True) for i in (2, 5))
    if lt >= 250:
        buttons |= 0x08000000
    if rt >= 250:
        buttons |= 0x00800000
    x = y = pressure = 0
    if touch and touch.keys & (1 << 0x14A):  # BTN_TOUCH
        buttons |= 0x00200000
        x, y = _scale(touch.axes[0]), min(32767, -_scale(touch.axes[1]))
        pressure = 8192  # evdev target exposes contact but no force axis
    if touch and touch.keys & (1 << 0x110):  # BTN_LEFT
        buttons |= 0x00400000
        pressure = 32767
    return _STATE.pack(buttons, lx, min(32767, -ly), rx, min(32767, -ry),
                       lt, rt, 0, 0, x, y, 0, pressure, 0, 0, 0, 0, 0, 0)


class _Rumble:
    """One short, renewable effect. InputPlumber uploads can block, so keep
    them off the input thread and retain only the most recent motor state.
    """
    def __init__(self, path, captured):
        bits = _get(captured, 0x20 + _EV_FF, 16)
        if not int.from_bytes(bits, "little") & (1 << _FF_RUMBLE):
            raise OSError("Rumble unavailable")
        self.condition = threading.Condition()
        self.pending = None
        self.closed = False
        self.effect = -1
        self.thread = threading.Thread(target=self._run, daemon=True)
        # A separate file description lets capture release EVIOCGRAB even
        # if a driver stalls during cleanup. Never follow a recycled node.
        self.fd = os.open(path, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW)
        try:
            if not os.path.samestat(os.fstat(captured), os.fstat(self.fd)):
                raise OSError("Gamepad changed during connection")
            self.thread.start()
        except BaseException:
            os.close(self.fd)
            raise

    def set(self, strong, weak):
        with self.condition:
            if self.closed:
                return False
            self.pending = (time.monotonic(), (strong, weak))
            self.condition.notify()
            return True

    def close(self):
        with self.condition:
            self.closed = True
            self.condition.notify()
        self.thread.join(.2)

    def _play(self, value):
        event = _EVENT.pack(0, 0, _EV_FF, self.effect, value)
        if os.write(self.fd, event) != len(event):
            raise OSError("Incomplete rumble command")

    def _upload(self, levels):
        data = bytearray(_EFFECT.pack(_FF_RUMBLE, self.effect, _RUMBLE_MS, *levels))
        fcntl.ioctl(self.fd, _EVIOCSFF, data)
        self.effect = _EFFECT.unpack(data)[1]
        if self.effect < 0:
            raise OSError("No rumble effect slot available")

    def _run(self):
        previous, expires = None, None
        retried = False
        try:
            # Allocating the first InputPlumber effect on the Go 2 can
            # take 300–400 ms. Reserve it silently during connection so a
            # short first pulse needs only a fast in-place update.
            self._upload((0, 0))
            while True:
                with self.condition:
                    wait = None if expires is None else max(0, expires - time.monotonic())
                    self.condition.wait_for(lambda: self.closed or self.pending is not None, wait)
                    if self.closed:
                        return
                    received, levels = self.pending or (0, (0, 0))
                    self.pending = None
                if any(levels) and levels != previous:
                    self._upload(levels)
                    previous = levels
                # Coalesce once. If levels keep changing faster than the
                # driver uploads, play this fresh sample and catch up next.
                # Stops and disconnects always take priority.
                with self.condition:
                    if self.closed:
                        return
                    if self.pending is not None and any(levels):
                        if not any(self.pending[1]):
                            levels = (0, 0)
                        elif not retried:
                            retried = True
                            continue
                retried = False
                if any(levels) and time.monotonic() - received < .050:
                    self._play(1)
                    expires = received + _RUMBLE_MS / 1000
                elif expires is not None:
                    self._play(0)
                    expires = None
        except OSError:
            pass  # Loss of feedback must not interrupt gamepad capture.
        finally:
            self.closed = True
            if self.effect >= 0:
                with suppress(OSError):
                    self._play(0)
                with suppress(OSError):
                    fcntl.ioctl(self.fd, _EVIOCRMFF, self.effect)
            os.close(self.fd)


class Pad:
    def __init__(self, path):
        self.path = path
        self.stack = ExitStack()
        self.guard = self.touch = self.hold = self._rumble = None
        self.heartbeat = 0

    def __enter__(self):
        try:
            if self.path.startswith("deck:"):
                if self.path not in [d["path"] for d in devices()]:
                    raise RuntimeError("Selected Steam Deck controller is unavailable")
                from . import deck
                return self.stack.enter_context(deck.Pad(self.path[5:]))
            self.guard, (path, touch) = self.stack.enter_context(_watch(self.path))
            if touch:
                self.touch = _Evdev(self.stack, touch, touch=True)
            self.pad = _Evdev(self.stack, path)
            with suppress(OSError, RuntimeError):
                self._rumble = _Rumble(path, self.pad.fd)
                self.stack.callback(self._rumble.close)
            return self
        except BaseException:
            self.stack.close()
            raise

    def __exit__(self, *exc):
        self.stack.close()

    @property
    def rumble_available(self):
        return self._rumble is not None and not self._rumble.closed

    def rumble(self, strong, weak):
        return self.rumble_available and self._rumble.set(strong, weak)

    def read(self):
        now = time.monotonic()
        try:
            if self.guard:
                if self.guard.poll() is not None:
                    raise RuntimeError("InputPlumber guard stopped")
                if now >= self.heartbeat:
                    os.write(self.guard.stdin.fileno(), b".")
                    self.heartbeat = now + 1
            self.pad.pump()
            if self.touch:
                self.touch.pump()
        except OSError as exc:
            raise RuntimeError("Controller disconnected") from exc
        data = _encode(self.pad, self.touch)
        if int.from_bytes(data[:4], "little") & _STICKS == _STICKS:
            if self.hold is None:
                self.hold = now
            elif now - self.hold >= 2:
                raise UserExit("Stopped by holding L3 + R3")
        else:
            self.hold = None
        return data


if __name__ == "__main__" and sys.argv[1:2] == ["--guard"]:
    try:
        _guard(sys.argv[2])
    except Exception as exc:
        print(json.dumps(str(exc)), flush=True)
        sys.exit(1)
