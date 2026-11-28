import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The check before listening starts: keys and the model list, nothing paid.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-preflight-test-"));
process.env.GLOSS_DATA_DIR = dir;
for (const name of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) delete process.env[name];

const { createApp } = await import("../server/app.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
const upstream = [];
test.beforeEach((t) => {
  upstream.length = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = String(url);
    if (u.startsWith(base)) return nativeFetch(url, options);
    upstream.push({ url: u, method: options?.method ?? "GET" });
    if (u.includes("/models?output_modalities=transcription"))
      return Response.json({ data: [{ id: "nvidia/parakeet-tdt-0.6b-v3", name: "Parakeet" }, { id: "qwen/qwen3-asr-0.6b", name: "Qwen3 ASR" }] });
    if (u.endsWith("/models")) return Response.json({ data: [] });
    throw new Error(`unexpected upstream call: ${u}`);
  });
});
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const put = (url, body) =>
  nativeFetch(base + url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const preflight = async (headers) => (await nativeFetch(`${base}/api/preflight`, { headers })).json();
const KEY = "sk-or-test-0000000000000000abcd";

test("No key: speech recognition is not ready, and the fix is the key", async () => {
  const result = await preflight();
  assert.deepEqual([result.ok, result.fix, result.model], [false, "keys", "nvidia/parakeet-tdt-0.6b-v3"]);
  assert.match(result.reason, /OpenRouter.*密钥/);
  assert.match((await preflight({ "X-Gloss-Lang": "en" })).reason, /OpenRouter.*key is missing/);
  assert.equal(upstream.length, 0);
});

test("With a key and a listed model it is ready; only the model list was asked for", async () => {
  await put("/api/keys", { openrouter: KEY });
  const result = await preflight();
  assert.deepEqual([result.ok, result.engine, result.model], [true, "cloud", "nvidia/parakeet-tdt-0.6b-v3"]);
  assert.ok(upstream.every((call) => call.method === "GET" && /\/models(\?|$)/.test(call.url)), JSON.stringify(upstream));
});

test("A Chinese meeting is checked against the model that will actually hear it", async () => {
  await put("/api/config", { meetingLang: "zh" });
  assert.equal((await preflight()).model, "qwen/qwen3-asr-0.6b");
  await put("/api/config", { meetingLang: "en" });
});

test("A model the service does not list fails with the model settings as the fix", async () => {
  await put("/api/config", { sttModel: "openai/whisper-gone" });
  const result = await preflight();
  assert.deepEqual([result.ok, result.fix], [false, "models"]);
  assert.match(result.reason, /openai\/whisper-gone/);
  assert.match((await preflight({ "X-Gloss-Lang": "en" })).reason, /The speech model openai\/whisper-gone is not among/);
});

test("A custom speech model needs the custom endpoint; privacy mode needs nothing from the cloud", async () => {
  await put("/api/config", { sttModel: "custom/whisper-1" });
  const custom = await preflight();
  assert.deepEqual([custom.ok, custom.fix], [false, "keys"]);
  assert.match(custom.reason, /自定义接口/);
  await put("/api/config", { privacy: true });
  assert.deepEqual(await preflight(), { ok: true, engine: "local" });
});
