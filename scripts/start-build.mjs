import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const stamp = path.join("dist", ".gloss-build-sha256");
// Include fixtures imported by src/lib/sample-meeting.ts and assets Vite copies.
const inputs = [
  "package.json", "package-lock.json", "index.html", "vite.config.ts", "tsconfig.json",
  "src", "public", "scripts/fixtures",
];

function fingerprint(paths) {
  const hash = createHash("sha256");
  function add(file) {
    if (file === stamp || !existsSync(file)) return;
    if (statSync(file).isDirectory()) {
      for (const entry of readdirSync(file).sort()) add(path.join(file, entry));
    } else {
      const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
      hash.update(file.replaceAll(path.sep, "/") + "\0" + digest + "\n");
    }
  }
  for (const file of paths) add(file);
  return hash.digest("hex");
}

const source = fingerprint(inputs);
const entry = path.join("dist", "index.html");
if (existsSync(entry) && existsSync(stamp)) {
  const [recordedSource, recordedDist] = readFileSync(stamp, "utf8").trim().split(" ");
  if (source === recordedSource && fingerprint(["dist"]) === recordedDist) {
    console.log("Using the current Gloss build.");
    process.exit(0);
  }
}

// Use the project's normal build script, including any lifecycle hooks.
const build = spawnSync("npm run build", { shell: true, stdio: "inherit" });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
if (!existsSync(entry)) throw new Error("The build did not produce dist/index.html.");
writeFileSync(stamp, `${source} ${fingerprint(["dist"])}\n`);
