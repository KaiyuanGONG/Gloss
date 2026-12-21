"""Offline checks for a Gloss Mac preview ZIP. Never launches or extracts the app.

Check ad-hoc Mach-O pages, signed metadata, nested resource seals, ASAR payloads
and package layout. This cannot replace Apple's codesign, Gatekeeper or a Mac.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import plistlib
import posixpath
import re
import stat
import struct
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CPUS = {"x64": 0x01000007, "arm64": 0x0100000C}
MACH = b"\xcf\xfa\xed\xfe"
FAT = b"\xca\xfe\xba\xbe"


def check(ok, label):
    if not ok:
        raise ValueError(label)


def sha(data):
    return hashlib.sha256(data).digest()


def u32(data, offset):
    return struct.unpack_from(">I", data, offset)[0]


def slices(data):
    if data[:4] == MACH:
        yield data
        return
    check(data[:4] == FAT and u32(data, 4) == 2, "Bad universal header")
    end = 48
    for i in range(2):
        cpu, sub, start, size, align = struct.unpack_from(">5I", data, 8 + i * 20)
        check(align <= 24 and start >= end and start % (1 << align) == 0, "Fat alignment")
        end = start + size
        check(end <= len(data) and struct.unpack_from("<II", data, start + 4) == (cpu, sub), "Fat CPU")
        yield memoryview(data)[start:end]


def check_slice(part, name, external=None, entitlements=None, identifier=None):
    """Validate Mach-O load commands and CodeDirectory independently of the signer."""
    tag, cpu, subtype, kind, count, size = struct.unpack_from("<6I", part)
    check(tag == 0xfeedfacf and cpu in CPUS.values() and kind in (2, 6, 8), name + " invalid Mach-O")
    pos = 32
    sig = None
    rpaths, links = [], []
    minimum = None
    for _ in range(count):
        cmd, length = struct.unpack_from("<II", part, pos)
        check(8 <= length <= size and pos + length <= 32 + size, name + " load command")
        if cmd == 0x1d:
            sig = struct.unpack_from("<II", part, pos + 8)
        elif cmd in (0x24, 0x32):
            minimum = struct.unpack_from("<I", part, pos + (12 if cmd == 0x32 else 8))[0]
        elif cmd in (12, 0x8000001c, 0x8000001f):
            off = struct.unpack_from("<I", part, pos + 8)[0]
            text = bytes(part[pos + off:pos + length]).split(b"\0", 1)[0].decode()
            (rpaths if cmd == 0x8000001c else links).append(text)
        pos += length
    check(pos == size + 32 and sig and minimum and minimum <= (13 << 16), name + " missing signature or too new")
    offset, length = sig
    check(offset + length == len(part) and offset >= pos, name + " signature placement")
    blob = memoryview(part)[offset:]
    total = u32(blob, 4)
    check(u32(blob, 0) == 0xfade0cc0 and total <= length, name + " signature header")
    slots = {}
    for i in range(u32(blob, 8)):
        index, start = struct.unpack_from(">II", blob, 12 + i * 8)
        end = start + u32(blob, start + 4)
        check(index not in slots and end <= total and end >= start + 8, name + " signature slot")
        slots[index] = blob[start:end]
    # A private ad-hoc signature has no CMS certificate or identity.
    if 0x10000 in slots:
        check(bytes(slots[0x10000]) == bytes.fromhex("fade0b0100000008"), name + " unexpected CMS")
    cd = slots[0]
    check(u32(cd, 0) == 0xfade0c02 and u32(cd, 12) & 2, name + " expected ad hoc")
    if entitlements is not None:
        check(u32(cd, 12) & 0x10000, name + " runtime")
        check(5 in slots and 7 in slots and plistlib.loads(bytes(slots[5][8:])) == entitlements, name + " entitlements")
    if identifier:
        check(bytes(cd[u32(cd, 20):]).split(b"\0", 1)[0].decode() == identifier, name + " identifier")
    hashes, special, pages, limit = (u32(cd, n) for n in (16, 24, 28, 32))
    n, algo, _, exponent = struct.unpack_from("4B", cd, 36)
    check((n, algo) == (32, 2) and 12 <= exponent <= 16 and limit == offset, name + " hash format")
    page = 1 << exponent
    check(pages == (offset + page - 1) // page and hashes + pages * n == len(cd), name + " hash table")
    for i in range(pages):
        chunk = memoryview(part)[i * page:min((i + 1) * page, offset)]
        check(cd[hashes + n * i:hashes + n * (i + 1)] == sha(chunk), f"{name} page {i}")
    expected = {**(external or {}), **{k: v for k, v in slots.items() if 0 < k < 8}}
    check(max(expected, default=0) <= special, name + " missing special slots")
    for i in range(1, special + 1):
        wanted = sha(expected[i]) if i in expected else bytes(n)
        check(cd[hashes - i * n:hashes - (i - 1) * n] == wanted, f"{name} special {i}")
    return cpu, sha(cd)[:20], rpaths, links


TOP = "Gloss Preview/"
APP = TOP + "Gloss Preview.app/"
MAIN = APP + "Contents/"
RES = MAIN + "Resources/"
VOSK = "vosk-model-small-en-us-0.15.zip"
VOSK_SHA = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"


def walk_asar(node, prefix=""):
    for name, value in node["files"].items():
        check("/" not in name and "\\" not in name and not name.startswith("."), name)
        file = prefix + name
        if "files" in value:
            yield from walk_asar(value, file + "/")
        else:
            yield file, value


def verify_asar(z, info, archs, version):
    data = z.read(RES + "app.asar")
    pickle_len, size, payload, text_len = struct.unpack_from("<4I", data)
    check(pickle_len == 4 and size == payload + 4 and 0 <= size - 8 - text_len <= 3, "ASAR header")
    text = data[16:16 + text_len]
    integrity = info["ElectronAsarIntegrity"]
    check(integrity == {"Resources/app.asar": {"algorithm": "SHA256", "hash": sha(text).hex()}}, "ASAR seal")
    rows = dict(walk_asar(json.loads(text)))
    unpacked = RES + "app.asar.unpacked/"
    actual = {name[len(unpacked):] for name in z.namelist() if name.startswith(unpacked) and not name.endswith("/")}
    expected = {name for name, row in rows.items() if row.get("unpacked")}
    check(actual == expected, "ASAR unlisted unpacked files")
    check(set(n.split("/")[0] for n in rows) == {
        "dist", "server", "package.json", "src", "electron", "node_modules", "LICENSE", "THIRD_PARTY_NOTICES.md"
    }, "ASAR unexpected roots")
    reject = re.compile(r"(?:^|/)(?:secrets\.json|settings\.json|session\.json|\.env[^/]*|.*\.(?:pfx|pem|key|exe|dll|log|map))$|^server/invite-(?!status\.mjs$)")
    native = set()
    for cpu in archs:
        native.update({
            f"node_modules/@napi-rs/canvas-darwin-{cpu}/skia.darwin-{cpu}.node",
            f"node_modules/sherpa-onnx-darwin-{cpu}/sherpa-onnx.node",
            f"node_modules/sherpa-onnx-darwin-{cpu}/libonnxruntime.dylib",
            f"node_modules/sherpa-onnx-darwin-{cpu}/libsherpa-onnx-c-api.dylib",
        })
    check({n for n in rows if n.endswith((".node", ".dylib"))} == native, "Wrong native CPU set")
    workers = {
        "electron/mac-probe.cjs", "server/ocr-local-worker.mjs", "server/ocr-local-text.mjs",
        "server/local-voice-worker.mjs", "node_modules/onnxruntime-web/dist/ort.node.min.mjs",
        "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
        "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", "node_modules/paddleocr/dist/index.mjs",
        "node_modules/sherpa-onnx-node/sherpa-onnx.js", "node_modules/@napi-rs/canvas/index.js",
    }
    check((workers | native) <= expected, "Missing unpacked dependencies: " + str((workers | native) - expected))
    check({"electron/main.mjs", "electron/preload.cjs", "electron/mac-device.mjs", "server/app.mjs",
           "server/redeem-invite.mjs", "server/invite-status.mjs", "dist/index.html",
           "dist/favicon.svg", "dist/frontend-licenses.md", "dist/pcm-worklet.js"} <= rows.keys(), "Missing app files")
    check(any(n.startswith("dist/assets/mac-device-check-") and n.endswith(".js") for n in rows), "Missing device UI")
    cursor = 8 + size
    ranges = []
    for name, record in rows.items():
        check(not reject.search(name), "Unexpected app input " + name)
        if record.get("unpacked"):
            chunk = z.read(unpacked + name)
        else:
            start = 8 + size + int(record["offset"])
            end = start + record["size"]
            ranges.append((start, end))
            chunk = memoryview(data)[start:end]
        detail = record["integrity"]
        check(record["size"] == len(chunk) and detail["algorithm"] == "SHA256" and
              detail["hash"] == sha(chunk).hex(), "ASAR hash " + name)
        unit = detail["blockSize"]
        check(unit == 4194304, "ASAR block size")
        blocks = [sha(chunk[i:i + unit]).hex() for i in range(0, len(chunk), unit)]
        check(detail["blocks"] == (blocks or [sha(b"").hex()]), "ASAR block " + name)
        if name == "package.json":
            package = json.loads(bytes(chunk))
            check(package["main"] == "electron/main.mjs" and package["version"] == version
                  and package["productName"] == "Gloss Preview" and "scripts" not in package, "Wrong app version")
        if name == "dist/index.html":
            html = bytes(chunk).decode()
            check("manifest.webmanifest" not in html, "Web-only renderer")
            for ref in re.findall(r'(?:href|src)="(/[^"]+)"', html):
                check(("dist" + ref) in rows, "Missing renderer resource " + ref)
    for start, end in sorted(ranges):
        check(start == cursor and end >= start, "ASAR gaps or overlaps")
        cursor = end
    check(cursor == len(data), "ASAR trailing bytes")
    # Offsets and four native modules per CPU differ. All other shipped code,
    # assets and production dependencies must match between the three ZIPs.
    common = hashlib.sha256()
    for name in sorted(rows):
        if re.match(r"^node_modules/(?:@napi-rs/canvas|sherpa-onnx)-darwin-(?:arm64|x64)/", name):
            continue
        common.update(name.encode("utf-8") + b"\0" + bytes.fromhex(rows[name]["integrity"]["hash"]))
    return len(rows), len(expected), sha(text).hex(), common.hexdigest()


def native_layout(z, archs, version):
    """Check all bundles, not just Contents/MacOS, and match sealed child cdhashes."""
    files = set()
    links = {}
    seen = set()
    modes = {}
    for entry in z.infolist():
        name = entry.filename
        path = PurePosixPath(name)
        check(name.casefold() not in seen and not path.is_absolute() and ".." not in path.parts
              and "\\" not in name and (name.startswith(APP) or name == TOP + "1-Start-Here.html"), "ZIP path " + name)
        seen.add(name.casefold())
        mode = entry.external_attr >> 16
        check(entry.create_system == 3, "Missing Unix ZIP attributes " + name)
        if entry.is_dir():
            check(mode == (stat.S_IFDIR | 0o755), "Unexpected ZIP directory mode " + name)
            continue
        if name == TOP + "1-Start-Here.html":
            check(mode == (stat.S_IFREG | 0o644), "Unexpected ZIP guide mode")
            continue
        if stat.S_ISLNK(mode):
            link = z.read(name).decode()
            check(name.startswith(MAIN + "Frameworks/") and not link.startswith("/") and ".." not in PurePosixPath(link).parts, name)
            links[name] = posixpath.join(posixpath.dirname(name), link)
        elif name.startswith(APP):
            check(stat.S_ISREG(mode) and stat.S_IMODE(mode) in (0o644, 0o755), "Unexpected ZIP file mode " + name)
            files.add(name)
            modes[name] = mode
    check(len(links) == 14, "Missing framework symlinks")
    for link, target in links.items():
        for _ in range(3):
            for source, dest in links.items():
                if target == source or target.startswith(source + "/"):
                    target = dest + target[len(source):]
        check(target in files or any(k.startswith(target + "/") for k in files), "Broken link " + link)

    expected_ents = plistlib.loads((ROOT / "build/mac-preview.plist").read_bytes())
    signed = {}
    nested = {}
    bundle_info = {}
    special = set()
    seals = {}
    for path in sorted(files):
        if not path.endswith("/_CodeSignature/CodeResources"):
            continue
        parent = path.removesuffix("_CodeSignature/CodeResources")
        app = parent.endswith(".app/Contents/")
        plist_path = parent + ("Info.plist" if app else "Resources/Info.plist")
        plist = z.read(plist_path)
        info = plistlib.loads(plist)
        if app:
            check(info["CFBundleShortVersionString"] == version and info["LSMinimumSystemVersion"] == "13.0.0", "App version " + path)
            check(info["CFBundleIdentifier"].startswith("local.gloss.meeting.preview"), "Unexpected ID")
        executable = parent + ("MacOS/" if app else "") + info["CFBundleExecutable"]
        bundle = parent.removesuffix("Contents/" if app else "Versions/A/").rstrip("/")
        nested[bundle] = executable
        raw = z.read(path)
        bundle_info[executable] = ({1: plist, 3: raw}, expected_ents if app else None, info["CFBundleIdentifier"])
        special.update([executable, path, plist_path])
        seals[parent] = plistlib.loads(raw)
    check(len(seals) == 9, "Expected 5 apps and 4 frameworks")
    main_info = plistlib.loads(z.read(MAIN + "Info.plist"))
    check(main_info["CFBundleIdentifier"] == "local.gloss.meeting.preview" and
          main_info["CFBundleExecutable"] == "Gloss Preview", "Application identity")
    for key in ["NSMicrophoneUsageDescription", "NSAudioCaptureUsageDescription", "NSScreenCaptureUsageDescription"]:
        check(main_info.get(key, "").strip(), "Missing capture description " + key)
    check(RES + "default_app.asar" not in files and
          {"LICENSE", "LICENSE.electron.txt", "LICENSES.chromium.html", "frontend-licenses.md",
           "THIRD_PARTY_NOTICES.md", "electron.icns"} <= {k[len(RES):] for k in files if k.startswith(RES)}, "Unexpected resources")
    for cpu in archs:
        snapshot = "v8_context_snapshot." + ("x86_64" if cpu == "x64" else cpu) + ".bin"
        check(any(k.endswith("/" + snapshot) for k in files), "Missing V8 snapshot " + cpu)
    check(sha(z.read(RES + "asr-preview/" + VOSK)).hex() == VOSK_SHA, "Vosk hash")

    hashes = {}
    architectures = set()
    for path in sorted(files):
        if path in special and path not in bundle_info:
            continue
        if path.endswith("/PkgInfo"):
            check(z.read(path).startswith(b"APPL"), "Invalid PkgInfo")
            special.add(path)
            continue
        data = z.read(path)
        hashes[path] = (hashlib.sha1(data).digest(), sha(data))
        if data[:4] not in (MACH, FAT):
            check(path not in bundle_info and not path.endswith((".node", ".dylib")), "Invalid executable " + path)
            continue
        check(modes[path] & 0o111 and not modes[path] & 0o6000, "Invalid executable mode " + path)
        expected = archs
        if path.startswith(RES + "app.asar.unpacked/"):
            expected = [cpu for cpu in archs if "darwin-" + cpu + "/" in path]
            check(len(expected) == 1, "Unexpected native module " + path)
        partial = {}
        for part in slices(data):
            cpu, cdhash, rpaths, links = check_slice(part, path, *bundle_info.get(path, ()))
            if path.endswith("/Electron Framework"):
                # The speech and component workers depend on ELECTRON_RUN_AS_NODE.
                marker = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
                index = bytes(part).find(marker)
                check(index >= 0 and part[index + len(marker)] == 1 and part[index + len(marker) + 2] == 49,
                      "Electron RunAsNode fuse disabled")
            check(cpu not in partial, "Duplicate Mach-O CPU")
            partial[cpu] = cdhash
            architectures.add(cpu)
            for lib in links:
                if lib.startswith(("/System/Library/", "/usr/lib/")):
                    continue
                check(lib.startswith("@rpath/"), "Unresolved dependency " + lib)
                if "/sherpa-onnx-darwin-" in path:
                    check("@loader_path" in rpaths and posixpath.join(posixpath.dirname(path), lib[7:]) in files,
                          "Missing native sibling " + lib)
        check(set(partial) == {CPUS[cpu] for cpu in expected}, "Wrong CPU " + path)
        signed[path] = set(partial.values())
    check(len(signed) == 14 + 4 * len(archs) and set(bundle_info) <= set(signed), "Unexpected executable inventory")
    check({n for n, mode in modes.items() if mode & 0o111} == set(signed), "Executable non-code resource")
    covered = set(special)
    for folder, seal in seals.items():
        for key, entry in seal["files"].items():
            file = folder + key
            digest = entry["hash"] if isinstance(entry, dict) else entry
            check((hashes.get(file) or (hashlib.sha1(z.read(file)).digest(),))[0] == digest, "Legacy seal " + file)
        for key, entry in seal["files2"].items():
            file = folder + key
            if "cdhash" in entry:
                child = nested.get(file, file)
                check(entry["cdhash"] in signed[child], "Nested hash " + file)
                required = {bytes.fromhex(s) for s in re.findall(r'cdhash H"([a-f0-9]+)"', entry["requirement"])}
                check(required == signed[child], "Incomplete nested CPU seal " + file)
                covered.add(child)
            else:
                check((hashes[file][1] if file in hashes else sha(z.read(file))) == entry["hash2"], "Resource seal " + file)
                covered.add(file)
    check(covered == files, "Unsealed resource " + str(sorted(files - covered)[:3]))
    return main_info, len(signed), sum(len(x) for x in signed.values()), len(files)


def verify(path):
    match = re.fullmatch(r"Gloss-Preview-(\d+\.\d+\.\d+)-r8-(x64|arm64|universal)\.zip", path.name)
    check(match, "Unexpected ZIP filename")
    version, arch = match.groups()
    check(version == json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"], "Stale build")
    archs = list(CPUS) if arch == "universal" else [arch]
    with zipfile.ZipFile(path) as z:
        check(z.read(TOP + "1-Start-Here.html") == (ROOT / "mac-checklist.html").read_bytes(), "Outdated guide")
        info, binaries, parts, files = native_layout(z, archs, version)
        entries, unpacked, header, common = verify_asar(z, info, archs, version)
    with path.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    result = dict(name=path.name, bytes=path.stat().st_size, sha256=checksum, cpus=archs,
                  machO=binaries, signedSlices=parts, files=files, asarFiles=entries, unpacked=unpacked,
                  asarHeaderSHA256=header, commonSHA256=common)
    print(json.dumps(result), flush=True)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, nargs="+")
    for archive in parser.parse_args().archives:
        verify(archive)
