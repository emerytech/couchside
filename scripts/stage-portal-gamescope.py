"""Stage one reviewed Gamescope image, its notices and separate public source.

Pass the private build directory and an empty staging directory. --offline
creates the public source under source/. --live requires that exact source
to be available on the download origin first. Neither mode uploads anything.
"""
import argparse
from hashlib import sha256
import io
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile

BINARY = "portal-gamescope"
NOTICE = "PORTAL-GAMESCOPE-NOTICE.txt"
SOURCE = "Couchside-Portal-Gamescope-source.tar"
IMAGE_SHA = "619f302566c225d54f98a0e479b5292c07ebb3ab284e7644ff145e5a1d66537a"
SOURCE_SHA = "902b37ad349372f764d733c73a3093475e89d9f83b3f8d8bb540f8c3c2444a0b"
NOTICE_SHA = "f8c5c6e276dfb65bae709e86ec73736b4f87a5b5852a0efd2b7aa0825eba9848"
URL = "https://downloads.couchside.tv/portal/gamescope-" + IMAGE_SHA[:16] + "/" + SOURCE
LICENSES = (
    "LICENSE", "src/reshade/LICENSE.md", "src/shaders/NVIDIAImageScaling/licence.txt",
    "thirdparty/SPIRV-Headers/LICENSE", "subprojects/glm/copying.txt",
    "subprojects/libdisplay-info/LICENSE", "subprojects/libliftoff/LICENSE",
    "subprojects/openvr/LICENSE", "subprojects/stb/LICENSE", "subprojects/wlroots/LICENSE",
)
# Other notices are embedded in the code instead of separate license files.
HEADERS = {"src/modegen.cpp": 21, "src/shaders/ffx_a.h": 25,
           "src/shaders/ffx_fsr1.h": 29, "src/shaders/sgsr1.h": 31,
           "thirdparty/sol/sol.hpp": 20, "subprojects/openvr/src/jsoncpp.cpp": 68,
           "src/shaders/heatmap.h": 3}
BUILD = """Gamescope 3.16.30.2 with the PipeWire change from PR 2642.
The supplied src tree includes the patch. See provenance.json for revisions.
The build targets x86-64 SteamOS. The system supplies the WSI layer, scripts,
gamescopereaper and shared libraries. Do not replace system files.

Use a matching SteamOS development environment and the dependencies listed
in PKGBUILD. The original cross-build used Clang 19.1.7, LLD 22, Meson 1.10.1
and a SteamOS sysroot. The compiler wrappers and cross.ini.in show the flags
and paths to adapt for your own toolchain. Set LLVM_DIR and LINUX_SYSROOT.
Use bin/cc also as bin/cxx and put ld.lld in bin for that cross-build.
For a native source build omit the cross file. From the archive root run

meson setup build src --wrap-mode=nodownload --prefix=/usr --buildtype=release -Doptimization=2 -Denable_openvr_support=true -Dforce_fallback_for=libliftoff,vkroots,libdisplay-info -Dwlroots:color-management=enabled -Drt_cap=enabled -Denable_gamescope_wsi_layer=false -Dpipewire=enabled -Dsdl2_backend=enabled -Dinput_emulation=enabled -Ddrm_backend=enabled -Denable_tests=false -Davif_screenshots=enabled -Dbenchmark=disabled
python3 stamp.py build
ninja -C build src/gamescope

stamp.py sets the version for Clang and normalizes the Xwayland path.
Toolchain and dependency changes can produce different binary hashes.
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(path, limit=8 << 20):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= limit, "Invalid file " + path.name)
    return path.read_bytes()


def include(name):
    # No test binaries, generated files, unrelated demos or vendor tools.
    if any(part.startswith(".") for part in name.split("/")):
        return False
    if name.startswith("src/reshade/"):
        return name.startswith(("src/reshade/source/effect_", "src/reshade/include/")) or name in LICENSES
    if name.startswith("subprojects/glm/"):
        return name.startswith("subprojects/glm/glm/") or name.endswith(("/copying.txt", "/meson.build"))
    if name.startswith("subprojects/stb/"):
        return name.count("/") == 2 and name.endswith((".h", "/LICENSE", "/meson.build"))
    return not name.startswith(("tests/", "tools/", "layer/", "looks/", "subprojects/openvr/samples/"))


def make_source(build):
    src = build / "src"
    files = {"BUILD.txt": BUILD.encode(), "2642.patch": read(build.parent / "download/2642.patch"),
             "PKGBUILD": read(build.parent / "source/gamescope/PKGBUILD")}
    for name in ("stamp.py", "provenance.json", "bin/cc", "bin/pkg-config"):
        files[name] = read(build / name)
    cross = read(build / "cross.ini").replace(str(build.parent).encode(), b"@PARENT@")
    files["cross.ini.in"] = cross.replace(b"@PARENT@/gaming/", b"@PROJECT@/")
    require(not src.is_symlink() and src.is_dir(), "Invalid source folder")
    for path in src.rglob("*"):
        require(not path.is_symlink(), "Symlink in source tree")
        name = path.relative_to(src).as_posix()
        if include(name) and not path.is_dir():
            files["src/" + name] = read(path)
    contents = io.BytesIO()
    with tarfile.open(fileobj=contents, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.mode = 0o755 if name.startswith("bin/") or name.endswith((".sh", ".py")) else 0o644
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return contents.getvalue(), files


def notices(files):
    parts = [f"Gamescope 3.16.30.2 + PipeWire PR 2642\nBinary SHA-256: {IMAGE_SHA}\n"
             f"Source: {URL}\nSource SHA-256: {SOURCE_SHA}\n".encode()]
    for name in (*LICENSES, *HEADERS):
        body = files["src/" + name]
        if name in HEADERS:
            body = b"\n".join(body.splitlines()[:HEADERS[name]])
        parts.append(name.encode() + b"\n" + body.strip())
    return b"\n\n".join(parts) + b"\n"


def output(path, data):
    with path.open("xb") as stream:
        path.chmod(0o600)
        stream.write(data)


def stage(build, work, live):
    image = read(build / "build/src/gamescope")
    require(sha256(image).hexdigest() == IMAGE_SHA, "Wrong Gamescope build")
    source, files = make_source(build)
    require(sha256(source).hexdigest() == SOURCE_SHA, "Gamescope source does not match this build")
    notice = notices(files)
    require(sha256(notice).hexdigest() == NOTICE_SHA, "Gamescope notices changed")
    if live:
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder) / SOURCE
            subprocess.run(["curl", "-q", "--proto", "=https", "--fail", "--silent", "--show-error",
                            "--max-time", "300", "--max-filesize", str(len(source)), "--output",
                            str(dest), URL], check=True)
            require(read(dest, len(source)) == source, "Public Gamescope source mismatch")
    else:
        (work / "source").mkdir(mode=0o700)
        output(work / "source" / SOURCE, source)
    output(work / NOTICE, notice)
    output(work / BINARY, image)
    print("Verified Gamescope", IMAGE_SHA, "source", SOURCE_SHA, "at", URL if live else "local stage")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("stage", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--live", action="store_true")
    mode.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    stage(args.build.resolve(strict=True), args.stage, args.live)
