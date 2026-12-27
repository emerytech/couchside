#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Set up Couchside Virtual Controller (Beta) on a handheld and Steam Machine."""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import io
import json
from ipaddress import IPv4Address
from pathlib import Path
import re
import ssl
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
BASE = '.local/opt/couchside/wifi-pad'
CONF = '.config/couchside/wifi-pad'
SERVICE = 'couchside-wifi-pad.service'


LOCAL = object()
SSH = "/usr/bin/ssh"


@dataclass(frozen=True)
class Session:
    target: str
    socket: str

    def argv(self, tty=False):
        # OpenSSH normally falls back to a fresh connection if the control
        # socket disappears. Fail closed instead of retrying authentication.
        return [SSH, "-S", self.socket, "-o", "BatchMode=yes",
                "-o", "ProxyCommand=false", "-o", "StrictHostKeyChecking=yes",
                "-t" if tty else "-T", self.target]


@contextmanager
def session(host):
    with tempfile.TemporaryDirectory(prefix="cvc-", dir="/tmp") as private:
        box = Session("deck@" + host, str(Path(private) / "ssh"))
        print("Connecting to", box.target, flush=True)
        print("On first connection, verify the Steam Machine's host key fingerprint before accepting.",
              flush=True)
        try:
            subprocess.run([SSH, "-M", "-fN", "-S", box.socket,
                            "-o", "ControlPersist=120", "-o", "StrictHostKeyChecking=ask",
                            "-o", "BatchMode=no", "-o", "ConnectTimeout=10",
                            "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes",
                            box.target], check=True)
            yield box
        finally:
            subprocess.run([SSH, "-S", box.socket, "-O", "exit", box.target],
                           check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def remote(host, command, data=None):
    # Only installer-owned commands are executed. Certificates, endpoint data
    # and configuration values travel on stdin, never as shell text.
    script = "set -eu; umask 077; " + command
    if host is LOCAL:
        return subprocess.check_output(["/bin/sh", "-c", script], input=data, cwd=Path.home())
    args = (host.argv() if isinstance(host, Session) else
            ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6", host])
    return subprocess.check_output([*args, script], input=data)


# Run the same dependency checks on both machines from stdin, before either
# installation is changed. Only fingerprints of existing public certs leave.
_CHECK = r"""
import hashlib
import json
import os
import pwd
import shutil
import ssl
import subprocess
import sys
from pathlib import Path

def require(ok, message):
    if not ok:
        raise SystemExit(message)

def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else ""

sender = sys.argv[1] == "sender"
require(pwd.getpwuid(os.getuid()).pw_name == "deck", "Run as the SteamOS deck user.")
require(sys.version_info >= (3, 11) and ssl.OPENSSL_VERSION_INFO[0] >= 3,
        "Python 3.11+ with OpenSSL 3 is required.")
require(Path(".local/opt/couchside/couchsided.py").is_file(), "Install Couchside first.")
for command in ("tar", "openssl", "ip") + (
        ("steamos-add-to-steam", "busctl", "pgrep") if sender else
        ("systemctl", "sudo", "udevadm", "dd")):
    require(shutil.which(command), "Missing command: " + command)
require(subprocess.check_output(["openssl", "version"]).startswith(b"OpenSSL 3."),
        "OpenSSL 3 is required.")
model = ""
if sender:
    profile = detect()
    require(profile, "Unsupported handheld. Check the sender and its SteamOS hardware ID.")
    model = profile.name
    try:
        import gi
        import cairo
        gi.require_version("Gtk", "3.0")
        gi.require_foreign("cairo")
        from gi.repository import Gtk
    except (ImportError, ValueError):
        raise SystemExit("Install SteamOS GTK 3, PyGObject and Cairo first.")
    require(subprocess.run(["pgrep", "-u", str(os.getuid()), "-x", "steam"],
                           stdout=subprocess.DEVNULL).returncode == 0, "Start Steam on the handheld.")
    if profile.key != "deck":
        require(subprocess.run(["systemctl", "is-active", "--quiet", "inputplumber.service"]
                               ).returncode == 0, "Start InputPlumber on the handheld.")
else:
    require(Path("/dev/uhid").is_char_device(), "The Steam Machine needs /dev/uhid.")
    require(subprocess.run(["systemctl", "--user", "show-environment"],
                           stdout=subprocess.DEVNULL).returncode == 0,
            "The Steam Machine needs a running user systemd session.")
config = Path(".config/couchside/wifi-pad")
if not sender and (config/"output").is_file() and (config/"output").read_bytes().strip() == b"standard":
    require(subprocess.run(["systemctl", "--user", "is-active", "--quiet",
                            "couchside-wifi-pad.service"]).returncode in (3, 4),
            "Disable the standard receiver in Couchside before switching to Steam Controller 2.")
cert = config / "local.pem"
key = config / "private.key"
require(cert.is_file() == key.is_file(), "Incomplete controller identity. Restore the original pair.")
if cert.is_file():
    ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_cert_chain(cert, key, password="")
print(json.dumps(dict(model=model, identity=fingerprint(cert), pin=fingerprint(config/"peer.pem"),
                      boot=fingerprint(Path("/proc/sys/kernel/random/boot_id")))))
"""


def preflight(host, sender):
    source = (HERE/"py_modules/handheld.py").read_bytes() if sender else b""
    role = "sender" if sender else "receiver"
    return json.loads(remote(host, "/usr/bin/python3 -IB - " + role, source + _CHECK.encode()))


def bundle():
    content = io.BytesIO()
    with tarfile.open(fileobj=content, mode="w", format=tarfile.GNU_FORMAT) as tar:
        for name in ("pad.py", "probe.py", "Wi-Fi Pad", SERVICE, "enable-receiver.sh",
                     "phone_setup.py", "py_modules/standard.py", "tests/test_standard.py",
                     "tests/test_phone_setup.py",
                     "disable-receiver.sh", "install.py", "LICENSE", "NOTICE", "README.md",
                     "tests/test_launcher.py", "tests/test_receiver_setup.py", "py_modules/sc2.py",
                     "py_modules/handheld.py", "py_modules/deck.py",
                     "tests/test_handheld.py", "tests/test_deck.py", "tests/test_install.py",
                     "py_modules/legion.py", "py_modules/link.py", "py_modules/launcher.py",
                     "tests/preview.py", "tests/test_sc2.py", "tests/test_legion.py",
                     "py_modules/routes.py", "py_modules/bluetooth_link.py",
                     "tests/test_routes.py", "tests/test_bluetooth_link.py", "tests/test_link.py"):
            if (HERE/name).is_symlink() or not (HERE/name).is_file():
                raise RuntimeError("Missing or unsafe package file: " + name)
            tar.add(HERE/name, arcname=name)
    return content.getvalue()


def stage(host):
    cert = remote(host, f"""
test -f .local/opt/couchside/couchsided.py
mkdir -p {BASE}
cd {BASE}
# The archive has normalized mtimes. Give updated modules fresh timestamps
# to invalidate bytecode cached by the previous installation.
tar xmf -
chmod 700 'Wi-Fi Pad' enable-receiver.sh disable-receiver.sh
/usr/bin/python3 -B pad.py identity""", bundle())
    if not re.fullmatch(rb"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*", cert):
        raise RuntimeError("Expected one public certificate")
    ssl.PEM_cert_to_DER_cert(cert.decode("ascii"))
    return cert


def pair(host, peer):
    remote(host, f"""cd {CONF}; cat > peer.new
if test -e peer.pem && ! cmp -s peer.new peer.pem; then
    rm peer.new
    echo "Different peer already paired. Unpair it first." >&2
    exit 1
fi
mv peer.new peer.pem""", peer)


def register(receiver, certificate):
    """Return the Bluetooth metadata path paired with this sender's certificate."""
    digest = hashlib.sha256(certificate).hexdigest()
    slot = remote(receiver, f"""cd {CONF}
file=$(mktemp .new-peer.XXXXXXXX)
trap 'rm -f "$file"' EXIT
cat > "$file"
if ! test -e peer.pem; then
    mv "$file" peer.pem
    echo primary
elif cmp -s "$file" peer.pem; then
    echo primary
else
    mkdir -p handhelds
    mv "$file" handhelds/{digest}.pem
    echo additional
fi""", certificate).strip()
    if slot == b"primary":
        return "bluetooth"
    if slot == b"additional":
        return f"handhelds/{digest}.bluetooth"
    raise RuntimeError("Unexpected receiver registration response")


def endpoints(sender, receiver, radio_path):
    values = json.loads(remote(receiver, f"cd {BASE}; /usr/bin/python3 -B pad.py endpoints"))
    remote(sender, f"cd {CONF}; cat > routes.new; mv routes.new routes.json",
           json.dumps(values["routes"]).encode())
    peer = json.loads(remote(sender, f"cd {BASE}; /usr/bin/python3 -B pad.py endpoints"))
    if not re.fullmatch(r"bluetooth|handhelds/[a-f0-9]{64}\.bluetooth", radio_path):
        raise RuntimeError("Unexpected receiver pairing location")
    for host, name, address in ((sender, "bluetooth", values["bluetooth"]),
                                (receiver, radio_path, peer["bluetooth"])):
        remote(host, f"cd {CONF}; cat > {name}.new; mv {name}.new {name}", address.encode())


def setup(sender, receiver, hostname, sender_info):
    box = preflight(receiver, False)
    if sender_info["boot"] and sender_info["boot"] == box["boot"]:
        raise RuntimeError("Choose a separate Steam Machine.")
    if sender_info["pin"] and sender_info["pin"] != box["identity"]:
        raise RuntimeError("This handheld is paired to another receiver. Existing pairing kept.")
    receiver_cert = stage(receiver)
    sender_cert = stage(sender)
    if sender_cert == receiver_cert:
        raise RuntimeError("Expected two separate devices")
    pair(sender, receiver_cert)
    radio_path = register(receiver, sender_cert)
    endpoints(sender, receiver, radio_path)
    # The CLI explicitly sets up Steam Controller 2, even after a phone
    # pairing selected the standard gamepad on this receiver.
    for device in (sender, receiver):
        remote(device, f'cd {CONF}; test ! -d output; tmp=$(mktemp .output.XXXXXX); cat > "$tmp"; mv "$tmp" output', b"steam")
    remote(sender, f"cd {CONF}; cat > host.new; mv host.new host", (hostname + "\n").encode())
    remote(sender, f"""mkdir -p .local/share/applications
cat > .local/share/applications/couchside-virtual-controller.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Couchside Virtual Controller
Comment=Use this handheld as a Steam Controller over Wi-Fi or Bluetooth (Beta)
Exec="$HOME/{BASE}/Wi-Fi Pad"
Terminal=false
Categories=Game;Utility;
EOF
if ! grep -aFq 'wifi-pad/Wi-Fi Pad' .steam/steam/userdata/*/config/shortcuts.vdf 2>/dev/null &&
   ! grep -aFq 'couchside-virtual-controller.desktop' .steam/steam/userdata/*/config/shortcuts.vdf 2>/dev/null &&
   ! grep -aFq 'Couchside Virtual Controller' .steam/steam/userdata/*/config/shortcuts.vdf 2>/dev/null; then
    steamos-add-to-steam "$HOME/.local/share/applications/couchside-virtual-controller.desktop"
fi""")
    active = remote(receiver, f"systemctl --user is-active {SERVICE} || true").strip() == b"active"
    script = f"~/{BASE}/enable-receiver.sh" + (" --restart" if active else "")
    if not isinstance(receiver, Session):
        print("Paired. To " + ("restart the receiver after disconnecting" if active
                              else "enable the receiver") + ", run:")
        print(f"ssh -t {receiver} '{script}'")
        return
    if active:
        print("The receiver is running. Restarting it disconnects any current controller.")
        prompt = "Restart the receiver now to use the updated files? [y/N] "
    else:
        print("The Steam Machine may ask for sudo to grant persistent /dev/uhid access to deck.")
        print("Any program running as deck could create virtual input devices. The receiver starts at login.")
        prompt = "Grant access and enable the receiver now? [y/N] "
    try:
        agree = input(prompt).strip().lower() in ("y", "yes")
    except EOFError:
        agree = False
    if not agree:
        print("Paired. No service changes made. To finish later, run:")
        print(f"ssh -t {receiver.target} '{script}'")
        return
    subprocess.run([*receiver.argv(tty=True), script], check=True)
    print("Ready. Open Couchside Virtual Controller in Steam on the handheld.")


def _hostname(value):
    if re.fullmatch(r"[.0-9]+", value):
        try:
            address = IPv4Address(value)
        except ValueError:
            return False
        return not (address.is_loopback or address.is_unspecified or address.is_multicast)
    return (len(value) <= 253 and value.lower() != "localhost"
            and all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label)
                    for label in value.split(".")))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("sender", nargs="?", help="SSH alias for the SteamOS handheld")
    p.add_argument("receiver", nargs="?", help="SSH alias for Steam Machine")
    p.add_argument("--host", help="receiver DNS name or IPv4 address on LAN")
    p.add_argument("--local-handheld", metavar="HOST",
                   help="run on the handheld and connect to deck@HOST over verified OpenSSH")
    args = p.parse_args(argv)
    if args.local_handheld is not None:
        if args.sender or args.receiver or args.host or not _hostname(args.local_handheld):
            p.error("Use --local-handheld with just the Steam Machine hostname or IPv4 address")
        info = preflight(LOCAL, True)
        print("Detected", info["model"])
        with session(args.local_handheld) as receiver:
            setup(LOCAL, receiver, args.local_handheld, info)
        return
    if not all(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9.@_-]*", name or "")
               for name in (args.sender, args.receiver)):
        p.error("Provide the two trusted SSH aliases or use --local-handheld HOST")
    hostname = args.host or "steam-machine.local"
    if not _hostname(hostname):
        p.error("Use a plain LAN hostname or IPv4 address")
    info = preflight(args.sender, True)
    print("Detected", info["model"])
    setup(args.sender, args.receiver, hostname, info)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        if isinstance(error, subprocess.CalledProcessError):
            raise SystemExit("Setup stopped. Check the message above and retry.") from None
        raise SystemExit(str(error)) from None
