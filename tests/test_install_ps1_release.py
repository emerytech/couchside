"""Offline installer tests. Run with Python 3 and cryptography, no real signing keys."""
import base64
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


HERE = Path(__file__).resolve().parent
SCRIPT = (HERE.parent / "install.ps1").read_text(encoding="ascii")
VERIFY = SCRIPT.split("$verifyRelease = @'\n", 1)[1].split("\n'@", 1)[0]
FILES = ("couchsided-win.py", "qr.py", "couchside-tray.pyw")


class InstallerRelease(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="Couchside release ")
        self.addCleanup(temp.cleanup)
        self.feed = Path(temp.name)
        self.keys = [Ed25519PrivateKey.generate() for _ in range(2)]
        self.public = [k.public_key().public_bytes(
            Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode("ascii") for k in self.keys]
        for name in FILES:
            # A successful check must compile, never execute, downloaded code.
            (self.feed / name).write_bytes(
                f"# {name}\nraise RuntimeError('executed fixture')\n".encode("ascii"))
        self.sign()

    def sign(self, key=None, names=FILES):
        lines = []
        for name in names:
            digest = hashlib.sha256((self.feed / name).read_bytes()).hexdigest()
            lines.append(f"{digest}  {name}\n")
        manifest = "".join(lines).encode("ascii")
        (self.feed / "SHA256SUMS").write_bytes(manifest)
        (self.feed / "SHA256SUMS.sig").write_bytes((key or self.keys[0]).sign(manifest))

    def verify(self, expected="verified", *, hide_site=False):
        cmd = [sys.executable, "-I", "-B"]
        if hide_site:
            cmd.append("-S")
        result = subprocess.run(
            [*cmd, "-c", VERIFY, str(self.feed), ",".join(FILES), *self.public],
            cwd=self.feed, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0 if expected == "verified" else 1,
                         result.stdout + result.stderr)
        if expected == "verified":
            lines = result.stdout.splitlines()
            self.assertEqual(lines[0], expected)
            self.assertEqual([base64.b64decode(x, validate=True) for x in lines[1:]],
                             [(self.feed / name).read_bytes() for name in FILES])
        else:
            self.assertIn(expected, result.stdout)
            self.assertNotIn("verified", result.stdout)

    def test_rollover_and_untrusted_key(self):
        (self.feed / "cryptography.py").write_text("raise ImportError", encoding="ascii")
        self.verify()
        self.sign(self.keys[1])
        self.verify()
        other = Ed25519PrivateKey.generate()
        self.sign(other)
        (self.feed / "relpub.pem").write_bytes(
            other.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo))
        self.verify("signature INVALID")

    def test_missing_verifier_and_bad_signature(self):
        self.verify("verifier unavailable", hide_site=True)
        (self.feed / "SHA256SUMS.sig").write_bytes(b"")
        self.verify("signature INVALID")
        self.sign()
        with (self.feed / "SHA256SUMS").open("ab") as stream:
            stream.write(b"\n")
        self.verify("signature INVALID")

    def test_reject_inconsistent_release(self):
        for names in [FILES[:-1], FILES + FILES[:1]]:
            self.sign(names=names)
            self.verify("checksum mismatch")
        self.sign()
        for name in FILES:
            path = self.feed / name
            original = path.read_bytes()
            path.write_bytes(b"pass\n")
            self.verify(name + " checksum mismatch")
            path.write_bytes(original)
        (self.feed / FILES[1]).write_bytes(b"def broken(")
        self.sign()
        self.verify("failed to compile")

    def test_native_install(self):
        if sys.platform != "win32" and not shutil.which("pwsh"):
            self.skipTest("PowerShell unavailable (required on Windows)")
        for index, pem in enumerate(self.public):
            (self.feed / f"test{index}.pem").write_text(pem, encoding="ascii")
        shell = "powershell.exe" if sys.platform == "win32" else "pwsh"
        subprocess.run([shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                        "Bypass", "-File", str(HERE / "install_ps1_release.ps1"),
                        "-Feed", str(self.feed), "-ConsolePy", sys.executable],
                       check=True, timeout=100)


if __name__ == "__main__":
    unittest.main()
