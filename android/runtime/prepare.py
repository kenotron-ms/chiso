#!/usr/bin/env python3
"""Prepare the verified AVF/UML runtime and locally built Linux images."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import urllib.request
import zipfile
from metadata import metadata

ROOT = Path(__file__).resolve().parents[2]
PODROID = "https://github.com/ExTV/Podroid/releases/download/v1.3.0/"
DOWNLOADS = {
    "Podroid-v1.3.0-release.apk": (PODROID, "705d7f400e32d8e0b0f49b52c97dc25cd20bc8719bcecc1d24eb070b4456d6a3"),
}

def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rootfs", required=True, type=Path, help="rootfs.ext4.gz produced by build.sh")
    parser.add_argument("--cache", required=True, type=Path, help="download cache outside the repository")
    args = parser.parse_args()
    if not args.rootfs.is_file():
        parser.error("build the Linux disk with android/runtime/build.sh first")
    application = args.rootfs.parent / "application.ext4.gz"
    boot = args.rootfs.parent / "boot.imgz"
    version = json.loads((args.rootfs.parent / "version.json").read_text())
    resolved = metadata(version["version"])
    if resolved["commit"] != version["commit"]:
        parser.error("Linux image belongs to a different source commit; rebuild it first")
    if not boot.is_file() or not application.is_file():
        parser.error("build a versioned application and boot image with build.sh first")
    args.cache.mkdir(parents=True, exist_ok=True)
    generated = ROOT / "android/app/build/uml"
    libraries = generated / "jniLibs/arm64-v8a"
    assets = generated / "assets/uml"
    libraries.mkdir(parents=True, exist_ok=True)
    assets.mkdir(parents=True, exist_ok=True)
    for name, (base, expected) in DOWNLOADS.items():
        target = args.cache / name
        if not target.is_file() or sha256(target) != expected:
            partial = target.with_suffix(".partial")
            try:
                print("Downloading", name, flush=True)
                urllib.request.urlretrieve(base + name, partial)
                if sha256(partial) != expected:
                    raise RuntimeError("Checksum mismatch: " + name)
                partial.replace(target)
            finally:
                partial.unlink(missing_ok=True)
    with zipfile.ZipFile(args.cache / "Podroid-v1.3.0-release.apk") as apk:
        for original, output in [("libuml-16k.so", "libchiso-uml.so"),
                                 ("libumlstub-16k.so", "libchiso-uml-stub.so"),
                                 ("libpodroid-uml.so", "libchiso-uml-supervisor.so"),
                                 ("libqemu-system-aarch64.so", "libchiso-uml-router.so"),
                                 ("libslirp.so", "libslirp.so")]:
            (libraries / output).write_bytes(apk.read("lib/arm64-v8a/" + original))
        kernel = apk.read("assets/vmlinuz-virt")
        if kernel[:2] == b"\x1f\x8b":
            kernel = gzip.decompress(kernel)
        (assets / "avf-kernel").write_bytes(kernel)
    for obsolete in ["libchiso-uml-launcher.so", "libchiso-umnet.so", "libchiso-passt.so"]:
        (libraries / obsolete).unlink(missing_ok=True)
    for executable in libraries.iterdir():
        executable.chmod(0o755)
    print("Checking Linux disk image…", flush=True)
    size = 0
    with gzip.open(args.rootfs, "rb") as source:
        while data := source.read(8 * 1024 * 1024):
            size += len(data)
    (assets / "rootfs.ext4.gz").unlink(missing_ok=True)
    shutil.copyfile(args.rootfs, assets / "rootfs.imgz")
    shutil.copyfile(boot, assets / "boot.imgz")
    print("Packaging current Chiso application…", flush=True)
    (assets / "application.bundle").unlink(missing_ok=True)
    bundle = assets / "application.imgz"
    shutil.copyfile(application, bundle)
    with gzip.open(application, "rb") as source:
        unpacked = 0
        while chunk := source.read(8 * 1024 * 1024):
            unpacked += len(chunk)
    (assets / "manifest.json").write_text(json.dumps({
        "format": 3, "version": version["version"], "commit": version["commit"],
        "rootfs_bytes": size, "rootfs_sha256": sha256(args.rootfs),
        "boot_bytes": boot.stat().st_size, "boot_sha256": sha256(boot),
        "application_sha256": sha256(bundle), "application_bytes": bundle.stat().st_size,
        "application_unpacked_bytes": unpacked,
        "avf_kernel_bytes": len(kernel), "avf_kernel_sha256": sha256(assets / "avf-kernel"),
        "kernel_source": PODROID + "uml-source-32e5e10b8.tar.zst",
        "runtime_source": "https://github.com/ExTV/Podroid/tree/v1.3.0",
    }, indent=2) + "\n")
    (generated / "version.properties").write_text(
        f'version={version["version"]}\nversion_code={resolved["version_code"]}\n')
    shutil.copyfile(ROOT / "android/runtime/THIRD-PARTY-NOTICES.md", assets / "THIRD-PARTY-NOTICES.md")
    print("Prepared", generated, "— Linux disk:", size, "bytes")

if __name__ == "__main__":
    main()
