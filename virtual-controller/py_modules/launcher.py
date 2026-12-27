# SPDX-License-Identifier: AGPL-3.0-only
"""Couchside Virtual Controller sender window. GTK stays on the main thread."""
import math
import signal
import threading

NAVY, DEEP, CARD = "0b1220", "070d18", "141c2e"
INK, MUTED, GREEN, BLUE = "e6edf7", "a2b1c7", "34d399", "60a5fa"
BORDER, RED = "2b3a54", "ff928e"
TITLE = "Couchside Virtual Controller"
ACTION = (64, 478, 424, 82)
CLOSE = (1070, 28, 146, 60)
WIFI = (684, 28, 144, 60)
BLUETOOTH = (840, 28, 184, 60)
TRANSPORTS = {WIFI: "wifi", BLUETOOTH: "bluetooth"}


def _layout(width, height):
    scale = min(width / 1280, height / 720)
    return scale, (width - 1280 * scale) / 2, (height - 720 * scale) / 2


def _draw(c, width, height, host, state, focus=None, transport="wifi",
          bluetooth_available=False, handheld_name=None, output="steam"):
    """One logical canvas keeps the touch targets aligned at any Gamescope scale."""
    def color(hexcode):
        c.set_source_rgb(*(n / 255 for n in bytes.fromhex(hexcode)))

    def rect(x, y, w, h, radius, fill):
        c.new_path()
        r = min(radius, w / 2, h / 2)
        for i, (cx, cy) in enumerate(((x+w-r, y+r), (x+w-r, y+h-r),
                                      (x+r, y+h-r), (x+r, y+r))):
            c.arc(cx, cy, r, (i-1) * math.pi / 2, i * math.pi / 2)
        c.close_path()
        color(fill)
        c.fill()

    def dot(x, y, r, fill):
        c.new_path()
        c.arc(x, y, r, 0, math.tau)
        color(fill)
        c.fill()

    def text(x, y, s, size, fill=INK, *, center=False, bold=False, limit=1200, mono=False):
        c.select_font_face("monospace" if mono else "sans-serif", 0, int(bold))
        c.set_font_size(size)
        while len(s) > 1 and c.text_extents(s)[4] > limit:
            s = s[:-2] + "…"
        w = c.text_extents(s)[4]
        c.move_to(x - w/2 if center else x, y + size * 0.35)
        color(fill)
        c.show_text(s)
        return w

    def button(bounds, label, fill, fg):
        x, y, w, h = bounds
        if bounds == focus:
            rect(x-5, y-5, w+10, h+10, 21, BLUE)
        rect(x, y, w, h, 16, fill)
        text(x+w/2, y+h/2, label, 24 if bounds == ACTION else 19, fg, center=True, bold=True)

    c.save()
    color(NAVY)
    c.paint()
    scale, left, top = _layout(width, height)
    c.translate(left, top)
    c.scale(scale, scale)

    # Couchside's two-tone wordmark and status-dot couch.
    for part in ((64, 51, 7, 24), (112, 51, 7, 24), (73, 45, 37, 18),
                 (73, 65, 18, 10), (92, 65, 18, 10)):
        rect(*part, 3, "ffffff")
    dot(117, 40, 4, GREEN)
    w = text(136, 58, "Couch", 28, bold=True, mono=True)
    w += text(136+w, 58, "side", 28, GREEN, bold=True, mono=True)
    text(148+w, 58, TITLE.removeprefix("Couchside "), 24, bold=True, mono=True, limit=446-w)
    rect(606, 42, 64, 32, 9, CARD)
    text(638, 58, "BETA", 16, GREEN, center=True, bold=True)
    button(CLOSE, "Close", CARD, INK)
    rect(64, 116, 1152, 2, 1, BORDER)
    if not handheld_name:
        text(640, 325, "Unsupported handheld", 44, center=True, bold=True)
        text(640, 392, "Couchside couldn’t identify a supported handheld on this device.",
             23, MUTED, center=True)
        text(640, 432, "No controls were captured.", 21, MUTED, center=True)
        c.restore()
        return
    phase = state.get("phase", "idle")
    live = phase == "live"
    idle = phase in ("idle", "error")
    bluetooth = transport == "bluetooth"
    blocked = bluetooth and not bluetooth_available and idle
    route = state.get("route") or ("Bluetooth" if bluetooth else "LAN")
    for bounds, key in TRANSPORTS.items():
        selected = key == transport
        enabled = idle and (bounds == WIFI or bluetooth_available)
        label = "Bluetooth" if bounds == BLUETOOTH else "Wi-Fi"
        if bounds == WIFI and live and not bluetooth:
            label = route
        button(bounds, label, (GREEN if live else BLUE) if selected else CARD,
               DEEP if selected else INK if enabled else MUTED)
    queries = state.get("handshakes", 0)
    if blocked:
        status, accent, action = "Pairing required", BLUE, "Connect"
        detail = "Pair both devices in SteamOS Bluetooth settings first. Then reopen this app."
    elif phase == "error":
        status, accent, action = "Disconnected", RED, "Try again"
        detail = state["error"]
    elif live:
        status, accent, action = "Connected via " + route, GREEN, "Disconnect"
        detail = "Your controls go only to the Steam Machine. Tap Disconnect to use them here again."
    elif phase == "idle":
        status, accent, action = "Paired", BLUE, "Connect"
        model = "standard gamepad" if output == "standard" else "virtual Steam Controller 2"
        detail = (f"Use your {handheld_name} as a {model} over " +
                  ("Bluetooth." if bluetooth else "Wi-Fi."))
    else:
        status = {"capturing": "Starting controls", "stopping": "Disconnecting"}.get(
            phase, "Connecting")
        accent, action = BLUE, ("Please wait" if phase == "stopping" else "Cancel")
        detail = "Restoring local controls." if phase == "stopping" else "Opening a controller session."

    dot(73, 200, 8, accent)
    text(95, 200, status, 21, accent, bold=True)
    text(62, 266, "Controller mode" if live else "Steam Machine", 47, bold=True, limit=475)
    destination = host if not bluetooth else ("Steam Machine" if live else "Bluetooth")
    text(64, 317, destination, 22, MUTED, mono=True, limit=456)
    words = detail[:512].replace("\0", "").split()
    c.select_font_face("sans-serif", 0, 0)
    c.set_font_size(21)
    for row in range(3):
        if not words:
            break
        line = words.pop(0)
        while words and (row == 2 or c.text_extents(line + " " + words[0])[4] <= 452):
            line += " " + words.pop(0)
        text(64, 383 + 29*row, line, 21, RED if phase == "error" else INK, limit=456)
    button(ACTION, action, GREEN if idle and not blocked else BORDER,
           MUTED if blocked else DEEP if idle else INK)

    rect(550, 165, 666, 416, 28, CARD)
    text(585, 207, "Live input", 21, bold=True)
    text(905, 207, handheld_name, 18, MUTED, limit=278)
    buttons = state.get("buttons", 0)
    for x, side, bumper in ((588, "l", 0x80000), (929, "r", 0x200)):
        text(x, 268, side.upper()+"T", 16, MUTED, mono=True)
        rect(x+32, 262, 150, 12, 6, BORDER)
        pull = max(0, min(255, state.get(side+"t", 0)))
        if pull:
            rect(x+32, 262, pull*150/255, 12, 6, GREEN)
        pressed = buttons & bumper
        rect(x+196, 251, 52, 34, 9, GREEN if pressed else BORDER)
        text(x+222, 268, side.upper()+"B", 16, DEEP if pressed else INK,
             mono=True, center=True)

    for x, y, side, click in ((650, 376, "l", 0x8000), (972, 479, "r", 0x20)):
        dx = 32 * state.get(side+"x", 0) / 32768
        dy = -32 * state.get(side+"y", 0) / 32768
        dot(x, y, 59, BORDER)
        dot(x, y, 56, DEEP)
        dot(x+dx, y+dy, 24, GREEN if buttons & click else BLUE)
        text(x+dx, y+dy, side.upper(), 17, DEEP, bold=True, center=True)
    for dx, dy, letter, face, dpad in ((0, 1, "A", 1, 0x400), (1, 0, "B", 2, 0x800),
                                        (-1, 0, "X", 4, 0x1000), (0, -1, "Y", 8, 0x2000)):
        x, y = 1106 + dx*45, 376 + dy*45
        dot(x, y, 25, GREEN if buttons & face else BORDER)
        text(x, y, letter, 19, DEEP if buttons & face else INK, bold=True, center=True)
        rect(778 + dx*34, 463 + dy*34, 32, 32, 6, GREEN if buttons & dpad else BORDER)
    rect(778, 463, 32, 32, 6, BORDER)
    for x, label, bit in ((780, "View", 0x4000), (883, "Steam", 0x10000), (986, "Menu", 0x40)):
        rect(x-44, 335, 88, 40, 12, GREEN if buttons & bit else DEEP)
        text(x, 355, label, 16, DEEP if buttons & bit else MUTED, center=True)

    rect(64, 613, 1152, 2, 1, BORDER)
    text(64, 648, "Triple-click View to exit", 22, GREEN if live else INK, bold=True)
    text(64, 683, "Or hold L3 + R3 for 2 seconds.", 18, MUTED)
    rtt = state.get("rtt_ms")
    hz = state.get("hz")
    device_stat = ("Output", "Standard") if output == "standard" else ("HID queries", str(queries))
    for x, label, value in ((550, "Round trip", f"{rtt:.1f} ms" if rtt is not None else "—"),
                            (701, "Send rate" if bluetooth else "Rate · 500 Hz target",
                             f"{hz:.0f} Hz" if hz is not None else "—"),
                            (881, "Frames", f"{state.get('frames', 0):,}"),
                            (1070, *device_stat)):
        text(x, 648, label, 16, MUTED, limit=166)
        text(x, 683, value, 20, mono=True, limit=167)
    c.restore()


def run(host, start, bluetooth_available=False, handheld_name=None, output="steam"):
    """Run one session at a time. Only the worker thread acquires input devices."""
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, GLib, Gtk

    window = Gtk.Window(title=TITLE)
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
