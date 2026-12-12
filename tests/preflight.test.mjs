import { listenSafe } from "./fixtures/loopback.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The check before listening starts: keys and the model list, nothing paid.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-preflight-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
// An explicit empty value also prevents the developer's .env from supplying
// a real provider while this fixture checks the unconfigured-client flow.
for (const name of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) process.env[name] = "";

const { createApp } = await import("../server/app.mjs");
const app = createApp();
const server = await listenSafe(app);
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

const send = (method) => (url, body) =>
  nativeFetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const put = send("PUT"),
  post = send("POST");
const preflight = async (headers) => (await nativeFetch(`${base}/api/preflight`, { headers })).json();
const KEY = "sk-or-test-0000000000000000abcd";

test("No service: speech recognition is not ready, and the fix is to add one", async () => {
  const result = await preflight();
  assert.deepEqual([result.ok, result.fix], [false, "keys"]);
  assert.match(result.reason, /都不能听写.*添加一个能听写的服务/);
  assert.match((await preflight({ "X-Gloss-Lang": "en" })).reason, /None of your AI services can transcribe/);
  assert.equal(upstream.length, 0);
});

test("With a service that transcribes it is ready; only the model list was asked for", async () => {
  await put("/api/config", { speechPipeline: "v1" });
  const created = await post("/api/providers", {
    preset: "openrouter",
    kind: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    key: KEY,
    defaults: { chat: "google/gemini-3.5-flash-lite", stt: "nvidia/parakeet-tdt-0.6b-v3" },
  });
  assert.equal(created.status, 200, await created.clone().text());
  const result = await preflight();
  assert.deepEqual([result.ok, result.engine, result.model, result.service], [true, "cloud", "nvidia/parakeet-tdt-0.6b-v3", "OpenRouter"]);
  assert.ok(upstream.every((call) => call.method === "GET" && /\/models(\?|$)/.test(call.url)), JSON.stringify(upstream));
});

test("A Chinese meeting is checked against the model that will actually hear it", async () => {
  await put("/api/config", { meetingLang: "zh" });
  assert.equal((await preflight()).model, "qwen/qwen3-asr-0.6b");
  await put("/api/config", { meetingLang: "en" });
});

test("A model the service does not list fails with the model settings as the fix", async () => {
  await put("/api/config", { roles: { stt: "openrouter::openai/whisper-gone" } });
  const result = await preflight();
  assert.deepEqual([result.ok, result.fix], [false, "models"]);
  assert.match(result.reason, /openai\/whisper-gone/);
  assert.match((await preflight({ "X-Gloss-Lang": "en" })).reason, /The speech model openai\/whisper-gone is not among/);
});

test("A service without its key is named; one that cannot transcribe too; privacy mode needs nothing from the cloud", async () => {
  await post("/api/providers", { kind: "openai", name: "Relay", baseUrl: "https://relay.example/v1", defaults: { chat: "m", stt: "whisper-1" } });
  await put("/api/config", { roles: { stt: "relay::whisper-1" } });
  const missing = await preflight();
  assert.deepEqual([missing.ok, missing.fix], [false, "keys"]);
  assert.match(missing.reason, /听写用的是「Relay」，但它的密钥或地址还没填/);
  await post("/api/providers", { preset: "anthropic", kind: "anthropic", name: "Anthropic", key: "sk-ant-test-000000000000000wxyz", defaults: { chat: "claude-sonnet-5-5" } });
  await put("/api/config", { roles: { stt: "anthropic::claude-sonnet-5-5" } });
  const silent = await preflight();
  assert.deepEqual([silent.ok, silent.fix], [false, "models"]);
  assert.match(silent.reason, /「Anthropic」不提供语音识别/);
  await put("/api/config", { privacy: true });
  assert.deepEqual(await preflight(), { ok: true, engine: "local" });
});
