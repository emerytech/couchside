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


class InstallerLaunch(unittest.TestCase):
    WAIT = SCRIPT[SCRIPT.index("$child = Start-Process powershell -Verb RunAs"):
                  SCRIPT.index("# END elevated installer wait")]
    TRAY = SCRIPT[SCRIPT.index("function Start-LimitedTray {"):SCRIPT.index("$trayPy = Join-Path")]
    TRAY_CALL = SCRIPT[SCRIPT.index("$trayPy = Join-Path"):SCRIPT.index("# --- 8. pairing")]

    def test_limited_launch_and_startup_share_arguments(self):
        self.assertIn("-LogonType Interactive -RunLevel Limited", self.TRAY)
        self.assertNotIn("-Trigger", self.TRAY)
        self.assertNotIn("-Force", self.TRAY)
        self.assertNotIn("Start-Process", self.TRAY + self.TRAY_CALL)
        self.assertIn("finally {", self.TRAY)
        self.assertIn("Unregister-ScheduledTask -TaskName $name", self.TRAY)
        self.assertIn("$lnk.Arguments = $trayArgs", self.TRAY_CALL)
        self.assertIn("Start-LimitedTray -Python $pyw -Arguments $trayArgs -Directory $InstallDir",
                      self.TRAY_CALL)
        self.assertIn("if ($usePython -and (Test-Path $trayPy))", self.TRAY_CALL)
        self.assertLess(SCRIPT.index("if ($Uninstall) { Uninstall-Couchside; exit 0 }"),
                        SCRIPT.index("function Start-LimitedTray"))

    def test_only_wait_for_child(self):
        self.assertNotIn("-Wait", self.WAIT)
        self.assertIn("-PassThru", self.WAIT)
        self.assertLess(self.WAIT.index("$null = $child.Handle"), self.WAIT.index("$child.WaitForExit()"))
        self.assertLess(self.WAIT.index("if ($null -eq $childExit)"), self.WAIT.index("exit $childExit"))

    def powershell(self, script, timeout=20):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fixture.ps1")
            path.write_text("$ErrorActionPreference='Stop'\n" + script, encoding="utf-8-sig")
            result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive",
                                     "-ExecutionPolicy", "Bypass", "-File", str(path)],
                                    capture_output=True, text=True, timeout=timeout)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result.stdout

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell required")
    def test_missing_exit_fails_with_handle_cached(self):
        # Adapted from couchside-windows/tests/test_installer_firewall.py.
        wait = self.WAIT.replace("exit $childExit", "throw 'unexpected exit'")
        self.powershell("""
$script:readHandle=$false
function Start-Process {
    $p=[pscustomobject]@{ExitCode=$null}
    $p | Add-Member ScriptProperty Handle { $script:readHandle=$true; return 42 }
    $p | Add-Member ScriptMethod WaitForExit { if (!$script:readHandle) { throw 'no handle' } }
    return $p
}
try {
""" + wait + """
} catch {
    if ($script:readHandle -and $_.Exception.Message -like '*did not provide an exit code*') { exit 0 }
    throw
}
exit 1
""")

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell required")
    def test_wait_returns_before_descendant(self):
        # A child returns 7 while its own harmless descendant is still waiting.
        # No elevation, desktop, task creation or kill-by-PID in this fixture.
        def encoded(text):
            return base64.b64encode(text.encode("utf-16-le")).decode("ascii")
        with tempfile.TemporaryDirectory() as folder:
            literal = folder.replace("'", "''")
            grandchild = encoded(f"""
for ($i=0; $i -lt 120 -and (Test-Path -LiteralPath '{literal}'); $i++) {{ Start-Sleep -Milliseconds 200 }}
""")
            child = encoded(f"""
$p = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand {grandchild}'
$p.Id | Set-Content -LiteralPath '{literal}\\pid.txt'
exit 7
""")
            wait = self.WAIT.replace("-Verb RunAs ", "").replace(
                "exit $childExit", "Write-Output \"CHILD_EXIT=$childExit\"")
            result = self.powershell(
                f"$a=@('-NoProfile','-NonInteractive','-EncodedCommand','{child}')\n" +
                wait + f"\nGet-Process -Id (Get-Content -LiteralPath '{literal}\\pid.txt') | Out-Null",
                timeout=15)
            self.assertIn("CHILD_EXIT=7", result)

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell required")
    def test_on_demand_tray_cleanup(self):
        # Exercise the real helper with all scheduler operations intercepted.
        self.powershell(self.TRAY + r"""
$TrayName = 'Fixture only'
$python = 'C:\Test Folder\pythonw.exe'
$arguments = '"C:\Test Folder\tray.pyw"'
$directory = 'C:\Test Folder'
function New-ScheduledTaskPrincipal {
    param($UserId,$LogonType,$RunLevel)
    if ($UserId -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or
        $LogonType -ne 'Interactive' -or $RunLevel -ne 'Limited') { throw 'principal mismatch' }
    return 'principal'
}
function New-ScheduledTaskAction {
    param($Execute,$Argument,$WorkingDirectory)
    if ($Execute -ne $script:python -or $Argument -ne $script:arguments -or $WorkingDirectory -ne $script:directory) { throw 'action mismatch' }
    return 'action'
}
function New-ScheduledTaskSettingsSet { return 'settings' }
function Register-ScheduledTask {
    param($TaskName,$Action,$Principal,$Settings,$Trigger,$ErrorAction)
    if ($TaskName -notmatch '^Fixture only Launch [0-9a-f]{32}$' -or $Action -ne 'action' -or
        $Principal -ne 'principal' -or $Settings -ne 'settings' -or $Trigger) { throw 'registration mismatch' }
    if ($case -eq 'register') { throw 'register' }
    $script:registered = $TaskName
}
function Start-ScheduledTask {
    param($TaskName,$ErrorAction)
    if ($TaskName -ne $script:registered) { throw 'start mismatch' }
    if ($case -eq 'start') { throw 'start' }
}
function Get-ScheduledTask {
    param($TaskName,$ErrorAction)
    if ($TaskName -ne $script:registered) { throw 'query mismatch' }
    if ($case -eq 'query') { throw 'query' }
    $script:polls++
    if ($case -eq 'timeout' -or $script:polls -eq 1) { return [pscustomobject]@{State='Queued'} }
    return [pscustomobject]@{State='Running'}
}
function Start-Sleep { param($Milliseconds) }
function Unregister-ScheduledTask {
    param($TaskName,[switch]$Confirm,$ErrorAction)
    if ($TaskName -ne $script:registered -or $Confirm -or $ErrorAction -ne 'Stop') { throw 'cleanup mismatch' }
    $script:cleanups++
    if ($case -eq 'cleanup') { throw 'cleanup' }
}
foreach ($case in 'ok','register','start','query','timeout','cleanup') {
    $script:registered = $null
    $script:polls = $script:cleanups = 0
    $message = 'ok'
    try { Start-LimitedTray -Python $python -Arguments $arguments -Directory $directory }
    catch { $message = $_.Exception.Message }
    if ($case -eq 'timeout') {
        if ($message -notlike '*did not start*' -or $script:polls -ne 40) { throw 'timeout mismatch' }
    } elseif ($message -ne $case) { throw "unexpected error in $case - $message" }
    if ($case -eq 'ok' -and $script:polls -ne 2) { throw 'missing startup check' }
    if ($script:cleanups -ne [int]($case -ne 'register')) { throw "wrong cleanup count for $case" }
}
""")


if __name__ == "__main__":
    unittest.main()
