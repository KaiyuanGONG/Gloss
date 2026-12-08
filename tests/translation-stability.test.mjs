import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import {
  autoLanguageHints,
  dominantScript,
  recentStableLanguages,
  scriptCounts,
  shouldDropForeignScriptClip,
} from "../src/lib/speech-script-guard.mjs";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-translation-stability-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";

const { createApp } = await import("../server/app.mjs");
const { translateStream } = await import("../server/translation.mjs");
const { saveProviders, saveProviderKey, settings } = await import("../server/config.mjs");

const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;

test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (url, method, body) =>
  nativeFetch(base + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const AUDIO = Buffer.from(encodeWav(new Float32Array(24_000), 16_000)).toString("base64");

function sseReply(content) {
  const packets = [
    { choices: [{ delta: { content } }] },
    { choices: [{ finish_reason: "stop", delta: {} }] },
  ];
  return new Response(
    packets.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

test("Dual-runtime translation prompts instruct models to use preceding speaker tags without copying them", async (t) => {
  const preceding = "[Marc] Could we push the launch?\nCurrent speaker: [Me]";
  let serverMessages;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith(base)) return nativeFetch(url, options);
    serverMessages = JSON.parse(options.body).messages;
    return sseReply("当然，周五没问题。");
  });

  await translateStream({
    input: "Yes, Friday works.",
    preceding,
    model: "openrouter::test/model",
    send() {},
  });
  assert.match(serverMessages[0].content, /speaker tags/i);
  assert.match(serverMessages[0].content, /same-speaker continuation/i);
  assert.match(serverMessages[0].content, /do not copy speaker tags/i);
  assert.equal(serverMessages[0].content.includes("[Marc]"), false);
  assert.equal(JSON.parse(serverMessages[1].content).preceding_speech, preceding);

  // Web runtime parity
  let webMessages;
  const db = createMemoryStorage();
  const runtime = createWebRuntime({
    db,
    fetch: async (_url, init) => {
      webMessages = JSON.parse(init.body).messages;
      return sseReply("当然，周五没问题。");
    },
  });
  const cfgRes = await runtime.request("/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Test",
      kind: "openai",
      baseUrl: "https://models.example/v1",
      key: "mock-key",
      defaults: { chat: "test-chat" },
    }),
  });
  assert.equal(cfgRes.status, 200);
  const trRes = await runtime.request("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Yes, Friday works.", source: "en", target: "zh", preceding }),
  });
  assert.equal(trRes.status, 200);
  await trRes.text();
  assert.match(webMessages[0].content, /speaker tags/i);
  assert.match(webMessages[0].content, /same-speaker continuation/i);
  assert.match(webMessages[0].content, /do not copy speaker tags/i);
  assert.equal(webMessages[0].content.includes("[Marc]"), false);
  assert.equal(JSON.parse(webMessages[1].content).preceding_speech, preceding);
});

test("recentStableLanguages and autoLanguageHints build ordered <=4 candidate hints and avoid locking single-language auto STT", () => {
  const utterances = [
    { lang: "auto" },
    { lang: "en-fr" },
    { lang: "en" },
    { lang: "fr" },
    { lang: "en" },
    { lang: "fr" },
    { lang: "en" },
    { lang: "de" },
  ];
  assert.deepEqual(recentStableLanguages(utterances), ["en", "fr"]);
  assert.deepEqual(recentStableLanguages([{ lang: "en" }]), []);

  // Priority: recent > understood > targetLang, deduped and capped at 4
  assert.deepEqual(
    autoLanguageHints({
      recentLanguages: ["fr", "en"],
      understood: ["en", "de", "ja", "ko"],
      targetLang: "zh",
    }),
    ["fr", "en", "de", "ja"],
  );

  // Single candidate (< 2) returns [] so single-language STT models stay auto-detecting
  assert.deepEqual(autoLanguageHints({ recentLanguages: [], understood: [], targetLang: "zh" }), []);
  assert.deepEqual(autoLanguageHints({ recentLanguages: ["zh"], understood: ["zh"], targetLang: "zh" }), []);
});

test("Dual-runtime /api/transcribe derives auto language hints and respects explicit overrides & model compatibility", async (t) => {
  const upstreamCalls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = String(url);
    if (u.startsWith(base)) return nativeFetch(url, options);
    upstreamCalls.push({ url: u, body: typeof options?.body === "string" ? JSON.parse(options.body) : null });
    return Response.json({ text: "Bonjour tout le monde." });
  });

  // 1. Invite gateway supports languages[]
  const baseProviders = settings({ raw: true }).providers;
  const invite = {
    id: "auto-invite",
    name: "Trial",
    kind: "openrouter",
    baseUrl: "https://trial.example/v1",
    inviteExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    defaults: { stt: "gpt-transcribe", chat: "fixture" },
  };
  saveProviders([...baseProviders, invite], {
    inviteService: invite.id,
    meetingLang: "auto",
    targetLang: "zh",
    understood: ["en"],
  });
  saveProviderKey(invite.id, "fixture-lease-key");

  assert.equal(
    (await json("/api/transcribe", "POST", { audioBase64: AUDIO, recentLanguages: ["fr"] })).status,
    200,
  );
  assert.deepEqual(upstreamCalls.at(-1).body.languages, ["fr", "en", "zh"]);
  assert.equal(upstreamCalls.at(-1).body.language, undefined);

  // Single candidate in auto mode -> stays unpinned (neither languages nor language)
  await json("/api/config", "PUT", { meetingLang: "auto", targetLang: "zh", understood: [] });
  assert.equal((await json("/api/transcribe", "POST", { audioBase64: AUDIO })).status, 200);
  assert.equal(upstreamCalls.at(-1).body.languages, undefined);
  assert.equal(upstreamCalls.at(-1).body.language, undefined);

  // Explicit language / languages override auto hints
  await json("/api/config", "PUT", { meetingLang: "auto", targetLang: "zh", understood: ["en"] });
  assert.equal((await json("/api/transcribe", "POST", { audioBase64: AUDIO, language: "es" })).status, 200);
  assert.equal(upstreamCalls.at(-1).body.language, "es");
  assert.equal(upstreamCalls.at(-1).body.languages, undefined);

  // 2. Non-invite OpenRouter model without languages[] support stays compatible (omits languages[])
  saveProviders(baseProviders, { inviteService: null, meetingLang: "auto", targetLang: "zh", understood: ["en"] });
  assert.equal(
    (await json("/api/transcribe", "POST", { audioBase64: AUDIO, recentLanguages: ["fr"] })).status,
    200,
  );
  assert.equal(upstreamCalls.at(-1).body.languages, undefined);
  assert.equal(upstreamCalls.at(-1).body.language, undefined);

  // 3. Web runtime parity (invite gateway + gpt-transcribe OpenAI-compat)
  const gateway = "https://gateway.example/v1";
  const inviteCode = "glinv_" + "b".repeat(32);
  const webUpstream = [];
  const runtime = createWebRuntime({
    db: createMemoryStorage(),
    gateway,
    location: { href: `https://app.meetgloss.com/?ui=en#invite=${inviteCode}` },
    history: { replaceState() {} },
    fetch: async (url, init) => {
      const u = String(url);
      if (u === gateway + "/invites/redeem") {
        return Response.json({
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          defaults: { chat: "trial-chat", vision: "trial-vision", stt: "trial-stt" },
          profile: "default",
          sources: {},
          deepChoices: [],
        });
      }
      if (u === gateway + "/audio/transcriptions") {
        webUpstream.push(JSON.parse(init.body));
        return Response.json({ text: "Salut." });
      }
      throw new Error(`Unexpected URL: ${u}`);
    },
  });
  assert.equal((await runtime.request("/api/config")).status, 200);
  await runtime.request("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ meetingLang: "auto", targetLang: "zh", understood: ["en"] }),
  });
  const webRes = await runtime.request("/api/transcribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioBase64: AUDIO, recentLanguages: ["fr"] }),
  });
  assert.equal(webRes.status, 200);
  assert.deepEqual(webUpstream.at(-1).languages, ["fr", "en", "zh"]);
  assert.equal(webUpstream.at(-1).language, undefined);

  // OpenAI-compatible gpt-transcribe in web runtime sends languages[] form fields
  const formFields = [];
  const compatRuntime = createWebRuntime({
    db: createMemoryStorage(),
    fetch: async (_url, init) => {
      formFields.push([...init.body.entries()].filter(([k]) => k === "languages[]" || k === "language"));
      return Response.json({ text: "Hello." });
    },
  });
  await compatRuntime.request("/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "OpenAI",
      kind: "openai",
      baseUrl: "https://api.example/v1",
      key: "test-key",
      defaults: { stt: "gpt-transcribe", chat: "gpt-4.1-mini" },
    }),
  });
  await compatRuntime.request("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ meetingLang: "auto", targetLang: "zh", understood: ["en"] }),
  });
  const compatRes = await compatRuntime.request("/api/transcribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioBase64: AUDIO, recentLanguages: ["fr"] }),
  });
  assert.equal(compatRes.status, 200);
  assert.deepEqual(formFields.at(-1), [["languages[]", "fr"], ["languages[]", "en"], ["languages[]", "zh"]]);
});

test("shouldDropForeignScriptClip drops short foreign-script hallucinations after stable context while allowing real switches", () => {
  assert.equal(dominantScript("مرحبا بكم"), "arabic");
  assert.equal(scriptCounts("Hello 世界").counts.han, 2);

  const latinHistory = [
    { en: "Good morning everyone, let's start.", lang: "en" },
    { en: "First item is the Q4 budget.", lang: "en" },
    { en: "Please review the attached sheet.", lang: "en" },
  ];

  // Drops < 1.2s Arabic, Thai, Cyrillic hallucinations after >= 3 Latin rows
  for (const text of ["مرحبا بكم", "ขอบคุณครับ", "Привет"]) {
    assert.equal(
      shouldDropForeignScriptClip({
        text,
        durationSec: 0.9,
        utterances: latinHistory,
        meetingLang: "auto",
        targetLang: "zh",
        understood: ["en"],
      }),
      true,
      text,
    );
  }

  // Drops < 1.2s Arabic after >= 3 Chinese rows
  const hanHistory = [
    { en: "大家早上好，我们开始吧。", lang: "zh" },
    { en: "第一个议题是第四季度预算。", lang: "zh" },
    { en: "请大家看下表格。", lang: "zh" },
  ];
  assert.equal(
    shouldDropForeignScriptClip({
      text: "مرحبا",
      durationSec: 0.7,
      utterances: hanHistory,
      meetingLang: "auto",
      targetLang: "zh",
      understood: ["en"],
    }),
    true,
  );

  // Drops < 1.2s Arabic after mixed EN/ZH utterances when both are configured
  const mixedEnZh = [
    { en: "Let's check the metrics.", lang: "en" },
    { en: "这周的数据有明显提升。", lang: "zh" },
    { en: "Yes, conversion is up 12 percent.", lang: "en" },
  ];
  assert.equal(
    shouldDropForeignScriptClip({
      text: "السلام عليكم",
      durationSec: 1.0,
      utterances: mixedEnZh,
      meetingLang: "auto",
      targetLang: "zh",
      understood: ["en"],
    }),
    true,
  );

  // Keeps >= 1.2s clip (genuine speech in another script), and once seen, keeps short follow-up
  assert.equal(
    shouldDropForeignScriptClip({
      text: "Привет всем участникам встречи",
      durationSec: 1.2,
      utterances: latinHistory,
      meetingLang: "auto",
      targetLang: "zh",
      understood: ["en"],
    }),
    false,
  );
  assert.equal(
    shouldDropForeignScriptClip({
      text: "Да",
      durationSec: 0.6,
      utterances: [...latinHistory, { en: "Привет всем участникам встречи", lang: "ru" }],
      meetingLang: "auto",
      targetLang: "zh",
      understood: ["en"],
    }),
    false,
  );

  // Keeps < 1.2s clip before 3 stable utterances exist
  assert.equal(
    shouldDropForeignScriptClip({
      text: "مرحبا",
      durationSec: 0.8,
      utterances: latinHistory.slice(0, 2),
      meetingLang: "auto",
      targetLang: "zh",
      understood: ["en"],
    }),
    false,
  );

  // Keeps < 1.2s clip when script matches targetLang or understood
  assert.equal(
    shouldDropForeignScriptClip({
      text: "Привет",
      durationSec: 0.8,
      utterances: latinHistory,
      meetingLang: "auto",
      targetLang: "ru",
      understood: ["en"],
    }),
    false,
  );
});
