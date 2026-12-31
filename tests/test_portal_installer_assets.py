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
HELPERS = ("portal_addon.py", "portal_shortcut.py", "portal_display.py")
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

    def install(self, *, local=False, ok=True, **env):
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
    cp "$FIXTURE/$file" "$dest"
}
"""
        result = subprocess.run(["bash", "-euo", "pipefail", "-c", script+INSTALL_BLOCK+"\n_cs_portal_addon"],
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
        self.assertIn("files+=(portal_addon.py portal_shortcut.py portal_display.py portal-release.json)", RELEASE_BLOCK)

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
        private.unlink()
        registered = self.dest / HELPERS[0]
        registered.write_bytes(b"PINNED = {'host':'fixture'}\n")
        self.install(local=True)
        self.assertEqual(registered.read_bytes(), b"PINNED = {'host':'fixture'}\n")
        self.assertFalse((self.dest / META).exists())
