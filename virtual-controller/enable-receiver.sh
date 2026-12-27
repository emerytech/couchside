#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Run as deck. Only the udev rule and the live UHID grant need sudo.
set -eu
exec /usr/bin/python3 -I -B - "$@" <<'PY'
import os
from pathlib import Path
import pwd
import stat
import subprocess
import sys

SERVICE = "couchside-wifi-pad.service"
RULE = Path("/etc/udev/rules.d/70-couchside-wifi-pad.rules")
CONTENT = b'SUBSYSTEM=="misc", KERNEL=="uhid", OWNER="deck", MODE="0600"\n'
DEVICE = Path("/dev/uhid")
SYSFS = Path("/sys/class/misc/uhid")


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def regular(path):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1,
          f"Refusing linked or non-regular file: {path}")
    return True


def directories(path):
    for parent in (*reversed(path.parents), path):
        check(not parent.is_symlink() and (not parent.exists() or parent.is_dir()),
              f"Unsafe directory: {parent}")


def systemd(*args):
    subprocess.run(["/usr/bin/systemctl", "--user", *args], check=True)


def loaded(unit):
    result = subprocess.run(["/usr/bin/systemctl", "--user", "show", SERVICE,
                             "-p", "LoadState", "-p", "FragmentPath", "-p", "DropInPaths"],
                            capture_output=True, text=True)
    props = dict(row.split("=", 1) for row in result.stdout.splitlines() if "=" in row)
    check(not props.get("DropInPaths"), "Remove custom service drop-ins before continuing.")
    if props.get("LoadState") == "not-found" and not props.get("FragmentPath"):
        return False
    check(result.returncode == 0 and props.get("LoadState") == "loaded"
          and props.get("FragmentPath") == str(unit) and unit.exists(),
          "Unexpected or unavailable user service. Check systemctl --user status " + SERVICE)
    return True


def managed_link(link, unit):
    if not os.path.lexists(link):
        return False
    check(link.is_symlink() and os.path.normpath(link.parent/os.readlink(link)) == str(unit),
          f"Unexpected autostart entry: {link}")
    return True


def managed_rule():
    directories(RULE.parent)
    if not regular(RULE):
        return False
    st = RULE.stat()
    check(st.st_uid == 0 and not st.st_mode & 0o022 and RULE.read_bytes() == CONTENT,
          f"Existing rule differs. Leaving {RULE} unchanged.")
    return True


def owner():
    # Restoring the ordinary SteamOS owner is safe only for our exact grant.
    info = DEVICE.lstat()
    check(stat.S_ISCHR(info.st_mode) and
          f"{os.major(info.st_rdev)}:{os.minor(info.st_rdev)}" == (SYSFS/"dev").read_text().strip(),
          "Expected the kernel UHID character device at /dev/uhid.")
    if info.st_gid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
        return None
    return info.st_uid


def admin(command, *args, data=None):
    subprocess.run(["/usr/bin/sudo", "-n", "/usr/bin/" + command, *args],
                   input=data, check=True)


def reload_rule():
    admin("udevadm", "control", "--reload-rules")
    if SYSFS.exists():
        admin("udevadm", "trigger", "--action=change", "--settle", str(SYSFS))


def revoke(uid):
    if not managed_rule():
        return
    if DEVICE.exists() and owner() == uid:
        admin("chown", "--no-dereference", "--from=deck:root", "root:root", str(DEVICE))
    admin("rm", "--", str(RULE))
    reload_rule()
    if DEVICE.exists() and owner() != 0:
        print("UHID has custom permissions. Check /dev/uhid and other udev rules.")


def main(mode):
    account = pwd.getpwuid(os.geteuid())
    check(account.pw_name == "deck" and account.pw_uid != 0, "Run as deck on SteamOS, without sudo.")
    home = Path(account.pw_dir)
    base = home/".local/opt/couchside/wifi-pad"
    config = home/".config/couchside/wifi-pad"
    unit = home/".config/systemd/user"/SERVICE
    link = unit.parent/"default.target.wants"/SERVICE
    directories(base)
    directories(link.parent)
    check(regular(base/SERVICE), "Missing receiver template. Run the installer again.")
    template = (base/SERVICE).read_bytes()
    installed = regular(unit)
    check(not installed or unit.read_bytes() == template, f"Refusing to replace a different {unit}")
    check(not os.path.lexists(str(unit)+".d"), "Unexpected service drop-in directory.")
    linked = managed_link(link, unit)
    active_unit = loaded(unit)
    have_rule = managed_rule()
    if mode == "--disable":
        if have_rule:
            if os.path.lexists(DEVICE):
                owner()
            subprocess.run(["/usr/bin/sudo", "-v"], check=True)
        if active_unit:
            systemd("stop", SERVICE)
        if linked:
            link.unlink()
        if installed:
            unit.unlink()
        if linked or installed:
            systemd("daemon-reload")
        if have_rule:
            revoke(account.pw_uid)
        print("Receiver disabled. Pairings and add-on files are unchanged.")
        return

    directories(config)
    for path in (base/"pad.py", config/"peer.pem", config/"private.key", config/"local.pem"):
        check(regular(path) and path.stat().st_size, f"Run the installer first. Missing {path}")
    if mode == "--restart":
        owner()
        check(installed and active_unit and os.access(DEVICE, os.R_OK | os.W_OK),
              "Receiver is not ready. Run enable-receiver.sh first.")
        systemd("is-active", "--quiet", SERVICE)
        systemd("try-restart", SERVICE)
        systemd("is-active", SERVICE)
        return

    current = owner()
    check(current == 0 or (have_rule and current == account.pw_uid),
          "Custom /dev/uhid permissions detected. Leaving them unchanged.")
    if not have_rule or current != account.pw_uid:
        subprocess.run(["/usr/bin/sudo", "-v"], check=True)
    if not installed:
        unit.parent.mkdir(parents=True, exist_ok=True)
        with unit.open("xb") as out:
            out.write(template)
    systemd("daemon-reload")
    check(loaded(unit), "Receiver service failed to load.")
    created = False
    try:
        if not have_rule:
            # GNU dd's exclusive create refuses even a dangling symlink.
            admin("dd", "of="+str(RULE), "conv=excl", "status=none", data=CONTENT)
            created = True
        if created or owner() != account.pw_uid:
            reload_rule()
        check(owner() == account.pw_uid and os.access(DEVICE, os.R_OK | os.W_OK),
              "No access to /dev/uhid. Check the SteamOS device rules.")
        systemd("enable", "--now", SERVICE)
        systemd("is-active", SERVICE)
    except BaseException:
        try:
            if not linked and managed_link(link, unit):
                link.unlink()
                systemd("daemon-reload")
        finally:
            if created:
                revoke(account.pw_uid)
        raise


if __name__ == "__main__":
    check(sys.argv[1:] in ([], ["--restart"], ["--disable"]), "Usage: enable-receiver.sh [--restart]")
    try:
        main(sys.argv[1] if len(sys.argv) == 2 else "--enable")
    except (OSError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"Couchside receiver setup failed: {exc}")
PY
