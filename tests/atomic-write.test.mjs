import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-atomic-write-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { writeAtomic } = await import("../server/config.mjs");
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("writeAtomic retries transient Windows EPERM/EBUSY renames with backoff and succeeds", () => {
  const target = path.join(dir, "session.json");
  const sleeps = [];
  let attempts = 0;
  writeAtomic(target, '{"ok":1}', {
    write: writeFileSync,
    unlink: unlinkSync,
    sleep: (ms) => sleeps.push(ms),
    rename: (tmp, dest) => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("locked"), { code: "EPERM" });
      if (attempts === 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      renameSync(tmp, dest);
    },
  });
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [15, 30]);
  assert.equal(readFileSync(target, "utf8"), '{"ok":1}');
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});

test("writeAtomic unlinks temp file and rethrows after 5 persistent EPERM failures", () => {
  const target = path.join(dir, "persistent.json");
  const sleeps = [];
  let attempts = 0;
  assert.throws(() => writeAtomic(target, '{"ok":0}', {
    write: writeFileSync,
    unlink: unlinkSync,
    sleep: (ms) => sleeps.push(ms),
    rename: () => {
      attempts++;
      throw Object.assign(new Error("still locked"), { code: "EPERM" });
    },
  }), { code: "EPERM" });
  assert.equal(attempts, 5);
  assert.deepEqual(sleeps, [15, 30, 45, 60]);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});

test("writeAtomic fails immediately without retrying on non-retryable error and cleans up temp file", () => {
  const target = path.join(dir, "nonretry.json");
  const sleeps = [];
  let attempts = 0;
  assert.throws(() => writeAtomic(target, '{"ok":0}', {
    write: writeFileSync,
    unlink: unlinkSync,
    sleep: (ms) => sleeps.push(ms),
    rename: () => {
      attempts++;
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  }), { code: "ENOENT" });
  assert.equal(attempts, 1);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});

test("rapid sequential writeAtomic calls leave only the target file with the latest payload", () => {
  const target = path.join(dir, "rapid.json");
  for (let i = 0; i < 20; i++) writeAtomic(target, JSON.stringify({ seq: i }));
  assert.equal(readFileSync(target, "utf8"), JSON.stringify({ seq: 19 }));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("rapid.json") && f.endsWith(".tmp")), []);
});
