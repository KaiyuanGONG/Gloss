import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { buildEnvironment, previewOptions } from "../scripts/build-macos.mjs";
import { checkInfo, macOutput, smokeEnvironment } from "../scripts/check-macos.mjs";
import config, { adHocOptions, preview, root } from "../scripts/macos-config.mjs";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

test("Mac preview app, guide, ZIP verifier and tester instructions identify the same build", () => {
  const { revision } = preview;
  const label = revision.toUpperCase();
  const read = file => readFileSync(path.join(root, file), "utf8");
  assert.match(revision, /^r[1-9]\d*$/);
  const guide = read("mac-checklist.html");
  assert.ok(guide.includes("Gloss Preview · " + pkg.version + " " + label));
  assert.ok(guide.includes("Gloss " + pkg.version.replaceAll(".", "\\.") + "-" + revision + " \\| CPU="));
  const screen = read("src/components/app/mac-device-check.tsx");
  assert.ok(screen.includes('__APP_VERSION__ + "-' + revision + '"'));
  assert.ok(screen.includes("{__APP_VERSION__} · " + label));
  assert.ok(read("scripts/macos-verify.py").includes("-" + revision + "-(x64|arm64|universal)"));
  assert.ok(read("scripts/macos-package.py").includes('"--build", default="' + revision + '"'));
  const docs = read("docs/macos-preview.md");
  assert.ok(docs.includes("SEND/Gloss-Preview-" + pkg.version + "-" + revision + "-universal.zip"));
  assert.ok(docs.includes("macos-recording.soak.mjs " + label));
});

for (const arch of ["x64", "arm64"]) test("Mac preview validates isolated builder inputs for " + arch, async t => {
  // Builder writes multiple chunks directly to stdout, interleaving with
  // Node's test IPC on Windows. Keep errors and the actual validation intact.
  t.mock.method(require("builder-util").log, "info", () => {});
  const { Arch, Packager, Platform } = require("electron-builder");
  const opts = previewOptions(arch);
  assert.equal(opts.publish, "never");
  assert.deepEqual([...opts.targets.keys()], [Platform.MAC]);
  assert.deepEqual([...opts.targets.get(Platform.MAC)], [[Arch[arch], ["dmg"]]]);
  assert.equal(path.basename(path.dirname(macOutput(arch))), arch === "x64" ? "mac" : "mac-arm64");
  assert.throws(() => previewOptions("ia32"));
  const packager = new Packager(opts);
  // Resolves and validates configuration only, even when running on Windows.
  await packager.validateConfig();
  const actual = packager.config;
  assert.notEqual(actual.appId, pkg.build.appId);
  assert.notEqual(actual.productName, pkg.build.productName);
  assert.equal(packager.metadata.productName, preview.name);
  assert.equal(actual.directories.output, "release/mac-preview");
  assert.equal(actual.mac.identity, null);
  assert.equal(actual.mac.notarize, false);
  assert.equal(actual.mac.minimumSystemVersion, "13.0.0");
  assert.equal(actual.dmg.sign, false);
  assert.equal(typeof actual.afterPack, "function");
  assert.deepEqual(actual.files.filter(f => f.to === "dist").map(f => f.from), ["output/mac-preview/frontend"]);
  assert.ok(actual.files.some(f => f.filter?.includes("src/lib/speech/**/*.mjs")));
  assert.ok(actual.files.some(f => f.filter?.includes("!server/invite-mainland.mjs")));
  assert.ok(actual.files.some(f => f.filter?.includes("!server/invite-realtime.mjs")));
  assert.deepEqual(actual.extraResources.filter(f => f.to === "asr-preview").map(f => f.from), ["output/mac-preview/asr-preview"]);
  assert.ok(actual.extraResources.some(f => f.from === "output/mac-preview/frontend/frontend-licenses.md"));
  assert.ok(actual.asarUnpack.includes("node_modules/sherpa-onnx-darwin-*/**"));
  assert.ok(actual.asarUnpack.includes("electron/mac-probe.cjs"));
  for (const rule of pkg.build.asarUnpack) assert.ok(actual.asarUnpack.includes(rule), rule);
  assert.equal(pkg.build.directories.output, "release");
  assert.match(pkg.scripts["app:dist"], /electron-builder --win$/);
});

test("Mac preview signs locally without Keychain discovery, provisioning, or timestamps", () => {
  const opts = adHocOptions("Gloss Preview.app");
  assert.equal(opts.identity, "-");
  assert.equal(opts.identityValidation, false);
  assert.equal(opts.preEmbedProvisioningProfile, false);
  assert.equal(opts.preAutoEntitlements, false);
  const options = opts.optionsForFile();
  assert.equal(options.timestamp, "none");
  assert.equal(options.hardenedRuntime, true);
  const entitlements = readFileSync(options.entitlements, "utf8");
  for (const key of ["cs.allow-jit", "cs.disable-library-validation", "device.audio-input"])
    assert.ok(entitlements.includes("<key>com.apple.security." + key + "</key>"));
  assert.doesNotMatch(entitlements, /allow-unsigned-executable-memory|device\.camera/);
});

test("Mac checker rejects unexpected apps, stale versions and missing capture descriptions", () => {
  const info = {
    CFBundleIdentifier: preview.id, CFBundleExecutable: preview.name, CFBundleShortVersionString: pkg.version,
    LSMinimumSystemVersion: config.mac.minimumSystemVersion, ...config.mac.extendInfo,
  };
  checkInfo(info);
  for (const key of Object.keys(info))
    assert.throws(() => checkInfo({ ...info, [key]: "" }), assert.AssertionError, key);
});

test("Mac build and smoke isolate inherited credentials and app data", () => {
  const env = buildEnvironment({
    PATH: "/bin", CSC_LINK: "unused", APPLE_ID: "unused", GH_TOKEN: "unused",
    VITE_WEB_ONLY: "1", GLOSS_DATA_DIR: "unused", NODE_OPTIONS: "unused",
  });
  assert.deepEqual(env, { PATH: "/bin", CSC_IDENTITY_AUTO_DISCOVERY: "false" });
  const dir = path.join(root, "example smoke root");
  const smoke = smokeEnvironment(dir);
  assert.equal(smoke.GLOSS_MAC_SMOKE, "1");
  assert.equal(smoke.GLOSS_HIDE_WINDOWS, "1");
  assert.equal(smoke.HOME, dir);
  assert.equal(smoke.TMPDIR, dir);
  assert.equal(smoke.GLOSS_DATA_DIR, path.join(dir, "data"));
  assert.equal(smoke.GLOSS_LIBRARY_DIR, path.join(dir, "library"));
  assert.equal(smoke.GLOSS_DOCUMENTS_DIR, path.join(dir, "documents"));
});
