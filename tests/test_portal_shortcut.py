"""Synthetic Steam libraries. Never touch the real user or launch Steam."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import quote

SPEC = importlib.util.spec_from_file_location(
    "shortcut_fixture", Path(__file__).resolve().parents[1] / "agent/portal_shortcut.py")
tile = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tile)


def record(exe, name=b"renamed", tags=b""):
    return (b"\0" + b"1\0\x02appid\0\x9a\x00\xbf\x80"
            + b"\x01AppName\0" + name + b"\0\x01Exe\0\"" + os.fsencode(exe)
            + b"\"\0\0tags\0" + tags + b"\x08\x08")


def library(*records):
    return b"\0shortcuts\0" + b"".join(records) + b"\x08\x08"


class PortalShortcutTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())) / "Local Gamer"
        self.launcher = self.home / tile.LAUNCHER
        self.launcher.parent.mkdir(parents=True)
        self.launcher.write_bytes(b"#!/bin/sh\nexit 0\n")
        self.launcher.chmod(0o700)
        self.desktop, self.stamp = self.home / tile.DESKTOP, self.home / tile.STAMP
        self.shortcuts = self.home / ".steam/steam/userdata/1/config/shortcuts.vdf"
        self.shortcuts.parent.mkdir(parents=True)
        self.marker = self.home / "fake-native-marker"
        self.enterContext(patch.object(tile, "MARKER", self.marker))
        self.which = self.enterContext(patch.object(tile.shutil, "which", return_value="/usr/bin/steamos-add-to-steam"))
        self.run = self.enterContext(patch.object(tile.subprocess, "run",
                                                  return_value=subprocess.CompletedProcess([], 0)))

    def test_fresh_install_status_idempotence_disable_and_uninstall(self):
        self.assertEqual(tile.status(self.home), "missing")
        self.assertFalse(self.desktop.parent.exists())
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertIn(f'Exec="{self.launcher}"\n', self.desktop.read_text())
        self.assertIn("Name=Couchside Portal\n", self.desktop.read_text())
        self.assertEqual(self.run.call_args.args[0], ["/usr/bin/steamos-add-to-steam", str(self.desktop)])
        self.assertEqual(tile.status(self.home), "pending")
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(tile.retry(self.home), "pending")
        self.assertEqual(self.run.call_count, 2)  # pgrep and one native request
        self.assertFalse(self.shortcuts.exists())
        saved = library(record("/a game"), record(self.launcher))
        self.shortcuts.write_bytes(saved)
        self.assertEqual(tile.status(self.home), "registered")
        (self.launcher.parent / "disabled").touch()
        self.assertEqual(tile.status(self.home), "registered")
        self.assertEqual(tile.ensure(self.home), "registered")
        self.assertEqual(self.run.call_count, 2)
        for _ in range(2):
            self.assertEqual(tile.remove(self.home), "missing")
            self.assertEqual(self.shortcuts.read_bytes(), saved)
            self.assertFalse(self.desktop.exists() or self.stamp.exists())
            self.assertTrue(self.launcher.exists())

    def test_existing_entry_by_path_even_when_renamed_or_encoded(self):
        for path in (self.launcher, self.desktop):
            saved = library(record(str(path).replace(" ", "%20")))
            self.shortcuts.write_bytes(saved)
            self.assertEqual(tile.ensure(self.home), "registered")
            self.assertEqual(self.shortcuts.read_bytes(), saved)
            self.assertTrue(self.desktop.is_file())
            self.assertFalse(self.stamp.exists())
        self.run.assert_not_called()

    def test_native_userdata_without_steam_alias(self):
        native = self.home / ".local/share/Steam"
        native.parent.mkdir(parents=True)
        (self.home / ".steam/steam").rename(native)
        saved = library(record(self.launcher))
        file = native / "userdata/1/config/shortcuts.vdf"
        file.write_bytes(saved)
        self.assertEqual(tile.ensure(self.home), "registered")
        self.assertFalse(self.stamp.exists())
        self.run.assert_not_called()
        self.assertEqual(file.read_bytes(), saved)

    def test_bazzite_home_alias_must_be_same_directory(self):
        home = Path("/var/home/fixture")
        other = Path("/home/fixture")
        saved = library(record(other / tile.LAUNCHER, b"Couchside Portal"))
        with (patch.object(Path, "exists", return_value=True),
              patch.object(Path, "is_dir", return_value=True),
              patch.object(Path, "glob", return_value=[self.shortcuts]),
              patch.object(tile, "_read", return_value=saved),
              patch.object(Path, "samefile", return_value=True) as same):
            self.assertTrue(tile._registered(home))
            same.assert_called_once_with(home)
            same.return_value = False
            with self.assertRaises(ValueError):
                tile._registered(home)

    def test_reenable_recreates_a_removed_confirmed_shortcut_once(self):
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(self.stamp.read_bytes(), tile.REQUEST)
        game = record("/a game")
        self.shortcuts.write_bytes(library(game, record(self.launcher)))
        self.assertEqual(tile.status(self.home), "registered")
        self.assertFalse(self.stamp.exists())
        # The user removes Portal in Steam, then enables the add-on again.
        self.shortcuts.write_bytes(library(game))
        self.assertEqual(tile.status(self.home), "manual")
        self.assertEqual(self.run.call_count, 2)
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(self.run.call_count, 4)
        self.assertEqual(self.shortcuts.read_bytes(), library(game))

    def test_unconfirmed_or_conflicting_registration_keeps_pending_request(self):
        self.assertEqual(tile.ensure(self.home), "pending")
        self.shortcuts.write_bytes(library(record("/a game")))
        self.assertEqual(tile.status(self.home), "pending")
        self.shortcuts.write_bytes(library(record(self.launcher), record("/other", b"Couchside Portal")))
        self.assertEqual(tile.status(self.home), "conflict")
        self.assertEqual(self.stamp.read_bytes(), tile.REQUEST)
        self.shortcuts.write_bytes(library())
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(self.run.call_count, 2)

    def test_tag_cannot_impersonate_shortcut(self):
        saved = library(record("/other", tags=b"\x01exe\0" + os.fsencode(self.launcher) + b"\0"))
        self.shortcuts.write_bytes(saved)
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(self.shortcuts.read_bytes(), saved)

    def test_unknown_or_custom_shortcuts_are_preserved(self):
        for saved in (library(record("/elsewhere", b"Couchside Portal")),
                      b"unrecognized", b"\0shortcuts\0\0", b"\0shortcuts\0\xffother\0"):
            self.shortcuts.write_bytes(saved)
            self.assertEqual(tile.ensure(self.home), "conflict")
            self.assertEqual(self.shortcuts.read_bytes(), saved)
            self.assertFalse(self.desktop.exists())
        self.run.assert_not_called()

    def test_custom_desktop_not_overwritten_or_deleted(self):
        self.desktop.parent.mkdir(parents=True)
        self.desktop.write_bytes(b"user file")
        for action in (tile.ensure, tile.retry, tile.remove, tile.status):
            self.assertEqual(action(self.home), "conflict")
            self.assertEqual(self.desktop.read_bytes(), b"user file")
        self.run.assert_not_called()

    def test_symlinks_rejected(self):
        real = self.home / "outside"
        real.mkdir()
        real_file = real / "saved"
        real_file.write_bytes(b"keep")
        self.desktop.parent.parent.mkdir(parents=True)
        self.desktop.parent.symlink_to(real, target_is_directory=True)
        self.assertEqual(tile.ensure(self.home), "conflict")
        self.assertEqual(list(real.iterdir()), [real_file])
        self.desktop.parent.unlink()
        self.desktop.parent.mkdir()
        for link in (self.desktop, self.stamp, self.shortcuts, self.launcher):
            link.unlink(missing_ok=True)
            link.symlink_to(real_file)
            self.assertEqual(tile.ensure(self.home), "conflict")
            self.assertEqual(real_file.read_bytes(), b"keep")
            link.unlink()
        self.run.assert_not_called()

    def test_stopped_steam_or_failed_request_leaves_manual_desktop(self):
        for result in ([subprocess.CompletedProcess([], 1)],
                       [subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 1)]):
            self.run.side_effect = result
            self.assertEqual(tile.ensure(self.home), "manual")
            self.assertTrue(self.desktop.is_file())
            self.assertEqual(tile.status(self.home), "manual")
            self.assertFalse(self.stamp.exists())

    def test_timeout_and_delayed_retry_do_not_duplicate_automatically(self):
        self.run.side_effect = [subprocess.CompletedProcess([], 0), subprocess.TimeoutExpired([], 6)]
        self.assertEqual(tile.ensure(self.home), "pending")
        self.run.side_effect = None
        old = time.time() - 90
        os.utime(self.stamp, (old, old))
        self.assertEqual(tile.ensure(self.home), "pending")
        self.assertEqual(self.run.call_count, 2)
        self.assertEqual(tile.retry(self.home), "pending")
        self.assertEqual(self.run.call_count, 4)

    def test_native_uri_fallback_and_unsafe_marker(self):
        self.which.side_effect = lambda name, **kw: "/usr/bin/steam" if name == "steam" else None
        saved = self.home / "saved"
        saved.write_bytes(b"saved")
        self.marker.symlink_to(saved)
        self.assertEqual(tile.ensure(self.home), "manual")
        self.assertEqual(self.run.call_count, 1)
        self.assertEqual(saved.read_bytes(), b"saved")
        self.marker.unlink()
        self.assertEqual(tile.ensure(self.home), "pending")
        uri = "steam://addnonsteamgame/" + quote(str(self.desktop), safe="")
        self.assertEqual(self.run.call_args.args[0], ["/usr/bin/steam", uri])
        self.assertEqual(self.marker.read_bytes(), b"")

    def test_invalid_launch_target_never_dispatches(self):
        self.launcher.chmod(0o600)
        self.assertEqual(tile.ensure(self.home), "conflict")
        self.launcher.unlink()
        self.assertEqual(tile.ensure(self.home), "missing")
        for name in ('a"b', 'a%kb', 'a\nb', '\\foo', '$HOME'):
            self.assertEqual(tile.ensure(self.home / name), "conflict")
        self.run.assert_not_called()
