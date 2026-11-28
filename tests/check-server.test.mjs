import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The check that keeps a call to a never-imported function out of the server.
const checker = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-server.mjs");
const dir = mkdtempSync(path.join(tmpdir(), "gloss-check-server-test-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

function run(name, source) {
  const file = path.join(dir, name);
  writeFileSync(file, source);
  return spawnSync(process.execPath, [checker, file], { encoding: "utf8" });
}

test("a call to a name that was never imported fails the check", () => {
  const result = run(
    "undefined-name.mjs",
    'import { readFileSync } from "node:fs";\nexport const read = (file) => transcribeAudio(readFileSync(file));\n',
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /undefined-name\.mjs:2:\d+ .*transcribeAudio/);
});

test("an import that the module does not export fails the check", () => {
  const result = run("missing-export.mjs", 'import { noSuchExport } from "node:fs";\nexport default noSuchExport;\n');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /noSuchExport/);
});

test("a file that only uses what it imports passes", () => {
  const result = run("fine.mjs", 'import { readFileSync } from "node:fs";\nexport const read = (file) => readFileSync(file, "utf8");\n');
  assert.equal(result.status, 0, result.stderr);
});
