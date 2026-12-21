"""Assemble ad-hoc private Mac previews from pinned inputs on Linux/WSL.

All symlinks, executable modes, merges and signatures are created on a POSIX
filesystem. Only archives and ordinary files are written to the checkout.
No identity, Keychain, signing service, upload, or publisher is used.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import runpy
import shutil
import stat
import struct
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CHECKS = runpy.run_path(str(ROOT / "scripts/macos-verify.py"))
OUT = ROOT / "output/mac-dual"
INPUTS = OUT / "inputs"
SIGNER = "apple-codesign-0.29.0-x86_64-unknown-linux-musl"
SIGNER_SHA = "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002"
CPUS = {"x64": 0x01000007, "arm64": 0x0100000C}
MACH = b"\xcf\xfa\xed\xfe"


def check(ok, label):
    if not ok:
        raise ValueError(label)


def digest(file):
    with open(file, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def signer(temp):
    archive = INPUTS / (SIGNER + ".tar.gz")
    check(digest(archive) == SIGNER_SHA, "Unexpected signing tool")
    exe = temp / "rcodesign"
    with tarfile.open(archive) as tar:
        exe.write_bytes(tar.extractfile(SIGNER + "/rcodesign").read())
    exe.chmod(0o700)

    def invoke(action, *args):
        env = {"HOME": str(temp), "LANG": "C.UTF-8", "PATH": "/usr/bin:/bin", "TMPDIR": str(temp)}
        cmd = [exe, action, "--config-file", "/dev/null"]
        if action == "sign":
            cmd.extend(["--timestamp-url", "none", "--code-signature-flags", "runtime"])
        result = subprocess.run([*cmd, *args], env=env, cwd=temp, capture_output=True, timeout=300)
        if result.returncode:
            raise RuntimeError(action + " failed\n" + (result.stderr + result.stdout).decode(errors="replace")[-1800:])
        return result.stdout
    return invoke


def native_files(arch):
    return (
        f"@napi-rs/canvas-darwin-{arch}/skia.darwin-{arch}.node",
        f"sherpa-onnx-darwin-{arch}/sherpa-onnx.node",
        f"sherpa-onnx-darwin-{arch}/libonnxruntime.dylib",
        f"sherpa-onnx-darwin-{arch}/libsherpa-onnx-c-api.dylib",
    )


def sign_natives(temp, rc):
    # Sign before ASAR hashes are computed. Never patch the npm trees.
    manifest = {}
    out = OUT / "native"
    for arch, cpu in CPUS.items():
        for name in native_files(arch):
            file = OUT / "deps" / arch / "node_modules" / name
            with file.open("rb") as f:
                check(struct.unpack("<II", f.read(8)) == (0xfeedfacf, cpu), name)
            source = temp / file.name
            shutil.copyfile(file, source)
            rc("sign", "--binary-identifier", "local.gloss.meeting.preview." + file.name, source)
            result = CHECKS["check_slice"](source.read_bytes(), name)
            check(result[0] == cpu, "Signed CPU changed")
            signed = out / name
            signed.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(source, signed)
            manifest[name] = {"original": digest(file), "signed": digest(signed)}
            print("Signed and checked", arch, file.name, flush=True)
    (out / "hashes.json").write_text(json.dumps(manifest, indent=2) + "\n")


def electron(temp, rc, meta, arch):
    """Expand only the pinned Electron runtime. Preserve native links on Linux."""
    archives = []
    hashes = json.loads((ROOT / "node_modules/electron/checksums.json").read_text())
    for cpu in (CPUS if arch == "universal" else [arch]):
        source = INPUTS / f"electron-v{meta['electron']}-darwin-{cpu}.zip"
        check(digest(source) == hashes[source.name], "Wrong Electron " + cpu)
        archives.append(zipfile.ZipFile(source))
    app = temp / (meta["preview"]["name"] + ".app")
    links = {}
    seen = set()
    merged = 0
    for archive in archives:
        for record in archive.infolist():
            name = record.filename
            if name in seen:
                continue
            seen.add(name)
            if name in ("LICENSE", "LICENSES.chromium.html"):
                rel = "Contents/Resources/" + ("LICENSE.electron.txt" if name == "LICENSE" else name)
            elif name.startswith("Electron.app/Contents/"):
                rel = name.removeprefix("Electron.app/")
            else:
                continue
            if rel in ("Contents/Resources/electron.icns", "Contents/Resources/default_app.asar"):
                continue
            parts = PurePosixPath(rel)
            check(not parts.is_absolute() and ".." not in parts.parts and "\\" not in rel, name)
            output = app / rel
            if record.is_dir():
                output.mkdir(exist_ok=True, parents=True)
                continue
            mode = record.external_attr >> 16
            output.parent.mkdir(exist_ok=True, parents=True)
            if stat.S_ISLNK(mode):
                target = archive.read(name).decode()
                check(not target.startswith("/") and ".." not in PurePosixPath(target).parts, target)
                links[output] = target
                continue
            with archive.open(name) as source, output.open("xb") as dest:
                shutil.copyfileobj(source, dest, length=1024 * 1024)
            if arch == "universal" and name in archives[1].NameToInfo and archive is archives[0]:
                other = archives[1].getinfo(name)
                if (record.CRC, record.file_size) != (other.CRC, other.file_size):
                    with output.open("rb") as part:
                        check(part.read(4) == MACH, "Unexpected differing resource " + name)
                    second = temp / "second"
                    with archives[1].open(name) as source, second.open("wb") as dest:
                        shutil.copyfileobj(source, dest, length=1024 * 1024)
                    check(second.open("rb").read(4) == MACH, name)
                    result = temp / "merged"
                    rc("macho-universal-create", "-o", result, output, second)
                    result.replace(output)
                    merged += 1
            output.chmod(0o755 if mode & 0o111 else 0o644)
    for archive in archives:
        archive.close()
    check(len(links) == 14 and (arch != "universal" or merged == 14), "Unexpected Electron layout")
    for link, target in links.items():
        link.symlink_to(target)
    check(all(link.resolve(strict=True).is_relative_to(app) for link in links), "Broken framework links")
    return app


def update_bundle(app, name, identifier, meta, extra):
    contents = app / "Contents"
    plist = contents / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    original = info.get("CFBundleExecutable", info["CFBundleName"])
    (contents / "MacOS" / original).rename(contents / "MacOS" / name)
    for field in ("NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSCameraUsageDescription"):
        info.pop(field, None)
    info.update(CFBundleIdentifier=identifier, CFBundleExecutable=name, CFBundleName=name,
                CFBundleDisplayName=name, CFBundleVersion=meta["version"],
                CFBundleShortVersionString=meta["version"], LSMinimumSystemVersion=meta["minimumSystemVersion"])
    info.update(extra)
    plist.write_bytes(plistlib.dumps(info))


def prepare_app(app, meta, arch, build):
    name = meta["preview"]["name"]
    identifier = meta["preview"]["id"]
    frameworks = app / "Contents/Frameworks"
    helpers = []
    for helper in sorted(frameworks.glob("Electron Helper*.app")):
        new_name = helper.stem.replace("Electron", name, 1)
        role = re.search(r"\((\w+)\)", helper.name)
        suffix = "." + role.group(1) if role else ""
        update_bundle(helper, new_name, identifier + ".helper" + suffix, meta, {})
        renamed = helper.rename(frameworks / (new_name + ".app"))
        helpers.append(str(renamed.relative_to(app)))
    check(len(helpers) == 4, "Unexpected helper layout")
    update_bundle(app, name, identifier, meta, {
        "ElectronAsarIntegrity": {"Resources/app.asar": {"algorithm": "SHA256", "hash": meta["headers"][arch]}},
        "LSApplicationCategoryType": meta["category"], **meta["extendInfo"],
    })
    resources = app / "Contents/Resources"
    # Wrap the existing 512px PNG losslessly in an Apple icon container.
    icon = (build / "icon.png").read_bytes()
    check(icon.startswith(b"\x89PNG") and struct.unpack_from(">II", icon, 16) == (512, 512), "Unexpected icon")
    (resources / "electron.icns").write_bytes(struct.pack(">4sI4sI", b"icns", len(icon) + 16, b"ic09", len(icon) + 8) + icon)
    shutil.copyfile(build / arch / "app.asar", resources / "app.asar")
    unpacked = resources / "app.asar.unpacked"
    shutil.copytree(build / arch / "app.asar.unpacked", unpacked, copy_function=shutil.copyfile)
    # copytree preserves directory attributes from the Windows mount. Give
    # the packaged tree explicit Unix modes before sealing it.
    for item in [unpacked, *unpacked.rglob("*")]:
        item.chmod(0o755 if item.is_dir() or item.suffix in (".node", ".dylib") else 0o644)
    for file in (build / "frontend/frontend-licenses.md", build / "THIRD_PARTY_NOTICES.md", build / "LICENSE"):
        shutil.copyfile(file, resources / file.name)
    vosk = INPUTS / meta["vosk"]["name"]
    check(digest(vosk) == meta["vosk"]["sha256"], "Unexpected Vosk")
    (resources / "asr-preview").mkdir()
    shutil.copyfile(vosk, resources / "asr-preview" / vosk.name)
    return helpers


def store_zip(app, output):
    # Finder's Archive Utility must see Unix symlink and executable attributes.
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        prefix = "Gloss Preview/"
        guide = output.parent / "mac-checklist.html"
        info = zipfile.ZipInfo.from_file(guide, prefix + "1-Start-Here.html")
        info.external_attr = (stat.S_IFREG | 0o644) << 16
        z.writestr(info, guide.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
        for file in [app, *sorted(app.rglob("*"))]:
            name = prefix + file.relative_to(app.parent).as_posix()
            if file.is_symlink():
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
                z.writestr(info, os.readlink(file))
            else:
                z.write(file, name)


def package(temp, rc, build, arch):
    meta = json.loads((build / "stage.json").read_text())
    print(arch, "expanding Electron", flush=True)
    app = electron(temp, rc, meta, arch)
    helpers = prepare_app(app, meta, arch, build)
    entitlements = str(build / "mac-preview.plist")
    # ASAR hashes cover these already-signed native files. Seal them as raw
    # resources in CodeResources without changing their Mach-O signatures.
    params = ["--entitlements-xml-file", entitlements, "--exclude", "Contents/Resources/app.asar.unpacked/**"]
    for helper in helpers:
        params.extend(["--entitlements-xml-file", helper + ":" + entitlements,
                       "--code-signature-flags", helper + ":runtime"])
    print(arch, "signing nested bundles", flush=True)
    rc("sign", *params, app)
    for cpu in (CPUS if arch == "universal" else [arch]):
        for name in native_files(cpu):
            installed = app / "Contents/Resources/app.asar.unpacked/node_modules" / name
            check(digest(installed) == digest(OUT / "native" / name), "Native hash changed after signing " + name)
    target = build / f"Gloss-Preview-{meta['version']}-{meta['preview']['revision']}-{arch}.zip"
    print(arch, "creating", target.name, flush=True)
    store_zip(app, target)
    print(arch, target.stat().st_size, digest(target), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=("natives", "zip"))
    parser.add_argument("--build", default="r8")
    parser.add_argument("--arch", choices=(*CPUS, "universal", "all"), default="all")
    args = parser.parse_args()
    check(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}", args.build), "Invalid build folder")
    with tempfile.TemporaryDirectory(prefix="gloss-private-mac-") as work:
        temp = Path(work)
        rc = signer(temp)
        if args.step == "natives":
            sign_natives(temp, rc)
        else:
            for arch in ([*CPUS, "universal"] if args.arch == "all" else [args.arch]):
                with tempfile.TemporaryDirectory(dir=temp) as stage:
                    package(Path(stage), rc, OUT / args.build, arch)


if __name__ == "__main__":
    main()
