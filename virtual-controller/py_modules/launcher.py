# SPDX-License-Identifier: AGPL-3.0-only
"""Couchside Virtual Controller launcher and live input diagrams."""
from collections import deque
from dataclasses import dataclass
import math
from pathlib import Path
import signal
import struct
import threading
import time

try:
    import cairo  # GTK on the handheld
except ImportError:
    try:
        import cairocffi as cairo  # Optional desktop preview
    except ImportError:
        cairo = None  # Display-free callback tests

NAVY, DEEP, CARD = "0b1220", "070d18", "141f33"
INK, MUTED, GREEN, BLUE = "edf4ff", "a7b8d0", "34d399", "76bcff"
BORDER, RED = "2c415c", "ff928e"
TITLE = "Couchside Virtual Controller"
ACTION = (64, 408, 452, 78)
PC_ROWS = ((64, 202, 452, 84), (64, 298, 452, 84))
PC_MORE = (364, 137, 152, 52)
PC_DEFAULT = (64, 506, 216, 56)
DISCONNECT = (519, 526, 242, 62)
CLOSE = (1090, 28, 130, 58)
FIND = (607, 28, 158, 58)
WIFI = (778, 28, 115, 58)
BLUETOOTH = (901, 28, 178, 58)
TRANSPORTS = {WIFI: "wifi", BLUETOOTH: "bluetooth"}
RUMBLE = (550, 28, 193, 58)
AUTO_SLEEP = (755, 28, 161, 58)
SLEEP = (928, 28, 150, 58)
_TOOLS = {"steam": ((64, 296, 216, 58), (942, 296, 216, 58)),
          "standard": ((64, 510, 196, 58), (272, 510, 196, 58))}
_PAGES = ((64, 133, 206, 60), (282, 133, 206, 60), (500, 133, 206, 60))
_DELAYS = {60: "1 min", 300: "5 min", 0: "off", 30: "30 s"}
_RUMBLE_LEVELS = (100, 75, 50, 25, 0)
_FADE = .45
_STEAM_X, _STEAM_Y, _STEAM_SCALE = 640, 139, .53
# Pad center X, rotation, touch bit (the next bit is click).
_PADS = {"l": (306, .154, 0x02000000), "r": (654, -.154, 0x00200000)}


def _layout(width, height):
    scale = min(width / 1280, height / 720)
    return scale, (width - 1280 * scale) / 2, (height - 720 * scale) / 2


def _corner_pads(width, height):
    """Anchor both pads to the physical display edges, including letterboxing."""
    scale, left, top = _layout(width, height)
    edge, size = 16 - left/scale, 288
    y = 720 + top/scale - 16 - size
    return {"l": (edge, y, size, size), "r": (1280-edge-size, y, size, size)}


def _pad_point(side, x, y, corner=None):
    """Undo the diagram's scale and tilt, in the same space as the drawn pad."""
    if corner:
        left, top, width, height = corner
        return ((x-left)*188/width - 94, (y-top)*188/height - 94)
    cx, angle, _ = _PADS[side]
    dx = (x - _STEAM_X) / _STEAM_SCALE + 480 - cx
    dy = (y - _STEAM_Y) / _STEAM_SCALE - 390
    co, si = math.cos(angle), math.sin(angle)
    return dx * co + dy * si, dy * co - dx * si


def _pad_axis(value):
    return max(-32768, min(32767, round(value * 32768 / 94)))


def _surface_at(x, y, corners):
    for side in _PADS:
        corner = corners.get(side) if corners else None
        if corner:
            bx, by, bw, bh = corner
            if bx <= x <= bx+bw and by <= y <= by+bh:
                return side, corner
        point = _pad_point(side, x, y)
        if math.hypot(*(max(0, abs(v)-60) for v in point)) <= 34:
            return side, None
    return None


@dataclass(frozen=True)
class _Contact:
    sequence: object
    corner: tuple | None
    origin: tuple
    point: tuple
    until: float
    tap_until: float
    click: bool = False


class TouchPads:
    """Publish immutable contacts so the input worker never waits for GTK."""
    def __init__(self):
        self.rumble_percent = 100
        self.keys = deque(maxlen=4)
        self.clear()

    def clear(self):
        self._contacts = {}
        self.keys.clear()

    def take_key(self):
        # Single consumer. Never retain text for retransmission after a stall.
        while self.keys:
            try:
                deadline, code = self.keys.popleft()
            except IndexError:  # GTK cancelled pending taps.
                break
            if time.monotonic() < deadline:
                return code
        return 0

    def active(self):
        now = time.monotonic()
        return any(now < c.until for c in self._contacts.values())

    def gesture(self, sequence, action, x, y, corners=None, *, lease=10):
        """One finger per pad. Drags clamp at the original pad's edge."""
        now = time.monotonic()
        # Publish once per event. Never mutate a dictionary the worker can see.
        contacts = {s: c for s, c in self._contacts.items() if c.until > now}
        for side, c in list(contacts.items()):
            if c.click or c.sequence != sequence:
                continue
            del contacts[side]
            point = _pad_point(side, x, y, c.corner)
            # Tap tolerance stays the same under the thumb on either surface.
            tap_until = c.tap_until if math.dist((x, y), c.origin) < 10 else 0
            if action == "update":
                contacts[side] = _Contact(sequence, c.corner, c.origin, point, now+lease, tap_until)
            elif action == "end" and now < tap_until:
                # Keep even a sub-frame tap visible to Steam Input.
                contacts[side] = _Contact(sequence, c.corner, c.origin, point, now+.060, 0, True)
        if action == "begin":
            hit = _surface_at(x, y, corners)
            if hit:
                side, corner = hit
                point = _pad_point(side, x, y, corner)
                if side not in contacts or contacts[side].click:
                    contacts[side] = _Contact(sequence, corner, (x, y), point, now+lease, now+.220)
        self._contacts = contacts

    def apply(self, payload):
        contacts = self._contacts
        if not contacts:
            return payload
        now = time.monotonic()
        buttons, = struct.unpack_from("<I", payload)
        out = None
        for side, contact in contacts.items():
            if now >= contact.until:
                continue
            mask = _PADS[side][2]
            pressure = 22 if side == "l" else 24
            if buttons & (mask | mask << 1) or struct.unpack_from("<H", payload, pressure)[0]:
                continue  # Never overwrite a physical touch or click.
            if out is None:
                out = bytearray(payload)
            x, y = contact.point
            struct.pack_into("<hh", out, 14 if side == "l" else 18, _pad_axis(x), _pad_axis(-y))
            struct.pack_into("<H", out, pressure, 32767 if contact.click else 8192)
            buttons |= mask | (mask << 1 if contact.click else 0)
        if out is None:
            return payload
        struct.pack_into("<I", out, 0, buttons)
        return bytes(out)


class _ThumbGestures:
    """Reconcile contact IDs even when Gamescope emits just one mouse release."""
    def __init__(self, pads):
        self.pads = pads
        self.last = {}

    def sync(self, points, width, height, begin):
        scale, left, top = _layout(width, height)
        corners = _corner_pads(width, height)
        # End vanished contacts before accepting new ones. Linux can reuse
        # a slot between frames, but its tracking ID changes on every lift.
        for finger, point in self.last.items():
            if finger not in points:
                self.pads.gesture(finger, "end", *point, corners)
        current = {}
        for finger, (fx, fy) in points.items():
            x, y = (fx*width-left)/scale, (fy*height-top)/scale
            current[finger] = (x, y)
            action = "update" if finger in self.last else "begin"
            if action == "begin" and begin(x, y):
                continue
            # A stalled reader must not leave either pad engaged.
            self.pads.gesture(finger, action, x, y, corners, lease=.25)
        self.last = current


class _Canvas:
    def __init__(self, context):
        self.c = context

    def ink(self, color):
        if isinstance(color, str):
            self.c.set_source_rgb(*(n / 255 for n in bytes.fromhex(color)))
        else:
            self.c.set_source(color)

    def gradient(self, coords, *colors):
        if cairo is None:
            return colors[0]
        factory = cairo.LinearGradient if len(coords) == 4 else cairo.RadialGradient
        paint = factory(*coords)
        for i, color in enumerate(colors):
            paint.add_color_stop_rgb(i/(len(colors)-1), *(n/255 for n in bytes.fromhex(color)))
        return paint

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


def _steam_shell(d, state):
    """Front view in a 960 × 700 space. The shoulders sit behind the faceplate."""
    c, keys = d.c, state.get("buttons", 0)
    for right, bumper, full_pull, hand in ((False, 0x80000, 0x08000000, "l"),
                                           (True, 0x200, 0x00800000, "r")):
        c.save()
        if right:
            c.translate(960, 0)
            c.scale(-1, 1)
        held = keys & bumper
        pull = 1 if keys & full_pull else max(0, min(255, state.get(hand+"t", 0))) / 255
        d.path([(134, 87), (140, 43, 163, 10, 230, 7), (268, 5, 278, 15, 286, 50)],
               d.gradient((0, 6, 0, 60), "647183", "2c3541", "0c1017"), "8897ab", 2)
        # The trigger meter fills towards the controller's center.
        for amount, color, width in ((1, "0b0f17", 10), (pull, GREEN, 7)):
            if amount:
                c.new_path()
                c.arc(234, 158, 139, -2.086, -2.086 + .667*amount)
                d.finish(None, color, width)
        d.path([(136, 79), (147, 44, 224, 21, 270, 30), (274, 31, 279, 34, 280, 41),
                (213, 51, 165, 70, 150, 90)],
               GREEN if held else "2d3643", "060a10", 4)
        c.restore()
        # Small callouts appear only while a hidden shoulder control is held.
        for index, active in enumerate((pull, held)):
            if active:
                d.text(852 if right else 108, 9+31*index, hand.upper()+("T", "B")[index], 27,
                       GREEN, bold=True, center=True)

    body = [(480, 28), (319, 28, 206, 28, 152, 62), (121, 81, 111, 112, 99, 153),
            (65, 273, 15, 450, 29, 552), (40, 633, 90, 682, 144, 680),
            (178, 680, 185, 655, 206, 611), (234, 554, 245, 538, 306, 538),
            (403, 535, 557, 535, 654, 538), (715, 538, 726, 554, 754, 611),
            (775, 655, 782, 680, 816, 680), (870, 682, 920, 633, 931, 552),
            (945, 450, 895, 273, 861, 153), (849, 112, 839, 81, 808, 62),
            (754, 28, 641, 28, 480, 28)]
    c.save()
    c.translate(0, 9)
    d.path(body, "050910", "060a12", 7)
    c.restore()
    d.path(body, d.gradient((480, 25, 480, 684), "444c58", "343c47", "2d3541",
                             "252d39", "1d242f", "10151e"), "758598", 3)
    # Light on the molded outer edges. The inner side of each grip rolls
    # down into the recessed panel shared by the two trackpads.
    for mirror in (False, True):
        c.save()
        if mirror:
            c.translate(960, 0)
            c.scale(-1, 1)
        d.path([(152, 65), (123, 84, 113, 113, 102, 155),
                (68, 275, 18, 450, 32, 550), (42, 629, 93, 679, 144, 677),
                (177, 677, 185, 647, 203, 608), (233, 550, 242, 535, 306, 535),
                (221, 531, 186, 598, 129, 592), (36, 584, 64, 408, 84, 294),
                (108, 171, 112, 112, 152, 65)],
               d.gradient((12, 330, 168, 370), "1a2029", "505965", "333b45", "181e27", "11161e"))
        d.path([(38, 510), (35, 433, 82, 223, 120, 117), (130, 89, 135, 79, 157, 66),
                (128, 89, 119, 129, 109, 167), (72, 313, 43, 435, 38, 510)],
               d.gradient((0, 66, 0, 512), "8995a2", "505a65", "353e49"))
        d.path([(153, 66), (214, 33, 359, 35, 480, 35)],
               line=d.gradient((160, 40, 480, 40), "798493", "575f6a", "525b67"), weight=3)
        d.path([(130, 578), (150, 388, 149, 288, 222, 261), (251, 250, 284, 247, 331, 247)],
               line="131a23", weight=5)
        d.path([(134, 582), (155, 390, 154, 291, 224, 266), (253, 256, 288, 254, 332, 254)],
               line="444e5a", weight=2)
        c.restore()
    d.path([(330, 244), (630, 244)], line="151b25", weight=5)
    d.path([(330, 250), (630, 250)], line="485361", weight=2)
    # The rear buttons only show on the corresponding grip while pressed.
    for mask, label, x, y in ((0x20000, "L4", 100, 424), (0x40000, "L5", 93, 483),
                              (0x80, "R4", 860, 424), (0x100, "R5", 867, 483)):
        if keys & mask:
            d.box(x-27, y-21, 54, 42, 14, GREEN)
            d.text(x, y, label, 24, DEEP, bold=True, center=True)


def _steam_trackpad(d, state, side):
    cx, angle, mask = _PADS[side]
    keys = state.get("buttons", 0)
    clicked = bool(keys & (mask << 1))
    pressure = max(0, min(1, state.get(side+"p_pressure", 0)/32767))
    touched = bool(keys & mask or pressure)
    c = d.c
    c.save()
    c.translate(cx, 390)
    c.rotate(angle)
    d.box(-99, -98, 198, 200, 38, "0b0f16", "515b68", 2)
    d.box(-94, -94, 188, 188, 34,
          d.gradient((-30, -94, 18, 94), "383e47", "303640", "292e37") if not clicked else "19584d",
          GREEN if clicked else BLUE if touched else "687381", 5 if clicked else 3 if touched else 2)
    if touched or clicked:
        # Input reports have positive Y upwards. Transform into the pad's
        # rotated coordinates and leave room for the marker at the corners.
        x = max(-1, min(1, state.get(side+"px", 0)/32768)) * 70
        y = max(-1, min(1, -state.get(side+"py", 0)/32768)) * 70
        tint = GREEN if clicked else BLUE
        d.circle(x, y, 14 + 7*pressure, None, tint, 3)
        d.circle(x, y, 9, tint, DEEP, 2)
    c.restore()


def _steam_stick(d, state, side):
    keys = state.get("buttons", 0)
    left = side == "l"
    pressed = keys & (0x8000 if left else 0x20)
    touch = keys & (0x01000000 if left else 0x00100000)
    x, y = (349 if left else 611), 218
    dx = max(-1, min(1, state.get(side+"x", 0)/32768))
    dy = max(-1, min(1, -state.get(side+"y", 0)/32768))
    unit = 18 / max(1, math.hypot(dx, dy))
    d.circle(x, y+4, 63, "0a1017", "4e5966", 2)
    d.circle(x, y, 60, d.gradient((x, y-59, x, y+59), "090c12", "171e27", "333d4b"),
             GREEN if pressed else "080b10", 4)
    x, y = x+dx*unit, y-9+dy*unit
    d.circle(x, y+5, 48, "080b10")
    d.circle(x, y, 48, d.gradient((x-4, y-49, x, y+43), "78828e", "343b46", "1c232d"),
             GREEN if pressed else BLUE if touch or math.hypot(dx, dy) > .12 else "171c24", 4)
    d.c.save()
    d.c.set_dash([.8, 4.6])
    d.circle(x, y, 42, None, "151c26", 2)
    d.c.restore()
    d.circle(x, y, 36, d.gradient((x+2, y+16, 5, x, y, 42), "303844", "212834", "111620"),
             GREEN if pressed else "0d131b", 3)
    if pressed:
        d.circle(x, y, 30, GREEN)
        d.text(x, y, side.upper()+"3", 25, DEEP, center=True, bold=True)


def _steam_controller(d, state):
    c, keys = d.c, state.get("buttons", 0)
    c.save()
    c.set_line_cap(1)
    c.set_line_join(1)
    _steam_shell(d, state)
    for side in ("l", "r"):
        _steam_trackpad(d, state, side)
        _steam_stick(d, state, side)

    # The D-pad and the four face buttons are above and outside the sticks.
    c.save()
    c.translate(199, 151)
    cross = [(-21,-62), (-21,-22), (-62,-22), (-62,22), (-21,22), (-21,62),
             (21,62), (21,22), (62,22), (62,-22), (21,-22), (21,-62)]
    d.path(cross, "10141b", "0b1119", 12)
    d.path(cross, d.gradient((0,-62,0,62), "363c46", "161c25", "262e39"), "505a68", 3)
    for i, mask in enumerate((0x2000, 0x800, 0x400, 0x1000)):
        held = keys & mask
        if held:
            d.box(-20,-61,40,43,5,GREEN)
        d.path([(-9,-38), (0,-48), (9,-38)], line=DEEP if held else "8894a3", weight=4)
        c.rotate(math.pi/2)
    c.restore()

    for x, y, label, mask in ((760,202,"A",1), (812,151,"B",2), (708,151,"X",4), (760,100,"Y",8)):
        held = keys & mask
        d.circle(x, y+1, 30, "090d13", "505a66", 2)
        d.circle(x, y, 25, GREEN if held else d.gradient((x,y-24,x,y+22), "424a56","141a22","0e1219"),
                 "acffe0" if held else "59626e", 2)
        d.text(x, y, label, 29, DEEP if held else INK, center=True, bold=True)

    # View, Menu and Quick Access.
    for x, y, w, bit in ((318,87,55,0x4000), (642,87,55,0x40), (480,391,76,0x10)):
        held = keys & bit
        color = DEEP if held else INK
        fill = GREEN if held else "171e28"
        d.box(x-w/2-3, y-16, w+6, 34, 17, "0a0e15", "596575", 1.5)
        d.box(x-w/2, y-13, w, 26, 13, fill, GREEN if held else "4e5764", 1.5)
        if bit == 0x4000:
            d.box(x-11, y-7, 15, 10, 1, None, color, 2.5)
            d.box(x-6, y-4, 18, 13, 1, fill)
            d.box(x-4, y-2, 15, 10, 1, color)
        elif bit == 0x40:
            for offset in (-6, 0, 6):
                d.path([(x-10,y+offset), (x+10,y+offset)], line=color, weight=2.8)
        else:
            for offset in (-14,0,14):
                d.circle(x+offset, y, 3.3, color)

    # Status LED and the round Steam guide button.
    live = state.get("phase") == "live"
    d.circle(480, 87, 7, "151d27")
    d.circle(480, 87, 5, GREEN if live else "687485")
    held = keys & 0x10000
    d.circle(480, 150, 33, "0c1016", GREEN if held else "69717d", 2)
    d.circle(480, 150, 28, GREEN if held else "191f29")
    tone = DEEP if held else INK
    inner = GREEN if held else "191f29"
    d.path([(467,155), (482,134), (498,150), (477,167)], tone)
    d.circle(490, 142, 11, tone)
    d.circle(490, 142, 8, inner)
    d.circle(490, 142, 5, tone)
    d.circle(472, 160, 8.5, tone)
    d.circle(472, 160, 6.5, inner)
    d.path([(454,152), (472,160)], line=tone, weight=7)
    d.circle(472, 160, 4.5, tone)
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
    elif name == "search":
        d.circle(-2, -2, 8, None, color, 2.6)
        stroke((4, 4), (11, 11))
    elif name == "bluetooth":
        stroke((-8, -7), (8, 7), (0, 14), (0, -14), (8, -7), (-8, 7))
    elif name == "keyboard":
        d.box(-13, -9, 26, 18, 3, None, color, 2)
        for xx in (-8, -3, 3, 8):
            for yy in (-4, 0):
                d.circle(xx, yy, 1.15, color)
        stroke((-6, 5), (6, 5))
    elif name == "shortcuts":
        for xx in (-11, 2):
            for yy in (-11, 2):
                d.box(xx, yy, 9, 9, 2, None, color, 2)
    elif name == "back":
        stroke((-2, -8), (-10, 0), (-2, 8))
        stroke((-9, 0), (10, 0))
    elif name == "rumble":
        d.box(-5, -9, 10, 18, 3, None, color, 2)
        for side in (-1, 1):
            stroke((9*side, -5), (11*side, 0), (9*side, 5))
            stroke((14*side, -8), (17*side, 0), (14*side, 8))
    elif name == "sleep":
        d.path([(-3, -11), (-6, 2, 2, 8, 11, 5),
                (6, 16, -12, 12, -12, 0), (-12, -5, -8, -10, -3, -11)], color)
    elif name == "clock":
        d.circle(0, 0, 10, None, color, 2.5)
        stroke((0, -5), (0, 0), (4, 2))
    elif name == "play":
        d.path([(-7, -11), (10, 0), (-7, 11)], color)
    elif name == "stop":
        d.box(-9, -9, 18, 18, 4, color)
    elif name == "close":
        stroke((-7, -7), (7, 7))
        stroke((-7, 7), (7, -7))
    elif name == "star":
        points = []
        for i in range(11):
            radius = 6 if i % 2 else 12
            points.append((math.sin(i*math.pi/5)*radius, -math.cos(i*math.pi/5)*radius))
        stroke(*points)
    elif name == "next":
        stroke((-5, -7), (2, 0), (-5, 7))
    elif name == "host":
        d.box(-11, -11, 22, 22, 4, None, color, 2)
        stroke((-6, 5), (2, 5))
        d.circle(6, 5, 1.5, color)
    c.restore()


def _inside(bounds, x, y):
    bx, by, bw, bh = bounds
    return bx <= x <= bx+bw and by <= y <= by+bh


def _typing_keys(shift):
    """Shared hit regions and labels. Shift is a local, one-character latch."""
    rows = (["`", *"1234567890-=", "Backspace"],
            ["Tab", *"qwertyuiop[]\\"],
            [*"asdfghjkl;'", "Enter"],
            ["Shift", *"zxcvbnm,./", "Shift"],
            ["Esc", "Space", "Left", "Up", "Down", "Right"])
    alternate = dict(zip("`1234567890-=[]\\;',./", '~!@#$%^&*()_+{}|:"<>?', strict=True))
    special = {"Backspace": 8, "Tab": 9, "Enter": 13, "Esc": 27, "Space": 32,
               "Left": 28, "Right": 29, "Up": 30, "Down": 31, "Shift": 0}
    weights = {"Shift": 1.8, "Backspace": 2, "Tab": 1.4, "Enter": 2.4, "Space": 6}
    for i, row in enumerate(rows):
        unit = 1164/sum(weights.get(k, 1) for k in row)
        x = 64
        for k in row:
            span = weights.get(k, 1)*unit
            label = alternate.get(k, k.upper()) if shift and k not in special else k
            yield (x, 220+94*i, span-8, 82), label, special[k] if k in special else ord(label)
            x += span


_BANKS = (
    ("Adventure", ("Map", "Inventory", "Journal", "Skills", "Character",
                   "Interact", "Use", "Quest log", "Bag", "Menu"), "mijkcefqb"),
    ("Shooter", ("Reload", "Interact", "Melee", "Grenade", "Flashlight",
                 "Slot 1", "Slot 2", "Slot 3", "Map", "Menu"), "revgf123m"),
    ("Hotbar", tuple(f"Slot {i}" for i in range(1, 11)), "1234567890"),
)


class _SecondScreen:
    """Touch-only key taps. No physical keyboard capture, text buffer or history."""
    def __init__(self, pads):
        self.pads = pads
        self.bank = 0
        self.bindings = [[(k.upper(), ord(k)) for k in keys] for _, _, keys in _BANKS]
        for row in self.bindings:
            if len(row) == 9:
                row.append(("Esc", 27))
        self.page = 0
        self.shift = self.edit = False
        self.assign = None
        self.flash = None

    def show(self, page):
        self.pads.clear()
        self.page = page
        self.shift = self.edit = False
        self.assign = self.flash = None

    def controls(self):
        if self.page == 1 or self.assign is not None:
            for bounds, label, code in _typing_keys(self.shift):
                yield bounds, label, "key", code, self.shift and label == "Shift"
        elif self.page == 2:
            for i, (name, _, _) in enumerate(_BANKS):
                yield (64+i*204, 220, 192, 60), name, "bank", i, i == self.bank
            yield (1010, 220, 210, 60), "Done" if self.edit else "Edit keys", "edit", 0, self.edit
            for i, label in enumerate(_BANKS[self.bank][1]):
                yield (64+i%5*234, 306+i//5*151, 220, 136), label, "tile", i, False

    def press(self, x, y):
        for page, bounds in enumerate(_PAGES):
            if _inside(bounds, x, y):
                self.show(page)
                return
        for bounds, label, kind, value, _ in self.controls():
            if not _inside(bounds, x, y):
                continue
            if kind == "bank":
                self.bank = value
            elif kind == "edit":
                self.edit = not self.edit
            elif kind == "tile" and self.edit:
                self.assign = value
            elif kind == "key" and not value:
                self.shift = not self.shift
            elif self.assign is not None:
                legend = label.upper() if label.islower() else label
                if self.shift and label.isupper():
                    legend = "Shift + " + label
                self.bindings[self.bank][self.assign] = (legend, value)
                self.assign = None
                self.shift = False
            else:
                code = self.bindings[self.bank][value][1] if kind == "tile" else value
                self.pads.keys.append((time.monotonic()+.080, code))
                self.flash = (bounds, time.monotonic()+.11)
                self.shift = False
            return

    def draw(self, d, button, host):
        for i, (label, icon) in enumerate((("Controller", "back"), ("Keyboard", "keyboard"),
                                          ("Shortcuts", "shortcuts"))):
            selected = self.page == i
            button(_PAGES[i], label, icon, "143831" if selected else CARD,
                   GREEN if selected else INK, GREEN if selected else BORDER)
        if self.assign is not None:
            status = "Choose a key for " + _BANKS[self.bank][1][self.assign]
        else:
            status = "Sending to " + host
        d.text(965, 163, status, 19, BLUE, center=True, limit=470, bold=True)
        now = time.monotonic()
        if self.flash and now > self.flash[1]:
            self.flash = None
        for bounds, label, kind, value, active in self.controls():
            x, y, w, h = bounds
            active = active or (self.flash and self.flash[0] == bounds)
            plain = kind == "key" and len(label) == 1
            d.box(x, y, w, h, 14, "154438" if active else "203650" if plain else CARD,
                  GREEN if active else "3a536f", 2 if active else 1.4)
            if kind == "tile":
                legend = self.bindings[self.bank][value][0]
                d.text(x+w/2, y+47, legend, 34, GREEN if active else BLUE,
                       center=True, bold=True, limit=w-20)
                d.text(x+w/2, y+98, label, 21, INK, center=True, bold=True, limit=w-20)
            elif kind == "key" and 28 <= value <= 31:
                c = d.c
                c.save()
                c.translate(x+w/2, y+h/2)
                c.rotate((0, math.pi, math.pi/2, -math.pi/2)[value-28])
                _symbol(d, "back", 0, 0, GREEN if active else INK)
                c.restore()
            else:
                d.text(x+w/2, y+h/2, label, 30 if plain else 20,
                       GREEN if active else INK, center=True, bold=True, limit=w-12)
        if self.page == 2 and self.assign is None:
            hint = ("Select a shortcut to change its key for this session." if self.edit else
                    "Each button sends one key. Match the keys to your game’s bindings.")
            d.text(640, 650, hint, 20, MUTED, center=True)


def _thumb_pad(d, bounds, side, state):
    """Show both physical and touchscreen input in the same pad coordinates."""
    x, y, w, h = bounds
    mask = _PADS[side][2]
    buttons = state.get("buttons", 0)
    click = bool(buttons & (mask << 1))
    active = click or buttons & mask or state.get(side+"p_pressure", 0)
    accent = GREEN if click else BLUE
    line = accent if active else "476483"
    d.text(x+w/2, y-34, "Left trackpad" if side == "l" else "Right trackpad",
           21, accent if active else INK, bold=True, center=True)
    d.box(x, y, w, h, 36, DEEP, line, 3 if active else 2)
    fill = (("1b5048", "113b35") if click else ("213954", "142742") if active
            else ("1c2d44", "131f32"))
    d.box(x+6, y+6, w-12, h-12, 31, d.gradient((x,y,x,y+h), *fill))
    # One fill for the texture keeps the live view cheap on the handheld.
    c = d.c
    c.new_path()
    for i in range(-5, 6):
        for j in range(-5, 6):
            if (i or j) and abs(i)+abs(j) < 10:
                c.new_sub_path()
                c.arc(x+w/2+i*23, y+h/2+j*23, 1.65, 0, math.tau)
    d.finish("437465" if click else "3e5772")
    for angle in (0, math.pi/2):
        c.save()
        c.translate(x+w/2, y+h/2)
        c.rotate(angle)
        d.box(-9, -1.5, 18, 3, 1.5, line)
        c.restore()
    if active:
        def location(axis, length):
            return min(length-23, max(23, (axis/32768+1)*length/2))
        px = x + location(state.get(side+"px", 0), w)
        py = y + location(-state.get(side+"py", 0), h)
        d.circle(px, py, 21, DEEP, accent, 3)
        d.circle(px, py, 14 if click else 9, accent)


def _play_surface(d, width, height, host, state, handheld_name, button):
    """Live Steam Input layout. Keep session controls between the two thumbs."""
    c = d.c
    d.circle(75, 170, 12, "16382f")
    d.circle(75, 170, 6, GREEN)
    d.text(97, 170, "Connected", 20, GREEN, bold=True)
    d.text(62, 220, "Controller mode", 32, bold=True, limit=312)
    _symbol(d, "host", 76, 265, MUTED)
    d.text(101, 265, host, 18, MUTED, mono=True, limit=260)
    d.text(942, 170, "Live input", 20, BLUE, bold=True)
    d.text(940, 220, handheld_name, 32, bold=True, limit=284)
    d.text(942, 265, "Steam Controller 2", 19, MUTED)
    c.save()
    c.translate(_STEAM_X, _STEAM_Y)
    c.scale(_STEAM_SCALE, _STEAM_SCALE)
    c.translate(-480, 0)
    _steam_controller(d, state)
    c.restore()
    corners = _corner_pads(width, height)
    for side, bounds in corners.items():
        _thumb_pad(d, bounds, side, state)
    d.text(640, 474, "Drag to move · Tap to click", 18, MUTED, center=True)
    button(DISCONNECT, "Disconnect", "stop", "203650", INK, "48647f")
    d.text(640, 613, "Press View 3 times or hold L3 + R3 for 2 seconds", 17,
           MUTED, center=True)
    y = corners["l"][1] + 247
    d.box(360, y-33, 560, 1, 0, BORDER)
    rtt, hz = state.get("rtt_ms"), state.get("hz")
    for x, label, value in (
            (445, "Receiver link", state.get("route") or "LAN"),
            (640, "Round trip", f"{rtt:.2f} ms" if rtt is not None else "—"),
            (835, "Send rate", f"{hz:.0f} Hz" if hz else "—")):
        if x != 445:
            d.box(x-98, y-10, 1, 44, 0, BORDER)
        d.text(x, y-5, label, 16, MUTED, bold=True, center=True)
        d.text(x, y+25, value, 22, GREEN if x == 640 else INK, mono=True,
               bold=True, center=True, limit=170)


def _pc_selector(d, button, choices, focus):
    """Two full-size rows fit beside the controller at every handheld resolution."""
    d.text(63, 161, "Choose a PC", 30, bold=True, limit=288)
    if len(choices.items) > 2:
        page = choices.selected // 2 + 1
        pages = (len(choices.items)+1)//2
        button(PC_MORE, f"More {page}/{pages}", "next", CARD, BLUE, BORDER)
    start = choices.selected // 2 * 2
    for n, pc in enumerate(choices.items[start:start+2]):
        x, y, w, h = PC_ROWS[n]
        active, default = start+n == choices.selected, start+n == choices.default
        if focus == PC_ROWS[n]:
            d.box(x-5, y-5, w+10, h+10, 19, None, BLUE, 3)
        d.box(x, y, w, h, 14, "11332f" if active else CARD,
              GREEN if active else BORDER, 2 if active else 1.5)
        d.circle(x+30, y+42, 11, None, GREEN if active else MUTED, 2)
        if active:
            d.circle(x+30, y+42, 6, GREEN)
        d.text(x+57, y+28, pc.name, 22, INK, bold=True, limit=w-(177 if default else 76))
        address = pc.host if pc.name != pc.host else (
            "Steam Controller 2" if pc.output == "steam" else "Standard gamepad")
        d.text(x+57, y+58, address, 16, GREEN if active else MUTED, mono=True, limit=w-80)
        if default:
            d.box(x+w-106, y+14, 90, 28, 8, "20443f" if active else "223651")
            d.text(x+w-61, y+28, "Default", 15, GREEN if active else BLUE, center=True, bold=True)


def _handheld_battery(root=Path("/sys/class/power_supply")):
    """Read only the local system pack, never a paired peripheral or the PC."""
    try:
        supplies = sorted(root.iterdir())
    except OSError:
        return None
    level = None
    plugged = False
    for supply in supplies:
        try:
            fields = dict(row.split("=", 1) for row in
                          (supply / "uevent").read_text(encoding="ascii", errors="replace").splitlines()
                          if "=" in row)
            kind = fields.get("POWER_SUPPLY_TYPE", "")
            if fields.get("POWER_SUPPLY_SCOPE", "System") != "System":
                continue
            # Keep scanning after the battery. The power adapter can sort last
            # and remain online at full charge or a battery-care limit.
            if kind in ("Mains", "Wireless") or kind.startswith("USB"):
                # Linux reports 1 for fixed power and 2 for programmable USB PD.
                plugged |= fields.get("POWER_SUPPLY_ONLINE") in ("1", "2")
            elif (kind == "Battery" and level is None
                  and fields.get("POWER_SUPPLY_PRESENT", "1") == "1"):
                capacity = int(fields["POWER_SUPPLY_CAPACITY"])
                if 0 <= capacity <= 100:
                    level = capacity
                    plugged |= fields.get("POWER_SUPPLY_STATUS") == "Charging"
        except (OSError, ValueError, KeyError):
            continue
    return (level, plugged) if level is not None else None


def _battery_indicator(d, level, plugged):
    color = RED if level <= 15 else "facc15" if level <= 30 else GREEN
    d.box(367, 39, 2, 36, 1, BORDER)
    if plugged:
        d.path([(400, 43), (386, 59), (394, 59), (390, 71),
                (405, 54), (397, 54)], color)
    d.box(413, 46, 38, 22, 5, None, color, 2)
    d.box(454, 53, 3, 8, 1.5, color)
    if level:
        d.box(417, 50, max(2, 30 * level / 100), 14, 2, color)
    d.text(467, 57, f"{level}%", 21, color, bold=True, limit=74)


def _draw(c, width, height, host, state, focus=None, transport="wifi",
          bluetooth_available=False, handheld_name=None, output="steam", *, battery=None):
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
        if bounds == focus or (bounds == DISCONNECT and focus == ACTION):
            d.box(x-5, y-5, w+10, h+10, 19, None, BLUE, 3)
        d.box(x, y, w, h, 14, fill, outline, 1.6)
        size = 24 if bounds == ACTION else 17 if bounds == RUMBLE else 19
        c.select_font_face("sans-serif", 0, 1)
        c.set_font_size(size)
        span = c.text_extents(label)[4]
        _symbol(d, icon, x+(w-span)/2-5, y+h/2, fg)
        d.text(x+w/2+(21 if bounds == RUMBLE else 15), y+h/2, label, size, fg, center=True, bold=True)

    d.mark(64, 57, 54)
    end = 134 + d.text(134, 42, "Couch", 27, mono=True, bold=True)
    end += d.text(end, 42, "side", 27, GREEN, mono=True, bold=True)
    d.box(end+12, 29, 56, 26, 7, "12372f")
    d.text(end+40, 42, "BETA", 14, GREEN, bold=True, center=True)
    d.text(134, 75, "Virtual Controller", 19, MUTED, bold=True, limit=218)
    if battery is not None:
        _battery_indicator(d, *battery)
    tools = state.get("second_screen") if live and state.get("keyboard_available") else None
    button(CLOSE, "Close", "close", CARD, INK, BORDER)
    d.box(64, 110, 1156, 1.5, 0, BORDER)
    if not handheld_name:
        d.text(640, 325, "Unsupported handheld", 44, center=True, bold=True)
        d.text(640, 392, "Couchside couldn’t identify a supported handheld on this device.",
               23, MUTED, center=True)
        d.text(640, 432, "No controls were captured.", 21, MUTED, center=True)
        c.restore()
        return

    if idle and (picker := state.get("picker")):
        if picker.page:
            picker.draw(d, button)
            c.restore()
            return
        button(FIND, "Find a PC", "search", CARD, BLUE, BORDER)
    if live:
        delay = state.get("sleep_delay", 60)
        if state.get("rumble_available"):
            level = state.get("rumble_percent", 100)
            button(RUMBLE, f"Rumble {level}%" if level else "Rumble off", "rumble",
                   "143831" if level else CARD, GREEN if level else MUTED, GREEN if level else BORDER)
        button(AUTO_SLEEP, "Auto " + _DELAYS[delay], "clock", CARD, INK if delay else MUTED, BORDER)
        button(SLEEP, "Sleep now", "sleep", CARD, INK, BORDER)
        if state.get("keyboard_available"):
            if tools and tools.page:
                tools.draw(d, button, host)
                c.restore()
                return
            for bounds, name in zip(_TOOLS[output], ("Keyboard", "Shortcuts")):
                button(bounds, name, name.lower(), CARD, BLUE, "48647f")
        if output == "steam":
            _play_surface(d, width, height, host, state, handheld_name, button)
            c.restore()
            return
    else:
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
        detail = "Your controls go to the selected PC. Tap anywhere to wake the screen."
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

    choices = state.get("choices") if idle else None
    if choices:
        _pc_selector(d, button, choices, focus)
        if phase != "error" and not blocked:
            detail = ""
            if choices.selected != choices.default:
                button(PC_DEFAULT, "Make default", "star", CARD, BLUE, BORDER)
            else:
                d.text(64, 526, "Select a PC, then tap Connect.", 17, MUTED)
    else:
        d.circle(75, 170, 12, "16382f" if accent == GREEN else CARD)
        d.circle(75, 170, 6, accent)
        d.text(97, 170, status, 20, accent, bold=True)
        d.text(61, 231, "Controller mode" if live else state.get("pc_name", "Steam Machine"),
               48, bold=True, limit=488)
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
        d.text(64, (509 if choices else 337) + 25*row, line, 20,
               RED if phase == "error" else INK, limit=450)
    button(ACTION, action, "play" if idle else "stop",
           CARD if blocked else GREEN if idle else "203650",
           MUTED if blocked else DEEP if idle else INK,
           "48647f" if not idle else None)
    if not idle and not (live and state.get("keyboard_available")):
        d.text(64, 519, "Press View 3 times to disconnect", 19, bold=True)
        d.text(64, 550, "Or hold L3 + R3 for 2 seconds.", 17, MUTED)
    elif idle and not choices and phase != "error" and not blocked:
        d.text(64, 524, "Your controls stay local until you connect.", 17, MUTED, limit=462)

    # The diagram follows the output selected during pairing.
    c.save()
    if output == "standard":
        c.translate(567, 129)
        c.scale(.977, .977)
        _gamepad(d, state)
    else:
        c.translate(889, 144)
        c.scale(.57, .57)
        c.translate(-480, 0)
        _steam_controller(d, state)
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


def run(host, start, bluetooth_available=False, handheld_name=None, output="steam", *, choices=None):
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
    picker = None
    multiple = choices and len(choices.items) > 1
    if choices and choices.items:
        host, output = choices.current.host, choices.current.output
    held_keys = set()
    pads = TouchPads()
    tools = _SecondScreen(pads)
    thumbs = _ThumbGestures(pads)
    panel, guard, panel_timer = None, None, None
    suppress_until, retry_at = 0., 0.
    sleep_delay, last_touch, fading = 60, None, None
    keyboard_ready = None
    black = False
    battery, next_battery = None, 0.
    battery_busy = threading.Event()

    def read_battery():
        nonlocal battery
        try:
            value = _handheld_battery()
            with lock:
                if value != battery:
                    battery = value
                    changed.set()
        finally:
            battery_busy.clear()

    def release_panel():
        nonlocal panel
        if panel is not None:
            reader, panel = panel, None
            thumbs.last.clear()
            tools.show(0)
            reader.close()

    def poll_thumbs():
        # Gamescope's compatibility mouse can remain pressed indefinitely
        # even with no fingers down. No GTK button event is needed to start,
        # end or wake from a gesture on the built-in panel.
        nonlocal panel, suppress_until, retry_at
        now = time.monotonic()
        if now < retry_at:
            return True
        try:
            width, height = canvas.get_allocated_width(), canvas.get_allocated_height()
            if not (window.is_active() and window.has_toplevel_focus() and
                    width*5 == height*8 and guard.active()):
                release_panel()
                return True
            first = panel is None
            if first:
                from .legion import ThumbScreen
                panel = ThumbScreen.open()
                if panel is None:
                    retry_at = now + 5
                    return True
            points = panel.points()
            if not points and not thumbs.last:
                return True
            suppress_until = now + .20
            if not thumbs.last and not tools.page:
                pads.clear()
            # Ignore touches already held when switching from another app.
            # A wake gesture can include more than one finger.
            if first or fading is not None:
                if not first and points and any(f not in thumbs.last for f in points):
                    screen(False)
                thumbs.last = dict.fromkeys(points, (0, 0))
                return True
            # A second thumb in the same frame must never land on a key
            # that only appeared because the first thumb changed pages.
            def layout():
                return (tools.page, tools.assign, tools.edit, tools.bank, fading, stop, closing,
                        choices.selected if multiple else None,
                        picker.revision if picker else None)
            with lock:
                original = layout()
                thumbs.sync(points, width, height,
                            lambda x, y: layout() != original or begin(x, y))
        except (OSError, ValueError, RuntimeError):
            retry_at = now + 1
            release_panel()
        return True

    def screen(asleep):
        # Only blank this window. Suspending the device would drop the
        # controller and changing the backlight could affect other apps.
        nonlocal last_touch, fading, black
        last_touch, black = time.monotonic(), False
        if asleep == (fading is not None):
            return
        fading = last_touch if asleep else None
        tools.show(0)
        surface = canvas.get_window()
        if surface:
            cursor = (Gdk.Cursor.new_for_display(surface.get_display(), Gdk.CursorType.BLANK_CURSOR)
                      if asleep else None)
            surface.set_cursor(cursor)
        canvas.queue_draw()

    def live():
        return stop is not None and not stop.is_set() and state.get("phase") == "live"

    def options():
        return ((RUMBLE,) if state.get("rumble_available") else ()) + (AUTO_SLEEP, SLEEP)

    def finish(error):
        nonlocal stop, closing, focus, keyboard_ready
        keyboard_ready = None
        if focus in (RUMBLE, AUTO_SLEEP, SLEEP):
            focus = ACTION
        screen(False)
        tools.show(0)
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
        nonlocal keyboard_ready
        with lock:
            # Gamescope can take a couple of seconds to enumerate a newly
            # created keyboard. Never delay the controller loop or buffer text.
            if delta.get("keyboard_available"):
                now = time.monotonic()
                if keyboard_ready is None:
                    keyboard_ready = now + 2
                if now < keyboard_ready:
                    delta = dict(delta, keyboard_available=False)
            elif delta.get("phase") != "live" or delta.get("keyboard_available") is False:
                keyboard_ready = None
            if delta.get("phase", "live") != "live":
                pads.clear()
                state.pop("keyboard_available", None)
            elif delta.get("keyboard_available") is False:
                pads.keys.clear()
            state.update(delta)
        changed.set()

    def worker(cancel, selected):
        error = ""
        try:
            start(cancel, update, selected, pads)
        except Exception as exc:
            if not (cancel.is_set() and isinstance(exc, ConnectionAbortedError)):
                error = str(exc) or type(exc).__name__
        finally:
            GLib.idle_add(finish, error)

    def pc_targets():
        if stop is not None:
            return ()
        find = (FIND,) if picker else ()
        if not multiple:
            return find
        first = choices.selected // 2 * 2
        rows = PC_ROWS[:len(choices.items)-first]
        if len(choices.items) > 2:
            rows += (PC_MORE,)
        if (choices.selected != choices.default and state.get("phase") != "error"
                and (transport != "bluetooth" or bluetooth_available)):
            rows += (PC_DEFAULT,)
        return rows + find

    def select_pc(index):
        nonlocal host, output, transport, focus, bluetooth_available
        pads.clear()
        choices.selected = index
        pc = choices.current
        host, output = pc.host, pc.output
        state.clear()
        transport = "wifi"
        focus = ACTION if focus is not None else None
        bluetooth_available = False
        changed.set()

        # Check the selected radio only. BlueZ may take seconds to answer,
        # and a stale reply must never enable another PC's Bluetooth button.
        def checked(result):
            nonlocal bluetooth_available
            if choices.current is pc:
                bluetooth_available = result
                changed.set()
            return False

        def check_radio():
            from . import bluetooth_link, link
            GLib.idle_add(checked, bluetooth_link.available(link.bluetooth_address(pc.folder)))
        threading.Thread(target=check_radio, args=(), daemon=True).start()

    def paired():
        nonlocal multiple
        multiple = len(choices.items) > 1
        select_pc(choices.selected)

    if choices is not None and handheld_name and Path(__file__).with_name("pairing_ui.py").is_file():
        from .pairing_ui import Picker
        picker = Picker(choices, GLib.idle_add, canvas.queue_draw, paired)
        if not choices.items:
            picker.scan()

    def activate(target):
        nonlocal closing, stop, transport, focus, sleep_delay
        if target == CLOSE:
            if picker and picker.page:
                picker.close()
        elif picker and picker.page:
            picker.activate(target)
            return True
        elif target == FIND:
            if picker and stop is None:
                focus = None
                picker.scan()
            return True
        elif choices is not None and not choices.items:
            return True
        if target in PC_ROWS or target in (PC_MORE, PC_DEFAULT):
            if target not in pc_targets():
                return True
            if target == PC_DEFAULT:
                try:
                    choices.make_default()
                except RuntimeError as exc:
                    state.update(phase="error", error=str(exc))
                focus = ACTION if focus is not None else None
                changed.set()
            elif target == PC_MORE:
                index = (choices.selected // 2 + 1) * 2
                select_pc(index if index < len(choices.items) else 0)
            else:
                select_pc(choices.selected // 2 * 2 + PC_ROWS.index(target))
            return True
        if not handheld_name and target != CLOSE:
            return True
        if target in (RUMBLE, AUTO_SLEEP, SLEEP):
            if live():
                if target == RUMBLE and state.get("rumble_available"):
                    levels = _RUMBLE_LEVELS
                    pads.rumble_percent = levels[(levels.index(pads.rumble_percent)+1) % len(levels)]
                if target == AUTO_SLEEP:
                    delays = tuple(_DELAYS)
                    sleep_delay = delays[(delays.index(sleep_delay)+1) % len(delays)]
                screen(target == SLEEP)
                changed.set()
            return True
        if target in TRANSPORTS:
            if stop is None and transport != TRANSPORTS[target]:
                pads.clear()
                transport = TRANSPORTS[target]
                focus = None if focus is None else ACTION
                state.clear()
                changed.set()
            return True
        pads.clear()
        screen(False)
        closing = closing or target == CLOSE
        if stop is not None:
            stop.set()
            changed.set()
        elif closing:
            window.destroy()
        elif transport == "wifi" or bluetooth_available:
            if focus in TRANSPORTS or focus in pc_targets():
                focus = ACTION
            state.clear()
            state["phase"] = "connecting"
            changed.set()
            stop = threading.Event()
            threading.Thread(target=worker, args=(stop, transport), daemon=True).start()
        return True

    def draw(widget, c):
        if fading is not None and black and live():
            c.set_source_rgb(0, 0, 0)
            c.paint()
            return
        with lock:
            snapshot = state.copy()
            charge = battery
        if snapshot.get("phase") == "live":
            snapshot.update(sleep_delay=sleep_delay, rumble_percent=pads.rumble_percent)
            if snapshot.get("keyboard_available"):
                snapshot["second_screen"] = tools
        if stop and stop.is_set():
            snapshot["phase"] = "stopping"
        if picker and stop is None:
            snapshot["picker"] = picker
        if choices and choices.items:
            snapshot["pc_name"] = choices.current.name
            if multiple and stop is None:
                snapshot["choices"] = choices
        label = choices.current.name if choices and choices.items and live() else host
        _draw(c, widget.get_allocated_width(), widget.get_allocated_height(), label, snapshot,
              picker.focus if picker and picker.page else focus,
              transport, bluetooth_available, handheld_name, output, battery=charge)
        if fading is not None and live():
            c.set_source_rgba(0, 0, 0, min(1, (time.monotonic()-fading)/_FADE))
            c.paint()

    def begin(x, y):
        screen(False)
        if picker and picker.page:
            for target in picker.targets():
                if _inside(target, x, y):
                    picker.focus = None
                    return activate(target)
            return True
        if live() and state.get("keyboard_available") and y >= 110:
            if tools.page:
                tools.press(x, y)
                canvas.queue_draw()
                return True
            for page, bounds in enumerate(_TOOLS[output], 1):
                if _inside(bounds, x, y):
                    tools.show(page)
                    canvas.queue_draw()
                    return True
        primary = DISCONNECT if live() and output == "steam" else ACTION
        for target in (primary, CLOSE) + (options() if live() else (WIFI, BLUETOOTH) + pc_targets()):
            if _inside(target, x, y):
                return activate(ACTION if target == DISCONNECT else target)
        return output != "steam" or not live() or bool(tools.page)

    def pointer(widget, event, sequence, action):
        if guard is not None and action == "begin":
            poll_thumbs()  # GTK can win the race with the next polling tick.
        if time.monotonic() < suppress_until:
            return True  # Do not replay a physical touch as a mouse click.
        if fading is not None:
            if action == "begin":
                screen(False)
            return True
        width, height = widget.get_allocated_width(), widget.get_allocated_height()
        scale, left, top = _layout(width, height)
        x, y = (event.x-left)/scale, (event.y-top)/scale
        if action == "begin" and begin(x, y):
            return True
        with lock:
            if output == "steam" and live():
                pads.gesture(sequence, action, x, y, _corner_pads(width, height))
        # Consume native touch events so GTK won't also synthesize a click.
        return True

    def touch(widget, event):
        action = {Gdk.EventType.TOUCH_BEGIN: "begin", Gdk.EventType.TOUCH_UPDATE: "update",
                  Gdk.EventType.TOUCH_END: "end", Gdk.EventType.TOUCH_CANCEL: "cancel"}[event.type]
        return pointer(widget, event, event.get_event_sequence(), action)

    def click(widget, event):
        if event.button != 1:
            return False
        # GTK delivers double/triple clicks in addition to normal presses.
        if getattr(event, "type", Gdk.EventType.BUTTON_PRESS) != Gdk.EventType.BUTTON_PRESS:
            return True
        return pointer(widget, event, None, "begin")

    def lost_focus(*_):
        held_keys.clear()
        release_panel()
        tools.show(0)
        canvas.queue_draw()
        return False

    def key(_widget, event):
        nonlocal focus
        if picker and picker.page:
            if event.keyval in held_keys:
                return True
            if event.keyval in (Gdk.KEY_Escape, Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space):
                held_keys.add(event.keyval)
            target = picker.key(Gdk, event.keyval)
            if target is not None:
                activate(target)
            return True
        if tools.page:
            if event.keyval == Gdk.KEY_Escape:
                tools.show(0)
                canvas.queue_draw()
            return True
        if event.keyval == Gdk.KEY_Escape:
            return activate(CLOSE)
        if fading is not None:
            screen(False)
            held_keys.add(event.keyval)
            return True
        screen(False)
        if event.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space):
            # A held Enter must not immediately cancel its own connection.
            if event.keyval in held_keys:
                return True
            held_keys.add(event.keyval)
            return activate((focus or ACTION) if handheld_name else CLOSE)
        if not handheld_name:
            return False
        if event.keyval in (Gdk.KEY_Tab, Gdk.KEY_Left, Gdk.KEY_Right, Gdk.KEY_Up, Gdk.KEY_Down):
            targets = (ACTION, *pc_targets(), WIFI, BLUETOOTH, CLOSE) if stop is None else (ACTION, CLOSE)
            if live():
                targets += options()
            step = -1 if event.keyval in (Gdk.KEY_Left, Gdk.KEY_Up) else 1
            focus = targets[(targets.index(focus) + step) % len(targets)] if focus in targets else ACTION
            canvas.queue_draw()
            return True
        return False

    def refresh():
        nonlocal last_touch, black, next_battery
        now = time.monotonic()
        if tools.page and (not live() or not state.get("keyboard_available")):
            tools.show(0)
        if not live():
            if fading is not None:
                screen(False)
            last_touch = None
        elif fading is not None:
            # Do not redraw the diagram at the input refresh rate in sleep.
            if not black:
                black = now - fading >= _FADE
                canvas.queue_draw()
            return True
        elif last_touch is None or pads.active():
            last_touch = now
        elif sleep_delay and now - last_touch >= sleep_delay:
            screen(True)
        # A sysfs read can wait on firmware. Keep it off GTK and the input loop.
        if handheld_name and fading is None and now >= next_battery and not battery_busy.is_set():
            next_battery = now + 5
            battery_busy.set()
            threading.Thread(target=read_battery, args=(), daemon=True).start()
        if changed.is_set():
            changed.clear()
            canvas.queue_draw()
        return True

    for mask in (Gdk.EventMask.TOUCH_MASK, Gdk.EventMask.BUTTON_PRESS_MASK,
                 Gdk.EventMask.BUTTON_RELEASE_MASK, Gdk.EventMask.BUTTON1_MOTION_MASK):
        canvas.add_events(mask)
    canvas.connect("draw", draw)
    canvas.connect("touch-event", touch)
    canvas.connect("button-press-event", click)
    canvas.connect("button-release-event", lambda w, e: e.button == 1 and pointer(w, e, None, "end"))
    canvas.connect("motion-notify-event", lambda w, e: pointer(w, e, None, "update"))
    canvas.connect("grab-broken-event", lost_focus)
    window.connect("key-press-event", key)
    window.connect("key-release-event", lambda _, e: held_keys.discard(e.keyval))
    window.connect("focus-out-event", lost_focus)
    window.connect("delete-event", lambda *_: activate(CLOSE))
    window.connect("destroy", lambda *_: Gtk.main_quit())
    window.show_all()
    if handheld_name == "Legion Go 2":
        from .legion import GamescopeFocus
        xid = getattr(window.get_window(), "get_xid", None)
        guard = GamescopeFocus.open(xid()) if xid else None
        if guard is not None:
            panel_timer = GLib.timeout_add(8, poll_thumbs)
    timer = GLib.timeout_add(33, refresh)
    # Steam's Exit Game sends SIGTERM. Let the capture context settle before
    # closing the window so InputPlumber can return to the original target.
    sources = [GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: activate(CLOSE))
               for sig in (signal.SIGINT, signal.SIGTERM)]
    try:
        Gtk.main()
    finally:
        if picker and picker.page:
            picker.close()
        if panel_timer is not None:
            GLib.source_remove(panel_timer)
        if guard is not None:
            guard.close()
        release_panel()
        pads.clear()
        GLib.source_remove(timer)
        for source in sources:
            GLib.source_remove(source)
        if stop:
            stop.set()
