#!/usr/bin/env python3
"""Agent-served LED theme catalog + generators.

Run: python3 tests/test_led_themes.py

WHY THIS EXISTS: built-in strip themes live in the AGENT (not the app), so a new
theme ships with an agent update and appears in the app with no app-store
resubmit. GET /api/leds/themes serves the catalog; POST /api/leds/theme
generates a strip-SIZED sequence and plays it. This pins:

  1. ALLOWLIST: a theme id is looked up in the frozen LED_THEMES; an unknown /
     non-string / unhashable id yields None (-> 404), never a crash, never a
     generated frame.
  2. GENERATORS ARE WELL-FORMED at any strip length: every frame is exactly n
     cells of valid RGB-or-None, and holds is one in-range int per frame.
  3. DETERMINISM: the same theme renders identically twice (flicker is a hash,
     not random) -> unit-testable and reproducible on the strip.
  4. CATALOG matches the generators (discovery == what apply accepts).
"""
import importlib.util
import os
import sys
import tempfile
from pathlib import Path
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "couchsided", os.path.join(ROOT, "agent", "couchsided.py"))
cs = importlib.util.module_from_spec(_spec)
sys.modules["couchsided"] = cs
_spec.loader.exec_module(cs)

FAILURES = []


def check(name, got, want):
    if got == want:
        print("  PASS  %s" % name)
    else:
        print("  FAIL  %s (got %r, want %r)" % (name, got, want))
        FAILURES.append(name)


# Every cue has a packaged default; a personal replacement wins independently.
with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, HOME=home), \
     mock.patch.object(cs.subprocess, "Popen") as play, mock.patch.object(cs.threading, "Thread"):
    base = Path(home) / ".local/share/couchside"
    defaults = base / "bundled-crimson-saber"
    custom = base / "crimson-saber"
    defaults.mkdir(parents=True)
    custom.mkdir()
    for cue in ("ignition", "deactivation", "deactivation-menu"):
        name = cue + ".wav"
        sound = (Path(ROOT) / "agent/crimson-saber" / name).read_bytes()
        check(name + " WAV header", sound[:4] + sound[8:12], b"RIFFWAVE")
        (defaults / name).write_bytes(sound)
        cs._saber_sound(cue)
        check(name + " bundled default", play.call_args.args[0][-1], str(defaults / name))
        (custom / name).write_bytes(sound)
        cs._saber_sound(cue)
        check(name + " custom override", play.call_args.args[0][-1], str(custom / name))
    cs._saber_audio_process = None


def is_cell(c):
    return c is None or (isinstance(c, tuple) and len(c) == 3
                         and all(isinstance(v, int) and 0 <= v <= 255 for v in c))


# --- 2. generators well-formed at any length --------------------------------
print("2. generators produce n-sized, valid frames at every strip length")
for n in (1, 2, 8, 30, 60, 144):
    for tid, (label, gen) in cs.LED_THEMES.items():
        frames, holds = gen(n)
        ok_frames = len(frames) >= 1 and all(len(f) == n for f in frames)
        ok_cells = all(is_cell(c) for f in frames for c in f)
        ok_holds = (len(holds) == len(frames)
                    and all(isinstance(h, int) and 30 <= h <= 60000 for h in holds))
        check("%s n=%d frames sized to n" % (tid, n), ok_frames, True)
        check("%s n=%d cells valid RGB/None" % (tid, n), ok_cells, True)
        check("%s n=%d holds one int per frame in range" % (tid, n), ok_holds, True)

# The translucent blade must stay lit across its full length, including the loop seam.
saber, holds = cs.LED_THEMES["crimson_saber"][1](16)
check("saber keeps a red floor under the shimmer",
      all(r >= 200 and g < 32 and b < 12 for frame in saber for r, g, b in frame), True)
check("saber emitter is warmer than the tip", all(f[-1][1] > f[0][1] for f in saber), True)
check("red channel animates through a red filter", len({f[-1][0] for f in saber}) > 4, True)
check("idle glow varies in unison across the blade", all(
    len({c[0] - d[0] for c, d in zip(frame, saber[0])}) == 1 for frame in saber), True)
check("red changes smoothly including wraparound", all(
    abs(c[0] - d[0]) <= 7 for a, b in zip(saber, saber[1:] + saber[:1])
    for c, d in zip(a, b)), True)

spec = {"theme": "crimson_saber", "effect": "sequence", "members": list(range(17)),
        "frames": [[{"r": 224, "g": 5, "b": 2}] * 17], "speed": 50,
        "color": {}, "t0": 1.0, "sleep_offset": 20.0}
cs._saber_check_wake(spec, 50.0, 26.0)
check("wake arms ignition sound", spec.pop("ignition_sound_pending"), True)
check("wake begins dark", cs._seq_compute_frame(spec, 50.0), [None] * 17)
check("half ignition lights the hilt side", [bool(c) for c in
      cs._seq_compute_frame(spec, 50.475)], [False] * 8 + [True] * 9)
cs._saber_check_wake(spec, 52.0, 26.0)
check("steady glow does not rearm sound", "ignition_sound_pending" in spec, False)
check("ignition runs once per wake", (spec["t0"], cs._seq_compute_frame(spec, 52.0)),
      (50.0, spec["frames"][0]))

cs._saber_check_wake(spec, 53.0, None)
check("an interrupted clock sample leaves the baseline alone", spec["sleep_offset"], 26.0)

owner = {"theme": "crimson_saber"}
with mock.patch.dict(cs._SEQ_ACTIVE, {"strip": owner}, clear=True), \
     mock.patch.object(cs, "_saber_retract", side_effect=lambda owners:
                       cs._SEQ_ACTIVE.update(strip={"theme": "rainbowflow"})), \
     mock.patch.object(cs, "apply_strip_effect") as off:
    check("a newer effect survives an overlapping power toggle",
          cs.apply_led_theme("saber_power", "strip", 100).get("superseded"), True)
    off.assert_not_called()

# Steam menu events may be split across writes or rotate with the Steam log.
marker = b"SteamUI: INFO: SuspendResume: PrepareForSystemSuspend succeeded\r\n"
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "steam.log"
    path.write_bytes(marker)
    events = cs._saber_menu_events(path)
    check("ignore old menu requests", next(events), False)
    with path.open("ab") as log:
        log.write(marker[:20])
    check("wait for a complete menu event", next(events), False)
    with path.open("ab") as log:
        log.write(marker[20:])
    check("detect menu request", next(events), True)
    check("handle each menu request once", next(events), False)
    path.rename(path.with_suffix(".old"))
    path.write_bytes(marker)
    check("follow rotated log", next(events), True)

# Replay gdbus monitor output through a pipe, without suspending the test host.
rfd, wfd = os.pipe()
stream = os.fdopen(rfd, "rb")
with os.fdopen(wfd, "wb") as writer:
    writer.write(b"Monitoring signals on object\n"
                 b"/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep (true,)\n"
                 b"/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForSleep (false,)\n")
monitor = mock.Mock(stdout=stream)
before, after = mock.Mock(), mock.Mock()
seen = []
blade = {"theme": "crimson_saber", "sleep_request": object()}

def transition(sleeping):
    seen.append(sleeping)
    if not sleeping:
        cs._SEQ_ACTIVE.clear()

with mock.patch.dict(cs._SEQ_ACTIVE, {"strip": blade}, clear=True), \
     mock.patch.object(cs, "_saber_prepare_sleep", side_effect=transition), \
     mock.patch.object(cs.subprocess, "Popen", side_effect=[monitor, before, after]):
    cs._saber_watch_sleep()
check("received sleep and wake", seen, [True, False])
check("sleep consumed pending cancellation timer token", "sleep_request" in blade, False)
check("released inhibitor before sleep and on deselection",
      (before.stdin.close.call_count, after.stdin.close.call_count), (1, 1))

# --- 3. deterministic -------------------------------------------------------
print("3. same theme renders identically (flicker is a hash, not random)")
for tid, (_l, gen) in cs.LED_THEMES.items():
    a = gen(24)
    b = gen(24)
    check("%s deterministic" % tid, a, b)

# --- 4. catalog matches generators ------------------------------------------
print("4. catalog == generators")
cat = cs.leds_theme_catalog()
check("catalog ids == LED_THEMES keys",
      [c["id"] for c in cat], list(cs.LED_THEMES) + ["saber_power"])
check("every catalog row has a label",
      all(isinstance(c.get("label"), str) and c["label"] for c in cat), True)

# --- 1. allowlist + degrade-closed on apply ---------------------------------
print("1. apply_led_theme: frozen id lookup, degrade closed")
_saved_strips = cs._led_strips
_saved_apply = cs.apply_strip_sequence
try:
    applied = []
    cs._led_strips = lambda names=None: {"rgb": ["rgb0", "rgb1", "rgb2", "rgb3"]}
    cs.apply_strip_sequence = (lambda prefix, frames, hold_ms, brightness, loop=True,
                               holds=None, theme=None: applied.append((prefix, len(frames), len(frames[0]))) or
                               {"ok": True, "strip": prefix})

    # unknown / bad theme ids -> None, nothing applied
    for bad in ("nope", "PORTAL", "portal ", "", None, 5, {"a": 1}, ["portal"]):
        applied.clear()
        r = cs.apply_led_theme(bad, "rgb", 100)
        check("theme %r -> None, nothing applied" % (bad,), (r, applied), (None, []))

    # unknown strip -> None
    applied.clear()
    check("unknown strip -> None",
          cs.apply_led_theme("portal", "nosuch", 100), None)
    check("  and nothing applied", applied, [])

    # valid -> applies a 4-cell sequence (matches the mock strip length)
    for tid in cs.LED_THEMES:
        applied.clear()
        r = cs.apply_led_theme(tid, "rgb", 100)
        check("%s applies to the 4-LED strip" % tid,
              (r is not None and applied and applied[0][2] == 4), True)
finally:
    cs._led_strips = _saved_strips
    cs.apply_strip_sequence = _saved_apply

print()
if FAILURES:
    print("FAILED: %s" % ", ".join(FAILURES))
    sys.exit(1)
print("all LED theme tests passed")
