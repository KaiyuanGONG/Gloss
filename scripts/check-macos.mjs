import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import config, { preview, root, version } from "./macos-config.mjs";
import { VOSK_EN } from "../server/vosk-model.mjs";

export function macHost() {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    throw Error("Use native Intel or Apple Silicon Node on macOS 13 or newer.");
  if (process.arch === "x64" && spawnSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], { encoding: "utf8" }).stdout?.trim() === "1")
    throw Error("Use a native arm64 terminal and Node on Apple Silicon.");
  const version = execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" });
  assert(Number(version.split(".")[0]) >= 13, "macOS 13 or newer is required.");
}

export function checkInfo(info) {
  assert.equal(info.CFBundleIdentifier, preview.id);
  assert.equal(info.CFBundleExecutable, preview.name);
  assert.equal(info.CFBundleShortVersionString, version);
  assert.equal(info.LSMinimumSystemVersion, config.mac.minimumSystemVersion);
  for (const key of ["NSMicrophoneUsageDescription", "NSScreenCaptureUsageDescription", "NSAudioCaptureUsageDescription"])
    assert(typeof info[key] === "string" && info[key].trim(), "Missing permission text: " + key);
}

// No inherited API keys, app settings, model directories, or Electron launch overrides.
export function smokeEnvironment(dir) {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, TMPDIR: dir,
    GLOSS_MAC_SMOKE: "1", GLOSS_HIDE_WINDOWS: "1",
    GLOSS_DATA_DIR: path.join(dir, "data"),
    GLOSS_LIBRARY_DIR: path.join(dir, "library"),
    GLOSS_DOCUMENTS_DIR: path.join(dir, "documents"),
  };
}

export function macOutput(arch) {
  if (arch !== "arm64" && arch !== "x64") throw Error("Unsupported architecture");
  return path.join(root, preview.out, arch === "x64" ? "mac" : "mac-arm64", preview.name + ".app");
}

export function checkPreview(app = macOutput(process.arch)) {
  const contents = path.resolve(app, "Contents");
  const resources = path.join(contents, "Resources");
  const executable = path.join(contents, "MacOS", preview.name);
  const info = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(contents, "Info.plist")]);
  checkInfo(JSON.parse(info.toString()));
  const archs = execFileSync("/usr/bin/lipo", ["-archs", executable], { encoding: "utf8" }).trim().split(/\s+/);
  assert(archs.includes(process.arch === "x64" ? "x86_64" : "arm64"), "App does not include this CPU.");
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", path.resolve(app)]);
  const signature = spawnSync("/usr/bin/codesign", ["--display", "--verbose=4", path.resolve(app)], { encoding: "utf8" });
  assert.equal(signature.status, 0);
  assert.match(signature.stderr, /Signature=adhoc/);
  const zip = path.join(resources, "asr-preview", VOSK_EN.name);
  assert.equal(statSync(zip).size, VOSK_EN.size);
  assert.equal(createHash("sha256").update(readFileSync(zip)).digest("hex"), VOSK_EN.sha256);
  for (const file of ["local-voice-worker.mjs", "ocr-local-worker.mjs", "ocr-local-text.mjs"])
    assert(statSync(path.join(resources, "app.asar.unpacked", "server", file)).isFile());

  const dir = mkdtempSync(path.join(tmpdir(), "gloss-mac-smoke-"));
  try {
    const env = smokeEnvironment(dir);
    const profile = path.join(dir, "profile");
    for (const folder of [profile, env.GLOSS_DATA_DIR, env.GLOSS_LIBRARY_DIR, env.GLOSS_DOCUMENTS_DIR]) mkdirSync(folder);
    const result = spawnSync(executable, ["--user-data-dir=" + profile], {
      env, cwd: dir, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL",
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || !result.stdout.split(/\r?\n/).includes("GLOSS_MAC_SMOKE_OK"))
      throw Error(`Gloss Preview failed its isolated startup check (${result.signal || result.status}).\n${result.stderr.slice(-1500)}`);
    console.log(`Gloss Preview passed the ${process.arch} bundle and startup checks. Test capture permissions and model inference on the Mac.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  macHost();
  checkPreview(process.argv[2]);
}
