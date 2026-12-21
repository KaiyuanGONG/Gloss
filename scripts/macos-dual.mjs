// Private previews on Windows x64 + WSL. Cached/offline unless explicitly
// invoked with --prepare. Never calls a publishing CLI or a signing service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, createReadStream, createWriteStream, existsSync,
  mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { VOSK_EN } from "../server/vosk-model.mjs";
import { preview, root, version } from "./macos-config.mjs";
import { sourceDigest } from "./macos-stage.mjs";

const require = createRequire(import.meta.url);
const { values } = parseArgs({ options: {
  prepare: { type: "boolean" }, id: { type: "string" }, distro: { type: "string", default: "Ubuntu-24.04" },
} });
assert.equal(process.platform, "win32", "For a native Mac build use npm run app:dist:mac");
assert.equal(process.arch, "x64");
const id = values.id || preview.revision + "-" + new Date().toISOString().replace(/\D/g, "").slice(0, 14);
assert.match(id, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/);
assert.match(values.distro, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
const base = path.join(root, "output", "mac-dual");
const inputs = path.join(base, "inputs");
const build = path.join(base, id);
const ready = path.join(root, preview.out, version + "-" + id);
const node = process.execPath;
const run = (program, args, options = {}) => execFileSync(program, args, {
  cwd: root, stdio: "inherit", windowsHide: true, ...options,
});
const checksums = require("../node_modules/electron/checksums.json");
const electron = require("../node_modules/electron/package.json").version;
const lock = require("../package-lock.json").packages;
assert.equal(lock["node_modules/electron"].version, electron);
const wsl = ["--distribution", values.distro, "--cd", root.replace(/[\\/]$/, ""), "--exec",
  "/usr/bin/env", "-i", "HOME=/tmp", "LANG=C.UTF-8", "PATH=/usr/bin:/bin", "/usr/bin/python3", "-I"];
async function hash(file) {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest("hex");
}
async function cached(name, url, expected) {
  assert.match(expected, /^[a-f0-9]{64}$/);
  const target = path.join(inputs, name);
  if (!existsSync(target)) {
    assert.ok(values.prepare, "Missing " + name + ". Prepare dependencies with --prepare.");
    const temp = target + "." + randomUUID() + ".part";
    console.log("Downloading public build input", name);
    const response = await fetch(url, { signal: AbortSignal.timeout(720000) });
    assert.ok(response.ok && response.url.startsWith("https:") && response.body, "Download failed: " + name);
    await pipeline(response.body, createWriteStream(temp, { flags: "wx" }));
    assert.equal(await hash(temp), expected, name);
    renameSync(temp, target);
  } else assert.equal(await hash(target), expected, name);
  return target;
}

async function prepare() {
  mkdirSync(inputs, { recursive: true });
  const signer = "apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz";
  await cached(signer, "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/" + signer,
    "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002");
  await cached(VOSK_EN.name, VOSK_EN.url, VOSK_EN.sha256);
  const downloadElectron = platform => {
    const name = "electron-v" + electron + "-" + platform + ".zip";
    return cached(name, "https://github.com/electron/electron/releases/download/v" + electron + "/" + name, checksums[name]);
  };
  for (const arch of ["x64", "arm64"]) {
    await downloadElectron("darwin-" + arch);
    const cwd = path.join(base, "deps", arch);
    if (!existsSync(path.join(cwd, "node_modules"))) {
      assert.ok(values.prepare && process.env.npm_execpath, "Run npm run app:preview:mac -- --prepare first");
      mkdirSync(cwd, { recursive: true });
      for (const file of ["package.json", "package-lock.json"]) copyFileSync(path.join(root, file), path.join(cwd, file));
      run(node, [process.env.npm_execpath, "ci", "--ignore-scripts", "--include=optional", "--omit=dev",
        "--os=darwin", "--cpu=" + arch, "--no-fund", "--no-audit", "--prefer-offline"], { cwd });
    }
    assert.ok(readFileSync(path.join(cwd, "package-lock.json")).equals(readFileSync(path.join(root, "package-lock.json"))),
      "Refresh cached dependencies in a new build workspace after changing the lockfile");
  }
  const windows = path.join(base, "Windows-electron");
  if (!existsSync(path.join(windows, "electron.exe"))) {
    const zip = await downloadElectron("win32-x64");
    assert.ok(!existsSync(windows), "Windows runtime folder already exists");
    run("python.exe", ["-I", "-m", "zipfile", "-e", zip, windows]);
  }
}

assert.ok(!existsSync(build) && !existsSync(ready), "Use a fresh build ID");
const fingerprint = sourceDigest();
run("wsl.exe", [...wsl, "-c", "import sys,pathlib; assert sys.version_info >= (3,11) and pathlib.Path('scripts/macos-package.py').is_file()"]);
await prepare();
run("wsl.exe", [...wsl, "scripts/macos-package.py", "natives"]);
run(node, ["scripts/macos-stage.mjs", id]);
run(node, ["scripts/macos-runtime-check.cjs", id]);
run("wsl.exe", [...wsl, "scripts/macos-package.py", "zip", "--build", id]);
const targets = ["universal", "x64", "arm64"];
const archives = targets.map(cpu => path.join(build, ["Gloss-Preview", version, preview.revision, cpu].join("-") + ".zip"));
const output = run("python.exe", ["-I", "scripts/macos-verify.py", ...archives], {
  stdio: ["ignore", "pipe", "inherit"], encoding: "utf8",
});
const reports = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(reports.length, 3);
const staged = JSON.parse(readFileSync(path.join(build, "stage.json"), "utf8"));
assert.equal(staged.fingerprint, fingerprint, "Build inputs changed before staging");
assert.equal(sourceDigest(), fingerprint, "Build inputs changed while packaging. Use a fresh build ID.");
assert.match(reports[0].commonSHA256, /^[a-f0-9]{64}$/);
for (const [i, report] of reports.entries()) {
  assert.equal(report.name, path.basename(archives[i]));
  assert.equal(report.commonSHA256, reports[0].commonSHA256, "The ZIPs contain different app code");
  assert.equal(report.asarHeaderSHA256, staged.headers[targets[i]], "The ZIP differs from the tested ASAR");
}
const receipts = [];
for (const [i, source] of archives.entries()) {
  const file = path.basename(source);
  const folder = i === 0 ? "SEND" : "Alternatives";
  const dest = path.join(ready, folder, file);
  const { name, sha256 } = reports[i];
  assert.equal(name, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(source, dest, constants.COPYFILE_EXCL);
  assert.equal(await hash(dest), sha256);
  console.log("Verified", folder, file, sha256);
  receipts.push(sha256 + "  " + folder + "/" + file);
}
writeFileSync(path.join(ready, "SHA256SUMS.txt"), receipts.join("\n") + "\n", { flag: "wx" });
writeFileSync(path.join(ready, "verification.json"), JSON.stringify({
  version, revision: preview.revision, electron, nativeMacLaunch: "pending", appleNotarized: false,
  inputSHA256: fingerprint,
  signature: "ad-hoc", windowsElectronAsar: "passed", archives: reports,
}, null, 2) + "\n", { flag: "wx" });
console.log("Private real-device test candidate only. Send one ZIP from", path.join(ready, "SEND"));
