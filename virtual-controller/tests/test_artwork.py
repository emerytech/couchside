# SPDX-License-Identifier: AGPL-3.0-only
"""Steam library artwork in isolated homes. No real Steam session or VDF edits."""
import hashlib
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import phone_setup
from py_modules import artwork


APP_ID = 0x92000801  # unsigned ID containing binary VDF delimiter bytes


def record(exe, appid=APP_ID, name=b"Renamed", extra=b""):
    return (b"\x000\x00\x02appid\x00" + struct.pack("<I", appid) +
            b"\x01AppName\0" + name + b'\0\x01Exe\0"' + os.fsencode(exe) +
            b'"\0\x01icon\0\0' + extra + b"\0tags\0\x010\0controller\0\x08\x08")


def vdf(*entries):
    return b"\0shortcuts\0" + b"".join(entries) + b"\x08"


class ArtworkTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(phone_setup, "shortcut_tool",
                                       return_value=("/usr/bin/steamos-add-to-steam", True)))
        self.app = phone_setup.Setup(self.home)
        self.app.base.mkdir(parents=True)
        self.app.config.mkdir(parents=True)
        self.exe = self.app.base/"Wi-Fi Pad"
        self.desktop = self.home/artwork.DESKTOP
        self.users = self.home/".local/share/Steam/userdata"
        self.cfg = self.users/"7"/"config"
        self.cfg.mkdir(parents=True)
        (self.home/".steam").mkdir()
        (self.home/".steam/steam").symlink_to(self.users.parent)
        self.grid = self.cfg/"grid"
        self.vdf = self.cfg/"shortcuts.vdf"
        self.icon = self.app.base/"controller-icon.png"
        for name in artwork.SLOTS:
            (self.app.base/f"controller-{name}.png").write_bytes(b"\x89PNG\r\n\x1a\n"+name.encode())

    def test_verified_executables_and_account_specific_unsigned_id(self):
        other = self.users/"8/config"
        other.mkdir(parents=True)
        (other/"shortcuts.vdf").write_bytes(vdf(record(self.desktop, APP_ID+1)))
        wrong = self.users/"9/config"
        wrong.mkdir(parents=True)
        (wrong/"shortcuts.vdf").write_bytes(vdf(record("elsewhere")))
        original = vdf(record("wrong", 123), record(str(self.exe).replace(" ", "%20")))
        self.vdf.write_bytes(original)
        artwork.refresh(self.home)
        self.assertEqual(self.vdf.read_bytes(), original)
        self.assertFalse((wrong/"grid").exists())
        for cfg, appid in ((self.cfg, APP_ID), (other, APP_ID+1)):
            expected = {f"{appid}{suffix}.png" for suffix in ("p", "", "_hero", "_logo", "_icon")}
            self.assertEqual({p.name for p in (cfg/"grid").iterdir()}, expected)
            for name, suffix in artwork.SLOTS.items():
                self.assertEqual((cfg/f"grid/{appid}{suffix}.png").read_bytes(),
                                 (self.app.base/f"controller-{name}.png").read_bytes())

    def test_title_partial_path_launch_options_nested_and_truncated_do_not_match(self):
        wrong = record(str(self.exe)+".old", name=b"Couchside Virtual Controller",
                       extra=b"\x01LaunchOptions\0"+os.fsencode(self.exe)+b"\0"
                             b"\x00nested\0\x01exe\0"+os.fsencode(self.exe)+b"\0\x08")
        for data in (vdf(wrong), vdf(record(self.exe, 0)), vdf(record(self.exe))[:-2],
                     vdf(record(self.exe))[:25], b"\0shortcuts\0\x000\0\x02appid\0\x01"):
            with self.subTest(data=data):
                self.vdf.write_bytes(data)
                artwork.refresh(self.home)
                self.assertFalse(self.grid.exists())

    def test_existing_art_custom_extensions_and_symlinks_are_preserved(self):
        self.vdf.write_bytes(vdf(record(self.exe)))
        self.grid.mkdir()
        custom = self.grid/f"{APP_ID}p.PNG"
        custom.write_bytes(b"custom")
        hero = self.grid/f"{APP_ID}_hero.jpg"
        hero.write_bytes(b"my photo")
        landscape = self.grid/f"{APP_ID}.png"
        landscape.write_bytes(b"custom wide")
        elsewhere = self.home/"outside"
        (self.grid/f"{APP_ID}_icon.png").symlink_to(elsewhere)
        for _ in range(2):
            artwork.refresh(self.home)
        self.assertEqual(custom.read_bytes(), b"custom")
        self.assertEqual(hero.read_bytes(), b"my photo")
        self.assertEqual(landscape.read_bytes(), b"custom wide")
        self.assertFalse(elsewhere.exists())
        self.assertFalse((self.grid/f"{APP_ID}_hero.png").exists())
        self.assertTrue((self.grid/f"{APP_ID}_logo.png").is_file())
        self.assertEqual(len(list(self.grid.iterdir())), 5)

    def test_metadata_does_not_mask_wide_grid_and_concurrent_art_is_not_replaced(self):
        self.vdf.write_bytes(vdf(record(self.exe)))
        self.grid.mkdir()
        (self.grid/f"{APP_ID}.json").write_text("{}")
        publish = artwork._publish
        def race(fd, name, data):
            if name == f"{APP_ID}p.png":
                (self.grid/name).write_bytes(b"user choice")
            return publish(fd, name, data)
        with patch.object(artwork, "_publish", side_effect=race):
            artwork.refresh(self.home)
        self.assertTrue((self.grid/f"{APP_ID}.png").is_file())
        self.assertEqual((self.grid/f"{APP_ID}p.png").read_bytes(), b"user choice")
        self.assertEqual(len(list(self.grid.iterdir())), 6)

    def legacy_grid(self):
        self.vdf.write_bytes(vdf(record(self.exe)))
        self.grid.mkdir()
        old = {}
        hashes = {}
        for slot, suffix in artwork.SLOTS.items():
            path = self.grid/f"{APP_ID}{suffix}.png"
            data = b"\x89PNG\r\n\x1a\nold " + slot.encode()
            path.write_bytes(data)
            old[slot] = path
            if slot != "logo":
                hashes[slot] = hashlib.sha256(data).hexdigest()
        self.enterContext(patch.dict(artwork.PREVIOUS, hashes))
        return old

    def test_migrate_only_stock_art_and_leave_current_images_untouched(self):
        old = self.legacy_grid()
        logo = old["logo"].read_bytes()
        original = self.vdf.read_bytes()
        artwork.refresh(self.home)
        for slot, path in old.items():
            expected = logo if slot == "logo" else (self.app.base/f"controller-{slot}.png").read_bytes()
            self.assertEqual(path.read_bytes(), expected)
        with patch.object(artwork, "_publish") as publish:
            artwork.refresh(self.home)
            publish.assert_not_called()
        self.assertEqual(self.vdf.read_bytes(), original)
        self.assertEqual(set(self.grid.iterdir()), set(old.values()))

    def test_preserve_custom_duplicates_misplaced_stock_and_linked_images(self):
        old = self.legacy_grid()
        old["portrait"].write_bytes(old["icon"].read_bytes())
        old["landscape"].with_suffix(".JPG").write_bytes(b"my wide capsule")
        old["hero"].rename(self.home/"photo")
        old["hero"].symlink_to(self.home/"photo")
        os.link(old["icon"], self.home/"shared")
        before = {p:p.read_bytes() for p in self.grid.iterdir()}
        artwork.refresh(self.home)
        self.assertEqual({p:p.read_bytes() for p in self.grid.iterdir()}, before)
        self.assertTrue(old["hero"].is_symlink())
        self.assertTrue(old["icon"].samefile(self.home/"shared"))

    def test_user_replacement_during_atomic_migration_survives(self):
        old = self.legacy_grid()
        exchange = artwork._exchange
        replacement = self.home/"custom"
        replacement.write_bytes(b"my controller")
        def race(fd, first, second):
            if second == old["portrait"].name and replacement.exists():
                replacement.replace(old["portrait"])
            return exchange(fd, first, second)
        with patch.object(artwork, "_exchange", side_effect=race):
            artwork.refresh(self.home)
        self.assertEqual(old["portrait"].read_bytes(), b"my controller")
        self.assertEqual(old["icon"].read_bytes(), self.icon.read_bytes())
        self.assertEqual(set(self.grid.iterdir()), set(old.values()))

    def test_unavailable_atomic_swap_leaves_previous_files(self):
        old = self.legacy_grid()
        before = {p:p.read_bytes() for p in old.values()}
        with patch.object(artwork, "_exchange", side_effect=OSError):
            artwork.refresh(self.home)
        self.assertEqual({p:p.read_bytes() for p in self.grid.iterdir()}, before)

    def test_invalid_paths_and_missing_art_are_nonfatal(self):
        outside = self.home/"outside"
        outside.mkdir()
        self.vdf.write_bytes(vdf(record(self.exe)))
        self.grid.symlink_to(outside)
        artwork.refresh(self.home)
        self.assertFalse(list(outside.iterdir()))
        self.grid.unlink()
        self.vdf.rename(outside/"vdf")
        self.vdf.symlink_to(outside/"vdf")
        artwork.refresh(self.home)
        self.assertFalse(self.grid.exists())
        self.vdf.unlink()
        (outside/"vdf").rename(self.vdf)
        self.icon.unlink()
        (self.app.base/"controller-logo.png").write_bytes(b"not an image")
        artwork.refresh(self.home)
        self.assertEqual(len(list(self.grid.iterdir())), 3)

    def test_bazzite_uses_only_matching_system_home_aliases(self):
        home = Path("/var/home/player")
        entry = vdf(record(Path("/home/player") / artwork.BASE / "Wi-Fi Pad"))
        with patch.object(Path, "samefile", return_value=True), patch.object(Path, "is_symlink", return_value=False):
            self.assertEqual(artwork._ids(entry, home), {APP_ID})
            self.assertEqual(artwork._ids(entry, Path("/var/home/other")), set())
        with patch.object(Path, "samefile", return_value=False):
            self.assertEqual(artwork._ids(entry, home), set())

    def test_first_registration_then_late_steam_write(self):
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0)) as add:
            self.assertTrue(self.app.shortcut())
            self.assertIn(f"Icon={self.icon}\n", self.desktop.read_text())
            self.assertFalse(self.grid.exists())
            self.vdf.write_bytes(vdf(record(self.exe)))
            self.app.refresh_shortcut()
            self.assertEqual(len(list(self.grid.iterdir())), 5)
            self.assertTrue(self.app.shortcut())
            add.assert_called_once()

    def test_standalone_upgrade_of_existing_desktop_and_grid_with_no_registration(self):
        # Copy only the installed source files, then exercise the same isolated
        # invocation as the agent. Old CLI installs did not include '(Beta)'.
        root = Path(__file__).resolve().parents[1]
        shutil.copyfile(root/"phone_setup.py", self.app.base/"phone_setup.py")
        modules = self.app.base/"py_modules"
        modules.mkdir()
        for file in (root/"py_modules").glob("*.py"):
            shutil.copyfile(file, modules/file.name)
        self.desktop.parent.mkdir(parents=True)
        legacy = ('[Desktop Entry]\nType=Application\nName=Couchside Virtual Controller\n'
                  'Comment=Use this handheld as a Steam Controller over Wi-Fi or Bluetooth\n'
                  f'Exec="{self.exe}"\nTerminal=false\nCategories=Game;Utility;\n')
        self.desktop.write_text(legacy)
        original = vdf(record(self.exe))
        self.vdf.write_bytes(original)
        argv = [sys.executable, "-IB", str(modules/"artwork.py")]
        subprocess.run(argv, env=dict(os.environ, HOME=str(self.home)), check=True)
        self.assertIn(f"Icon={self.icon}\n", self.desktop.read_text())
        self.assertEqual(len(list(self.grid.iterdir())), 5)
        self.assertEqual(self.vdf.read_bytes(), original)
        self.assertFalse((self.app.config/"shortcut-requested").exists())
        custom = legacy + "Icon=/some/user/icon.png\n"
        self.desktop.write_text(custom)
        self.assertTrue(self.app.shortcut())
        self.assertEqual(self.desktop.read_text(), custom)
        self.desktop.write_text("Custom shortcut")
        self.app.refresh_shortcut()
        self.assertEqual(self.desktop.read_text(), "Custom shortcut")

    def test_legacy_agent_without_the_art_module_or_png_files(self):
        self.icon.unlink()
        with patch.object(phone_setup, "artwork", None), patch("subprocess.run") as add:
            add.return_value.returncode = 0
            self.assertTrue(self.app.shortcut())
            self.assertNotIn("Icon=", self.desktop.read_text())
            self.assertTrue(self.app.shortcut())
            add.assert_called_once()
