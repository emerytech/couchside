#!/usr/bin/env python3
"""Render the Virtual Controller library set from the launcher's original vector art.

From the repo root: uv run --with cairocffi --with pillow scripts/make-controller-art.py
Only the resulting PNGs are needed by SteamOS. The display lettering is drawn
here so the title stays sharp and doesn't depend on a particular display font.
"""
from pathlib import Path
import io
import math
import sys

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "virtual-controller"
sys.path.insert(0, str(MODULE))
from py_modules.launcher import _Canvas, _steam_controller, _steam_shell, cairo, NAVY, GREEN, INK

# A compact, clipped-corner display alphabet. Each counter is a second contour.
LETTERS = {
    "A": ("0 70 14 0 42 0 56 70 39 70 37 56 19 56 17 70",
          "21 42 35 42 30 14 26 14"),
    "C": ("52 24 35 24 35 16 33 14 19 14 17 16 17 54 19 56 33 56 35 54 35 45 52 45 52 61 43 70 9 70 0 61 0 9 9 0 43 0 52 9",),
    "E": ("0 0 46 0 46 14 17 14 17 27 42 27 42 41 17 41 17 56 46 56 46 70 0 70",),
    "I": ("0 0 17 0 17 70 0 70",),
    "L": ("0 0 17 0 17 55 45 55 45 70 0 70",),
    "N": ("0 0 18 0 38 38 38 0 54 0 54 70 37 70 16 31 16 70 0 70",),
    "O": ("0 9 9 0 45 0 54 9 54 61 45 70 9 70 0 61",
          "17 17 20 14 34 14 37 17 37 53 34 56 20 56 17 53"),
    "R": ("0 0 44 0 53 9 53 35 44 44 55 70 36 70 27 46 17 46 17 70 0 70",
          "17 14 33 14 36 17 36 29 33 32 17 32"),
    "T": ("0 0 51 0 51 15 34 15 34 70 17 70 17 15 0 15",),
    "U": ("0 0 17 0 17 53 20 56 34 56 37 53 37 0 54 0 54 61 45 70 9 70 0 61",),
    "V": ("0 0 18 0 27 53 29 53 38 0 56 0 42 70 14 70",),
}


def lettering(d, word, x, y, width, height, color):
    c = d.c
    c.save()
    c.translate(x + height*.12, y)
    c.transform(cairo.Matrix(1, 0, -.12, 1, 0, 0))
    boxes = [max(map(int, LETTERS[k][0].split()[::2])) for k in word]
    c.scale((width-height*.12)/(sum(boxes)+6*(len(word)-1)), height/70)
    c.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    for char, span in zip(word, boxes):
        c.new_path()
        for line in LETTERS[char]:
            coords = iter(map(int, line.split()))
            c.move_to(next(coords), next(coords))
            for px, py in zip(coords, coords):
                c.line_to(px, py)
            c.close_path()
        d.finish(color)
        c.translate(span+6, 0)
    c.restore()


def lockup(d, x, y, width):
    c = d.c
    c.save()
    c.translate(x, y)
    c.scale(width/288, width/288)
    d.mark(0, 0, 57)
    # Fit both halves into a fixed box on any host.
    c.translate(74, 0)
    c.select_font_face("monospace", 0, 1)
    c.set_font_size(39)
    c.scale(213/c.text_extents("Couchside")[4], 1)
    w = d.text(0, 0, "Couch", 39, INK, mono=True, bold=True)
    d.text(w, 0, "side", 39, GREEN, mono=True, bold=True)
    c.restore()


def signal_field(d, x, y, scale=1):
    c = d.c
    c.save()
    c.translate(x, y)
    c.scale(scale, scale)
    # Flat screen-print layers, orbit rings and registration marks.
    c.rotate(-.31)
    for offset, thick, color in [(-256, 3, "135051"), (-230, 9, "165c58"),
                                 (-202, 372, "10383f"), (174, 11, "16635b"),
                                 (192, 3, "249074"), (228, 1, "184052")]:
        c.rectangle(-1700, offset, 3400, thick)
        d.finish(color)
    d.circle(0, 0, 318, "102837", "184957", 2)
    d.circle(0, 0, 286, "103f43")
    d.circle(0, 0, 259, d.gradient((0, -260, 0, 260), "4ae1ac", "24ae8a", "146d65"))
    for r, start, end, weight, color in [
            (343, .17, 1.1, 3, "22636b"), (337, -2.94, -.98, 2, "246069"),
            (298, -2.87, -1.83, 6, GREEN), (297, .15, 1.72, 7, "259b7a"),
            (280, 1.42, 3.0, 2, "49dcaa"), (244, -2.45, 1.45, 4, "88f9cd"),
            (215, -.35, 2.82, 3, "46d5ac")]:
        c.new_path()
        c.arc(0, 0, r, start, end)
        d.finish(None, color, weight)
    for i in range(90):
        c.rotate(math.tau/90)
        if i%30 < 17:
            c.rectangle(307, 0, 9 if i%5 == 0 else 4, 2)
            d.finish("3e9a91")
    for dx, dy in [(-319, 72), (255, -214), (-235, -205), (290, 120), (133, 248)]:
        d.box(dx-9, dy-1.5, 18, 3, 1, "96ffe0")
        d.box(dx-1.5, dy-9, 3, 18, 1, "96ffe0")
    for i in range(12):
        for j in range(6):
            for side in (-1, 1):
                d.circle(side*(283+i*12), side*(j*12-96), 2.3-i*.13, "42ab8b")
    c.restore()


def illustration(d, x, y, width):
    c = d.c
    c.save()
    c.translate(x, y)
    c.rotate(-.17)
    c.scale(width/960, width/960)
    c.translate(-480, -345)
    # Use the exact front panel from the live display. Its alpha doubles as
    # the stencil for the cast shadow and rim light on the dark grips.
    c.push_group()
    _steam_controller(d, {"phase": "live"})
    pad = c.pop_group()
    for dx, dy, color in [(3, 21, "071826"), (0, 9, "1c997d"), (-5, -5, "a6ffda"),
                          (5, -5, "64edbf"), (-5, 4, "4ae2ad"), (5, 4, "4ae2ad")]:
        c.save()
        c.translate(dx, dy)
        d.ink(color)
        c.mask(pad)
        c.restore()
    c.set_source(pad)
    c.paint()
    c.restore()


def icon(d):
    # Keep the silhouette and control positions, with bolder details that
    # stay distinct at Steam's sidebar size.
    c = d.c
    c.save()
    d.box(0, 0, 512, 512, 110, d.gradient((52, 0, 418, 510), "94ffda", GREEN, "128572"))
    c.translate(256, 264)
    c.scale(.50, .50)
    c.translate(-480, -345)
    _steam_shell(d, {})
    d.box(177, 83, 54, 144, 10, INK)
    d.box(132, 128, 144, 54, 10, INK)
    for x, y in ((756, 97), (814, 155), (698, 155), (756, 213)):
        d.circle(x, y, 28, INK)
    for side in (-1, 1):
        d.circle(480+side*125, 207, 55, NAVY, "c3d6e1", 19)
        c.save()
        c.translate(480+side*174, 395)
        c.rotate(-side*.154)
        d.box(-91, -91, 182, 182, 34, d.gradient((0, -94, 0, 94), "547084", "344553"),
              "81efca", 14)
        c.restore()
    d.mark(424, 111, 112)
    c.restore()


def title(d, x, y, w):
    lockup(d, x+w*.046, y+w*.051, w*.49)
    lettering(d, "VIRTUAL", x+w*.017, y+w*.154, w*.73, w*.154, INK)
    lettering(d, "CONTROLLER", x, y+w*.329, w, w*.154, GREEN)


def render(d, name):
    c = d.c
    if name == "logo":
        title(d, 20, 10, 700)
        return
    if name == "icon":
        icon(d)
        return
    d.ink(NAVY)
    c.paint()
    if name == "portrait":
        signal_field(d, 303, 602, .86)
        illustration(d, 287, 583, 539)
        lockup(d, 185, 67, 230)
        lettering(d, "VIRTUAL", 110, 126, 380, 77, INK)
        lettering(d, "CONTROLLER", 35, 217, 530, 77, GREEN)
    elif name == "landscape":
        signal_field(d, 719, 217, .79)
        illustration(d, 690, 213, 413)
        title(d, 38, 109, 433)
    else:
        signal_field(d, 1395, 310, 1.43)
        illustration(d, 1380, 295, 701)


if __name__ == "__main__":
    for name, w, h in [("portrait", 600, 900), ("landscape", 920, 430), ("hero", 1920, 620),
                       ("logo", 740, 368), ("icon", 512, 512)]:
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, w*3, h*3)
        canvas = cairo.Context(surface)
        canvas.scale(3, 3)
        render(_Canvas(canvas), name)
        stream = io.BytesIO()
        surface.write_to_png(stream)
        stream.seek(0)
        with Image.open(stream) as im:
            im.resize((w, h), Image.Resampling.LANCZOS).save(
                MODULE / f"controller-{name}.png", optimize=True)
