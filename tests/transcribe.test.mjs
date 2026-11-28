import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Cloud speech recognition end to end through the local server: the route
// that computer audio and the cloud microphone use. The provider is mocked.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-transcribe-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";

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
    upstream.push({ url: u, body: typeof options?.body === "string" ? JSON.parse(options.body) : null });
    if (u.endsWith("/audio/transcriptions")) return Response.json({ text: " 我们下周开始试点。 " });
    throw new Error(`unexpected upstream call: ${u}`);
  });
});
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const json = (url, method, body) =>
  nativeFetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const AUDIO = Buffer.from("RIFF0000WAVEfmt ").toString("base64");

test("an audio segment is transcribed by the configured model", async () => {
  await json("/api/config", "PUT", { meetingLang: "en", targetLang: "zh" });
  const res = await json("/api/transcribe", "POST", { audioBase64: AUDIO });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.text, "我们下周开始试点。");
  assert.equal(upstream.length, 1);
  assert.match(upstream[0].url, /^https:\/\/openrouter\.ai\/api\/v1\/audio\/transcriptions$/);
  assert.equal(upstream[0].body.model, "nvidia/parakeet-tdt-0.6b-v3");
  assert.equal(upstream[0].body.language, "en");
});

test("a Chinese meeting translated into Chinese is still transcribed", async () => {
  await json("/api/config", "PUT", { meetingLang: "zh", targetLang: "zh" });
  const res = await json("/api/transcribe", "POST", { audioBase64: AUDIO });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.text, "我们下周开始试点。");
  // Parakeet has no Chinese, so the server picks a model that does.
  assert.equal(upstream[0].body.model, "qwen/qwen3-asr-0.6b");
  assert.equal(upstream[0].body.language, "zh");
});

test("audio that is not base64 is refused before any provider call", async () => {
  const res = await json("/api/transcribe", "POST", { audioBase64: "not audio!" });
  assert.equal(res.status >= 400, true);
  assert.match((await res.json()).error, /无效的音频数据/);
  assert.equal(upstream.length, 0);
});
