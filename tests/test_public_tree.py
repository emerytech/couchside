#!/usr/bin/env python3
"""Check staged files before publishing. Never echo matching lines or values."""
import ast
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
SENSITIVE_NAME = re.compile(
    r"(?:^|/)(?:\.wrangler|\.aws|\.ssh|node_modules|secrets)(?:/|$)"
    r"|(?:^|/)(?:wrangler-account\.json|"
    r"id_(?:rsa|ed25519)|[^/]*service-account[^/]*\.json)$"
    r"|\.(?:p8|p12|pfx|jks|keystore|mobileprovision|key|apk|aab|ipa)$", re.I)
HOME = re.compile(r"(?:/Users/|[\\/]Users[\\]|-Users-)(?!Shared[/\\]|Public[/\\])[\w.]+[/\\-]", re.I)
PRIVATE_KEY = re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\s+[A-Za-z0-9+/=]{16,}")
INPUT_UNIQ = re.compile(r"\bU:\s*Uniq=\s*([a-z0-9][a-z0-9:._-]*)", re.I)
MAC = re.compile(r"(?<![\w:])(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}(?![\w:])", re.I)
LAN = re.compile(r"(?<![\w.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|"
                 r"100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?!\d|\.\d)")
PIN = re.compile(r"\b(?:pairing\s+(?:pin|code)|controller\s+pin)\b[\s:=\x60-]{1,8}\d{6}\b", re.I)


def hardware_address(match):
    value = match.lower().replace("-", ":")
    # Reserved documentation block and existing obvious sample patterns.
    if value.startswith(("00:00:5e:00:53:", "00:00:00:", "aa:bb:cc:", "00:11:22:",
                         "11:22:33:", "ff:ff:ff:", "12:34:56:", "de:ad:be:", "01:23:45:")):
        return False
    if value.startswith(("02:00:00:00:", "02:ab:cd:ef:", "02:01:02:03:", "01:02:03:04:")):
        return False
    return len(set(bytes.fromhex(value.replace(":", "")))) > 2


def problems(name, raw):
    base = PurePosixPath(name).name
    is_env = re.fullmatch(r"(?:\.env|\.dev\.vars)(?:\..+)?", base, re.I)
    sample = base in (".env.example", ".env.sample", ".dev.vars.example")
    if SENSITIVE_NAME.search(name) or (is_env and not sample):
        yield 0, "private or generated file"
    if b"\0" in raw[:8192]:
        return
    text = raw.decode("utf-8", errors="replace")
    if PRIVATE_KEY.search(text.replace("\\n", "\n")):
        yield 0, "private key material"
    if re.search(r'"type"\s*:\s*"service_account"', text) and '"private_key"' in text:
        yield 0, "service account credentials"
    # IP range tests intentionally exercise private and carrier-grade networks.
    parts = PurePosixPath(name).parts
    ip_fixture = "tests" in parts or "__tests__" in parts
    prose = set()
    if ip_fixture and name.endswith(".py") and LAN.search(text):
        # Test modules also contain hardware notes in docstrings. Keep scanning
        # those while permitting synthetic network ranges in executable tests.
        try:
            tree = ast.parse(text)
        except (SyntaxError, ValueError, RecursionError):
            ip_fixture = False  # Never print a parser error with the source line.
        else:
            for node in ast.walk(tree):
                if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
                        and isinstance(node.value.value, str)):
                    prose.update(range(node.lineno, node.end_lineno + 1))
    for number, line in enumerate(text.splitlines(), 1):
        if HOME.search(line):
            yield number, "personal home path"
        if PIN.search(line):
            yield number, "literal pairing code"
        if any(hardware_address(addr) for addr in MAC.findall(line)):
            yield number, "use a documentation hardware address"
        # Linux input blocks may contain a USB serial in place of a Bluetooth
        # address. The MAC check above already handles address-shaped values.
        for identifier in INPUT_UNIQ.findall(line):
            if not MAC.fullmatch(identifier) and not identifier.startswith("TEST-"):
                yield number, "use a TEST- placeholder for the input device identifier"
        if (ip_fixture and number not in prose and not line.lstrip().startswith(("#", "//", "*"))
                and not re.search(r"@\d+\.", line)):
            continue
        for addr in LAN.findall(line):
            if addr.endswith((".0", ".255")) or addr.startswith(("10.0.0.", "192.168.0.", "192.168.1.")):
                continue
            yield number, "use a documentation address or a hostname"
            break


def staged_files():
    # Inspect the actual index, including forced additions. Never follow symlinks.
    index = subprocess.check_output(["git", "ls-files", "--stage", "-z"], cwd=ROOT)
    with subprocess.Popen(["git", "cat-file", "--batch"], cwd=ROOT,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as git:
        for record in index.split(b"\0"):
            if not record:
                continue
            metadata, path = record.split(b"\t", 1)
            mode, sha, stage = metadata.split()
            if mode == b"160000":
                continue
            if stage != b"0":
                raise ValueError("unmerged index")
            git.stdin.write(sha + b"\n")
            git.stdin.flush()
            oid, kind, size = git.stdout.readline().split()
            if oid != sha or kind != b"blob":
                raise ValueError("unexpected object")
            raw = git.stdout.read(int(size))
            if git.stdout.read(1) != b"\n":
                raise ValueError("incomplete object")
            yield os.fsdecode(path), raw
        git.stdin.close()
        if git.wait():
            raise RuntimeError("could not read tracked files")


def check():
    count = 0
    for position, (name, raw) in enumerate(staged_files(), 1):
        # A file name itself can contain an account name or a secret. Use the
        # index position in public logs and show paths only on a local run.
        location = f"file {position}" if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS") else ascii(name)
        for number, reason in problems(name, raw):
            print(f"{location}:{number} {reason}")
            count += 1
    # Read metadata as JSON, never interpolate untrusted PR text into a shell.
    if os.environ.get("GITHUB_EVENT_NAME") == "pull_request":
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
        for field in ("title", "body"):
            value = event["pull_request"].get(field) or ""
            for number, reason in problems("pull-request", value.encode()):
                print(f"PR {field}:{number} {reason}")
                count += 1
    if count:
        sys.exit(f"Found {count} potential privacy problems. Check the indicated locations locally.")
    print("Public tree privacy checks passed")


class PrivacyChecks(unittest.TestCase):
    def test_forced_add_and_renamed_credentials(self):
        for path in ("demo/.wrangler/cache/account.json", ".env.local", "app/key.p8", "app/node_modules",
                     "phone.apk", "bundle.aab", "preview.ipa", "secrets/.env.example",
                     "worker/.wrangler/cache/.dev.vars.example", ".env.local.env.sample"):
            self.assertTrue(list(problems(path, b"\0")))
        key = b"-----BEGIN " + b"PRIVATE KEY-----\n" + b"A" * 40
        self.assertTrue(list(problems("renamed.txt", key)))
        for name in (".env.example", "app/.env.sample", "worker/.dev.vars.example"):
            self.assertFalse(list(problems(name, b"SAMPLE=value")))
        self.assertTrue(list(problems(".env.example", key)))

    def test_public_output_does_not_repeat_a_rejected_path(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest.mock import patch

        output = StringIO()
        with patch.dict(os.environ, {"CI": "true", "GITHUB_EVENT_NAME": "push"}), \
                patch(__name__ + ".staged_files", return_value=[("secrets/example.p8", b"")]), \
                redirect_stdout(output), self.assertRaises(SystemExit):
            check()
        self.assertIn("file 1", output.getvalue())
        self.assertNotIn("example.p8", output.getvalue())

    def test_hardware_notes_in_test_modules(self):
        addr = b"172.30." + b"6.90"
        path = "tests/test_sample.py"
        self.assertTrue(list(problems(path, b'"""Device at ' + addr + b'"""')))
        self.assertTrue(list(problems(path, b'host = "user@' + addr + b'"')))
        self.assertFalse(list(problems(path, b'assert is_private("' + addr + b'")')))

    def test_input_device_identifiers(self):
        field = b"U: Uniq="
        for name in ("tests/test_device.py", "pull-request"):
            for identifier in (b"", b"TEST-PUCK-001", b"00:00:5e:00:53:06"):
                self.assertFalse(list(problems(name, field + identifier)))
            for identifier in (b"ABC00000000D1", b"08:78:" + b"12:34:56:98"):
                hits = list(problems(name, field + identifier))
                self.assertEqual(len(hits), 1)
                self.assertNotIn(identifier.decode(), str(hits))

    def test_sensitive_values_never_in_diagnostics(self):
        for value in ("/Users/" + "sample/private", "100.83." + "42.5",
                      "08:78:" + "12:34:56:98", "pairing PIN " + "123456"):
            result = list(problems("notes.md", b"note\n" + value.encode()))
            self.assertEqual(result[0][0], 2)
            self.assertNotIn(value, str(result))
        self.assertFalse(list(problems("notes.md", b"192.0.2.5 00:00:5e:00:53:01")))


if __name__ == "__main__":
    result = unittest.main(exit=False, argv=[sys.argv[0]]).result
    if not result.wasSuccessful():
        sys.exit(1)
    check()
