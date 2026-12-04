// Prewarm the gateway's writable state, or copy a verified archive for electron-builder.
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVoskCache, VOSK_EN, voskDirectory } from "../server/vosk-model.mjs";

const args = process.argv.slice(2);
const gateway = args.includes("--gateway"), pack = args.includes("--package");
const sourceAt = args.indexOf("--source");
const sourceFile = sourceAt < 0 ? null : args[sourceAt + 1];
const flags = args.filter((_v, i) => i !== sourceAt + 1 || sourceAt < 0);
if (flags.some(v => !["--gateway", "--package", "--source"].includes(v)) || (sourceAt >= 0 && (!sourceFile || sourceFile.startsWith("--"))) || (gateway && pack))
  throw Error("Usage: node scripts/prepare-vosk.mjs [--gateway | --package] [--source path-to-official.zip]");
const cache = createVoskCache({ dir: voskDirectory({ gateway }), sourceFile });
const file = await cache.ensure();
if (pack) {
  const resources = fileURLToPath(new URL("../output/desktop-models/asr-preview/", import.meta.url));
  await mkdir(resources, { recursive: true });
  await copyFile(file, path.join(resources, VOSK_EN.name));
}
console.log("Verified " + VOSK_EN.name + " (" + VOSK_EN.size + " bytes, SHA-256 " + VOSK_EN.sha256 + ").");
