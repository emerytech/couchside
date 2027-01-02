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
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "virtual-controller"
INSTALLER = (ROOT / "install.sh").read_text()
ASSET = "Couchside-Virtual-Controller.tar.gz"
sys.path.insert(0, str(ROOT / "agent"))
import couchsided as agent


def build(path):
    subprocess.run([sys.executable, "-I", ROOT/"scripts/package-virtual-controller.py", path],
                   check=True)


class ControllerMenuInstaller(unittest.TestCase):
    def test_signed_asset_gate_and_old_manifests(self):
        # Exercise only the post-signature fetch and hash checks with fake curl.
        gate = INSTALLER.split('    # Hash every fetched file', 1)[1].split(
            '\nfi\n# The helper is ROOT CODE', 1)[0]
        gate = gate[gate.index('    menu_count='):]
        self.assertLess(INSTALLER.index('verify_release_sig "$WORK_DIR'), INSTALLER.index(gate))
        self.assertLess(INSTALLER.index(gate), INSTALLER.index('py_compile "$WORK_DIR/controller_menu.py"'))
        self.assertLess(INSTALLER.index('install -m 0644 "$WORK_DIR/controller_menu.py"'),
                        INSTALLER.index('install -m 0755 "$WORK_DIR/couchsided.py"'))
        script = """
set -euo pipefail
WORK_DIR="$PWD"
AGENT_BASE=https://example.invalid
die() { exit 1; }
curl() {
    while [ "$#" -gt 3 ]; do shift; done
    [ "$1" = "$AGENT_BASE/controller_menu.py" ] && [ "$2" = "-o" ] || return 1
    touch called
    cp source "$3"
}
""" + gate
        payload = b"sample module"
        row = hashlib.sha256(payload).hexdigest() + "  controller_menu.py\n"
        for name, extra, source, fetch, success in (
            ("old", row.replace(".py", ".py.old"), payload, False, True),
            ("valid", row, payload, True, True),
            ("missing", row, None, True, False),
            ("corrupt", row, b"changed", True, False),
            ("duplicate", row*2, payload, False, False),
            ("malformed", "bad  controller_menu.py\n", payload, True, False),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sums = ""
                for file in ["couchsided.py", "couchside.service", "ignition.wav",
                             "deactivation.wav", "deactivation-menu.wav"]:
                    (root/file).write_bytes(payload)
                    sums += hashlib.sha256(payload).hexdigest() + "  " + file + "\n"
                (root/"SHA256SUMS").write_text(sums + extra)
                if source is not None:
                    (root/"source").write_bytes(source)
                if name == "old":
                    (root/"controller_menu.py").write_bytes(b"unlisted")
                run = subprocess.run(["bash"], cwd=root, input=script, text=True,
                                     capture_output=True, timeout=5)
                self.assertEqual(run.returncode == 0, success, run.stderr)
                self.assertEqual((root/"called").exists(), fetch)
                if success:
                    self.assertEqual((root/"controller_menu.py").exists(), fetch)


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


class HandheldLauncher(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(agent, "_vc_home", return_value=self.home))
        self.model = self.enterContext(patch.object(agent, "_vc_model", return_value="Legion Go 2"))
        self.enterContext(patch.object(agent, "_vc_os", return_value="steamos"))
        self.probe = self.enterContext(patch.object(agent, "_vc_setup_issues", return_value={}))
        self.stage = self.enterContext(patch.object(agent, "_vc_stage"))
        self.setup = self.enterContext(patch.object(agent, "_vc_setup", return_value={"ok": True}))
        self.enterContext(patch.object(agent, "_vc_env", return_value={}))
        self.shortcut = self.enterContext(patch.object(agent, "_vc_shortcut", return_value=11))
        self.launch = self.enterContext(patch.object(agent, "_vc_open"))
        self.run_helper = self.enterContext(patch.object(subprocess, "run"))
        self.run_helper.return_value.returncode = 0

    def invoke(self, action, status=0):
        with patch.object(sys, "argv", ["agent", "--handheld-launcher", action]), \
                patch.object(agent, "load_config") as config, self.assertRaises(SystemExit) as result:
            agent.main()
        self.assertEqual(result.exception.code, status)
        config.assert_not_called()

    def test_check_has_no_side_effects_and_unsupported_hosts_fail_before_download(self):
        self.invoke("check")
        self.probe.assert_not_called()
        self.model.return_value = None
        self.invoke("open", 1)
        self.model.return_value = "Steam Deck OLED"
        self.probe.return_value = {"sender": "Start Steam first."}
        self.invoke("open", 1)
        self.probe.return_value = {}
        saved = self.home / ".config/couchside/wifi-pad/peer.pem"
        saved.parent.mkdir(parents=True)
        saved.write_text("receiver")
        self.invoke("open", 1)
        self.stage.assert_not_called()
        self.run_helper.assert_not_called()
        self.launch.assert_not_called()

    def test_empty_config_requires_only_handheld_prepare_and_exact_shortcut(self):
        base = self.home / ".local/opt/couchside/wifi-pad"
        self.invoke("install")
        self.stage.assert_called_once_with(base)
        self.setup.assert_called_once_with(base, {"action": "prepare", "role": "handheld"})
        self.assertEqual(self.run_helper.call_args.args[0], [
            "/usr/bin/python3", "-IB", str(base / "phone_setup.py"), "--shortcut"])
        self.launch.assert_not_called()
        self.shortcut.side_effect = [None, 11]
        with patch.object(agent.time, "sleep"):
            self.invoke("open")
        self.launch.assert_called_once_with(self.home)

    def test_setup_failure_or_pending_confirmation_cannot_open_a_different_tile(self):
        self.stage.side_effect = agent._ControllerError("Signed package unavailable.")
        self.invoke("open", 1)
        self.run_helper.assert_not_called()
        self.stage.side_effect = None
        self.run_helper.return_value.returncode = 1
        self.invoke("open", 1)
        self.shortcut.assert_not_called()
        self.run_helper.return_value.returncode = 0
        self.shortcut.return_value = None
        with patch.object(agent.time, "sleep"):
            self.invoke("open")
        self.launch.assert_not_called()


class HandheldOffer(unittest.TestCase):
    def test_installer_only_offers_fresh_supported_interactive_opt_in(self):
        offer = re.search(r"^offer_handheld_launcher\(\) \{.*?^\}", INSTALLER, re.M | re.S).group()
        # Substitute a controlled file for the terminal. No real agent or Steam.
        offer = offer.replace("/dev/tty", '"$TTY"')
        finish = INSTALLER.split("\noffer_steam_themes\n", 1)[1].split("} # end partial", 1)[0]
        script = """
set -euo pipefail
say() { :; }
note() { :; }
ask_yn() { echo ask; return "$DECLINE"; }
python3() { echo "$4"; return "$UNSUPPORTED"; }
DAEMON_PATH=fake
HANDHELD_LAUNCHER=""
""" + offer + '\noffer_handheld_launcher\n' + finish + '\necho "skip=$NO_OPEN"'
        def run(**changes):
            values = dict(TTY="/dev/null", FRESH_TOKEN="1", NO_OPEN="0", DECLINE="0", UNSUPPORTED="0")
            values.update(changes)
            return subprocess.check_output(["bash", "-c", script], env=values, text=True).splitlines()
        self.assertEqual(run(FRESH_TOKEN="0"), ["skip=0"])
        self.assertEqual(run(FRESH_TOKEN="0", OFFER_CONTROLLER="1"), ["check", "ask", "open", "skip=1"])
        self.assertEqual(run(FRESH_TOKEN="0", OFFER_CONTROLLER="1", TTY="/dev/null/missing"), ["skip=0"])
        self.assertEqual(run(TTY="/dev/null/missing"), ["skip=0"])
        self.assertEqual(run(UNSUPPORTED="1"), ["check", "skip=0"])
        self.assertEqual(run(DECLINE="1"), ["check", "ask", "skip=0"])
        self.assertEqual(run(NO_OPEN="1"), ["check", "ask", "install", "skip=1"])
        self.assertEqual(run(), ["check", "ask", "open", "skip=1"])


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

    def test_local_cli_uses_installed_agent_without_an_ssh_host(self):
        self.fixture()
        (self.home / "python3").write_text(
            '#!/bin/sh\nset -eu\n[ "$#" -eq 4 ] && [ "$1" = -IB ] && '
            '[ "$2" = "$HOME/.local/opt/couchside/couchsided.py" ] && '
            '[ "$3" = --handheld-launcher ] || exit 6\nprintf "%s" "$4" > "$HOME/executed"\n')
        self.invoke("virtual-controller", "--handheld", success=True)
        self.assertEqual(self.log.read_text(), "open")
        self.invoke("virtual-controller", "--handheld", "extra")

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
        desktop = (assets/"Install-Couchside.desktop").read_text()
        self.assertIn("Terminal=true", desktop)
        self.assertIn(hashlib.sha256((assets/"install.sh").read_bytes()).hexdigest(), desktop)
        # Exercise the actual desktop command with no network or installer actions.
        code = re.search(r'^Exec=/usr/bin/python3 -I -c "([^"]+)"$', desktop, re.M).group(1)
        for answer, body, expected in (("no", b"", 0), ("yes", b"wrong", 1),
                                       ("yes", (assets/"install.sh").read_bytes(), 0)):
            with patch("builtins.input", side_effect=[answer, ""]), patch("builtins.print"), \
                    patch("subprocess.run") as runner, self.assertRaises(SystemExit) as status:
                runner.return_value.returncode = 0
                runner.return_value.stdout = body
                exec(code, {})
            self.assertEqual(status.exception.code, expected)
            if answer == "no":
                runner.assert_not_called()
            elif expected:
                self.assertEqual(runner.call_count, 1)
            else:
                runner.assert_called_with(["/usr/bin/bash", "-s", "--", "--offer-controller"], input=body)
        sums = (assets/"SHA256SUMS").read_text()
        self.assertIn("  Install-Couchside.desktop", sums)
        menu = (ROOT/"agent/controller_menu.py").read_bytes()
        self.assertEqual((assets/"controller_menu.py").read_bytes(), menu)
        self.assertEqual(sums.splitlines().count(hashlib.sha256(menu).hexdigest()+"  controller_menu.py"), 1)
        self.assertIn(hashlib.sha256(self.archive.read_bytes()).hexdigest()+"  "+ASSET+"\n", sums)
        subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=assets, check=True,
                       stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    unittest.main()
