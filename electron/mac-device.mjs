import { execFile } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

// Never guess the host from a browser UA. Safari and Chromium often identify
// Apple Silicon as Intel and report 10.15 on much newer versions of macOS.
export function deviceInfo(version, arch, translated) {
  const os = /^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/.test(version) ? version : null;
  const [major, minor] = os ? os.split(".").map(Number) : [];
  return {
    os, arch: ["arm64", "x64"].includes(arch) ? arch : null,
    translated: arch === "x64" && translated === true,
    audio: !os ? "unknown" : major > 14 || (major === 14 && minor >= 2) ? "test" : "limited",
  };
}

export async function probeLibraries(resources, execute = run) {
  const temp = await mkdtemp(path.join(tmpdir(), "gloss-preview-check-"));
  try {
    const script = path.join(resources, "app.asar.unpacked", "electron", "mac-probe.cjs");
    // A native load failure (including a signal) must not terminate the app.
    const { stdout } = await execute(process.execPath, [script], {
      env: { ELECTRON_RUN_AS_NODE: "1", PATH: "/usr/bin:/bin", HOME: temp, TMPDIR: temp },
      cwd: temp, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 4096,
    });
    const data = JSON.parse(stdout);
    if (typeof data.sherpa !== "boolean" || typeof data.canvas !== "boolean") return null;
    return { sherpa: data.sherpa, canvas: data.canvas };
  } catch {
    return null;
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
