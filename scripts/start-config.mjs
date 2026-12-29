import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { localPort } from "../server/local-port.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`Install Node.js 22.12 or newer (found ${process.version}).`);
  process.exit(1);
}

if (existsSync(".env")) process.loadEnvFile(".env");
const port = Number(process.env.PORT || 3210);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("PORT must be an integer from 1 to 65535.");
  process.exit(1);
}

const hash = value => createHash("sha256").update(value).digest("hex");
const rawLock = readFileSync("package-lock.json", "utf8");
const lockHash = hash(rawLock);
if (!process.argv.includes("--ensure-dependencies")) {
  const selected = process.argv.includes("--launch") ? await localPort(port) : port;
  console.log(`${selected} ${lockHash}`);
  process.exit(0);
}

const stamp = path.join("node_modules", ".gloss-lock-sha256");
const versionStamp = path.join("node_modules", ".gloss-lock-version");
const installedHash = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";
if (installedHash === lockHash && existsSync("node_modules/vite/bin/vite.js")) process.exit(0);

function onlyAppVersionChanged() {
  if (!installedHash || !existsSync("node_modules/vite/bin/vite.js")) return false;
  try {
    const installed = JSON.parse(readFileSync("node_modules/.package-lock.json", "utf8"));
    const lock = JSON.parse(rawLock);
    const previousVersion = existsSync(versionStamp) ? readFileSync(versionStamp, "utf8").trim() : installed.version;
    if (!previousVersion || previousVersion === lock.version) return false;
    // Reconstruct the lockfile from the last successful install. A change to
    // any dependency, option or integrity value must still go through npm ci.
    lock.version = previousVersion;
    lock.packages[""].version = previousVersion;
    const previous = JSON.stringify(lock, null, 2) + "\n";
    if (hash(previous) !== installedHash && hash(previous.replaceAll("\n", "\r\n")) !== installedHash) return false;
    for (const [name, meta] of Object.entries(lock.packages)) {
      if (name && !meta.optional && !meta.devOptional && !installed.packages[name]) return false;
    }
    const entries = Object.entries(installed.packages);
    return entries.length > 0 && entries.every(([name, meta]) =>
      lock.packages[name]?.integrity === meta.integrity &&
      lock.packages[name]?.version === meta.version &&
      JSON.parse(readFileSync(path.join(name, "package.json"), "utf8")).version === meta.version);
  } catch {
    return false;
  }
}

if (onlyAppVersionChanged()) {
  console.log("The installed dependencies match this Gloss release.");
} else {
  const install = spawnSync("npm ci --no-audit --no-fund", { shell: true, stdio: "inherit" });
  if (install.error) throw install.error;
  if (install.status !== 0) process.exit(install.status ?? 1);
}
writeFileSync(versionStamp, JSON.parse(rawLock).version + "\n");
writeFileSync(stamp, lockHash + "\n");
