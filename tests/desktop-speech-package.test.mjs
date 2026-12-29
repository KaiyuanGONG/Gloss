import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("Desktop includes the server's shared speech modules, including nested engines", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { build } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const require = createRequire(import.meta.url);
  const { FileMatcher } = createRequire(require.resolve("electron-builder"))("app-builder-lib/out/fileMatcher.js");
  const matches = new FileMatcher(root, root, s => s, build.files.filter(rule => typeof rule === "string")).createFilter();
  const includes = relative => {
    const file = path.join(root, relative);
    return matches(file, statSync(file));
  };
  const speech = "src/lib/speech";
  const modules = readdirSync(path.join(root, speech), { recursive: true })
    .filter(file => file.endsWith(".mjs")).map(file => path.join(speech, file));
  assert.ok(modules.length > 0);
  assert.deepEqual(["server/app.mjs", "server/config.mjs", ...modules].filter(file => !includes(file)), []);
  for (const name of ["gateway", "mainland", "realtime", "route-health", "upstream-errors", "deep-answer"])
    assert.equal(includes(`server/invite-${name}.mjs`), false, name);
  for (const name of ["server/invite-status.mjs", "server/local-port.mjs", "src/lib/invite-models.mjs"])
    assert.equal(includes(name), true, name);
  assert.equal(includes("src/lib/speech/contracts.ts"), false);
});
