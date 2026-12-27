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
