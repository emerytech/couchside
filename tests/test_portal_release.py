"""Offline checks for the separate runtime and source release gate."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("verify_portal", Path(__file__).resolve().parents[1] /
                                             "scripts/verify-portal-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def runtime_mode(name):
    return 0o700 if name in release.NATIVE else 0o600


def pack(files, source=False, modes=None):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz" if source else "w:") as archive:
        for name, body in files.items():
            member = tarfile.TarInfo(name)
            member.size = len(body)
            member.mode = 0o644 if source else (modes or {}).get(name, runtime_mode(name))
            archive.addfile(member, io.BytesIO(body))
    return data.getvalue()


class ReleaseGate(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.staging = root/"work"
        self.staging.mkdir()
        self.assets = root/"assets"
        self.assets.mkdir()
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", root/"key"], check=True)
        key = subprocess.check_output(["openssl", "pkey", "-in", root/"key", "-pubout"])
        (self.staging/"installer-keys").write_bytes(key + b"---KEYSEP---\n")
        version = "0.1.0-beta.37"
        payload = {k: b"native" for k in release.NATIVE}
        payload["portal-addon.json"] = json.dumps(dict(portable=True, version=version)).encode()
        sources = {name: b"sample" for name in ("README.md", "controller-notice.txt",
                                                "portal-notice.txt", "rebuild.py", "host.patch", "viewer.patch")}
        for name in release.HELPERS:
            sources["agent/"+name] = b"local"
            (self.staging/name).write_bytes(b"local")
        sources["runtime/portal-addon.json"] = payload["portal-addon.json"]
        digest = release.digest
        sources["files.json"] = json.dumps({k: dict(mode=runtime_mode(k), native=k in release.NATIVE, sha256=digest(v))
                                            for k, v in payload.items()}).encode()
        source = pack(sources, True)
        (self.assets/release.SOURCE).write_bytes(source)
        url = release.BASE+version+"/"+release.SOURCE
        payload[release.NOTICE] = f"Couchside Portal {version}\nSource: {url}\nSHA-256: {digest(source)}\n\n".encode()
        sums = "".join(f"{digest(v)}  {k}\n" for k, v in sorted(payload.items())).encode()
        (root/"sums").write_bytes(sums)
        signature = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-inkey", root/"key", "-rawin",
                                              "-in", root/"sums"])
        payload.update(zip(release.CONTROL, (sums, signature, key)))
        archive = pack(payload)
        (self.assets/release.ARCHIVE).write_bytes(archive)
        self.meta = dict(portable=True, version=version, size=len(archive), archive=digest(archive),
                         manifest=digest(sums), key=digest(key))
        (self.assets/release.META).write_text(json.dumps(self.meta))

    def test_matching_source_and_agent(self):
        self.assertIn("portal_startup.py", release.HELPERS)
        release.verify(self.assets, self.staging)
        self.assertEqual(json.loads((self.staging/release.META).read_bytes()), self.meta)
        self.assertFalse((self.staging/release.ARCHIVE).exists())

    def test_reject_modified_source_key_helpers_and_private_catalog(self):
        for target in (self.assets/release.SOURCE, self.staging/"installer-keys",
                       *(self.staging/name for name in release.HELPERS),
                       self.assets/release.ARCHIVE, self.assets/release.META):
            original = target.read_bytes()
            target.write_bytes(b"other" if target.name != release.META else
                               json.dumps(dict(self.meta, host="local")).encode())
            with self.subTest(target=target.name), self.assertRaises(ValueError):
                release.verify(self.assets, self.staging)
            self.assertFalse((self.staging/release.META).exists())
            target.write_bytes(original)

    def test_unlisted_runtime_even_with_recomputed_outer_hash(self):
        path = self.assets/release.ARCHIVE
        payload = {k: v for k, (_, v) in release.entries(path.read_bytes()).items()}
        payload["unexpected"] = b"other"
        archive = pack(payload)
        path.write_bytes(archive)
        self.meta.update(archive=hashlib.sha256(archive).hexdigest(), size=len(archive))
        (self.assets/release.META).write_text(json.dumps(self.meta))
        with self.assertRaisesRegex(ValueError, "Unlisted"):
            release.verify(self.assets, self.staging)

    def test_reject_runtime_modes_even_with_valid_signature_and_inventory(self):
        path = self.assets/release.ARCHIVE
        payload = {k: v for k, (_, v) in release.entries(path.read_bytes()).items()}
        # The signed bytes and source inventory stay identical when only the
        # tar permissions on a verification file change.
        for mode in (0o644, 0o755, 0o666, 0o4700):
            archive = pack(payload, modes={"release.pub": mode})
            path.write_bytes(archive)
            self.meta.update(archive=release.digest(archive), size=len(archive))
            (self.assets/release.META).write_text(json.dumps(self.meta))
            with self.subTest(mode=oct(mode)), self.assertRaisesRegex(ValueError, "runtime mode"):
                release.verify(self.assets, self.staging)
            self.assertFalse((self.staging/release.META).exists())


class GamescopeRelease(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1]/"scripts/stage-portal-gamescope.py"
        spec = importlib.util.spec_from_file_location("stage_gamescope", path)
        g = self.g = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(g)
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.work = root / "stage"
        self.work.mkdir()
        self.build = root / "gaming"
        self.image = self.build / "build/src/gamescope"
        for file in [self.image, root/"download/2642.patch", root/"source/gamescope/PKGBUILD",
                     *(self.build/name for name in ("stamp.py", "provenance.json", "cross.ini",
                                                   "bin/cc", "bin/pkg-config")),
                     *(self.build/"src"/name for name in (*g.LICENSES, *g.HEADERS, "src/pipewire.cpp",
                                                          "src/reshade/tools/7za.exe"))]:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("sample " + file.name)
        self.source, files = g.make_source(self.build)
        self.assertNotIn("src/src/reshade/tools/7za.exe", files)
        g.IMAGE_SHA = release.digest(self.image.read_bytes())
        g.SOURCE_SHA = release.digest(self.source)
        g.NOTICE_SHA = release.digest(g.notices(files))

    def test_offline_generates_separate_source_and_private_nonexecutable_asset(self):
        g = self.g
        with mock.patch.object(g.subprocess, "run") as fetch:
            g.stage(self.build, self.work, False)
            fetch.assert_not_called()
        self.assertEqual((self.work/"source"/g.SOURCE).read_bytes(), self.source)
        self.assertEqual((self.work/g.BINARY).read_bytes(), self.image.read_bytes())
        self.assertEqual((self.work/g.BINARY).stat().st_mode & 0o777, 0o600)
        notice = (self.work/g.NOTICE).read_text()
        for value in (g.IMAGE_SHA, g.SOURCE_SHA, g.URL, *g.LICENSES):
            self.assertIn(value, notice)

    def test_live_requires_matching_public_source_first(self):
        g = self.g
        def fetch(args, **kwargs):
            self.assertEqual(args[-1], g.URL)
            self.assertEqual(args[0:4], ["curl", "-q", "--proto", "=https"])
            self.assertTrue(kwargs["check"])
            self.assertFalse((self.work/g.BINARY).exists())
            Path(args[args.index("--output")+1]).write_bytes(response)
        with mock.patch.object(g.subprocess, "run", side_effect=fetch):
            response = b"wrong"
            with self.assertRaisesRegex(ValueError, "Public"):
                g.stage(self.build, self.work, True)
            response = self.source
            g.stage(self.build, self.work, True)
        self.assertEqual({p.name for p in self.work.iterdir()}, {g.NOTICE, g.BINARY})

    def test_altered_image_source_or_license_rejected_before_fetch(self):
        g = self.g
        with mock.patch.object(g.subprocess, "run") as fetch:
            for path in (self.image, self.build/"src/src/pipewire.cpp", self.build/"src/LICENSE"):
                original = path.read_bytes()
                path.write_bytes(b"unreviewed")
                with self.assertRaises(ValueError):
                    g.stage(self.build, self.work, True)
                path.write_bytes(original)
            g.NOTICE_SHA = "0"*64
            with self.assertRaises(ValueError):
                g.stage(self.build, self.work, True)
            fetch.assert_not_called()
        self.assertFalse(list(self.work.iterdir()))


if __name__ == "__main__":
    unittest.main()
