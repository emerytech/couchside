"""Check the optional download and matching source before signing the agent.

The agent receives the signed catalog and the four setup helpers. No Portal
archive is uploaded with the base agent or fetched by a phone.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

ARCHIVE = "Couchside-Portal.tar"
SOURCE = "Couchside-Portal-source.tar.gz"
META = "portal-release.json"
BASE = "https://downloads.couchside.tv/portal/"
NOTICE = "PORTAL-NOTICE.txt"
HELPERS = ("portal_addon.py", "portal_shortcut.py", "portal_display.py", "portal_startup.py")
NATIVE = {"viewer", "deck/host", "deck/host-nv"}
CONTROL = ("SHA256SUMS", "SHA256SUMS.sig", "release.pub")
MIB = 1024 * 1024


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path, limit):
    require(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit,
            "Missing, linked or oversized " + path.name)
    return path.read_bytes()


def entries(data, source=False):
    """Read regular files only, without extracting to disk."""
    files = {}
    remaining = (48 if source else 192) * MIB
    with tarfile.open(fileobj=io.BytesIO(data), mode="r|gz" if source else "r|") as archive:
        for item in archive:
            name = item.name
            require(item.type == tarfile.REGTYPE and name not in files and len(files) < 180
                    and not item.linkname and not item.pax_headers and item.sparse is None
                    and not {"", ".", ".."}.intersection(name.split("/")) and "\\" not in name
                    and 0 <= item.size <= min(remaining, 96*MIB), "Invalid archive entry")
            if not source:
                require(item.mode in (0o600, 0o700), "Invalid Portal runtime mode")
            remaining -= item.size
            files[name] = (item.mode, archive.extractfile(item).read())
    return files


def verify(source, work, live=False):
    raw = read(source / META, 2048)
    meta = json.loads(raw)
    require(isinstance(meta, dict) and set(meta) == {"portable", "version", "archive", "key", "size", "manifest"}
            and meta["portable"] is True and type(meta["size"]) is int
            and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+", meta["version"]), "Invalid release catalog")
    version = meta["version"]
    package = read(source / ARCHIVE, 192*MIB)
    require(len(package) == meta["size"] and digest(package) == meta["archive"], "Wrong Portal archive")
    payload = entries(package)
    manifest, signature, key = (payload.pop(name)[1] for name in CONTROL)
    trusted = read(work / "installer-keys", 4096).split(b"---KEYSEP---\n")
    require(key in trusted and key and digest(key) == meta["key"]
            and len(signature) == 64 and digest(manifest) == meta["manifest"], "Unexpected signing identity")
    with tempfile.TemporaryDirectory() as folder:
        scratch = Path(folder)
        for name, data in zip(CONTROL, (manifest, signature, key)):
            (scratch/name).write_bytes(data)
        subprocess.run([os.getenv("PORTAL_OPENSSL", "openssl"), "pkeyutl", "-verify", "-rawin",
                        "-pubin", "-inkey", CONTROL[2], "-in", CONTROL[0], "-sigfile", CONTROL[1]],
                       cwd=scratch, check=True)
    require(manifest == "".join(f"{digest(content)}  {name}\n"
                                for name, (_, content) in sorted(payload.items())).encode(),
            "Unlisted or modified package contents")
    require(json.loads(payload["portal-addon.json"][1]) == {"version": version, "portable": True}
            and NATIVE <= payload.keys(), "Wrong Portal build")
    bundle = read(source / SOURCE, 32*MIB)
    origin = BASE + version + "/"
    header = f"Couchside Portal {version}\nSource: {origin}{SOURCE}\nSHA-256: {digest(bundle)}\n\n"
    require(payload.pop(NOTICE)[1].startswith(header.encode()), "Wrong matching source")
    sources = entries(bundle, source=True)
    index = json.loads(sources.pop("files.json")[1])
    require(index == {name: dict(mode=mode, native=name in NATIVE, sha256=digest(content))
                      for name, (mode, content) in payload.items()}, "Incorrect source inventory")
    for name, (_, content) in payload.items():
        if name not in NATIVE:
            require(sources.pop("runtime/" + name)[1] == content, "Mismatched runtime source")
    for name in HELPERS:
        source_file = sources.pop("agent/" + name, None)
        require(source_file is not None and source_file[1] == read(work/name, MIB), "Missing or mismatched " + name)
    require(set(sources) == {"README.md", "controller-notice.txt", "portal-notice.txt",
                             "rebuild.py", "host.patch", "viewer.patch"}, "Unexpected source contents")
    if live:
        with tempfile.TemporaryDirectory() as folder:
            for name, data in ((SOURCE, bundle), (ARCHIVE, package)):
                dest = Path(folder)/name
                subprocess.run(["curl", "-q", "--proto", "=https", "--fail", "--silent", "--show-error",
                                "--max-time", "300", "--max-filesize", str(len(data)), "--output",
                                str(dest), origin + name], check=True)
                require(digest(read(dest, len(data))) == digest(data), "Public download differs from " + name)
    with (work / META).open("xb") as output:
        output.write(raw)
    print("Verified Portal", version, "and corresponding source", digest(bundle))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("stage", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--live", action="store_true")
    mode.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    verify(args.assets, args.stage, args.live)
