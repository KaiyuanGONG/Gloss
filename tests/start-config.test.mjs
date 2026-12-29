import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { desktopPorts, localPort, runningLocalPort } from "../server/local-port.mjs";

const script = fileURLToPath(new URL("../scripts/start-config.mjs", import.meta.url));

test("Windows Desktop keeps a stable private origin beyond both excluded default ports", () => {
  assert.deepEqual(desktopPorts(3210, "win32"), [3210, 3219, 23219, 33219, 43219, 0]);
  assert.deepEqual(desktopPorts(0, "win32"), [0]);
  assert.deepEqual(desktopPorts(3410, "win32"), [3410, 3219, 0]);
  assert.deepEqual(desktopPorts(3210, "linux"), [3210, 3219, 0]);
});

test("Windows skips excluded ranges, reuses Gloss, and never opens an unrelated service", async () => {
  const tried = [];
  const options = {
    platform: "win32",
    probe: async port => {
      tried.push(port);
      return port === 3210 ? "EACCES" : "EADDRINUSE";
    },
    isGloss: async port => port === 33210,
  };
  assert.equal(await localPort(3210, options), 33210);
  assert.deepEqual(tried, [3210, 23210, 33210]);
  assert.equal(await runningLocalPort(3210, options), 33210);
  assert.equal(await runningLocalPort(3210, { ...options, probe: async () => null }), null);
  assert.equal(await runningLocalPort(3210, { ...options, isGloss: async () => false }), null);
  assert.equal(await runningLocalPort(0, { ...options, isGloss: async () => true }), null);
  assert.equal(await localPort(3210, { ...options, probe: async () => null }), 3210);
  assert.equal(await localPort(3210, { ...options, probe: async p => p === 3210 ? "EACCES" : null }), 23210);
  await assert.rejects(localPort(3210, { ...options, isGloss: async () => false }), /PORT in .env/);
});

test("port selection respects custom ports, non-Windows launchers and unexpected failures", async () => {
  const probe = async () => { throw new Error("unexpected bind failure"); };
  assert.equal(await localPort(3211, { platform: "win32", probe }), 3211);
  assert.equal(await localPort(3210, { platform: "linux", probe }), 3210);
  assert.equal(await localPort(3210, { platform: "darwin", probe }), 3210);
  await assert.rejects(localPort(3210, { platform: "win32", probe }), /unexpected bind failure/);
});

test("the launcher reads the server's port and identifies a changed dependency lockfile", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "gloss-start-config-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.PORT;
  writeFileSync(path.join(cwd, ".env"), 'PORT="3211" # custom port\n');
  const lock = path.join(cwd, "package-lock.json");
  writeFileSync(lock, "initial lockfile");

  const initial = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });
  assert.equal(initial.status, 0, initial.stderr);
  assert.match(initial.stdout, /^3211 [a-f0-9]{64}\s*$/);

  writeFileSync(lock, "updated lockfile");
  const updated = spawnSync(process.execPath, [script], { cwd, env: { ...env, PORT: "3212" }, encoding: "utf8" });
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(updated.stdout, /^3212 [a-f0-9]{64}\s*$/);
  assert.notEqual(initial.stdout.trim().split(" ")[1], updated.stdout.trim().split(" ")[1]);
});

test("a source archive without Git builds utilities from the app and never from meeting data", async t => {
  const { build } = await import("vite");
  const { default: tailwind } = await import("@tailwindcss/vite");
  const root = mkdtempSync(path.join(tmpdir(), "gloss-source-css-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "data", "release"]) mkdirSync(path.join(root, dir));
  // Keep the real source directives, resolving Tailwind without installing
  // dependencies in the temporary project. Animation rules are unrelated.
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
    .replace('"tailwindcss"', '"./tailwind.css"').replace('@import "tw-animate-css";', "");
  writeFileSync(path.join(root, "src/styles.css"), css);
  writeFileSync(path.join(root, "src/tailwind.css"), readFileSync(new URL(import.meta.resolve("tailwindcss/index.css"))));
  writeFileSync(path.join(root, "index.html"), '<link rel="stylesheet" href="/src/styles.css"><div class="h-[76977px]"></div>');
  writeFileSync(path.join(root, "src/App.tsx"), '<div className="w-[62983px]" />');
  writeFileSync(path.join(root, "data/notes.md"), "w-[87309px]");
  writeFileSync(path.join(root, "release/old.js"), 'const old = "w-[61723px]";');
  const result = await build({ root, configFile: false, logLevel: "silent", plugins: [tailwind()], build: { write: false } });
  const sheet = result.output.find(asset => asset.fileName.endsWith(".css")).source;
  assert.match(sheet, /76977px/);
  assert.match(sheet, /62983px/);
  assert.doesNotMatch(sheet, /87309px|61723px/);
});

test("the launcher reuses its build until a source, public asset, imported fixture or output changes", t => {
  const cwd = mkdtempSync(path.join(tmpdir(), "gloss-start-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const buildScript = fileURLToPath(new URL("../scripts/start-build.mjs", import.meta.url));
  const put = (name, value) => {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), value);
  };
  put("package.json", JSON.stringify({ scripts: { build: "node build.mjs" } }));
  put("build.mjs", `import fs from 'node:fs';
    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/index.html', 'Gloss');
    fs.writeFileSync('dist/app.js', 'bundle');
    fs.appendFileSync('runs', '1');`);
  const run = () => {
    const result = spawnSync(process.execPath, [buildScript], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(path.join(cwd, "runs"), "utf8").length;
  };
  assert.equal(run(), 1);
  assert.equal(run(), 1);
  put("src/main.tsx", "export {};");
  assert.equal(run(), 2);
  put("public/worklet.js", "audio");
  assert.equal(run(), 3);
  put("scripts/fixtures/readme-meeting.zh.json", "{}");
  assert.equal(run(), 4);
  put("dist/app.js", "broken"); // Even when the replacement has the same size.
  assert.equal(run(), 5);
  assert.equal(run(), 5);
});

test("a release-number change reuses the verified install, a missing or changed dependency calls npm ci", t => {
  const cwd = mkdtempSync(path.join(tmpdir(), "gloss-start-deps-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const lock = {
    name: "gloss-local", version: "1.1.0", lockfileVersion: 3,
    packages: {
      "": { version: "1.1.0" },
      "node_modules/vite": { version: "7.0.0", integrity: "test-digest" },
      "node_modules/required": { version: "1.0.0", integrity: "required-digest" },
    },
  };
  const put = (name, value) => writeFileSync(path.join(cwd, name), value);
  const updateLock = version => {
    lock.version = lock.packages[""].version = version;
    const raw = JSON.stringify(lock, null, 2) + "\n";
    put("package-lock.json", raw);
    return createHash("sha256").update(raw).digest("hex");
  };
  mkdirSync(path.join(cwd, "node_modules/vite/bin"), { recursive: true });
  put("node_modules/vite/bin/vite.js", "");
  const installed = () => put("node_modules/vite/package.json", JSON.stringify({ version: "7.0.0" }));
  installed();
  mkdirSync(path.join(cwd, "node_modules/required"));
  put("node_modules/required/package.json", JSON.stringify({ version: "1.0.0" }));
  const tree = { version: "1.1.0", packages: { ...lock.packages } };
  delete tree.packages[""];
  const recordTree = () => put("node_modules/.package-lock.json", JSON.stringify(tree));
  recordTree();
  put("node_modules/.gloss-lock-sha256", updateLock("1.1.0"));
  // The fake npm exits before touching node_modules, so failed installs must
  // leave the last successful hash intact. No registry access in this test.
  writeFileSync(path.join(cwd, process.platform === "win32" ? "npm.cmd" : "npm"),
    process.platform === "win32" ? "@exit /b 31\r\n" : "#!/bin/sh\nexit 31\n", { mode: 0o755 });
  const env = { ...process.env, PATH: cwd + path.delimiter + process.env.PATH, PORT: "3212" };
  const ensure = () => spawnSync(process.execPath, [script, "--ensure-dependencies"], { cwd, env, encoding: "utf8" });
  for (const version of ["1.1.1", "1.1.2", "1.2.0"]) {
    const expected = updateLock(version);
    assert.equal(ensure().status, 0);
    assert.equal(readFileSync(path.join(cwd, "node_modules/.gloss-lock-sha256"), "utf8").trim(), expected);
  }
  updateLock("1.2.1");
  rmSync(path.join(cwd, "node_modules/vite/package.json"));
  assert.equal(ensure().status, 31);
  installed();
  delete tree.packages["node_modules/required"];
  recordTree();
  assert.equal(ensure().status, 31);
  tree.packages["node_modules/required"] = lock.packages["node_modules/required"];
  recordTree();
  lock.packages["node_modules/vite"].integrity = "another-digest";
  updateLock("1.2.1");
  assert.equal(ensure().status, 31);
});
