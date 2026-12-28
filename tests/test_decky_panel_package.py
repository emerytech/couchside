#!/usr/bin/env python3
"""Run directly with Python. Real Ed25519 signatures, fake downloads, no hardware."""
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agent"))
import couchsided as agent

VERSION = "0.2.111"
ASSETS = ("SHA256SUMS", "SHA256SUMS.sig", "Couchside.tar.gz")
REPO = "emerytech/couchside-decky"


class PanelRelease(unittest.TestCase):
    def test_metadata(self):
        release = {"tag_name": "v" + VERSION, "assets": [
            {"name": n, "browser_download_url": "https://other.invalid/"} for n in ASSETS]}
        with patch.object(agent, "_decky_fetch_bounded", return_value=json.dumps(release)) as fetch:
            self.assertEqual(agent._panel_latest(), VERSION)
            self.assertEqual(fetch.call_args.args[0], f"https://api.github.com/repos/{REPO}/releases/latest")
            for changed in (dict(draft=True), dict(prerelease=True), dict(tag_name="nightly"),
                            dict(assets=release["assets"][:2]), dict(assets=release["assets"] * 2)):
                fetch.return_value = json.dumps({**release, **changed})
                with self.assertRaises(agent._PanelError):
                    agent._panel_latest()
            for value in (None, b"{}", b"[]", b"not JSON"):
                fetch.return_value = value
                with self.assertRaises(agent._PanelError):
                    agent._panel_latest()

    def test_bad_versions_never_start_downloads(self):
        with patch.object(agent, "_panel_asset") as download:
            for version in (None, "0.2.110", "0.2.0111", "1.2", "1.2.3.4", "v1.2.3", "1.2.3-rc",
                            "0.2.111/../../main", "0.2.111\n", "1.2.３"):
                with self.subTest(version=version), self.assertRaises(agent._PanelError):
                    agent._panel_package(None, version)
            download.assert_not_called()


class SignedPackage(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.key = self.root / "test.key"
        openssl = shutil.which("openssl")
        subprocess.run([openssl, "genpkey", "-algorithm", "ED25519", "-out", self.key], check=True)
        pub = subprocess.check_output([openssl, "pkey", "-in", self.key, "-pubout"], text=True)
        self.enterContext(patch.object(agent, "_VC_OPENSSL", openssl))
        self.enterContext(patch.object(agent, "_VC_KEYS", (agent._VC_KEYS[0], pub.splitlines()[1])))
        self.files = {
            "plugin.json": b'{"name":"Couchside","flags":["root"]}',
            "package.json": b'{"name":"couchside","version":"0.2.111"}',
            "main.py": b"# plugin", "dist/index.js": b"// frontend",
            "defaults/couchsided.py": b"# agent",
        }
        self.assets = {}

    def sign(self, extra=None, duplicate_checksum=False):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as archive:
            for name, data in self.files.items():
                info = tarfile.TarInfo("Couchside/" + name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
            if extra:
                if extra.isfile():
                    extra.size = 2
                archive.addfile(extra, io.BytesIO(b"{}"))
        blob = buf.getvalue()
        row = hashlib.sha256(blob).hexdigest() + "  Couchside.tar.gz\n"
        sums = self.root / "sums"
        sums.write_text(row * (2 if duplicate_checksum else 1))
        signature = subprocess.check_output(
            ["openssl", "pkeyutl", "-sign", "-inkey", self.key, "-rawin", "-in", sums])
        self.assets = dict(zip(ASSETS, (sums.read_bytes(), signature, blob)))

    def package(self):
        # Exercise the real signature check, substituting curl's network I/O only.
        run = subprocess.run
        base = f"https://github.com/{REPO}/releases/download/v{VERSION}/"

        def download(argv, **kw):
            if argv[0] != "/usr/bin/curl":
                return run(argv, **kw)
            for flag in ("--proto", "--proto-redir"):
                self.assertEqual(argv[argv.index(flag) + 1], "=https")
            self.assertIn("--max-time", argv)
            self.assertIn("--max-filesize", argv)
            self.assertNotIn("-k", argv)
            self.assertTrue(argv[-1].startswith(base))
            kw["stdout"].write(self.assets[argv[-1][len(base):]])
            return subprocess.CompletedProcess(argv, 0)

        folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir=self.root)))
        with patch.object(agent.subprocess, "run", side_effect=download):
            return agent._panel_package(folder, VERSION)

    def test_verified_private_zip_and_exact_readback(self):
        self.sign()
        path, digest, members = self.package()
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(digest, hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(members, {n: hashlib.sha256(data).hexdigest() for n, data in self.files.items()})
        with zipfile.ZipFile(path) as archive:
            self.assertEqual({n: archive.read(n) for n in archive.namelist()},
                             {"Couchside/" + n: data for n, data in self.files.items()})

    def test_tampered_or_ambiguous(self):
        for name in ASSETS:
            self.sign()
            self.assets[name] = bytes([self.assets[name][0] ^ 1]) + self.assets[name][1:]
            with self.subTest(name=name), self.assertRaises(agent._PanelError):
                self.package()
        self.sign(duplicate_checksum=True)
        with self.assertRaises(agent._PanelError):
            self.package()

    def test_size_and_member_limits(self):
        self.sign()
        self.assets["SHA256SUMS.sig"] += b"x"
        with self.assertRaises(agent._PanelError):
            self.package()
        with patch.dict(self.files, {f"dist/{i}": b"x" for i in range(256)}):
            self.sign()
            with self.assertRaises(agent._PanelError):
                self.package()

    def test_signed_but_unsafe_contents(self):
        for path in ("Other/file", "/Couchside/file", "Couchside/../escape", "Couchside/main.py",
                     "Couchside/a\\b", "Couchside/sub/plugin.json", "Couchside/link"):
            info = tarfile.TarInfo(path)
            info.type = tarfile.SYMTYPE if path.endswith("link") else tarfile.REGTYPE
            info.linkname = "/tmp/elsewhere" if info.issym() else ""
            self.sign(extra=info)
            with self.subTest(path=path), self.assertRaises(agent._PanelError):
                self.package()
        for name, data in (
            ("plugin.json", b'{"name":"Other","flags":["root"]}'),
            ("plugin.json", b'{"name":"Couchside","flags":[]}'),
            ("package.json", b'{"name":"couchside","version":"0.2.110"}'),
            ("package.json", b'{"name":"couchside","version":"0.2.111","remote_binary":[{}]}'),
            ("package.json", b'[]'),
        ):
            with patch.dict(self.files, {name: data}), self.subTest(data=data):
                self.sign()
                with self.assertRaises(agent._PanelError):
                    self.package()
        del self.files["main.py"]
        self.sign()
        with self.assertRaises(agent._PanelError):
            self.package()


if __name__ == "__main__":
    unittest.main()
