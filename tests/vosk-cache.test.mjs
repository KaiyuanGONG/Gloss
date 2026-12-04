import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { attachVoskRoutes, createVoskCache, VOSK_EN } from "../server/vosk-model.mjs";

const bytes = Buffer.from("PK-model-for-testing");
const model = { name: VOSK_EN.name, url: VOSK_EN.url, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "gloss-vosk-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("cold concurrent callers share a verified download, and a fresh server reuses the hot cache offline", async t => {
  const dir = await fixture(t);
  let calls = 0;
  const cache = createVoskCache({ dir, model, async fetcher() { calls++; return new Response(bytes); } });
  const [a, b] = await Promise.all([cache.ensure(), cache.ensure()]);
  assert.equal(a, b); assert.equal(calls, 1);
  assert.deepEqual(await readFile(a), bytes);
  assert.deepEqual(cache.status(), { phase: "ready", received: bytes.length, total: bytes.length });
  const offline = createVoskCache({ dir, model, fetcher: () => { throw Error("offline"); } });
  assert.equal(await offline.ensure(), a);
  assert.deepEqual(await readdir(dir), [model.name]);
});

test("bad hashes, truncated archives and interrupted downloads never become published models", async t => {
  const dir = await fixture(t);
  let fail = "hash";
  const mirror = "https://mirror.example.invalid/models/english.zip";
  const cache = createVoskCache({ dir, model, url: mirror, fetcher: async url => {
    assert.equal(url, mirror);
    if (fail === "network") throw Error("offline");
    if (fail === "truncate") return new Response(bytes.slice(0, -1));
    if (fail === "hash") return new Response(Buffer.alloc(bytes.length));
    return new Response(bytes);
  } });
  for (const reason of ["hash", "truncate", "network"]) {
    fail = reason;
    await assert.rejects(cache.ensure());
    assert.equal(cache.status().phase, "error");
    assert.deepEqual(await readdir(dir), []);
  }
  await writeFile(path.join(dir, model.name), Buffer.alloc(bytes.length)); // existing corrupt archive, correct size
  fail = "";
  const file = await cache.ensure();
  assert.deepEqual(await readFile(file), bytes);
});

test("a verified desktop bundle is served directly, including legacy requests, byte ranges and cache status", async t => {
  const dir = await fixture(t);
  const bundled = path.join(dir, "bundled.zip");
  await writeFile(bundled, bytes);
  const cache = createVoskCache({ dir: path.join(dir, "cold-cache"), model, bundled, fetcher() { throw Error("offline"); } });
  const app = express();
  for (const prefix of ["/asr-preview", "/v1/web/asr-preview"]) attachVoskRoutes(app, prefix, cache);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = "http://127.0.0.1:" + server.address().port;
  for (const prefix of ["/asr-preview", "/v1/web/asr-preview"]) {
    const r = await fetch(origin + prefix + "/en-us-0.15.tar.gz");
    assert.ok(r.redirected); assert.equal(r.status, 200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
    const chunk = await fetch(origin + prefix + "/" + model.name, { headers: { Range: "bytes=0-1" } });
    assert.equal(chunk.status, 206); assert.equal((await chunk.text()), "PK");
    const status = await (await fetch(origin + prefix + "/status")).json();
    assert.equal(status.phase, "ready");
  }
});
