import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { deviceInfo, probeLibraries } from "../electron/mac-device.mjs";
import { macFile, snapshot } from "../scripts/macos-stage.mjs";

test("ASAR header and payload passes use a common snapshot across all CPUs", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-asar-snapshot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "sample.mjs");
  writeFileSync(file, "export const test = 1;");
  const input = [["sample.mjs", file]];
  const copy = snapshot(input);
  writeFileSync(file, "export const test = 2345;");
  assert.equal(copy.get("sample.mjs").toString(), "export const test = 1;");
  assert.throws(() => snapshot([...input, ...input]), /Duplicate input/);
});

test("Mac preview classifies the native OS and CPU without trusting Safari or Chromium's UA", () => {
  for (const [os, audio] of [["13.7.8", "limited"], ["14.1", "limited"], ["14.2", "test"], ["14.10.1", "test"], ["15.0", "test"], ["26.2.1", "test"]]) {
    for (const arch of ["x64", "arm64"]) assert.deepEqual(deviceInfo(os, arch, false), { os, arch, audio, translated: false });
  }
  assert.equal(deviceInfo("15.2", "x64", true).translated, true);
  assert.equal(deviceInfo("15.2", "arm64", true).translated, false);
  assert.deepEqual(deviceInfo("unknown private path", "wrong", true),
    { os: null, arch: null, translated: false, audio: "unknown" });
});

test("Mac native check has no inherited data, secrets, or native error text", async () => {
  let scratch;
  const result = await probeLibraries("Preview Resources", async (bin, [script], opts) => {
    scratch = opts.cwd;
    assert.equal(bin, process.execPath);
    assert.deepEqual(Object.keys(opts.env).sort(), ["ELECTRON_RUN_AS_NODE", "HOME", "PATH", "TMPDIR"]);
    assert.equal(opts.env.HOME, scratch);
    assert.equal(opts.env.TMPDIR, scratch);
    assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
    assert.ok(opts.timeout <= 15000);
    assert.equal(script, path.join("Preview Resources", "app.asar.unpacked", "electron", "mac-probe.cjs"));
    return { stdout: JSON.stringify({ canvas: false, sherpa: true, extra: "private" }) };
  });
  assert.equal(existsSync(scratch), false);
  assert.deepEqual(result, { sherpa: true, canvas: false });
  for (const stdout of ["garbled", '{"sherpa":"not a boolean","canvas":true}', "{}"])
    assert.equal(await probeLibraries("", async () => ({ stdout })), null);
  assert.equal(await probeLibraries("", async () => { throw Error("private runtime path"); }), null);
});

test("portable Mac packaging follows shared app filters and excludes dev, state and gateway artifacts", () => {
  for (const file of [
    "server/app.mjs", "server/redeem-invite.mjs", "server/invite-status.mjs",
    "server/companion.mjs", "server/companion-tls.mjs", "server/companion-ui/styles.css",
    "src/lib/answer-policy.mjs", "src/lib/shortcut-config.mjs",
    "dist/assets/mac-device-check-123.js", "electron/mac-probe.cjs",
    "src/lib/speech/align.mjs", "node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node",
    "node_modules/onnxruntime-web/dist/ort.node.min.mjs", "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
    "node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node",
  ]) assert.equal(macFile(file), true, file);
  for (const file of [
    "server/invite-gateway.mjs", "server/invite-admin-ui/index.html", "server/invite-web/live-preview.mjs",
    "server/invite-mainland.mjs", "server/invite-realtime.mjs", "server/invite-deep-answer.mjs",
    "node_modules/onnxruntime-web/dist/ort.all.js", "node_modules/paddleocr/src/index.ts",
    "node_modules/service/.env", "node_modules/.package-lock.json", "data/settings.json", "dist/.env",
    "server/dev.pem", "dist/../settings.json", "release/app.exe",
  ]) assert.equal(macFile(file), false, file);
});
