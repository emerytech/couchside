"""Run only the installer/release asset blocks against local fixture files."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
INSTALL = (ROOT / "install.sh").read_text()
RELEASE = (ROOT / "scripts/release-agent.sh").read_text()
INSTALL_BLOCK = re.search(r"^_cs_portal_addon\(\) \{.*?^\}", INSTALL, re.M | re.S).group()
RELEASE_BLOCK = RELEASE[RELEASE.index('# Portal add-on (distinct'):RELEASE.index('\nfor cue in ignition')]
HELPERS = ("portal_addon.py", "portal_shortcut.py", "portal_display.py", "portal_startup.py")
META, ARCHIVE = "portal-release.json", "Couchside-Portal.tar"
FILES = (*HELPERS, META)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class PortalAssets(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.dest, self.work = self.home / "agent", self.home / "work"
        self.assets = self.home / "local assets"
        self.fetch = self.home / "fetch"
        for directory in (self.dest, self.assets, self.work):
            directory.mkdir(mode=0o700)
        for name in HELPERS:
            shutil.copyfile(ROOT / "agent" / name, self.assets / name)
        self.body = b"example offline bundle"
        (self.assets / ARCHIVE).write_bytes(self.body)
        self.meta = dict(portable=True, version="0.1.0-beta.24", archive=digest(self.body),
                         manifest="a"*64, key="b"*64, size=len(self.body))
        self.write_meta()
        self.manifest = self.work / "SHA256SUMS"
        self.rows = {name: digest((self.assets/name).read_bytes()) + "  " + name + "\n" for name in FILES}
        self.env = dict(HOME=str(self.home), PATH=os.environ["PATH"], LC_ALL="C",
                        WORK_DIR=str(self.work), INSTALL_DIR=str(self.dest),
                        FIXTURE=str(self.assets), AGENT_BASE="https://example.invalid/test",
                        COUCHSIDE_PORTAL_ASSETS=str(self.assets))

    def write_meta(self):
        (self.assets / META).write_text(json.dumps(self.meta))

    def install(self, *, local=False, ok=True, block=INSTALL_BLOCK, **env):
        if (self.work / "portal-addon").exists():
            shutil.rmtree(self.work / "portal-addon")
        script = r"""
note() { echo "$*"; }
die() { echo "$*" >&2; exit 1; }
curl() {
    local file="" dest=""
    for arg in "$@"; do
        case "$arg" in
        https://example.invalid/test/*) file="${arg##*/}" ;;
        "$WORK_DIR"/*) dest="$arg" ;;
        esac
    done
    [ -n "$file" ] && [ -n "$dest" ] || exit 2
    echo "$file" >> "$HOME/fetch"
    if [ "$file" = portal-release.json ] && [ -f "$HOME/registration" ]; then
        cp "$HOME/registration" "$INSTALL_DIR/portal_addon.py"
    fi
    cp "$FIXTURE/$file" "$dest"
}
"""
        result = subprocess.run(["bash", "-euo", "pipefail", "-c", script+block+"\n_cs_portal_addon"],
                                env=dict(self.env, SCRIPT_DIR=str(ROOT) if local else "", **env),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return result

    def test_installer_and_release_shell_syntax_and_order(self):
        for name in ("install.sh", "scripts/release-agent.sh"):
            subprocess.run(["bash", "-n", ROOT / name], check=True)
        self.assertLess(INSTALL.index('verify_release_sig "$WORK_DIR'), INSTALL.index("\n_cs_portal_addon\n"))
        self.assertLess(INSTALL.index("exec /usr/bin/python3 -IB \"$DAEMON\" --portal-headless"),
                        INSTALL.index("# (c2) Detached update fast-path"))
        self.assertIn('portal_shortcut.py" remove', INSTALL)
        self.assertLess(RELEASE.index(RELEASE_BLOCK), RELEASE.index("> SHA256SUMS"))
        self.assertIn("files+=(" + " ".join(FILES) + ")", RELEASE_BLOCK)
        self.assertIn("for f in " + " ".join(HELPERS) + "; do", RELEASE_BLOCK)

    def test_normal_checkout_requires_explicit_assets(self):
        self.install(local=True, COUCHSIDE_PORTAL_ASSETS="")
        self.assertFalse(list(self.dest.iterdir()))
        self.assertFalse(self.fetch.exists())

    def test_offline_install_cache_and_repeated_update(self):
        for _ in range(2):
            self.install(local=True)
            for name in FILES:
                file = self.dest / name
                self.assertEqual(file.read_bytes(), (self.assets/name).read_bytes())
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            folder = self.dest / "portal-beta"
            cached = folder / ("bundle-" + digest(self.body) + ".tar")
            self.assertEqual(cached.read_bytes(), self.body)
            self.assertFalse((folder/"installed").exists())
            self.assertFalse(self.fetch.exists())

    def test_late_download_and_verification_of_complete_signed_set(self):
        self.manifest.write_text("".join(self.rows.values()))
        self.install()
        self.assertEqual(self.fetch.read_text().splitlines(), list(FILES))
        self.assertFalse(list(self.dest.rglob("*.tar")))
        for name in FILES:
            self.assertEqual((self.dest/name).read_bytes(), (self.assets/name).read_bytes())
        self.assertFalse((self.dest/"portal-beta/installed").exists())

    def gamescope_fixture(self):
        # Substitute mock DMI and fixture digests only in this isolated shell.
        spec = importlib.util.spec_from_file_location("component", ROOT/"scripts/stage-portal-gamescope.py")
        stage = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(stage)
        self.assertIn(stage.IMAGE_SHA, (ROOT/"agent/portal_startup.py").read_text())
        self.assertIn("files+=(portal-gamescope PORTAL-GAMESCOPE-NOTICE.txt)", RELEASE_BLOCK)
        self.assertIn('if [ -n "${COUCHSIDE_PORTAL_GAMESCOPE:-}" ]', RELEASE_BLOCK)
        dmi = self.home / "dmi"
        dmi.mkdir()
        (dmi/"sys_vendor").write_text("Valve\n")
        (dmi/"product_name").write_text("Fremont\n")
        block = INSTALL_BLOCK.replace("/sys/class/dmi/id", '"$HOME/dmi"')
        for name, pin in ((stage.NOTICE, stage.NOTICE_SHA), (stage.BINARY, stage.IMAGE_SHA)):
            self.assertIn(pin, block)
            payload = ("sample " + name).encode()
            (self.assets/name).write_bytes(payload)
            block = block.replace(pin, digest(payload))
            self.rows[name] = digest(payload) + "  " + name + "\n"
        self.manifest.write_text("".join(self.rows.values()))
        return stage, block

    def test_only_fremont_caches_both_signed_component_assets_without_activation(self):
        stage, block = self.gamescope_fixture()
        model = self.home/"dmi/product_name"
        model.write_text("GALILEO")
        self.install(block=block)
        self.assertEqual(self.fetch.read_text().splitlines(), list(FILES))
        model.write_text("FREMONT")
        self.install(block=block)
        for name in (stage.NOTICE, stage.BINARY):
            path = self.dest/name
            self.assertEqual(path.read_bytes(), (self.assets/name).read_bytes())
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.home/".config").exists())
        self.assertFalse((self.home/".local").exists())

    def test_missing_duplicate_or_interrupted_component_keeps_both_installed_files(self):
        stage, block = self.gamescope_fixture()
        for name in (stage.NOTICE, stage.BINARY):
            (self.dest/name).write_bytes(b"original")
            for copies in (0, 2):
                self.manifest.write_text("".join(row * (copies if k == name else 1)
                                                for k, row in self.rows.items()))
                self.install(block=block)
        self.assertNotIn(stage.NOTICE, self.fetch.read_text())
        self.manifest.write_text("".join(self.rows.values()))
        (self.assets/stage.BINARY).unlink()
        self.install(block=block)
        for name in (stage.NOTICE, stage.BINARY):
            self.assertEqual((self.dest/name).read_bytes(), b"original")

    def test_component_must_match_both_signed_manifest_and_fixed_pins(self):
        stage, block = self.gamescope_fixture()
        for name in (stage.NOTICE, stage.BINARY):
            payload = (self.assets/name).read_bytes()
            (self.assets/name).write_bytes(b"other")
            self.install(block=block, ok=False)
            self.manifest.write_text("".join(row if k != name else digest(b"other")+"  "+name+"\n"
                                             for k, row in self.rows.items()))
            self.install(block=block, ok=False)
            self.assertFalse(list(self.dest.iterdir()))
            (self.assets/name).write_bytes(payload)
            self.manifest.write_text("".join(self.rows.values()))

    def test_upgrade_adds_signed_startup_helper_without_touching_pairings_or_hooks(self):
        for name in FILES:
            if name != "portal_startup.py":
                (self.dest / name).write_bytes(b"previous")
        live = self.dest / "portal-beta/installed"
        live.mkdir(parents=True)
        live.parent.chmod(0o700)
        pair = live / "pairings"
        pair.write_bytes(b"fixture")
        self.manifest.write_text("".join(row for name, row in self.rows.items() if name != "portal_startup.py"))
        self.install()
        self.assertFalse(self.fetch.exists())
        self.assertEqual((self.dest / META).read_bytes(), b"previous")
        self.manifest.write_text("".join(self.rows.values()))
        self.install()
        for name in FILES:
            self.assertEqual((self.dest / name).read_bytes(), (self.assets / name).read_bytes())
        self.assertEqual(pair.read_bytes(), b"fixture")
        self.assertFalse((self.home / ".config").exists())

    def test_agent_reads_installed_metadata_and_only_fetches_on_approval(self):
        self.manifest.write_text("".join(self.rows.values()))
        self.install()
        spec = importlib.util.spec_from_file_location("installed_portal", self.dest / HELPERS[0])
        agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(agent)
        self.assertFalse(agent.PINNED)
        agent.PINNED = agent.release()
        self.assertEqual(agent.PINNED, self.meta)
        self.assertEqual(agent.ROOT.stat().st_mode & 0o777, 0o700)
        for path in [agent.ROOT / "addon.lock", *(self.dest/name for name in FILES)]:
            self.assertEqual(agent.private(path).stat().st_mode & 0o777, 0o600)
        def download(cmd, **kw):
            self.assertEqual(cmd[0], "/usr/bin/curl")
            self.assertEqual(cmd[-1], "https://downloads.couchside.tv/portal/" + self.meta["version"] + "/" + ARCHIVE)
            self.assertEqual(cmd[cmd.index("--max-filesize")+1], str(self.meta["size"]))
            Path(cmd[cmd.index("--output")+1]).write_bytes(body)
            return subprocess.CompletedProcess(cmd, 0)

        with mock.patch.object(agent, "supported", return_value=True), \
                mock.patch.object(agent, "model", return_value=("VALVE", "GALILEO")), \
                mock.patch.object(agent, "idle", return_value=True), \
                mock.patch.object(agent.subprocess, "run", side_effect=download) as fetch:
            state = agent.status()
            self.assertTrue(state["available"] and not state["installed"])
            fetch.assert_not_called()
            body = b"x" * self.meta["size"]
            with self.assertRaises(ValueError):
                agent.get_package()
            self.assertFalse(agent.package().exists())
            self.assertEqual(list(agent.ROOT.iterdir()), [agent.ROOT/"addon.lock"])
            body = self.body
            agent.get_package()
            self.assertEqual(agent.package().read_bytes(), body)
            self.assertEqual(agent.package().stat().st_mode & 0o777, 0o600)
            agent.get_package()
            self.assertEqual(fetch.call_count, 2)

    def test_unsafe_root_and_lock_paths_do_not_install(self):
        folder = self.dest / "portal-beta"
        folder.symlink_to(self.assets)
        self.install(local=True, ok=False)
        self.assertFalse((self.assets / "addon.lock").exists())
        folder.unlink()
        folder.mkdir()
        folder.chmod(0o755)
        self.install(local=True, ok=False)
        folder.chmod(0o700)
        lock = folder / "addon.lock"
        lock.symlink_to(self.assets / ARCHIVE)
        self.install(local=True, ok=False)
        self.assertEqual((self.assets / ARCHIVE).read_bytes(), self.body)
        self.assertFalse((self.dest / META).exists())

    def test_helper_with_private_registration_rejected_before_copy(self):
        raw = (self.assets / HELPERS[0]).read_bytes().replace(b"PINNED = {}", b"PINNED = {'host':'lab'}")
        (self.assets / HELPERS[0]).write_bytes(raw)
        self.rows[HELPERS[0]] = digest(raw)+"  "+HELPERS[0]+"\n"
        self.manifest.write_text("".join(self.rows.values()))
        self.install(ok=False)
        self.assertFalse(list(self.dest.iterdir()))

    def test_missing_duplicate_or_unsigned_release_files_do_not_land(self):
        self.install()
        for name in FILES:
            self.manifest.write_text("".join(row for key, row in self.rows.items() if key != name))
            self.install()
            self.manifest.write_text("".join(self.rows.values()) + self.rows[name])
            self.install()
        self.assertFalse(self.fetch.exists())
        self.assertFalse(list(self.dest.iterdir()))

    def test_signed_row_mismatch_fails_closed(self):
        for name in FILES:
            self.manifest.write_text("".join(row if k != name else "f"*64 + "  " + k + "\n"
                                             for k, row in self.rows.items()))
            self.install(ok=False)
            self.assertFalse(list(self.dest.iterdir()))

    def test_interrupted_optional_fetch_leaves_prior_files_alone(self):
        self.manifest.write_text("".join(self.rows.values()))
        (self.assets / META).unlink()
        (self.dest / HELPERS[0]).write_bytes(b"keep me")
        self.install()
        self.assertEqual((self.dest / HELPERS[0]).read_bytes(), b"keep me")
        self.assertFalse((self.dest / HELPERS[1]).exists())

    def test_offline_bad_version_extra_fields_and_damaged_archive_fail(self):
        for patch in ({"version": "bad"}, {"version": "../path"}, {"url": "https://unused.invalid"},
                      {"key": ""}, {"size": True}, {"size": 999999999}, {"archive": "c"*64},
                      {"archive": "../../helper.py"}, {"portable": 1}, {"portable": False}):
            (self.assets/META).write_text(json.dumps({**self.meta, **patch}))
            self.install(local=True, ok=False)
            self.assertFalse((self.dest / META).exists())
        self.write_meta()
        (self.assets/ARCHIVE).write_bytes(b"X" * len(self.body))
        self.install(local=True, ok=False)
        self.assertFalse((self.dest / META).exists())

    def test_syntax_error_and_symlink_fail(self):
        (self.assets / HELPERS[0]).write_bytes(b"def invalid")
        self.rows[HELPERS[0]] = digest(b"def invalid")+"  "+HELPERS[0]+"\n"
        self.manifest.write_text("".join(self.rows.values()))
        self.install(ok=False)
        other = self.home / "outside"
        other.write_bytes(b"untouched")
        (self.dest / META).symlink_to(other)
        self.install(local=True, ok=False)
        self.assertEqual(other.read_bytes(), b"untouched")
        self.assertFalse((self.dest / HELPERS[0]).exists())

    def test_private_install_preserved(self):
        private = self.dest / "portal-beta/installed/controller.pin"
        private.parent.mkdir(parents=True)
        private.write_bytes(b"fixture")
        self.install(local=True)
        self.assertEqual(private.read_bytes(), b"fixture")
        self.assertFalse((self.dest / HELPERS[0]).exists())
        self.assertFalse((self.dest / "portal_startup.py").exists())
        private.unlink()
        registered = self.dest / HELPERS[0]
        registered.write_bytes(b"PINNED = {'host':'fixture'}\n")
        self.install(local=True)
        self.assertEqual(registered.read_bytes(), b"PINNED = {'host':'fixture'}\n")
        self.assertFalse((self.dest / META).exists())
        self.assertFalse((self.dest / "portal_startup.py").exists())

    def test_registration_during_download_is_preserved(self):
        registration = self.home / "registration"
        registration.write_bytes(b"PINNED = {'host':'fixture'}\n")
        self.manifest.write_text("".join(self.rows.values()))
        self.install()
        self.assertEqual((self.dest / "portal_addon.py").read_bytes(), registration.read_bytes())
        self.assertFalse((self.dest / META).exists())
        self.assertFalse((self.dest / "portal_startup.py").exists())


class StartupCommands(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.dest = self.home / "agent"
        self.dest.mkdir()
        self.env = dict(HOME=str(self.home), PATH=os.environ["PATH"], INSTALL_DIR=str(self.dest))
        self.called = self.home / "invocation"
        self.helper = self.dest / "portal_startup.py"
        self.helper.touch()
        (self.dest / "portal_addon.py").touch()

    def cli(self, *args, answer=None):
        confirm = re.search(r"^confirm_tty\(\) \{.*?^\}", INSTALL, re.M | re.S).group()
        block = re.search(r"^  portal\).*?^    ;;$", INSTALL, re.M | re.S).group()
        if answer is not None:
            confirm = 'confirm_tty() { echo "$1"; return %d; }' % answer
        script = """
DIR="$INSTALL_DIR"
exec() { printf '%s\\n' "$@" > "$HOME/invocation"; exit 0; }
""" + confirm + '\ncase "$1" in\n' + block + '\nesac'
        return subprocess.run(["bash", "-uc", script, "couchside", "portal", *args], env=self.env,
                              input="yes\n", start_new_session=True, timeout=5, capture_output=True, text=True)

    def test_only_explicit_tty_approval_dispatches_fixed_addon_command(self):
        for action in ("startup-enable", "startup-disable"):
            self.assertEqual(self.cli(action).returncode, 1)  # piped yes, no TTY
            self.assertEqual(self.cli(action, answer=1).returncode, 1)
            self.assertFalse(self.called.exists())
            result = self.cli(action, answer=0)
            self.assertEqual(result.returncode, 0, result.stderr)
            for message in ("future boots", "stock Gamescope", "No automatic reboot",
                            "checked local copy" if action == "startup-enable" else "Portal stays enabled"):
                self.assertIn(message, result.stdout)
            self.assertEqual(self.called.read_text().splitlines(),
                             ["/usr/bin/python3", "-IB", str(self.dest / "portal_addon.py"), action])
            self.called.unlink()
        self.assertEqual(self.cli("startup-enable", "--yes", answer=0).returncode, 2)
        self.assertEqual(self.cli("startup-reboot", answer=0).returncode, 2)
        self.helper.unlink()
        self.assertEqual(self.cli("startup-enable", answer=0).returncode, 1)
        self.assertFalse(self.called.exists())
        self.assertEqual(self.cli("status").returncode, 0)
        self.assertEqual(self.called.read_text().splitlines()[-1], "status")

    def uninstall(self, **flags):
        block = INSTALL[INSTALL.index('    PORTAL_DIR="$INSTALL_DIR/portal-beta/installed"'):
                        INSTALL.index("    # Remove the receiver before deleting its service executable.")]
        self.assertIn("/run/user/1000/systemd/user/", block)
        block = block.replace("/run/user/1000/", '"$HOME"/run/user/1000/')
        script = """
note() { :; }
die() { echo "$*" >&2; exit 1; }
flock() { echo "lock $2" >> "$HOME/invocation"; [ "$2" != "${BLOCK_LOCK:-}" ]; }
ss() { echo -n "${STREAM:-}"; }
systemctl() { exit 2; }
"""
        return subprocess.run(["bash", "-euo", "pipefail", "-c", script + block], timeout=5,
                              capture_output=True, text=True, env=dict(self.env, **flags))

    def test_uninstall_checks_locks_and_streams_before_disabling_startup(self):
        root = self.dest / "portal-beta"
        root.mkdir(mode=0o700)
        self.helper.write_text("""
import os, sys
assert sys.flags.isolated and sys.flags.dont_write_bytecode and sys.argv[1:] == ["disable"]
with open(os.path.join(os.environ["HOME"], "invocation"), "a") as output:
    output.write("disable\\n")
sys.exit(int(os.environ.get("FAIL", "0")))
""")
        self.assertEqual(self.uninstall().returncode, 0)  # Setup helpers only.
        self.assertEqual(self.called.read_text().splitlines(), ["lock 8", "disable"])
        live = root / "installed"
        live.mkdir(mode=0o700)
        (live / "portal-addon.json").touch()
        for reason in (dict(BLOCK_LOCK="8"), dict(BLOCK_LOCK="9"), dict(STREAM="active")):
            self.called.unlink()
            self.assertEqual(self.uninstall(**reason).returncode, 1)
            self.assertNotIn("disable", self.called.read_text())
        for fail in ("1", "0"):
            self.called.unlink()
            result = self.uninstall(FAIL=fail)
            self.assertEqual(result.returncode, int(fail), result.stderr)
            self.assertEqual(self.called.read_text().splitlines(), ["lock 8", "lock 9", "disable"])
        self.helper.unlink()
        self.assertEqual(self.uninstall().returncode, 0)  # Older installations.
        self.helper.symlink_to(self.home / "missing")
        self.assertEqual(self.uninstall().returncode, 1)

    def test_uninstall_without_helper_preserves_every_remaining_startup_hook(self):
        self.helper.unlink()
        units = self.home / ".config/systemd/user"
        runtime = self.home / "run/user/1000/systemd/user/gamescope-session.service.d"
        hooks = [runtime / "99-couchside-portal-boot.conf"]
        for name in ("couchside-portal-prepare.service", "couchside-portal-finish.service"):
            hooks.extend((units / name, units / "gamescope-session.target.wants" / name))
        for path in hooks:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.symlink_to(self.home / "missing")
            result = self.uninstall()
            self.assertEqual(result.returncode, 1, path)
            self.assertIn("Update Couchside before uninstalling", result.stderr)
            self.assertTrue(path.is_symlink())
            path.unlink()
        self.assertFalse(self.called.exists())
