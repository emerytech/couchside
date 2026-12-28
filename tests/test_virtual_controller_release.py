"""Exercise the actual release package and installed CLI using a throwaway release key."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "virtual-controller"
INSTALLER = (ROOT / "install.sh").read_text()
ASSET = "Couchside-Virtual-Controller.tar.gz"


def build(path):
    subprocess.run([sys.executable, "-I", ROOT/"scripts/package-virtual-controller.py", path],
                   check=True)


class BazziteDriverTests(unittest.TestCase):
    """Run the installer function in a fake filesystem without root or hardware."""
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.rule = self.root/"usr/lib/udev/rules.d/60-sunshine-ublue.rules"
        self.os = self.root/"etc/os-release"
        self.device = self.root/"sys/class/misc/uhid/dev"
        self.conf = self.root/"etc/modules-load.d/couchside-uhid.conf"
        self.log = self.root/"sudo"
        for p in (self.rule, self.conf, self.device):
            p.parent.mkdir(parents=True)
        self.os.write_text('ID="bazzite"\n')
        self.rule.write_text('KERNEL=="uhid", TAG+="uaccess"\n')
        self.device.write_text("10:239\n")
        self.load = "/usr/bin/modprobe --use-blacklist uhid"
        self.create = f"/usr/bin/dd of={self.conf} conv=excl status=none"

    def invoke(self, action="install", **options):
        function = re.search(r"^_cs_bazzite_uhid\(\) \{.*?^\}", INSTALLER, re.M | re.S).group()
        function = re.sub(r"/(?:usr/local/lib|usr/lib|sys|etc|run)\b", lambda m: "$ROOT"+m[0], function)
        function = function.replace("/usr/bin/modprobe -c", "module_config")
        # Only the isolated test tree is writable. Record all privileged argv.
        script = r"""
note() { :; }
stat() { echo "$META"; }
module_config() { echo "$POLICY"; }
sudo() {
    echo "$*" >> "$ROOT/sudo"
    case "$1" in
        /usr/bin/modprobe) return "$DRIVER" ;;
        /usr/bin/dd)
            [ "$2" = "of=$TARGET" ] && [ "$READONLY" = 0 ] || return 1
            (set -C; cat > "$TARGET") ;;
        /usr/bin/unlink) [ "$2" = "$TARGET" ] && unlink "$TARGET" ;;
        *) return 1 ;;
    esac
}
"""
        env = dict(os.environ, ROOT=str(self.root), TARGET=str(self.conf), META="0:0:1",
                   POLICY="", DRIVER="0", READONLY="0")
        env.update(options)
        self.log.write_text("")
        subprocess.run(["bash", "-euo", "pipefail", "-c", script+function+'\n_cs_bazzite_uhid "$1"',
                        "test", action], env=env, check=True)
        return self.log.read_text().splitlines()

    def test_installed_only_on_full_setup_and_uninstalled_without_unloading(self):
        self.assertLess(INSTALLER.index("_cs_quick_path_damage_note"), INSTALLER.index("_cs_bazzite_uhid install"))
        self.assertIn("_cs_bazzite_uhid remove", INSTALLER.split('if [ "$UNINSTALL" -eq 1 ]; then')[1].split("\nfi\n")[0])
        self.assertEqual(self.invoke(), [self.load, self.create])
        self.assertEqual(self.conf.read_text(), "# Managed by Couchside Virtual Controller\nuhid\n")
        self.assertEqual(self.invoke(), [self.load])
        self.assertEqual(self.invoke("remove"), [f"/usr/bin/unlink {self.conf}"])
        self.assertFalse(self.conf.exists())
        self.assertEqual(self.invoke("remove"), [])

    def test_requires_bazzite_and_an_unmasked_stock_rule(self):
        for system in ("steamos", "fedora", "bazzite-fork"):
            self.os.write_text(f"ID={system}\nID_LIKE=bazzite\n")
            self.assertEqual(self.invoke(), [])
        self.os.write_text("ID=bazzite\n")
        override = self.root/"etc/udev/rules.d"/self.rule.name
        override.parent.mkdir(parents=True)
        override.symlink_to("/dev/null")
        self.assertEqual(self.invoke(), [])
        override.unlink()
        boot = self.root/"run/modules-load.d"/self.conf.name
        boot.parent.mkdir(parents=True)
        boot.symlink_to("/dev/null")
        self.assertEqual(self.invoke(), [])
        boot.unlink()
        self.rule.write_text('KERNEL=="uinput", TAG+="uaccess"\n')
        self.assertEqual(self.invoke(), [])

    def test_driver_policy_failures_and_read_only_filesystems_are_optional(self):
        for policy in ("blacklist uhid", "install uhid /bin/false"):
            self.assertEqual(self.invoke(POLICY=policy), [])
        self.assertEqual(self.invoke(DRIVER="1"), [self.load])
        self.assertEqual(self.invoke(READONLY="1"), [self.load, self.create])
        self.device.write_text("10:223\n")
        self.assertEqual(self.invoke(), [self.load])
        self.device.unlink()
        self.assertEqual(self.invoke(), [self.load])
        self.assertFalse(self.conf.exists())

    def test_install_and_removal_preserve_custom_files_and_links(self):
        self.invoke()
        original = self.conf.read_bytes()
        for meta in ("1000:0:1", "0:0:2"):
            self.assertEqual(self.invoke("remove", META=meta), [])
            self.assertEqual(self.conf.read_bytes(), original)
        self.conf.write_text("uhid\n")
        self.assertEqual(self.invoke(), [])
        self.assertEqual(self.invoke("remove"), [])
        self.assertEqual(self.conf.read_text(), "uhid\n")
        self.conf.unlink()
        self.conf.symlink_to(self.root/"other")
        self.assertEqual(self.invoke(), [])
        (self.root/"other").write_bytes(original)
        self.assertEqual(self.invoke("remove"), [])
        self.assertTrue(self.conf.is_symlink())
        self.assertEqual(self.conf.read_bytes(), original)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.archive = self.home / ASSET
        build(self.archive)

    def test_reproducible_sources(self):
        second = self.home / "second.tar.gz"
        build(second)
        self.assertEqual(second.read_bytes(), self.archive.read_bytes())
        expected = {"LICENSE", "NOTICE", "README.md", "Wi-Fi Pad", "couchside-wifi-pad.service",
                    "enable-receiver.sh", "disable-receiver.sh", "install.py", "probe.py", "pad.py",
                    "phone_setup.py", "controller-portrait.png", "controller-landscape.png",
                    "controller-hero.png", "controller-logo.png", "controller-icon.png"}
        for source in ("py_modules", "tests"):
            expected.update(str(p.relative_to(MODULE)) for p in (MODULE/source).glob("*.py"))
        with tarfile.open(self.archive) as files:
            self.assertCountEqual(files.getnames(), ["virtual-controller/"+f for f in expected])
            for entry in files:
                self.assertTrue(entry.isfile())
                self.assertEqual((entry.uname, entry.gname, entry.mtime), ("", "", 0))
                self.assertEqual(files.extractfile(entry).read(), (ROOT/entry.name).read_bytes())
                if entry.name.endswith(("Wi-Fi Pad", ".sh")):
                    self.assertTrue(entry.mode & 0o100)
        release = (ROOT / "scripts/release-agent.sh").read_text()
        self.assertLess(release.index("files+=("+ASSET+")"), release.index("> SHA256SUMS"))

    def test_artwork_fits_agent_limits_and_steam_slots(self):
        self.assertLessEqual(self.archive.stat().st_size, 2 << 20)
        with tarfile.open(self.archive) as files:
            for name, size in [("icon", (512, 512)), ("portrait", (600, 900)),
                               ("landscape", (920, 430)), ("hero", (1920, 620)),
                               ("logo", (740, 368))]:
                entry = files.getmember(f"virtual-controller/controller-{name}.png")
                self.assertLessEqual(entry.size, 1 << 20)
                data = files.extractfile(entry).read(26)
                self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
                self.assertEqual(struct.unpack_from("!II", data, 16), size)
                if name in ("icon", "logo"):
                    self.assertEqual(data[25], 6)  # RGBA

    def fixture(self):
        # Run the real installer definitions and its CLI generation block. No
        # system install, network, persistent secrets, hardware or ssh needed.
        self.cli = self.home/".local/bin/couchside"
        opt = self.home / ".local/opt/couchside"
        opt.mkdir(parents=True)
        (opt/"couchsided.py").touch()
        self.env = dict(os.environ, HOME=str(self.home),
                        PATH=str(self.home)+os.pathsep+os.environ["PATH"])
        self.log = self.home/"executed"
        for name, text in {
            "curl": 'for arg in "$@"; do case "$arg" in https://*) src=${arg##*/} ;; esac; done\n'
                    'cp "$HOME/$src" "$arg"',
            "python3": 'test "$1" = -B && test -f "$2" && test "$3" = --local-handheld || exit 6\n'
                       'printf "%s" "$4" > "$HOME/executed"',
            "id": 'echo 1000',
        }.items():
            (self.home/name).write_text("#!/bin/sh\nset -eu\n"+text+"\n")
            (self.home/name).chmod(0o700)
        self.key = self.home/"key"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", self.key], check=True)
        pub = subprocess.check_output(["openssl", "pkey", "-in", self.key, "-pubout"], text=True)
        definitions = INSTALLER.split('for arg in "$@"; do', 1)[0]
        writer = INSTALLER[INSTALLER.index('CLI_DIR="${HOME}/.local/bin"'):]
        writer = writer.split('note "wrote $CLI"', 1)[0]
        subprocess.run(["bash"], input=definitions+'\nRELEASE_PUBKEY_PEM=\''+pub.strip()+"'\n"
                       + 'say() { :; }\n' + writer + '\n}\n', env=self.env, text=True, check=True)
        self.sums = self.home/"SHA256SUMS"
        self.sig = self.home/"SHA256SUMS.sig"
        self.row = hashlib.sha256(self.archive.read_bytes()).hexdigest()+"  "+ASSET+"\n"
        self.sign(self.row)

    def sign(self, body):
        self.sums.write_text(body)
        subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", self.key, "-rawin",
                        "-in", self.sums, "-out", self.sig], check=True)

    def invoke(self, *args, success=False):
        self.log.unlink(missing_ok=True)
        result = subprocess.run(["bash", self.cli, *args], env=self.env, capture_output=True,
                                text=True, timeout=10)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        if not success:
            self.assertFalse(self.log.exists())

    def test_installed_cli_verifies_before_launch(self):
        self.fixture()
        self.invoke("help", success=True)
        self.assertFalse(self.log.exists())
        self.invoke("virtual-controller", "steam-machine.local", success=True)
        self.assertEqual(self.log.read_text(), "steam-machine.local")
        self.invoke("virtual-controller", "box;exit")
        self.invoke("virtual-controller", "-oProxyCommand=anything")
        self.invoke("virtual-controller", "player_2@living-room.local", success=True)
        self.assertEqual(self.log.read_text(), "player_2@living-room.local")
        self.log.unlink()
        for bad in ("root@box", "a@b@box", "username@-bad", "name;exit@box", "a@bad host"):
            self.invoke("virtual-controller", bad)
        self.invoke("virtual-controller", "box", "extra")
        self.invoke("virtual-controller")
        self.sig.write_bytes(bytes(64))
        self.invoke("virtual-controller", "box")
        self.sig.unlink()
        self.invoke("virtual-controller", "box")
        self.sign(self.row.replace(ASSET, "another-file"))
        self.invoke("virtual-controller", "box")
        self.sign(self.row*2)
        self.invoke("virtual-controller", "box")
        self.sign(self.row)
        self.archive.write_bytes(self.archive.read_bytes()+b"changed")
        self.invoke("virtual-controller", "box")

    def test_standalone_flag_cannot_be_combined(self):
        for args in (["--virtual-controller=box", "--uninstall"],
                     ["--uninstall", "--virtual-controller=box"]):
            result = subprocess.run(["bash", ROOT/"install.sh", *args], capture_output=True,
                                    env=dict(os.environ, HOME=str(self.home)))
            self.assertEqual(result.returncode, 2)

    def test_release_signs_and_includes_the_same_archive(self):
        # Run the real release script with a private fixture and fake publishing
        # tools. Neither the maintainer's key nor a GitHub login is needed.
        work = self.home/"checkout"
        (work/"scripts").mkdir(parents=True)
        for name in ("agent", "virtual-controller", "install.ps1"):
            (work/name).symlink_to(ROOT/name)
        for name in ("release-agent.sh", "release-keys.sh", "package-virtual-controller.py"):
            shutil.copy(ROOT/"scripts"/name, work/"scripts")
        key = self.home/"test.key"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", key], check=True)
        pub = subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout"], text=True)
        (work/"install.sh").write_text(re.sub("RELEASE_PUBKEY_PEM='[^']+'",
                                            "RELEASE_PUBKEY_PEM='"+pub.strip()+"'", INSTALLER, count=1))
        assets = self.home/"assets"
        assets.mkdir()
        (self.home/"curl").write_text("#!/bin/sh\nexit 1\n")
        (self.home/"gh").write_text("""#!/bin/sh
set -eu
case "$1 $2" in
    "release view") cat "$HOME/notes" ;;
    "release create"|"release edit") for arg in "$@"; do :; done; cp "$arg" "$HOME/notes" ;;
    "release upload") while [ "$1" != --clobber ]; do shift; done; shift; cp "$@" "$HOME/assets/" ;;
    *) exit 2 ;;
esac
""")
        for name in ("curl", "gh"):
            (self.home/name).chmod(0o700)
        env = dict(HOME=str(self.home), PATH=str(self.home)+os.pathsep+os.environ["PATH"],
                   LC_ALL="C", TMPDIR=str(self.home))
        result = subprocess.run(["bash", work/"scripts/release-agent.sh", "offline-test", key],
                                cwd=work, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((assets/ASSET).read_bytes(), self.archive.read_bytes())
        if (assets/"agent-version.txt").read_text().strip() in ("2.9.143", "2.9.144"):
            self.assertIn("Virtual Controller (Beta)", (self.home/"notes").read_text())
        sums = (assets/"SHA256SUMS").read_text()
        self.assertIn(hashlib.sha256(self.archive.read_bytes()).hexdigest()+"  "+ASSET+"\n", sums)
        subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=assets, check=True,
                       stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    unittest.main()
