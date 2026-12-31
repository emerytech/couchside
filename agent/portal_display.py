"""Local, temporary Steam display for a Bazzite NVIDIA host with no monitor.

No network protocol, enrollment, desktop capture or persistent unit. The
agent obtains its own local approval only after the display is ready.
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time


BASE = Path(__file__).resolve().parent
RUNTIME = Path("/run/user/1000")
PRIVATE = RUNTIME / "couchside-portal-display"
UNIT = PRIVATE.name + ".service"
GROUP = "/user.slice/user-1000.slice/user@1000.service/app.slice/" + UNIT
X11 = Path("/tmp/.X11-unix")
DRM = Path("/sys/class/drm")
PROC = Path("/proc")
CGROUP = Path("/sys/fs/cgroup") / GROUP.lstrip("/")
ICD = Path("/usr/share/vulkan/icd.d/nvidia_icd.x86_64.json")
TOOLS = ("systemd-run", "systemctl", "xprop", "steam", "gamescope", "nvidia-smi", "ss", "pgrep")
UNSUPPORTED = "This setup needs Bazzite Deck NVIDIA with all displays disconnected."
BUSY = "Finish your game, disconnect Portal and return to Steam Home. Then retry."
STALE = "Cannot verify the private display. Save your games, sign out and sign back in, then retry."
STARTING = "Wait for Steam updates to finish and retry. If Steam needs a login, sign in locally first."
LAYOUT = ("Headless Portal needs KDE to reserve X displays :0 and :1 and leave :2 and :3 free. "
          "Sign in to the standard Bazzite Plasma Wayland desktop or use Gaming Mode with a display.")


class Unavailable(RuntimeError):
    """Only these static messages are safe to return to the caller."""


def need(condition, message=STALE):
    if not condition:
        raise Unavailable(message)


def _agent():
    path = BASE / "portal_addon.py"
    info = path.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022,
         "Update Couchside and try again.")
    spec = importlib.util.spec_from_file_location("portal_addon", path)
    agent = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(agent)
    agent.PINNED = agent.release()
    return agent


def run(*args, timeout=2, codes=(0,)):
    proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=timeout, text=True)
    if proc.returncode not in codes:
        raise subprocess.CalledProcessError(proc.returncode, args)
    return proc.stdout.strip()


def owned(path, kind, mode=None):
    info = path.lstat()
    need(kind(info.st_mode) and info.st_uid == os.getuid()
         and (mode is None or stat.S_IMODE(info.st_mode) == mode))
    return info


def no_monitor():
    # An empty or incomplete connector inventory cannot establish eligibility.
    try:
        connectors = [p for p in DRM.iterdir() if re.fullmatch(r"card[0-9]+-.+", p.name)]
        return bool(connectors) and all((p/"status").read_bytes().strip() == b"disconnected"
                                        for p in connectors)
    except OSError:
        return False


def prerequisites(agent):
    need(agent.supported() and agent.model() == agent.BAZZITE and no_monitor(), UNSUPPORTED)
    owned(RUNTIME, stat.S_ISDIR, 0o700)
    for name in ("pipewire-0", "bus"):
        owned(RUNTIME/name, stat.S_ISSOCK)
    need(all(os.access("/usr/bin/" + tool, os.X_OK) for tool in TOOLS) and ICD.is_file()
         and os.access("/dev/uinput", os.W_OK), "Update Bazzite and repair Couchside on this host.")


def gpu():
    value = run("/usr/bin/nvidia-smi", "-i", "0", "--query-gpu=pci.device_id",
                "--format=csv,noheader,nounits")
    match = re.fullmatch(r"0x([a-f0-9]{4})10de", value.lower())
    need(match and int(match[1], 16), "Check the NVIDIA driver and GPU, then retry.")
    return "10de:" + match[1]


def clients_idle(agent):
    return agent.idle() and not run("/usr/bin/ss", "-Hltn", "sport = :19778")


def preflight(agent):
    need(not os.path.lexists(PRIVATE) and not os.path.lexists(RUNTIME/"gamescope-0"), STALE)
    need(not run("/usr/bin/pgrep", "-u", str(os.getuid()), "-x",
                 "steam|steamwebhelper|gamescope(-wl)?", codes=(0, 1)),
         "Exit Steam and any existing Gaming Mode session normally, then retry.")
    need(no_monitor(), UNSUPPORTED)
    # Gamescope allocates the first available X displays. Refuse an
    # unsupported desktop layout before starting a transient display.
    try:
        for n in (0, 1):
            owned(X11 / f"X{n}", stat.S_ISSOCK)
            owned(X11.parent / f".X{n}-lock", stat.S_ISREG)
    except (OSError, Unavailable):
        raise Unavailable(LAYOUT) from None
    need(not any(os.path.lexists(p) for n in (2, 3)
                 for p in (X11 / f"X{n}", X11.parent / f".X{n}-lock")), LAYOUT)
    need(clients_idle(agent), BUSY)


def launch(device):
    # A transient user unit owns the private directory until Steam exits.
    # Steam starts only if Gamescope actually assigned the expected X servers.
    prepare = 'set -eu; /usr/bin/ln -s /run/user/1000/pipewire-0 pipewire-0; exec "$@"'
    steam = ('test "$DISPLAY" = :2 && test "$STEAM_GAME_DISPLAY_0" = :3 || exit 1; '
             'export XDG_RUNTIME_DIR=/run/user/1000 XDG_CURRENT_DESKTOP=gamescope XDG_SESSION_TYPE=x11; '
             'unset WAYLAND_DISPLAY VK_DRIVER_FILES; exec /usr/bin/steam -gamepadui')
    run("/usr/bin/systemd-run", "--user", "--quiet", "--collect", "--expand-environment=no",
        "--unit=" + UNIT, "--property=LimitCORE=0", "--property=UMask=0077",
        "--property=RuntimeDirectory=" + PRIVATE.name, "--property=RuntimeDirectoryMode=0700",
        "--property=WorkingDirectory=" + str(PRIVATE), "--property=StandardOutput=null",
        "--property=StandardError=null", "/usr/bin/env", "-u", "WAYLAND_DISPLAY", "-u", "DISPLAY",
        "-u", "XAUTHORITY", "XDG_RUNTIME_DIR=" + str(PRIVATE), "VK_DRIVER_FILES=" + str(ICD),
        "/bin/bash", "-c", prepare, "--", "/usr/bin/gamescope", "--backend", "headless",
        "--prefer-vk-device", device, "-w", "1280", "-h", "800", "-W", "1280", "-H", "800",
        "-r", "60", "-e", "--xwayland-count", "2", "--", "/bin/bash", "-c", steam, timeout=5)


def owner():
    pid = run("/usr/bin/systemctl", "--user", "show", UNIT, "--property=MainPID", "--value")
    need(pid.isdecimal() and int(pid) > 1)
    proc = PROC / pid
    info = owned(proc, stat.S_ISDIR)
    need((proc/"comm").read_text().strip() in ("gamescope", "gamescope-wl")
         and (proc/"cgroup").read_text().strip() == "0::" + GROUP)
    return int(pid), info.st_ino


def binding():
    owned(PRIVATE, stat.S_ISDIR, 0o700)
    need((PRIVATE/"pipewire-0").readlink() == RUNTIME/"pipewire-0")
    pid, inode = owner()
    scope = owned(PRIVATE/"gamescope-0", stat.S_ISSOCK)
    # Never select KDE's Xwayland server by its display number alone.
    servers = []
    for child in (CGROUP/"cgroup.procs").read_text().split():
        try:
            proc = PROC / child
            if (proc/"comm").read_text().strip() == "Xwayland":
                owned(proc, stat.S_ISDIR)
                argv = (proc/"cmdline").read_bytes().split(b"\0")
                need(len(argv) >= 2)
                servers.append(argv[1])
        except FileNotFoundError:
            continue
    need(sorted(servers) == [b":2", b":3"])
    x2, x3 = [owned(X11/name, stat.S_ISSOCK, 0o700).st_ino for name in ("X2", "X3")]
    return f"{pid} {inode} {scope.st_ino} {x2} {x3}\n".encode("ascii")


def home():
    root = run("/usr/bin/xprop", "-display", ":2", "-root", "GAMESCOPE_FOCUSED_APP",
               "GAMESCOPE_FOCUSABLE_APPS", "GAMESCOPE_FOCUSED_WINDOW", "GAMESCOPE_DISPLAY_IS_EXTERNAL")
    match = re.fullmatch(r"GAMESCOPE_FOCUSED_APP\(CARDINAL\) = 769\n"
                         r"GAMESCOPE_FOCUSABLE_APPS\(CARDINAL\) = 769\n"
                         r"GAMESCOPE_FOCUSED_WINDOW\(CARDINAL\) = ([1-9][0-9]{0,9})\n"
                         r"GAMESCOPE_DISPLAY_IS_EXTERNAL\(CARDINAL\) = 0", root)
    need(match and int(match[1]) <= 0xffffffff, BUSY)
    props = run("/usr/bin/xprop", "-display", ":2", "-id", match[1], "_NET_WM_NAME",
                "WM_CLASS", "STEAM_GAME", "_NET_WM_PID")
    match = re.fullmatch(r'_NET_WM_NAME\(UTF8_STRING\) = "Steam Big Picture Mode"\n'
                         r'WM_CLASS\(STRING\) = "steamwebhelper", "steam"\n'
                         r'STEAM_GAME\(CARDINAL\) = 769\n_NET_WM_PID\(CARDINAL\) = ([1-9][0-9]{0,9})', props)
    need(match, STARTING)
    proc = PROC / match[1]
    owned(proc, stat.S_ISDIR)
    helper = Path.home()/".local/share/Steam/steamrt64/steamwebhelper"
    need((proc/"exe").resolve(strict=True) == helper.resolve(strict=True)
         and helper.stat().st_uid == os.getuid())


def validate(publish=False):
    """Only the local start command can publish the new display binding."""
    expected = binding()
    marker = PRIVATE/"session"
    present = os.path.lexists(marker)
    if present:
        info = owned(marker, stat.S_ISREG, 0o600)
        need(info.st_nlink == 1 and info.st_size == len(expected) and marker.read_bytes() == expected)
    home()
    need(expected == binding() and no_monitor())
    if not present:
        need(publish, STARTING)
        with tempfile.TemporaryDirectory(dir=PRIVATE) as tmp:
            staged = Path(tmp)/"session"
            staged.write_bytes(expected)
            staged.chmod(0o600)
            os.link(staged, marker)


def resume(agent):
    """Reuse this login's approved profiles without enabling service autostart."""
    if not agent.LIVE.exists() or os.path.lexists(agent.DISABLED):
        return "Install or enable Portal from your paired phone."
    agent.private(agent.ROOT, True)
    agent.private(agent.LIVE, True)
    with agent.lock(agent.ROOT/"addon.lock"), agent.lock(agent.LIVE/"launcher.lock"):
        if agent.digest(agent.LIVE/"SHA256SUMS") != agent.PINNED["manifest"]:
            return "Update Portal from your paired phone before connecting."
        agent.verify_payload(agent.LIVE)
        need(agent.private(agent.UNIT).read_bytes() == agent.private(agent.LIVE/agent.SERVICE).read_bytes())
        paired = False
        for name in ("deck", "deck-oled"):
            path = agent.private(agent.LIVE/name, True)
            if os.path.lexists(path/"paired"):
                digest = agent.digest(path/"peer.pem").encode()
                need(agent.profile_file(path/"paired") == digest)
                if os.path.lexists(path/"steam-view"):
                    need(agent.profile_file(path/"steam-view") == digest)
                paired = True
        if not paired:
            return "Pair your handheld from the Couchside app."
        need(clients_idle(agent), BUSY)
        validate()
        if not agent.service("is-active", check=False):
            agent.service("start")
            time.sleep(.5)
        agent.service("is-active")
        return "Reconnect your paired handheld. New handhelds still need approval."


def result(headless, ready, detail, busy=False):
    return dict(headless=headless, ready=ready, detail=detail, busy=busy)


def prepare(agent, start):
    prerequisites(agent)
    launched = None
    if not os.path.lexists(PRIVATE):
        preflight(agent)
        device = gpu()
        if not start:
            return result(True, False, "Run Couchside’s local headless setup on this host, then refresh Portal.")
        preflight(agent)
        launch(device)
        launched = time.monotonic()
    elif start:
        # A retry may finish validating a slow Steam update, but never
        # wait on or take ownership of an unrelated private directory.
        owned(PRIVATE, stat.S_ISDIR, 0o700)
        owner()
    if not start:
        try:
            validate()
            need(clients_idle(agent), BUSY)
        except Unavailable as exc:
            if str(exc) == BUSY:
                return result(True, False, BUSY, True)
            raise
        return result(True, True, "Steam Home is ready on the private display.")
    # A slow Steam update can finish after this command. Leave the user's
    # session intact. A retry can finish validating it without a relaunch.
    deadline = time.monotonic() + 74
    while True:
        try:
            validate(publish=True)
            break
        except (Unavailable, OSError, subprocess.SubprocessError) as exc:
            if (os.path.lexists(PRIVATE/"session") or (not os.path.lexists(PRIVATE)
                    and (launched is None or time.monotonic() - launched > 3))):
                raise Unavailable(str(exc) if isinstance(exc, Unavailable) else STALE) from None
            if time.monotonic() >= deadline:
                raise Unavailable(STARTING) from None
            time.sleep(.5)
    detail = resume(agent)
    validate()
    return result(True, True, "Steam Home is ready. " + detail)


def main(args):
    if args not in (["status"], ["start"]):
        return 2
    os.umask(0o077)
    for var in ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"):
        os.environ.pop(var, None)
    os.environ.update(PATH="/usr/bin:/bin", XDG_RUNTIME_DIR=str(RUNTIME), LC_ALL="C",
                      DBUS_SESSION_BUS_ADDRESS="unix:path=" + str(RUNTIME/"bus"))
    eligible = False
    try:
        agent = _agent()
        # A supported host without a monitor may still need to exit Steam
        # or repair prerequisites. Preserve that reason during discovery.
        eligible = (args == ["status"] and agent.supported()
                    and agent.model() == agent.BAZZITE and no_monitor())
        if args == ["start"]:
            owned(RUNTIME, stat.S_ISDIR, 0o700)
            with agent.lock(RUNTIME/"couchside-portal-display.lock"):
                state = prepare(agent, True)
        else:
            state = prepare(agent, False)
    except Unavailable as exc:
        state = result(eligible, False, str(exc), str(exc) == BUSY)
    except BlockingIOError:
        state = result(eligible, False, "Portal setup is in use. Wait for it to finish, then retry.", True)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        state = result(eligible, False, "Check your Bazzite installation and sign in to Steam locally, then retry.")
    print(json.dumps(state), flush=True)
    return 0 if state["ready"] or (args == ["status"] and state["headless"]) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
