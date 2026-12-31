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
        release.verify(self.assets, self.staging)
        self.assertEqual(json.loads((self.staging/release.META).read_bytes()), self.meta)
        self.assertFalse((self.staging/release.ARCHIVE).exists())

    def test_reject_modified_source_key_helpers_and_private_catalog(self):
        for target in (self.assets/release.SOURCE, self.staging/"installer-keys", self.staging/release.HELPERS[1],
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


if __name__ == "__main__":
    unittest.main()
