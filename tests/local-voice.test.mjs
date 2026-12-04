import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import express from "express";
import { createVoiceCache, voiceModel } from "../server/local-voice-cache.mjs";
const root = await mkdtemp(path.join(tmpdir(), "gloss-local-voice-test-"));
process.env.GLOSS_DATA_DIR = root;
const { attachLocalVoice, spellLatinForMandarin } = await import("../server/local-voice.mjs");
test.after(() => rm(root, { recursive: true, force: true }));

test("the verified voice pack extracts only required files, supports concurrent prepare and repairs corrupt files offline", async () => {
  const contents = Buffer.from("test model");
  const source = path.join(root, "fixture", voiceModel);
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "model.onnx"), contents);
  await writeFile(path.join(source, "unrelated.dat"), "do not extract");
  const archive = path.join(root, "fixture.tar");
  execFileSync("tar", ["-cf", archive, "-C", path.dirname(source), voiceModel]);
  const body = await readFile(archive);
  const hash = data => createHash("sha256").update(data).digest("hex");
  const model = { name: "test.tar", size: body.length, sha256: hash(body), url: "https://example.test/voice" };
  const directory = path.join(root, "cache", voiceModel);
  const files = [["model.onnx", contents.length, hash(contents)]];
  let fetches = 0;
  const options = { directory, files, model, fetcher: async () => {
    assert.equal(++fetches, 1, "an intact verified archive can repair the model offline");
    return new Response(body);
  } };
  const cache = createVoiceCache(options);
  assert.equal(await cache.check(), false);
  const first = cache.ensure();
  assert.equal(cache.ensure(), first);
  await first;
  assert.equal(await cache.check(), true);
  assert.deepEqual(cache.status(), { ready: true, downloading: false, bytes: body.length, total: body.length });
  await assert.rejects(() => stat(path.join(directory, "unrelated.dat")), { code: "ENOENT" });
  const offline = createVoiceCache(options);
  assert.equal(await offline.check(), true);
  await writeFile(path.join(directory, "model.onnx"), Buffer.alloc(contents.length));
  assert.equal(await offline.check(), false);
  await offline.ensure();
  assert.deepEqual(await readFile(path.join(directory, "model.onnx")), contents);
  const bad = createVoiceCache({ directory: path.join(root, "bad", voiceModel), files, model,
    fetcher: async () => new Response(Buffer.alloc(body.length)) });
  await assert.rejects(bad.ensure(), /checksum/i);
  assert.equal(await bad.check(), false);
});

test("status, explicit preparation, and Chinese speech stay separate and report safe failures", async t => {
  const app = express(); app.use(express.json());
  let canDownload = false, downloaded = false, attempts = 0;
  let wake;
  const requests = [];
  const cache = {
    directory: root, check: async () => downloaded,
    status: () => ({ ready: downloaded, downloading: false, bytes: 0, total: 12 }),
    async ensure() {
      attempts++;
      await new Promise(resolve => { wake = resolve; });
      if (!canDownload) throw Error("secret upstream message");
      downloaded = true;
    },
  };
  const engine = { async warm() {}, async speak(input) { requests.push(input); return Buffer.from("RIFF"); }, stop() {} };
  attachLocalVoice(app, { available: true, cache, engine });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const url = "http://127.0.0.1:" + server.address().port + "/api/local-voice/";
  const post = (route, input = {}) => fetch(url + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const input = { text: "会议 API B31。", lang: "zh", gender: "male", rate: 1.1 };
  assert.equal((await (await fetch(url + "status")).json()).ready, false);
  assert.equal((await post("speak", input)).status, 503);
  assert.equal(attempts, 0);
  assert.equal((await post("prepare")).status, 202);
  assert.equal((await post("prepare")).status, 202);
  assert.equal(attempts, 1);
  wake(); await tick();
  assert.doesNotMatch((await (await fetch(url + "status")).json()).error, /secret/);
  canDownload = true;
  await post("prepare"); wake(); await tick();
  assert.equal((await (await fetch(url + "status")).json()).ready, true);
  for (const invalid of [{ text: "字".repeat(481) }, { rate: 0.1 }, { gender: "unknown" }, { lang: "en" }])
    assert.equal((await post("speak", { ...input, ...invalid })).status, 400);
  const response = await post("speak", input);
  assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "audio/wav");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(requests, [{ text: "会议 诶 皮 艾  比 31。", gender: "male", rate: 1.1 }]);
  assert.equal(spellLatinForMandarin("中译 15000"), "中译 15000");
});
