// Build for the host Mac. Never invoke the publishing CLI or read its .env file.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createVoskCache } from "../server/vosk-model.mjs";
import { frontend, models, root } from "./macos-config.mjs";
import { checkPreview, macHost } from "./check-macos.mjs";

const require = createRequire(import.meta.url);

export function previewOptions(arch = process.arch) {
  if (!["x64", "arm64"].includes(arch)) throw Error("Expected arm64 or x64.");
  const { Platform, Arch } = require("electron-builder");
  // A file config replaces package.build. Passing an object merges the two frontend
  // and model directories, which can include a stale Windows build in the preview.
  return {
    projectDir: root, config: "scripts/macos-config.mjs",
    targets: Platform.MAC.createTarget("dmg", Arch[arch]), publish: "never",
  };
}

export function buildEnvironment(source) {
  const env = { CSC_IDENTITY_AUTO_DISCOVERY: "false" };
  for (const key of ["PATH", "HOME", "USER", "TMPDIR", "LANG", "SHELL"]) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  macHost();
  process.chdir(root);
  // Only this short-lived build process is affected. No release credentials or PWA flags.
  process.env = buildEnvironment(process.env);
  for (const name of ["sherpa-onnx-darwin-" + process.arch, "@napi-rs/canvas-darwin-" + process.arch]) {
    try { require.resolve(name); }
    catch { throw Error(`Missing ${name}. Run npm ci --include=optional using native ${process.arch} Node on the Mac.`); }
  }
  const vite = await import("vite");
  await vite.build({ envDir: false, build: { outDir: frontend, emptyOutDir: true } });
  await createVoskCache({ dir: path.resolve(root, models) }).ensure();
  const { build } = require("electron-builder");
  await build(previewOptions());
  checkPreview();
}
