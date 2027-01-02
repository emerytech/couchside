"""Steam controller management for authenticated Couchside phones.

Use only Steam's already-running local SharedJSContext. A phone receives
short-lived choices, never a controller handle, serial or debugger address.
The phone does not need to be a player. Its virtual Xbox pad is deliberately
indistinguishable here from other Xbox-compatible controllers.
"""

import asyncio
import base64
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import http.client
import itertools
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time


class Error(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


# No interpolation. Runtime.callFunctionOn receives only host-held values.
# Re-read the entire list and check each handle by direct lookup before acting.
# Player order takes zero-based XInput slots. The other APIs take handles.
_ADAPTER = r"""(async function(op, expected, a, b, expires) {
  const store = ControllerStore, input = SteamClient.Input;
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function describe(c) {
    if (!c || c.bRemoteDevice !== false) throw Error();
    const {nControllerIndex: handle, nXInputIndex: seat, unVendorID: vendor,
           unProductID: product, strSerialNumber: serial, unUniqueID: id = 0} = c;
    if (![handle, seat, vendor, product, id].every(integer) || seat > 3 ||
        typeof serial !== 'string' || serial.length > 256 || !(serial.trim() || id)) throw Error();
    return {handle, seat, vendor, product, serial, id,
            wireless:c.bWireless === true, noBT:c.bBluetooth === false};
  }
  function snapshot() {
    const list = store.GetControllers();
    if (!Array.isArray(list) || list.length > 4) throw Error();
    const pads = list.map(describe).sort((x, y) => x.handle - y.handle);
    for (const field of ['seat', 'handle', 'id', 'serial']) {
      const values = pads.map(p => p[field]).filter(v => field === 'seat' || field === 'handle' || v);
      if (new Set(values).size !== values.length) throw Error();
    }
    for (const p of pads)
      if (!same(p, describe(store.GetController(p.handle)))) throw Error();
    return pads;
  }
  const pads = snapshot();
  if (op === 'list') return {pads,
    identify:typeof input.IdentifyController === 'function',
    swap:typeof input.SwapControllerOrder === 'function',
    power:typeof input.TurnOffController === 'function'};
  const first = pads.find(p => p.seat === a);
  if (!first || !same(pads, expected) || !same(snapshot(), pads) || Date.now() >= expires) return false;
  if (op === 'power' || op === 'find') {
    if (first.vendor !== 0x28de || first.product !== 0x1302 || !first.wireless ||
        !first.noBT || !first.serial.trim() || /^FXA99602/i.test(first.serial)) return false;
  }
  if (op === 'identify' || op === 'find')
    return (await input.IdentifyController(first.handle)) !== false && same(snapshot(), pads);
  let goal;
  if (op === 'power') {
    goal = pads.filter(p => p !== first);
    if ((await input.TurnOffController(first.handle)) === false) return false;
  } else if (op === 'swap' && a !== b && pads.some(p => p.seat === b)) {
    goal = pads.map(p => ({...p, seat:p.seat === a ? b : p.seat === b ? a : p.seat}));
    if ((await input.SwapControllerOrder(a, b)) === false) return false;
  } else return false;
  // Observe asynchronous changes, never issue the command a second time.
  for (let i=0; i<30; ++i) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const now = snapshot();
    if (same(now, goal)) return true;
    if (!same(now, pads)) return false;
  }
  return false;
})"""

# Only recognized Microsoft gamepads. In particular, a wireless adapter
# or a TV tuner with the same vendor ID does not identify a controller.
_XBOX_PADS = frozenset({0x028e, 0x02d1, 0x02dd, 0x02e0, 0x02e3, 0x02ea, 0x02fd, 0x0b00, 0x0b12})
_HOST = "127.0.0.1"
_PORT = 8080
_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
_UNAVAILABLE = "Steam controller management is unavailable on this computer."
_REFRESH = "Check the controllers in Steam and refresh the list."


def _require(ok):
    if not ok:
        raise ValueError()


def _target():
    # HTTPConnection uses neither proxy settings nor redirects.
    conn = http.client.HTTPConnection(_HOST, _PORT, timeout=.65)
    try:
        conn.request("GET", "/json")
        with conn.getresponse() as reply:
            _require(reply.status == 200)
            raw = reply.read(2_000_001)
            _require(len(raw) <= 2_000_000)
            tabs = json.loads(raw)
            _require(isinstance(tabs, list))
            tab, = [t for t in tabs if isinstance(t, dict) and t.get("title") == "SharedJSContext"]
            match = re.fullmatch(r"ws://(?:127\.0\.0\.1|localhost):8080(/devtools/page/[a-zA-Z0-9_-]{1,128})",
                                 tab["webSocketDebuggerUrl"])
            _require(match)
            return match[1]
    finally:
        conn.close()


async def _upgrade(reader, writer, path):
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    request = (f"GET {path} HTTP/1.1\r\nHost: {_HOST}:{_PORT}\r\n"
               "Connection: Upgrade\r\nUpgrade: websocket\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
    writer.write(request.encode("ascii"))
    await writer.drain()
    header = await reader.readuntil(b"\r\n\r\n")
    status, _, fields = header.partition(b"\r\n")
    _require(status.split()[:2] == [b"HTTP/1.1", b"101"])
    expected = base64.b64encode(hashlib.sha1((key + _GUID).encode("ascii")).digest())
    values = [line.partition(b":")[2].strip() for line in fields.splitlines()
              if line.lower().startswith(b"sec-websocket-accept:")]
    _require(values == [expected])


async def _call(reader, writer, seq, method, **params):
    data = json.dumps(dict(id=seq, method="Runtime." + method, params=params)).encode()
    mask = os.urandom(4)
    length = len(data)
    header = bytes((0x81, 0x80 | length)) if length < 126 else b"\x81\xfe" + length.to_bytes(2, "big")
    writer.write(header + mask + bytes(v ^ mask[i % 4] for i, v in enumerate(data)))
    await writer.drain()
    for _ in range(16):
        opcode, n = await reader.readexactly(2)
        _require(opcode in (0x81, 0x89, 0x8a) and n < 128)
        if n >= 126:
            n = int.from_bytes(await reader.readexactly(2 if n == 126 else 8), "big")
        _require(n <= 65536)
        payload = await reader.readexactly(n)
        if opcode != 0x81:
            continue
        msg = json.loads(payload)
        if msg.get("id") == seq:
            _require("error" not in msg and "exceptionDetails" not in msg["result"])
            return msg["result"]["result"]
    raise ValueError()


async def _invoke(path, op, expected, a, b, deadline):
    reader, writer = await asyncio.open_connection(_HOST, _PORT, limit=16384)
    try:
        await _upgrade(reader, writer, path)
        obj = await _call(reader, writer, 1, "evaluate", expression=_ADAPTER, timeout=1000)
        _require(obj.get("type") == "function")
        # Don't let a stalled Steam session execute a queued command later.
        remaining = min(.45, deadline - time.monotonic())
        _require(remaining > 0)
        args = [op, expected, a, b, int((time.time() + remaining) * 1000)]
        result = await _call(reader, writer, 2, "callFunctionOn", objectId=obj["objectId"],
                             functionDeclaration="function(...args){return this(...args)}",
                             arguments=[{"value": v} for v in args], awaitPromise=True, returnByValue=True)
        return result["value"]
    finally:
        writer.close()


def _steam(path, op, expected=None, a=None, b=None, deadline=float("inf")):
    async def run():
        return await asyncio.wait_for(_invoke(path, op, expected, a, b, deadline), 2.8)
    return asyncio.run(run())


def _virtual_serials():
    found = set()
    for hid in Path("/sys/bus/hid/devices").glob("0005:28DE:1303.*"):
        try:
            if not hid.resolve().is_relative_to("/sys/devices/virtual/misc/uhid"):
                continue
            fields = dict(line.split("=", 1) for line in (hid / "uevent").read_text().splitlines() if "=" in line)
            if fields.get("HID_PHYS") == "couchside-wifi-pad/input0" and fields.get("HID_UNIQ"):
                found.add(fields["HID_UNIQ"])
        except OSError:
            continue
    return found


@dataclass(frozen=True)
class _Menu:
    deadline: float
    path: str
    pads: list
    choices: dict
    signals: int = 0
    ready: float = 0.0


# The phone requests each pulse. A stopped or disconnected client leaves no job.
_FIND_LIMIT = 5
_FIND_SECONDS = 10
_FIND_INTERVAL = 1.75  # Allow modest jitter around the client's two-second timer.
_lock = threading.Lock()
_menus = {}


@contextmanager
def _access(owner):
    if not isinstance(owner, str) or not re.fullmatch("[0-9a-f]{64}", owner):
        raise Error(403, "Use a paired phone.")
    if not _lock.acquire(blocking=False):
        raise Error(409, "Controller management is busy. Refresh the list.")
    try:
        for name, menu in list(_menus.items()):
            if menu.deadline <= time.monotonic():
                del _menus[name]
        yield
    finally:
        _lock.release()


def roster(owner):
    """Replace this phone's choices with a fresh, host-local snapshot."""
    with _access(owner):
        _menus.pop(owner, None)
        if len(_menus) >= 64:
            raise Error(409, _REFRESH)
        try:
            path = _target()
            result = _steam(path, "list")
            pads = result["pads"]
            _require(isinstance(pads, list) and len(pads) <= 4)
            virtual = _virtual_serials()
            choices, rows, swaps = {}, [], []

            def issue(op, a, b=None):
                token = secrets.token_hex(16)
                choices[token] = op, a, b
                return token

            for p in sorted(pads, key=lambda item: item["seat"]):
                seat = p["seat"]
                _require(type(seat) is int and 0 <= seat < 4 and seat + 1 not in [r["player"] for r in rows])
                model = p["vendor"], p["product"]
                serial = p["serial"]
                kind = "other"
                power = find = ""
                if model in ((0x28de, 0x1302), (0x28de, 0x1303)):
                    if serial in virtual:
                        kind = "portal"
                    elif not serial.upper().startswith("FXA99602"):
                        kind = "steam"
                        if (model[1] == 0x1302 and serial.strip()
                                and p["wireless"] is True and p["noBT"] is True):
                            if result["power"] is True:
                                power = issue("power", seat)
                            if result["identify"] is True:
                                find = issue("find", seat)
                elif model[0] == 0x045e and model[1] in _XBOX_PADS:
                    kind = "xbox"
                # Steam accepts Identify on the virtual pad, but Portal has no
                # return path for it. Also cover a disappearing UHID device.
                virtual_pad = kind == "portal" or (
                    model[0] == 0x28de and serial.upper().startswith("FXA99602"))
                identify = issue("identify", seat) if result["identify"] is True and not virtual_pad else ""
                rows.append(dict(player=seat + 1, kind=kind, identify=identify, power=power, find=find))
            if result["swap"] is True:
                for first, second in itertools.combinations(rows, 2):
                    a, b = first["player"], second["player"]
                    swaps.append(dict(a=a, b=b, token=issue("swap", a - 1, b - 1)))
            _menus[owner] = _Menu(time.monotonic() + 30, path, pads, choices)
            return dict(rows=rows, swaps=swaps)
        except Exception:
            raise Error(503, _UNAVAILABLE) from None


def perform(owner, action, token):
    """Consume the menu once, even for an interrupted or unverified operation."""
    with _access(owner):
        now = time.monotonic()
        menu = _menus.pop(owner, None)
        if (action not in ("identify", "find", "power", "swap") or not isinstance(token, str)
                or not re.fullmatch("[0-9a-f]{32}", token)):
            raise Error(400, "Invalid controller choice.")
        if not menu or token not in menu.choices:
            raise Error(409, _REFRESH)
        op, a, b = menu.choices[token]
        if action != op or now < menu.ready:
            raise Error(409, _REFRESH)
        if op in ("swap", "power"):
            _menus.clear()
        else:
            # A different phone may take over, never interleave two searches.
            for name, pending in list(_menus.items()):
                if pending.signals:
                    del _menus[name]
        deadline = menu.deadline
        if op == "find" and not menu.signals:
            deadline = now + _FIND_SECONDS
        try:
            # The first pulse must still meet the original roster's expiry.
            limit = min(deadline, menu.deadline)
            _require(_target() == menu.path and time.monotonic() < limit)
            if op in ("power", "find"):
                target, = [p for p in menu.pads if p["seat"] == a]
                _require(target["serial"] not in _virtual_serials())
            _require(_steam(menu.path, op, menu.pads, a, b, limit) is True)
        except Exception:
            raise Error(409, _REFRESH) from None
        if op == "find":
            # Retain the original identity and order. No list refresh, retries,
            # or deadline extension between pulses, even if a controller moves.
            successor = ""
            ready = now + _FIND_INTERVAL
            if menu.signals + 1 < _FIND_LIMIT and max(ready, time.monotonic()) < deadline:
                successor = secrets.token_hex(16)
                _menus[owner] = _Menu(deadline, menu.path, menu.pads, {successor: (op, a, b)},
                                      menu.signals + 1, ready)
            return {"ok": True, "next": successor}
        return {"ok": True}
