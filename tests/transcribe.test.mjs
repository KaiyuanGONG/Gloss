import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";

// Cloud speech recognition end to end through the local server: the route
// that computer audio and the cloud microphone use. The provider is mocked.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-transcribe-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";

const { createApp } = await import("../server/app.mjs");
const { compatTranscribe } = await import("../server/openai-compat.mjs");
const { transcribeAudio } = await import("../server/llm.mjs");
const { transcribe } = await import("../server/openrouter.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
const upstream = [];
let transcriptReply;
test.beforeEach((t) => {
  upstream.length = 0;
  transcriptReply = { text: " 我们下周开始试点。 " };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = String(url);
    if (u.startsWith(base)) return nativeFetch(url, options);
    upstream.push({ url: u, body: typeof options?.body === "string" ? JSON.parse(options.body) : null });
    if (u.endsWith("/audio/transcriptions")) return Response.json(transcriptReply);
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
const AUDIO = Buffer.from(encodeWav(new Float32Array(24_000), 16_000)).toString("base64");

test("an audio segment is transcribed by the configured model", async () => {
  await json("/api/config", "PUT", { meetingLang: "en", targetLang: "zh" });
  const res = await json("/api/transcribe", "POST", { audioBase64: AUDIO });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.text, "我们下周开始试点。");
  assert.equal(body.seconds, 1.5, "The recorded clip duration is available even when the service omits usage.");
  assert.equal(Object.hasOwn(body, "cost"), false);
  assert.equal(upstream.length, 1);
  assert.match(upstream[0].url, /^https:\/\/openrouter\.ai\/api\/v1\/audio\/transcriptions$/);
  assert.equal(upstream[0].body.model, "nvidia/parakeet-tdt-0.6b-v3");
  assert.equal(upstream[0].body.language, "en");
});

test("OpenRouter's reported seconds and dollar cost reach the transcription caller", async () => {
  transcriptReply = { text: "The test.", usage: { seconds: 1.55, cost: 0.00021, total_tokens: 32 } };
  const response = await json("/api/transcribe", "POST", { audioBase64: AUDIO });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.seconds, 1.55);
  assert.equal(result.cost, 0.00021);
  assert.ok(Number.isFinite(result.totalMs) && result.totalMs >= 0);
});

test("A compatible service can report a zero cost or omit its price, using verbose duration or the transmitted WAV", async () => {
  const provider = { name: "Fixture", baseUrl: "https://fixture.invalid/v1", key: "dummy" };
  const transcribe = () => compatTranscribe(provider, AUDIO, "whisper-1");
  transcriptReply = { text: "Meeting.", usage: { cost: 0 }, duration: 1.48 };
  const reported = await transcribe();
  assert.equal(reported.cost, 0);
  assert.equal(reported.seconds, 1.48);
  assert.ok(Number.isFinite(reported.totalMs));
  for (const cost of [undefined, null, -1, "0.01"]) {
    transcriptReply = { text: "Meeting.", usage: { cost, seconds: -1 } };
    const result = await transcribe();
    assert.equal(Object.hasOwn(result, "cost"), false);
    assert.equal(result.seconds, 1.5);
  }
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

test("Qwen audio requests wait for the previous upload to finish", async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.model, "qwen/qwen3-asr-0.6b");
    if (++attempts === 1) {
      started.resolve();
      await release.promise;
    }
    return Response.json({ text: "音频已转写。" });
  });
  const ref = "openrouter::nvidia/parakeet-tdt-0.6b-v3";
  const both = Promise.all([
    transcribeAudio(AUDIO, ref, undefined, "zh"),
    transcribeAudio(AUDIO, ref, undefined, "zh"),
  ]);
  try {
    await Promise.race([started.promise, both]);
    assert.equal(attempts, 1);
  } finally {
    release.resolve();
  }
  assert.deepEqual((await both).map(result => result.text), ["音频已转写。", "音频已转写。"]);
  assert.equal(attempts, 2);
});

test("An exhausted gateway retry remains a temporary budget error in the desktop app", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({
    error: { code: "OPENROUTER_IN_FLIGHT_BUDGET", retryAfterSeconds: 3 },
  }, { status: 402, headers: { "Retry-After": "3" } }));
  const provider = { id: "gloss-invite", baseUrl: "https://fixture.invalid/v1", key: "fake",
    inviteExpiresAt: "2030-01-01T00:00:00Z" };
  await assert.rejects(() => transcribe(provider, AUDIO, "qwen/qwen3-asr-0.6b"), {
    status: 402, kind: "provider", message: "OpenRouter 的临时请求额度已占满，请在 3 秒后重试。",
  });
  assert.equal(upstream.mock.callCount(), 1);
});

test("audio that is not base64 is refused before any provider call", async () => {
  const res = await json("/api/transcribe", "POST", { audioBase64: "not audio!" });
  assert.equal(res.status >= 400, true);
  assert.match((await res.json()).error, /无效的音频数据/);
  assert.equal(upstream.length, 0);
});

test("A mixed English/French meeting sends both hints to its invite and a single explicit language stays compatible", async () => {
  const { saveProviders, saveProviderKey } = await import("../server/config.mjs");
  const invite = { id: "speech-invite", name: "Trial", kind: "openrouter", baseUrl: "https://trial.example/v1",
    inviteExpiresAt: new Date(Date.now() + 60_000).toISOString(), defaults: { stt: "gpt-transcribe", chat: "fixture" } };
  saveProviders([invite], { inviteService: invite.id, meetingLang: "en-fr" });
  saveProviderKey(invite.id, "fixture-lease-key");
  assert.equal((await json("/api/transcribe", "POST", { audioBase64: AUDIO })).status, 200);
  assert.deepEqual(upstream.at(-1).body.languages, ["en", "fr"]);
  assert.equal(upstream.at(-1).body.language, undefined);
  assert.equal((await json("/api/transcribe", "POST", { audioBase64: AUDIO, languages: ["fr"] })).status, 200);
  assert.equal(upstream.at(-1).body.language, "fr");
  assert.equal(upstream.at(-1).body.languages, undefined);
});
