// Produce the exact renderer, server and per-CPU ASAR inputs used by the
// offline ZIP packager. Run after macos-package.py natives. No npm scripts,
// Windows release artifacts, user settings or signing credentials are read.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { VOSK_EN } from "../server/vosk-model.mjs";
import { buildEnvironment } from "./build-macos.mjs";
import config, { preview, root, version } from "./macos-config.mjs";

const require = createRequire(import.meta.url);
const { minimatch } = require("minimatch");
const asar = require("@electron/asar");
const base = path.join(root, "output", "mac-dual");
const digest = data => createHash("sha256").update(data).digest("hex");
const archs = ["x64", "arm64"];
const rules = config.files.filter(rule => typeof rule === "string");
const include = rules.filter(rule => !rule.startsWith("!"));
const exclude = rules.filter(rule => rule.startsWith("!")).map(rule => rule.slice(1));
const options = { dot: true, nonegate: true, nocase: false };
const match = patterns => {
  const tests = patterns.map(pattern => minimatch.makeRe(pattern, options));
  return file => tests.some(re => re.test(file));
};
const includes = match(include), excludes = match(exclude), needsUnpack = match(config.asarUnpack);

export function macFile(file) {
  if (file.split("/").some(part => !part || part === ".." || part.startsWith("."))) return false;
  if (/\.(?:map|pem|pfx|key|log|exe|dll|cmd|bat|ts|mts|cts)$/i.test(file)) return false;
  if (file.startsWith("node_modules/")) {
    if (/\/(?:__tests__|test|tests|examples|docs|benchmarks?)\//.test(file)) return false;
    return !excludes(file);
  }
  return !excludes(file) && (file.startsWith("dist/") || includes(file));
}

// Sorting is independent of host locale. Refuse non-regular files (including
// symlinks to external data) and paths outside our package allowlist.
function files(dir, prefix = "") {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const file = path.join(dir, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) result.push(...files(file, name + "/"));
    else if (!entry.isFile()) throw Error("Unexpected link or device " + name);
    else if (macFile(name)) result.push([name, file]);
  }
  return result;
}

function production(cpu, manifest) {
  const source = path.join(base, "deps", cpu);
  if (!readFileSync(path.join(source, "package-lock.json")).equals(readFileSync(path.join(root, "package-lock.json"))))
    throw Error("Outdated " + cpu + " dependency tree");
  const result = new Map(files(path.join(source, "node_modules"), "node_modules/"));
  let count = 0;
  for (const [name, file] of result) {
    if (!/\.(node|dylib)$/.test(name)) continue;
    const key = name.slice("node_modules/".length);
    const signed = path.join(base, "native", key);
    if (!key.includes("darwin-" + cpu + "/") || manifest[key]?.original !== digest(readFileSync(file)) ||
        manifest[key].signed !== digest(readFileSync(signed))) throw Error("Invalid native input " + name);
    result.set(name, signed);
    count++;
  }
  if (count !== 4) throw Error("Missing native library for " + cpu);
  return snapshot(result);
}

// ASAR uses two passes (header hashes and then payloads). Both passes and
// all three targets must use identical bytes, even while a developer edits
// the working tree. Keep only the filtered production files in memory.
export function snapshot(entries) {
  const result = new Map();
  for (const [name, value] of entries) {
    if (result.has(name)) throw Error("Duplicate input " + name);
    if (!Buffer.isBuffer(value) && !lstatSync(value).isFile()) throw Error("Not a file " + name);
    result.set(name, Buffer.isBuffer(value) ? value : readFileSync(value));
  }
  return result;
}

export function sourceDigest() {
  const hash = createHash("sha256");
  function add(name) {
    const file = path.join(root, name);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const next of readdirSync(file).sort()) {
        if (!next.startsWith(".") && next !== "node_modules") add(name + "/" + next);
      }
    } else if (stat.isFile() && /\.(?:[cm]?js|tsx?|css|svg|html|json|onnx|png|ico|plist|md|py)$/.test(name)) {
      if (/(?:^|\/)(?:settings|secrets|session)\.json$/.test(name)) throw Error("Unexpected state in build input " + name);
      hash.update(name).update(digest(readFileSync(file)));
    }
  }
  for (const dir of ["src", "server", "public", "electron", "scripts/fixtures", "build/mac-preview.plist", "mac-checklist.html",
    "index.html", "package.json", "package-lock.json", "vite.config.ts", "THIRD_PARTY_NOTICES.md",
    "scripts/build-macos.mjs", "scripts/check-macos.mjs", "scripts/macos-config.mjs", "scripts/macos-dual.mjs",
    "scripts/macos-stage.mjs", "scripts/macos-runtime-check.cjs", "scripts/macos-package.py", "scripts/macos-verify.py"]) add(dir);
  return hash.digest("hex");
}

function streamList(sources) {
  const items = [];
  const dirs = new Set();
  for (const name of [...sources.keys()].sort()) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (dirs.has(dir)) continue;
      items.push({ path: dir, type: "directory", unpacked: needsUnpack(dir + "/") });
      dirs.add(dir);
    }
    const value = sources.get(name);
    const stat = { size: value.byteLength, mode: 0o644 };
    items.push({
      type: "file", path: name, unpacked: needsUnpack(name), stat,
      streamGenerator: () => Readable.from([value]),
    });
  }
  return items;
}

async function writeArchive(build, arch, sources) {
  const archive = path.join(build, arch, "app.asar");
  const out = await asar.createPackageFromStreams(archive, streamList(sources));
  if (out && !out.closed) await finished(out);
  const { headerString } = asar.getRawHeader(archive);
  const bytes = readFileSync(archive);
  const offset = 8 + bytes.readUInt32LE(4);
  for (const [name, value] of sources) {
    const entry = asar.statFile(archive, path.normalize(name));
    if (!!entry.unpacked !== needsUnpack(name)) throw Error("Wrong unpack rule " + name);
    const start = offset + Number(entry.offset);
    const payload = entry.unpacked ? readFileSync(path.join(archive + ".unpacked", name)) : bytes.subarray(start, start + entry.size);
    if (!value.equals(payload) || entry.integrity.hash !== digest(payload)) throw Error("ASAR mismatch " + name);
  }
  console.log(arch, sources.size, "files", digest(headerString));
  return digest(headerString);
}

async function stage(id) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/.test(id)) throw Error("Use a fresh build name.");
  const build = path.join(base, id);
  mkdirSync(build);
  const dist = path.join(build, "frontend");
  const fingerprint = sourceDigest();
  const original = process.env;
  const env = buildEnvironment(original);
  for (const key of ["SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "PATHEXT", "ComSpec"])
    if (original[key]) env[key] = original[key];
  process.env = env;
  const vite = await import("vite");
  await vite.build({ envDir: false, build: { outDir: dist, emptyOutDir: false } });
  const pkg = require("../package.json");
  const meta = { productName: preview.name };
  for (const key of ["name", "version", "description", "author", "main", "license", "type", "dependencies"])
    if (pkg[key]) meta[key] = pkg[key];
  const common = snapshot([
    ...files(dist, "dist/"),
    ...["electron", "server", "src/lib"].flatMap(dir => files(path.join(root, dir), dir + "/")),
    ...["LICENSE", "THIRD_PARTY_NOTICES.md"].map(file => [file, path.join(root, file)]),
    ["package.json", Buffer.from(JSON.stringify(meta))],
  ]);
  for (const file of ["mac-checklist.html", "build/mac-preview.plist", "LICENSE", "THIRD_PARTY_NOTICES.md", "electron/icon.png"])
    writeFileSync(path.join(build, path.basename(file)), common.get(file) ?? readFileSync(path.join(root, file)));
  if (sourceDigest() !== fingerprint) throw Error("Source changed during renderer build. Use a fresh build ID.");
  const deps = new Map();
  const native = JSON.parse(readFileSync(path.join(base, "native/hashes.json"), "utf8"));
  for (const arch of archs) deps.set(arch, production(arch, native));
  const merged = new Map(deps.get("x64"));
  for (const [name, file] of deps.get("arm64")) {
    if (!merged.has(name)) merged.set(name, file);
    else if (!merged.get(name).equals(file)) throw Error("Arch conflict " + name);
    else deps.get("arm64").set(name, merged.get(name));
  }
  deps.set("universal", merged);
  const headers = {};
  for (const [arch, tree] of deps)
    headers[arch] = await writeArchive(build, arch, new Map([...common, ...tree]));
  const { minimumSystemVersion, category, extendInfo } = config.mac;
  const electron = require("../node_modules/electron/package.json").version;
  const data = { version, preview, electron, minimumSystemVersion, category, extendInfo, headers, vosk: VOSK_EN, fingerprint };
  writeFileSync(path.join(build, "stage.json"), JSON.stringify(data, null, 2) + "\n");
  console.log("Prepared all targets in", id);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.chdir(root);
  await stage(process.argv[2] || preview.revision);
}
