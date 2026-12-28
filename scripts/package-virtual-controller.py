#!/usr/bin/env python3
"""Build the controller source asset from the same allowlist used on both devices."""
import gzip
import io
from pathlib import Path
import runpy
import sys
import tarfile


def package(output):
    root = Path(__file__).resolve().parents[1] / "virtual-controller"
    source = runpy.run_path(str(root / "install.py"))["bundle"]()
    # Normalize the distribution independently of the builder's home, clock,
    # umask and user/group. Never recursively archive a developer's directory.
    with tarfile.open(fileobj=io.BytesIO(source), mode="r:") as files, \
            output.open("wb") as raw, \
            gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed, \
            tarfile.open(fileobj=compressed, mode="w|", format=tarfile.GNU_FORMAT) as archive:
        seen = set()
        for member in files:
            name = member.name
            if (not member.isfile() or name in seen or Path(name).is_absolute()
                    or any(p in ("..", "dist", "__pycache__") for p in Path(name).parts)
                    or name.endswith((".pem", ".key", ".pyc"))):
                raise ValueError(f"Unexpected controller source file {name!r}")
            seen.add(name)
            entry = tarfile.TarInfo("virtual-controller/" + name)
            entry.size = member.size
            entry.mode = 0o755 if name in ("Wi-Fi Pad", "enable-receiver.sh", "disable-receiver.sh") else 0o644
            archive.addfile(entry, files.extractfile(member))
        if not {"LICENSE", "NOTICE", "README.md", "install.py", "pad.py", "Wi-Fi Pad",
                "phone_setup.py", "py_modules/standard.py", "py_modules/artwork.py",
                "py_modules/receivers.py", "py_modules/discovery.py",
                "py_modules/pairing.py", "py_modules/pairing_ui.py",
                "controller-portrait.png", "controller-landscape.png", "controller-hero.png",
                "controller-logo.png", "controller-icon.png",
                "enable-receiver.sh", "disable-receiver.sh"}.issubset(seen):
            raise ValueError("The controller source distribution is incomplete")


if __name__ == "__main__":
    package(Path(sys.argv[1]))
