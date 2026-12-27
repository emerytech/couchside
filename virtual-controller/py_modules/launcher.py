# SPDX-License-Identifier: AGPL-3.0-only
"""Couchside Virtual Controller. The launcher and Steam capsule share one drawing."""
import math
from pathlib import Path
import signal
import threading

NAVY, DEEP, CARD = "0b1220", "070d18", "141f33"
INK, MUTED, GREEN, BLUE = "edf4ff", "a7b8d0", "34d399", "76bcff"
BORDER, RED = "2c415c", "ff928e"
TITLE = "Couchside Virtual Controller"
ACTION = (64, 408, 404, 78)
CLOSE = (1090, 28, 130, 58)
WIFI = (698, 28, 148, 58)
BLUETOOTH = (852, 28, 194, 58)
TRANSPORTS = {WIFI: "wifi", BLUETOOTH: "bluetooth"}


def _layout(width, height):
    scale = min(width / 1280, height / 720)
    return scale, (width - 1280 * scale) / 2, (height - 720 * scale) / 2


class _Canvas:
    def __init__(self, context):
        self.c = context

    def ink(self, color):
        self.c.set_source_rgb(*(n / 255 for n in bytes.fromhex(color)))

    def finish(self, fill, line=None, weight=1):
        if fill:
            self.ink(fill)
            if not line:
                self.c.fill()
                return
            self.c.fill_preserve()
        self.ink(line)
        self.c.set_line_width(weight)
        self.c.stroke()

    def box(self, x, y, w, h, radius, fill, line=None, weight=1):
        c = self.c
        c.new_path()
        r = min(radius, w / 2, h / 2)
        for i, (cx, cy) in enumerate(((x+w-r, y+r), (x+w-r, y+h-r),
                                      (x+r, y+h-r), (x+r, y+r))):
            c.arc(cx, cy, r, (i-1) * math.pi / 2, i * math.pi / 2)
        c.close_path()
        self.finish(fill, line, weight)

    def circle(self, x, y, r, fill, line=None, weight=1):
        self.c.new_path()
        self.c.arc(x, y, r, 0, math.tau)
        self.finish(fill, line, weight)

    def path(self, points, fill=None, line=None, weight=1):
        c = self.c
        c.new_path()
        c.move_to(*points[0])
        for p in points[1:]:
            (c.line_to if len(p) == 2 else c.curve_to)(*p)
        if fill:
            c.close_path()
        self.finish(fill, line, weight)

    def text(self, x, y, s, size, fill=INK, *, center=False, bold=False, limit=1200, mono=False):
        c = self.c
        c.select_font_face("monospace" if mono else "sans-serif", 0, int(bold))
        c.set_font_size(size)
        s = str(s).replace("\0", "")[:180]
        if c.text_extents(s)[4] > limit:
            # Hostnames and SteamOS error messages can be long.
            a, b = 0, len(s)
            while a < b:
                m = (a+b+1)//2
                if c.text_extents(s[:m] + "…")[4] <= limit:
                    a = m
                else:
                    b = m-1
            s = s[:a] + "…"
        w = c.text_extents(s)[4]
        c.move_to(x - w/2 if center else x, y + size*.35)
        self.ink(fill)
        c.show_text(s)
        return w

    def mark(self, x, y, w):
        """Couchside mark, cropped to the visible bounds of brand/svg/mark.svg."""
        c = self.c
        c.save()
        c.translate(x, y)
        c.scale(w/636, w/636)
        c.translate(-194, -504)
        for part in ((194, 440, 92, 290, 42), (738, 440, 92, 290, 42),
                     (294, 370, 436, 230, 40), (294, 608, 214, 122, 26),
                     (516, 608, 214, 122, 26)):
            self.box(*part, "ffffff")
        self.circle(806, 318, 40, GREEN)
        c.restore()


def _gamepad(d, state, *, poster=False):
    """Draw a 660 × 420 pad. All highlights come from the state sent to the host."""
    c = d.c
    c.save()
    c.set_line_cap(1)
    c.set_line_join(1)
    keys = state.get("buttons", 0)
    shell, rim, grip = ("60e5b3", "b4ffe0", "21b78d") if poster else ("243a54", "63859d", "192b42")
    seam = "168571" if poster else "0f2035"
    lip = "167463" if poster else "112237"
    outer = "051020"
    cap = "263b52"
    for x, hand, bumper in ((113, "L", 0x80000), (411, "R", 0x200)):
        pull = max(0, min(255, state.get(hand.lower()+"t", 0)))
        d.box(x+15, 9, 106, 60, 21, CARD, rim, 3)
        d.box(x+26, 19, 84, 8, 4, BORDER)
        if pull:
            d.box(x+26, 19, 84*pull/255, 8, 4, GREEN)
        if not poster:
            d.text(x+68, 41, hand+"T", 16, GREEN if pull else MUTED, center=True, bold=True)
        pressed = keys & bumper
        d.box(x, 54, 136, 51, 18, GREEN if pressed else "17283e", rim, 3)
        if not poster:
            d.text(x+68, 70, hand+"B", 17, DEEP if pressed else INK, center=True, bold=True)

    shell_path = [(330, 88), (170, 88), (108, 88, 84, 106, 63, 161),
                  (42, 218, 17, 307, 14, 350), (10, 396, 44, 415, 80, 400),
                  (107, 389, 146, 331, 187, 295), (207, 277, 226, 277, 244, 277),
                  (416, 277), (434, 277, 453, 277, 473, 295),
                  (514, 331, 553, 389, 580, 400), (616, 415, 650, 396, 646, 350),
                  (643, 307, 618, 218, 597, 161), (576, 106, 552, 88, 490, 88)]
    c.save()
    c.translate(0, 8)
    d.path(shell_path, lip, outer, 8)
    c.restore()
    d.path(shell_path, shell, rim, 3)
    for mirror in (False, True):
        c.save()
        if mirror:
            c.translate(660, 0)
            c.scale(-1, 1)
        d.path([(202, 284), (153, 280, 91, 254, 67, 206), (45, 275, 25, 330, 25, 356),
                (25, 393, 54, 407, 84, 385), (112, 364, 156, 304, 202, 284)], grip)
        d.path([(65, 205), (88, 254, 148, 277, 202, 284)], line=seam, weight=3)
        for i in range(5):
            d.path([(49+i*4, 353-i*15), (73+i*10, 339-i*15)], line=seam, weight=4)
        c.restore()

    # Thumb rings are fixed. The cap follows the stick within the ring.
    for x, y, hand, bit in ((151, 176, "l", 0x8000), (417, 252, "r", 0x20)):
        pressed = keys & bit
        dx = max(-1, min(1, state.get(hand+"x", 0)/32768))
        dy = max(-1, min(1, -state.get(hand+"y", 0)/32768))
        unit = 17 / max(1, math.hypot(dx, dy))
        d.circle(x, y, 59, lip)
        d.circle(x, y, 54, outer, GREEN if pressed else seam, 3)
        x, y = x + dx*unit, y + dy*unit
        d.circle(x, y, 36, GREEN if pressed else cap, INK if pressed else BLUE, 3)
        d.circle(x, y, 27, None, "17765a" if pressed else "48617b", 2)
        if not poster:
            d.text(x, y, hand.upper(), 16, DEEP if pressed else INK, center=True, bold=True)

    d.circle(243, 252, 57, lip)
    d.circle(243, 252, 52, outer)
    d.box(228, 206, 30, 92, 6, cap)
    d.box(197, 237, 92, 30, 6, cap)
    for i, direction in enumerate((0x2000, 0x800, 0x400, 0x1000)):
        c.save()
        c.translate(243, 252)
        c.rotate(i * math.pi / 2)
        if keys & direction:
            d.box(-14, -46, 28, 33, 5, GREEN)
        d.path([(-7, -28), (0, -35), (7, -28)], line=DEEP if keys & direction else INK, weight=3)
        c.restore()

    for dx, dy, label, mask, tint in ((0, 1, "A", 1, "56e9a6"), (1, 0, "B", 2, "ff948d"),
                                      (-1, 0, "X", 4, "77c4ff"), (0, -1, "Y", 8, "ffce70")):
        x, y = 510+dx*42, 175+dy*42
        pressed = keys & mask
        d.circle(x, y+2, 27, outer)
        d.circle(x, y, 23, tint if pressed else CARD, tint if pressed else "3a5068", 2)
        d.text(x, y, label, 21, DEEP if pressed else tint, center=True, bold=True)

    # View, guide and menu sit between the two control clusters.
    for x, bit in ((257, 0x4000), (403, 0x40)):
        d.box(x-27, 132, 54, 35, 17, GREEN if keys & bit else CARD, outer, 2)
    color = DEEP if keys & 0x4000 else INK
    d.box(245, 141, 16, 12, 2, None, color, 2)
    d.box(252, 146, 16, 12, 2, GREEN if keys & 0x4000 else CARD, color, 2)
    for y in (143, 149, 155):
        d.path([(394, y), (412, y)], line=DEEP if keys & 0x40 else INK, weight=2.5)
    d.circle(330, 149, 35, DEEP, GREEN if keys & 0x10000 else rim, 4)
    d.mark(309, 149, 42)
    d.box(307, 211, 46, 6, 3, GREEN if state.get("phase") == "live" else seam)
    c.restore()


def _symbol(d, name, x, y, color):
    """Draw transport and action symbols without relying on a glyph font."""
    c = d.c
    c.save()
    c.translate(x, y)
    c.set_line_cap(1)
    c.set_line_join(1)

    def stroke(*points):
        d.path(points, line=color, weight=2.6)

    if name == "wifi":
        for r in (11, 18):
            c.new_path()
            c.arc(0, 9, r, -2.4, -.74)
            d.finish(None, color, 2.8)
        d.circle(0, 8, 2.7, color)
    elif name == "bluetooth":
        stroke((-8, -7), (8, 7), (0, 14), (0, -14), (8, -7), (-8, 7))
    elif name == "play":
        d.path([(-7, -11), (10, 0), (-7, 11)], color)
    elif name == "stop":
        d.box(-9, -9, 18, 18, 4, color)
    elif name == "close":
        stroke((-7, -7), (7, 7))
        stroke((-7, 7), (7, -7))
    elif name == "host":
        d.box(-11, -11, 22, 22, 4, None, color, 2)
        stroke((-6, 5), (2, 5))
        d.circle(6, 5, 1.5, color)
    c.restore()


def _draw(c, width, height, host, state, focus=None, transport="wifi",
          bluetooth_available=False, handheld_name=None, output="steam"):
    """One logical canvas keeps touch targets aligned at any Gamescope scale."""
    d = _Canvas(c)
    c.save()
    d.ink(NAVY)
    c.paint()
    scale, left, top = _layout(width, height)
    c.translate(left, top)
    c.scale(scale, scale)
    phase = state.get("phase", "idle")
    live = phase == "live"
    idle = phase in ("idle", "error")
    bluetooth = transport == "bluetooth"
    blocked = bluetooth and not bluetooth_available and idle
    route = state.get("route") or ("Bluetooth" if bluetooth else "LAN")

    def button(bounds, label, icon, fill, fg, outline=None):
        x, y, w, h = bounds
        if bounds == focus:
            d.box(x-5, y-5, w+10, h+10, 19, None, BLUE, 3)
        d.box(x, y, w, h, 14, fill, outline, 1.6)
        size = 24 if bounds == ACTION else 19
        c.select_font_face("sans-serif", 0, 1)
        c.set_font_size(size)
        span = c.text_extents(label)[4]
        _symbol(d, icon, x+(w-span)/2-5, y+h/2, fg)
        d.text(x+w/2+15, y+h/2, label, size, fg, center=True, bold=True)

    d.mark(64, 57, 54)
    end = 134 + d.text(134, 57, "Couch", 27, mono=True, bold=True)
    end += d.text(end, 57, "side", 27, GREEN, mono=True, bold=True)
    d.box(end+21, 42, 2, 30, 1, BORDER)
    end += 44
    end += d.text(end, 57, "Virtual Controller", 22, bold=True, limit=230)
    d.box(end+14, 43, 60, 28, 7, "12372f")
    d.text(end+44, 57, "BETA", 15, GREEN, bold=True, center=True)
    button(CLOSE, "Close", "close", CARD, INK, BORDER)
    d.box(64, 110, 1156, 1.5, 0, BORDER)
    if not handheld_name:
        d.text(640, 325, "Unsupported handheld", 44, center=True, bold=True)
        d.text(640, 392, "Couchside couldn’t identify a supported handheld on this device.",
               23, MUTED, center=True)
        d.text(640, 432, "No controls were captured.", 21, MUTED, center=True)
        c.restore()
        return

    for bounds, key in TRANSPORTS.items():
        selected = key == transport
        enabled = idle and (bounds == WIFI or bluetooth_available)
        button(bounds, "Wi-Fi" if bounds == WIFI else "Bluetooth", key,
               "143831" if selected else NAVY, GREEN if selected else INK if enabled else MUTED,
               GREEN if selected else None)

    if blocked:
        status, accent, action = "Pairing required", BLUE, "Connect"
        detail = "Pair both devices in SteamOS Bluetooth settings first. Then reopen this app."
    elif phase == "error":
        status, accent, action = "Disconnected", RED, "Try again"
        detail = state.get("error", "Check the Steam Machine and try again.")
    elif live:
        status, accent, action = "Connected", GREEN, "Disconnect"
        detail = "Your controls are routed to the Steam Machine. Touch stays on this handheld."
    elif phase == "idle":
        status, accent, action = "Ready to connect", GREEN, "Connect"
        detail = ("Connect directly over Bluetooth." if bluetooth else
                  "Use this handheld as a controller over your home network.")
    elif phase == "switching":
        status, accent, action = "Switching to Wi-Fi", BLUE, "Disconnect"
        detail = "The Ethernet connection dropped. Trying to reconnect over Wi-Fi."
    else:
        status = {"capturing": "Starting controls", "stopping": "Disconnecting"}.get(
            phase, "Connecting")
        accent, action = BLUE, ("Please wait" if phase == "stopping" else "Cancel")
        detail = "Restoring local controls." if phase == "stopping" else "Opening a controller session."

    d.circle(75, 170, 12, "16382f" if accent == GREEN else CARD)
    d.circle(75, 170, 6, accent)
    d.text(97, 170, status, 20, accent, bold=True)
    d.text(61, 231, "Controller mode" if live else "Steam Machine", 48, bold=True, limit=488)
    _symbol(d, "host", 76, 286, MUTED)
    d.text(102, 286, host, 21, MUTED, mono=True, limit=432)
    words = detail[:512].replace("\0", "").split()
    c.select_font_face("sans-serif", 0, 0)
    c.set_font_size(20)
    for row in range(3):
        if not words:
            break
        line = words.pop(0)
        while words and (row == 2 or c.text_extents(line + " " + words[0])[4] <= 449):
            line += " " + words.pop(0)
        d.text(64, 337 + 25*row, line, 20, RED if phase == "error" else INK, limit=450)
    button(ACTION, action, "play" if idle else "stop",
           CARD if blocked else GREEN if idle else "203650",
           MUTED if blocked else DEEP if idle else INK,
           "48647f" if not idle else None)
    if not idle:
        d.text(64, 519, "Press View 3 times to disconnect", 19, bold=True)
        d.text(64, 550, "Or hold L3 + R3 for 2 seconds.", 17, MUTED)
    elif phase != "error" and not blocked:
        d.text(64, 524, "Your controls stay local until you connect.", 17, MUTED, limit=462)

    # A single controller illustration doubles as the live input monitor.
    c.save()
    c.translate(567, 129)
    c.scale(.977, .977)
    _gamepad(d, state)
    c.restore()
    label = handheld_name + ("   /   Live input" if live else "")
    d.text(889, 557, label, 18, MUTED, center=True, bold=True, limit=588)

    # The footer extends to the edge on both 16:9 and 16:10 handhelds.
    c.rectangle(-left/scale, 596, width/scale, 124+top/scale)
    d.finish(DEEP)
    d.box(64, 596, 1156, 1, 0, BORDER)
    rtt, hz = state.get("rtt_ms"), state.get("hz")
    values = [
        (64, "Receiver link", route if live else "Bluetooth" if bluetooth else "Automatic"),
        (340, "Round trip", f"{rtt:.2f} ms" if live and rtt is not None else "—"),
        (615, "Send rate" if live else "Target rate",
         (f"{hz:.0f} Hz" if hz else "—") if live else ("125 Hz" if bluetooth else "500 Hz")),
        (884, "Saved mode", "Standard" if output == "standard" else "Steam Controller 2"),
    ]
    for x, title, value in values:
        if x != 64:
            d.box(x-40, 630, 1.5, 56, 0, BORDER)
        d.text(x, 637, title, 17, MUTED, bold=True)
        d.text(x, 676, value, 24, GREEN if live and x == 340 else INK, mono=True, bold=True,
               limit=333 if x == 884 else 210)
    c.restore()


def run(host, start, bluetooth_available=False, handheld_name=None, output="steam"):
    """Run one session at a time. Only the worker thread acquires input devices."""
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, GLib, Gtk

    # A 2.9.144 agent extracts only its original allowlist, so new art
    # may not be present until the next agent update.
    try:
        from . import artwork
    except ImportError:
        artwork = None
    if artwork is not None:
        artwork.refresh()
    window = Gtk.Window(title=TITLE)
    icon = Path(__file__).resolve().parents[1]/"controller-icon.png"
    if icon.is_file() and not icon.is_symlink():
        try:
            window.set_icon_from_file(str(icon))
        except (OSError, GLib.Error):
            pass
    canvas = Gtk.DrawingArea()
    window.add(canvas)
    window.set_default_size(1280, 720)
    window.fullscreen()
    state = {}
    lock = threading.Lock()
    changed = threading.Event()
    stop = None
    closing = False
    focus = None
    transport = "wifi"
    held_keys = set()

    def finish(error):
        nonlocal stop, closing
        state.clear()
        if error:
            # Disconnect and Close both set stop before the guard restores
            # local controls. Keep recovery instructions visible on failure.
            closing = False
            state.update(phase="error", error=error)
        stop = None
        canvas.queue_draw()
        if closing:
            window.destroy()
        return False

    def update(delta):
        with lock:
            state.update(delta)
        changed.set()

    def worker(cancel, selected):
        error = ""
        try:
            start(cancel, update, selected)
        except Exception as exc:
            if not (cancel.is_set() and isinstance(exc, ConnectionAbortedError)):
                error = str(exc) or type(exc).__name__
        finally:
            GLib.idle_add(finish, error)

    def activate(target):
        nonlocal closing, stop, transport, focus
        if not handheld_name and target != CLOSE:
            return True
        if target in TRANSPORTS:
            if stop is None and transport != TRANSPORTS[target]:
                transport = TRANSPORTS[target]
                focus = None if focus is None else ACTION
                state.clear()
                changed.set()
            return True
        closing = closing or target == CLOSE
        if stop is not None:
            stop.set()
            changed.set()
        elif closing:
            window.destroy()
        elif transport == "wifi" or bluetooth_available:
            if focus in TRANSPORTS:
                focus = ACTION
            state.clear()
            state["phase"] = "connecting"
            changed.set()
            stop = threading.Event()
            threading.Thread(target=worker, args=(stop, transport), daemon=True).start()
        return True

    def draw(widget, c):
        with lock:
            snapshot = state.copy()
        if stop and stop.is_set():
            snapshot["phase"] = "stopping"
        _draw(c, widget.get_allocated_width(), widget.get_allocated_height(), host, snapshot,
              focus, transport, bluetooth_available, handheld_name, output)

    def click(widget, event):
        if event.button != 1:
            return False
        scale, left, top = _layout(widget.get_allocated_width(), widget.get_allocated_height())
        x, y = (event.x-left)/scale, (event.y-top)/scale
        for target in (ACTION, CLOSE, WIFI, BLUETOOTH):
            bx, by, bw, bh = target
            if bx <= x <= bx+bw and by <= y <= by+bh:
                return activate(target)
        return False

    def key(_widget, event):
        nonlocal focus
        if event.keyval == Gdk.KEY_Escape:
            return activate(CLOSE)
        if event.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space):
            # A held Enter must not immediately cancel its own connection.
            if event.keyval in held_keys:
                return True
            held_keys.add(event.keyval)
            return activate((focus or ACTION) if handheld_name else CLOSE)
        if not handheld_name:
            return False
        if event.keyval in (Gdk.KEY_Tab, Gdk.KEY_Left, Gdk.KEY_Right, Gdk.KEY_Up, Gdk.KEY_Down):
            targets = (ACTION, WIFI, BLUETOOTH, CLOSE) if stop is None else (ACTION, CLOSE)
            step = -1 if event.keyval in (Gdk.KEY_Left, Gdk.KEY_Up) else 1
            focus = targets[(targets.index(focus) + step) % len(targets)] if focus in targets else ACTION
            canvas.queue_draw()
            return True
        return False

    def refresh():
        if changed.is_set():
            changed.clear()
            canvas.queue_draw()
        return True

    canvas.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
    canvas.connect("draw", draw)
    canvas.connect("button-press-event", click)
    window.connect("key-press-event", key)
    window.connect("key-release-event", lambda _, e: held_keys.discard(e.keyval))
    window.connect("focus-out-event", lambda *_: held_keys.clear())
    window.connect("delete-event", lambda *_: activate(CLOSE))
    window.connect("destroy", lambda *_: Gtk.main_quit())
    window.show_all()
    timer = GLib.timeout_add(33, refresh)
    # Steam's Exit Game sends SIGTERM. Let the capture context settle before
    # closing the window so InputPlumber can return to the original target.
    sources = [GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: activate(CLOSE))
               for sig in (signal.SIGINT, signal.SIGTERM)]
    try:
        Gtk.main()
    finally:
        GLib.source_remove(timer)
        for source in sources:
            GLib.source_remove(source)
        if stop:
            stop.set()
