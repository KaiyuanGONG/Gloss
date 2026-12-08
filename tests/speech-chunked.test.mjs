import assert from "node:assert/strict";
import test from "node:test";

import { replayAudio } from "../scripts/bench/replay.mjs";
import { createSpeechBus, speechBus } from "../src/lib/speech/bus.mjs";
import { ChunkedEngine, encodePcm16Wav } from "../src/lib/speech/chunked-engine.mjs";
import { DEFAULT_USAGE_LIMITS_CHUNKED, DEFAULT_USAGE_LIMITS_DUAL } from "../src/lib/speech/defaults.mjs";
import {
  MAI_OPENROUTER_ENGINE_ID,
  buildMaiAzureDirectRequest,
  createMaiOpenRouterEngine,
  registerMaiOpenRouterEngine,
  resolveAzureDirectConfig,
} from "../src/lib/speech/engines/mai-openrouter.mjs";
import {
  OPENAI_BATCH_ENGINE_ID,
  createOpenAIBatchEngine,
  normalizeOrderedLanguages,
  sanitizeContext,
  sanitizeKeywords,
} from "../src/lib/speech/engines/openai-batch.mjs";
import {
  QWEN_ASR_06B_ENGINE_ID,
  QWEN_ASR_17B_ENGINE_ID,
  QWEN_ASR_ENGINE_ID,
  createQwenAsrEngine,
} from "../src/lib/speech/engines/qwen-asr.mjs";
import { filterSegmentDisplayText, stripFillers } from "../src/lib/speech/filler-filter.mjs";
import {
  checkHallucination,
  createHallucinationGuard,
  isForeignScriptHallucination,
  isRepetitionLoop,
  isShortHallucination,
} from "../src/lib/speech/hallucination-guard.mjs";
import { hasSpeechEngine, listSpeechEngines, registerSpeechEngine } from "../src/lib/speech/registry.mjs";
import { UsageGovernor, createUsageGovernor } from "../src/lib/speech/usage-governor.mjs";

const RATE = 16_000;
const FRAME_SAMPLES = 320; // 20 ms

function makeSpeechFrames(durationMs, startAt = 0, channel = "system", amplitude = 4000) {
  const totalFrames = Math.ceil(durationMs / 20);
  const frames = [];
  for (let i = 0; i < totalFrames; i++) {
    const samples = new Int16Array(FRAME_SAMPLES);
    for (let j = 0; j < FRAME_SAMPLES; j++) {
      const sampleIdx = i * FRAME_SAMPLES + j;
      samples[j] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * sampleIdx) / RATE));
    }
    frames.push({
      channel,
      at: startAt + i * 20,
      sampleRate: RATE,
      samples,
    });
  }
  return frames;
}

async function feedUtterance(engine, { startAt = 0, durationMs = 2000, channel = "system", reason = "pause" }) {
  engine.gate({ type: "speech-start", channel, at: startAt, prob: 0.92 });
  for (const frame of makeSpeechFrames(durationMs, startAt, channel)) {
    engine.push(frame);
  }
  engine.gate({ type: "speech-end", channel, at: startAt + durationMs, reason });
}

test("all three Track 3 STT adapters auto-register canonical IDs in registry", () => {
  const ids = listSpeechEngines();
  for (const expected of [
    MAI_OPENROUTER_ENGINE_ID,
    OPENAI_BATCH_ENGINE_ID,
    QWEN_ASR_ENGINE_ID,
    QWEN_ASR_06B_ENGINE_ID,
    QWEN_ASR_17B_ENGINE_ID,
  ]) {
    assert.equal(hasSpeechEngine(expected), true, `Missing registered engine: ${expected}`);
    assert.equal(ids.includes(expected), true);
  }
});

test("ChunkedEngine uploads once per speech-end with zero cumulative drafts and upload ratio <= 1.05x", async () => {
  const uploads = [];
  const events = [];
  const engine = new ChunkedEngine({
    id: "test:chunked",
    caps: {
      kind: "chunked",
      partials: true,
      wordTimes: false,
      diarization: false,
      languageHints: "single",
      keywords: 0,
      billing: "audio-seconds-sent",
    },
    async transcribe({ segmentId, wav, bytes, durationMs, isPreview }) {
      uploads.push({ segmentId, wavByteLength: wav.byteLength, bytes, durationMs, isPreview });
      return { text: `Utterance ${uploads.length}` };
    },
  });

  await engine.start(
    { meetingId: "mtg_1", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => events.push(e),
  );

  // Two segments under 8s (3.2s and 4.8s = 8.0s speech total).
  await feedUtterance(engine, { startAt: 0, durationMs: 3200 });
  await feedUtterance(engine, { startAt: 4000, durationMs: 4800 });
  await engine.stop("user");

  assert.equal(uploads.length, 2, "must upload exactly once per segment");
  assert.equal(uploads.every((u) => !u.isPreview), true);
  assert.equal(events.filter((e) => e.type === "partial").length, 0);

  const finals = events.filter((e) => e.type === "final");
  assert.equal(finals.length, 2);
  assert.equal(finals[0].source, "chunk");
  assert.equal(finals[1].source, "chunk");

  // Verify valid RIFF/WAVE header and exact audio duration.
  for (const u of uploads) {
    const view = new DataView(u.bytes.buffer, u.bytes.byteOffset, u.bytes.byteLength);
    assert.equal(String.fromCharCode(...u.bytes.subarray(0, 4)), "RIFF");
    assert.equal(String.fromCharCode(...u.bytes.subarray(8, 12)), "WAVE");
    assert.equal(view.getUint32(24, true), 16_000);
    assert.equal(u.wavByteLength, 44 + (u.durationMs / 1000) * 16_000 * 2);
  }

  const totalAudioMsSent = events
    .filter((e) => e.type === "usage")
    .reduce((sum, e) => sum + e.audioMsSent, 0);
  const uploadRatio = totalAudioMsSent / (3200 + 4800);
  assert.ok(uploadRatio <= 1.05, `Expected upload ratio <= 1.05, got ${uploadRatio}`);
});

test("ChunkedEngine sends at most 1 mid-segment preview (>8s) only without streaming peer and emits refine with streaming peer", async () => {
  // Case A: standalone (hasStreamingPeer = false), 14s segment -> max 1 partial + 1 chunk final.
  const standaloneCalls = [];
  const standaloneEvents = [];
  const standalone = new ChunkedEngine({
    id: "test:standalone",
    hasStreamingPeer: false,
    caps: { kind: "chunked", partials: true, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe({ isPreview, durationMs }) {
      standaloneCalls.push({ isPreview, durationMs });
      return { text: isPreview ? "Draft mid-segment preview" : "Complete fourteen second utterance." };
    },
  });

  await standalone.start(
    { meetingId: "mtg_long", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => standaloneEvents.push(e),
  );
  await feedUtterance(standalone, { startAt: 0, durationMs: 14_000 });
  await standalone.stop("user");

  assert.equal(standaloneCalls.filter((c) => c.isPreview).length, 1, "at most 1 preview for >8s segment");
  assert.equal(standaloneCalls.filter((c) => !c.isPreview).length, 1, "1 final upload on speech-end");
  const partials = standaloneEvents.filter((e) => e.type === "partial");
  const finals = standaloneEvents.filter((e) => e.type === "final");
  assert.equal(partials.length, 1);
  assert.equal(partials[0].rev, 1);
  assert.equal(partials[0].stableChars, 0);
  assert.equal(finals.length, 1);
  assert.equal(finals[0].rev, 2);
  assert.equal(finals[0].source, "chunk");

  // Case B: with streaming peer (hasStreamingPeer = true), 14s segment -> 0 partials, final source="refine".
  const peerCalls = [];
  const peerEvents = [];
  const refineEngine = new ChunkedEngine({
    id: "test:refine",
    hasStreamingPeer: true,
    caps: { kind: "chunked", partials: false, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe({ isPreview }) {
      peerCalls.push({ isPreview });
      return { text: "Refined utterance." };
    },
  });
  await refineEngine.start(
    { meetingId: "mtg_refine", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => peerEvents.push(e),
  );
  await feedUtterance(refineEngine, { startAt: 0, durationMs: 14_000 });
  await refineEngine.stop("user");

  assert.equal(peerCalls.length, 1);
  assert.equal(peerCalls[0].isPreview, false);
  assert.equal(peerEvents.filter((e) => e.type === "partial").length, 0);
  assert.equal(peerEvents.find((e) => e.type === "final")?.source, "refine");

  // Case C: late preview resolving AFTER final must never emit partial after final.
  const previewGate = Promise.withResolvers();
  const raceEvents = [];
  const raceEngine = new ChunkedEngine({
    id: "test:race",
    hasStreamingPeer: false,
    caps: { kind: "chunked", partials: true, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe({ isPreview }) {
      if (isPreview) {
        await previewGate.promise;
        return { text: "Stale preview" };
      }
      return { text: "Authoritative final." };
    },
  });
  await raceEngine.start(
    { meetingId: "mtg_race", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => raceEvents.push(e),
  );
  await feedUtterance(raceEngine, { startAt: 0, durationMs: 9_000 });
  const stopping = raceEngine.stop("user");
  await new Promise((r) => setTimeout(r, 20));
  previewGate.resolve();
  await stopping;
  assert.equal(raceEvents.filter((e) => e.type === "partial").length, 0);
  assert.equal(raceEvents.filter((e) => e.type === "final").length, 1);

  // Case D: setPreviewsEnabled(false) suppresses >8s mid-segment preview.
  const suppressedCalls = [];
  const suppressedEngine = new ChunkedEngine({
    id: "test:suppressed",
    hasStreamingPeer: false,
    caps: { kind: "chunked", partials: true, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe({ isPreview }) {
      suppressedCalls.push(isPreview);
      return { text: "No preview expected." };
    },
  });
  await suppressedEngine.start(
    { meetingId: "mtg_sup", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    () => {},
  );
  suppressedEngine.setPreviewsEnabled(false);
  await feedUtterance(suppressedEngine, { startAt: 0, durationMs: 11_000 });
  await suppressedEngine.stop("user");
  assert.deepEqual(suppressedCalls, [false]);
});

test("ChunkedEngine enforces STT concurrency <= 3 and handles user vs budget stop", async () => {
  let active = 0;
  let maxActive = 0;
  const gates = [];
  const events = [];

  const engine = new ChunkedEngine({
    id: "test:conc",
    maxConcurrency: 99, // Must be clamped to MAX_CONCURRENCY_CAP (3).
    caps: { kind: "chunked", partials: false, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe({ segmentId }) {
      active++;
      if (active > maxActive) maxActive = active;
      const deferred = Promise.withResolvers();
      gates.push(deferred);
      try {
        await deferred.promise;
        return { text: `ok:${segmentId}` };
      } finally {
        active--;
      }
    },
  });

  assert.equal(engine.maxConcurrency, 3);
  await engine.start(
    { meetingId: "mtg_conc", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => events.push(e),
  );

  for (let i = 0; i < 7; i++) {
    await feedUtterance(engine, { startAt: i * 1000, durationMs: 600 });
  }
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(maxActive, 3);
  assert.equal(active, 3);

  const stopPromise = engine.stop("user");
  while (events.filter((e) => e.type === "final").length < 7) {
    while (gates.length) gates.shift().resolve();
    await new Promise((r) => setTimeout(r, 5));
  }
  await stopPromise;
  assert.equal(events.filter((e) => e.type === "final").length, 7);
  assert.equal(maxActive <= 3, true);

  // Budget stop aborts in-flight jobs without emitting final/error for aborted requests.
  const abortedEvents = [];
  let abortedObserved = false;
  const budgetEngine = new ChunkedEngine({
    id: "test:budget-stop",
    caps: { kind: "chunked", partials: false, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    transcribe({ signal }) {
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          abortedObserved = true;
          reject(signal.reason);
        }, { once: true });
      });
    },
  });
  await budgetEngine.start(
    { meetingId: "mtg_budget", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => abortedEvents.push(e),
  );
  await feedUtterance(budgetEngine, { startAt: 0, durationMs: 600 });
  await budgetEngine.stop("budget");
  assert.equal(abortedObserved, true);
  assert.equal(abortedEvents.length, 0);
});

test("OpenRouter 402 in-flight errors retry with exponential backoff while permanent 402 credits fail immediately", async () => {
  const backoffDelays = [];
  const events = [];
  let attempt = 0;

  const engine = new ChunkedEngine({
    id: "test:402",
    maxRetries: 3,
    baseRetryDelayMs: 100,
    maxRetryDelayMs: 1000,
    sleep: async (ms) => { backoffDelays.push(ms); },
    caps: { kind: "chunked", partials: false, wordTimes: false, diarization: false, languageHints: "none", keywords: 0, billing: "audio-seconds-sent" },
    async transcribe() {
      attempt++;
      if (attempt === 1) {
        throw Object.assign(new Error("402 in-flight"), {
          status: 402,
          code: "OPENROUTER_IN_FLIGHT_BUDGET",
        });
      }
      if (attempt === 2) {
        const err = new Error("402 budget exhausted");
        err.status = 402;
        err.code = "OPENROUTER_IN_FLIGHT_BUDGET";
        err.retryAfterMs = 350;
        throw err;
      }
      return { text: "Recovered after 402." };
    },
  });

  await engine.start(
    { meetingId: "mtg_402", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => events.push(e),
  );
  await feedUtterance(engine, { startAt: 0, durationMs: 1000 });
  await engine.stop("user");

  assert.equal(attempt, 3);
  assert.deepEqual(backoffDelays, [100, 350]);
  assert.equal(events.find((e) => e.type === "final")?.text, "Recovered after 402.");
  assert.equal(events.find((e) => e.type === "usage")?.requests, 3);

  // Permanent 402 (credits exhausted) must NOT retry.
  let permAttempts = 0;
  const permEvents = [];
  const permEngine = createMaiOpenRouterEngine({
    maxRetries: 3,
    sleep: async () => { throw new Error("Must not sleep on non-retryable 402"); },
    fetch: async () => {
      permAttempts++;
      return Response.json(
        { error: { message: "Insufficient credits", metadata: { limit_source: "openrouter_credits" } } },
        { status: 402 },
      );
    },
  });
  await permEngine.start(
    { meetingId: "mtg_perm", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "byok-browser", key: "sk-or-secret-test" } },
    (e) => permEvents.push(e),
  );
  await feedUtterance(permEngine, { startAt: 0, durationMs: 800 });
  await permEngine.stop("user");

  assert.equal(permAttempts, 1);
  const errEvent = permEvents.find((e) => e.type === "engine-error");
  assert.equal(errEvent?.error.kind, "quota");
  assert.equal(errEvent?.error.retryable, false);
  assert.equal(errEvent?.error.status, 402);

  // Exhausted 402 in-flight retries still report retryable: true.
  let exhaustedAttempts = 0;
  const exhaustedEvents = [];
  const exhaustedEngine = createMaiOpenRouterEngine({
    maxRetries: 2,
    baseRetryDelayMs: 10,
    sleep: async () => {},
    fetch: async () => {
      exhaustedAttempts++;
      return Response.json(
        { error: { message: "In-flight budget exhausted", metadata: { reason: "in_flight_budget_exhausted" } } },
        { status: 402 },
      );
    },
  });
  await exhaustedEngine.start(
    { meetingId: "mtg_ex", channel: "system", languages: ["en"], keywords: [], credentials: { mode: "byok-browser", key: "sk-or-secret-test" } },
    (e) => exhaustedEvents.push(e),
  );
  await feedUtterance(exhaustedEngine, { startAt: 0, durationMs: 800 });
  await exhaustedEngine.stop("user");
  assert.equal(exhaustedAttempts, 3);
  const exErr = exhaustedEvents.find((e) => e.type === "engine-error");
  assert.equal(exErr?.error.kind, "quota");
  assert.equal(exErr?.error.retryable, true);
  assert.equal(exErr?.error.status, 402);
});

test("MAI OpenRouter adapter sends input_audio WAV base64, retries 402 in-flight, and reserves Azure direct config", async () => {
  const sentBodies = [];
  let calls = 0;
  const engine = createMaiOpenRouterEngine({
    baseRetryDelayMs: 10,
    sleep: async () => {},
    fetch: async (url, init) => {
      calls++;
      sentBodies.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      if (calls === 1) {
        return Response.json(
          { error: { message: "In-flight budget hit", metadata: { limit_source: "openrouter_in_flight_budget" } } },
          { status: 402 },
        );
      }
      return Response.json({ text: "Bonjour MAI.", usage: { seconds: 1.0, cost: 0.0001 } });
    },
  });

  const events = [];
  await engine.start(
    {
      meetingId: "mtg_mai",
      channel: "system",
      languages: ["fr", "en"], // multilingual: single `language` omitted
      keywords: [],
      credentials: { mode: "byok-browser", key: "sk-or-test-123" },
    },
    (e) => events.push(e),
  );
  await feedUtterance(engine, { startAt: 0, durationMs: 1000 });
  await engine.stop("user");

  assert.equal(calls, 2);
  assert.equal(sentBodies[0].url, "https://openrouter.ai/api/v1/audio/transcriptions");
  assert.equal(sentBodies[0].body.model, "microsoft/mai-transcribe-2.5");
  assert.equal(sentBodies[0].body.input_audio.format, "wav");
  assert.equal(typeof sentBodies[0].body.input_audio.data, "string");
  assert.equal(sentBodies[0].body.language, undefined);
  assert.equal(events.find((e) => e.type === "final")?.text, "Bonjour MAI.");

  // Reserved Azure direct configuration check.
  const azureCfg = resolveAzureDirectConfig({ region: "eastus", apiKey: "az-key-123" });
  assert.equal(azureCfg.configured, true);
  assert.equal(azureCfg.endpoint, "https://eastus.api.cognitive.microsoft.com");
  const { bytes } = encodePcm16Wav([new Int16Array(320)], 16_000);
  const azureReq = buildMaiAzureDirectRequest(azureCfg, { bytes, languages: ["fr", "en"] });
  assert.match(azureReq.url, /^https:\/\/eastus\.api\.cognitive\.microsoft\.com\/speechtotext\/transcriptions:transcribe\?api-version=/);
  assert.equal(azureReq.init.headers["Ocp-Apim-Subscription-Key"], "az-key-123");
  assert.equal(azureReq.init.body instanceof FormData, true);

  const azureEngine = createMaiOpenRouterEngine({
    transport: "azure",
    azure: { region: "eastus", apiKey: "az-key-123" },
    fetch: async () => Response.json({
      combinedPhrases: [{ text: "Bonjour via Azure direct." }],
      phrases: [{ locale: "fr-FR" }],
      durationMilliseconds: 1000,
    }),
  });
  const azureEvents = [];
  await azureEngine.start(
    { meetingId: "mtg_az", channel: "system", languages: ["fr"], keywords: [], credentials: { mode: "server-proxy" } },
    (e) => azureEvents.push(e),
  );
  await feedUtterance(azureEngine, { startAt: 0, durationMs: 1000 });
  await azureEngine.stop("user");
  const azureFinal = azureEvents.find((e) => e.type === "final");
  assert.equal(azureFinal?.text, "Bonjour via Azure direct.");
  assert.equal(azureFinal?.language, "fr");
});

test("OpenAI batch adapter preserves French-led languages[] order, cleans keywords[], and omits myNames by default", async () => {
  assert.deepEqual(normalizeOrderedLanguages(["fr", "en", "FR", "auto", "de"]), ["fr", "en", "de"]);
  assert.deepEqual(
    sanitizeKeywords(["  <Kubernetes>\n", "WebRTC\r\n<v2>", "Alice Smith", "alice\nsmith", "  "], {
      myNames: ["Alice Smith"],
    }),
    ["Kubernetes", "WebRTC v2"],
  );
  assert.deepEqual(
    sanitizeKeywords(["Kubernetes"], { myNames: ["Alice Smith"], includeNames: true }),
    ["Kubernetes", "Alice Smith"],
  );
  assert.equal(sanitizeContext("Line1\n<tag>\rLine2"), "Line1 tag Line2");

  const capturedForms = [];
  let attempt = 0;
  const engine = createOpenAIBatchEngine({
    myNames: ["Alice Dupont"],
    fetch: async (_url, init) => {
      attempt++;
      const entries = [...init.body.entries()].map(([k, v]) => [k, typeof v === "string" ? v : v.name]);
      capturedForms.push(entries);
      if (attempt === 1) {
        return Response.json(
          { error: { code: "unsupported_parameter", param: "keywords[]", message: "Unsupported keywords[]" } },
          { status: 400 },
        );
      }
      return Response.json({ text: "Bonjour, nous utilisons Kubernetes." });
    },
  });

  const events = [];
  await engine.start(
    {
      meetingId: "mtg_oai",
      channel: "system",
      languages: ["fr", "en"], // French-led: must stay ["fr", "en"]
      keywords: ["<Kubernetes>\n", "Alice\nDupont", "Gloss<>v1.2"],
      context: "Weekly <infra>\nsync",
      credentials: { mode: "byok-browser", key: "sk-openai-test" },
    },
    (e) => events.push(e),
  );
  await feedUtterance(engine, { startAt: 0, durationMs: 1200 });
  await engine.stop("user");

  assert.equal(attempt, 2, "falls back cleanly when server rejects keywords[]");
  const firstForm = capturedForms[0];
  assert.deepEqual(
    firstForm.filter(([k]) => k === "languages[]"),
    [["languages[]", "fr"], ["languages[]", "en"]],
  );
  assert.deepEqual(
    firstForm.filter(([k]) => k === "keywords[]"),
    [["keywords[]", "Kubernetes"], ["keywords[]", "Glossv1.2"]],
  );
  assert.deepEqual(
    firstForm.filter(([k]) => k === "prompt"),
    [["prompt", "Weekly infra sync"]],
  );
  assert.equal(
    capturedForms[1].some(([k]) => k === "keywords[]"),
    false,
    "retry omits unsupported keywords[]",
  );
  assert.equal(events.find((e) => e.type === "final")?.text, "Bonjour, nous utilisons Kubernetes.");
});

test("Qwen3-ASR adapter supports mainland baseUrl/multipart, serial concurrency default, and 402 retry", async () => {
  const requests = [];
  let attempts = 0;
  const engine = createQwenAsrEngine({
    id: QWEN_ASR_06B_ENGINE_ID,
    baseUrl: "https://cn-relay.example/v1",
    format: "multipart",
    sleep: async () => {},
    fetch: async (url, init) => {
      attempts++;
      requests.push({ url: String(url), isForm: init.body instanceof FormData });
      if (attempts === 1) {
        return Response.json(
          { error: { code: "OPENROUTER_IN_FLIGHT_BUDGET", message: "in-flight limit" } },
          { status: 402 },
        );
      }
      return Response.json({ text: "欢迎参加今天的架构评审。", language: "zh" });
    },
  });

  assert.equal(engine.maxConcurrency, 1);
  const events = [];
  await engine.start(
    { meetingId: "mtg_qwen", channel: "system", languages: ["zh"], keywords: [], credentials: { mode: "byok-browser", key: "sk-cn-1" } },
    (e) => events.push(e),
  );
  await feedUtterance(engine, { startAt: 0, durationMs: 1000 });
  await engine.stop("user");

  assert.equal(attempts, 2);
  assert.equal(requests[0].url, "https://cn-relay.example/v1/audio/transcriptions");
  assert.equal(requests[0].isForm, true);
  assert.equal(events.find((e) => e.type === "final")?.text, "欢迎参加今天的架构评审。");
});

test("Filler filter removes language fillers while keeping legitimate words and leaving SpeechSegment.text intact", () => {
  assert.equal(stripFillers("Euh, bonjour tout le monde, hein.", "fr"), "Bonjour tout le monde.");
  assert.equal(stripFillers("Je pense, hum, que c'est prêt.", "fr"), "Je pense, que c'est prêt.");
  assert.equal(stripFillers("Uh, we need, um, five minutes.", "en"), "We need, five minutes.");
  assert.equal(stripFillers("呃，我觉得这个方案可行。", "zh"), "我觉得这个方案可行。");
  assert.equal(stripFillers("Euh... hum...", "fr"), "");

  // False-positive protection: human, umbrella, uh-huh, 5 mm, ER, MM acronym, 好啊
  assert.equal(
    stripFillers("Human error and uh-huh, the umbrella is 5 mm from the ER in MM team.", "en"),
    "Human error and uh-huh, the umbrella is 5 mm from the ER in MM team.",
  );
  assert.equal(stripFillers("好啊，没问题。", "zh"), "好啊，没问题。");

  const segment = {
    id: "mtg_1:system:1",
    channel: "system",
    span: { start: 0, end: 1500 },
    wall: { start: 1000, end: 2500 },
    text: "Euh, c'est une bonne idée, hein.",
    rev: 1,
    source: "chunk",
    language: "fr",
    speakerRef: { id: "S1", confirmed: true, source: "channel" },
  };
  const filtered = filterSegmentDisplayText(segment);
  assert.equal(filtered.displayText, "C'est une bonne idée.");
  assert.equal(filtered.changed, true);
  assert.equal(segment.text, "Euh, c'est une bonne idée, hein.", "raw SpeechSegment.text must remain untouched");
});

test("Hallucination guard catches all-mode foreign scripts, repetition loops, and short-segment blacklist", () => {
  // Foreign script in explicit mode (immediate, without waiting for 3 history rows).
  assert.equal(
    isForeignScriptHallucination({
      text: "مرحبا بكم",
      durationSec: 0.8,
      utterances: [],
      meetingLang: "fr",
      targetLang: "zh",
    }),
    true,
  );
  // Real switch >= 1.2s is preserved.
  assert.equal(
    isForeignScriptHallucination({
      text: "Привет всем участникам",
      durationSec: 1.5,
      utterances: [],
      meetingLang: "fr",
      targetLang: "zh",
    }),
    false,
  );
  // Target language script (zh) is allowed even on <1.2s clip.
  assert.equal(
    isForeignScriptHallucination({
      text: "好的谢谢",
      durationSec: 0.7,
      utterances: [],
      meetingLang: "fr",
      targetLang: "zh",
    }),
    false,
  );

  // Repetition loop detection (>= 3 consecutive repeats).
  assert.equal(isRepetitionLoop("Thank you. Thank you. Thank you."), true);
  assert.equal(isRepetitionLoop("I'm sorry I'm sorry I'm sorry"), true);
  assert.equal(isRepetitionLoop("谢谢大家谢谢大家谢谢大家"), true);
  assert.equal(isRepetitionLoop("No, no, no, let's check the plan."), false);

  // Short-segment hallucination blacklist vs real short meeting replies.
  assert.equal(isShortHallucination("Thank you for watching.", 1.5), true);
  assert.equal(isShortHallucination("Merci d'avoir regardé.", 1.8), true);
  assert.equal(isShortHallucination("Sous-titres réalisés par la communauté d'Amara.org", 2.0), true);
  assert.equal(isShortHallucination("[Music]", 1.0), true);
  assert.equal(isShortHallucination("感谢观看", 1.2), true);
  assert.equal(isShortHallucination("Thank you.", 1.0), false);
  assert.equal(isShortHallucination("Merci beaucoup.", 1.0), false);
  assert.equal(isShortHallucination("好的，没问题。", 1.0), false);

  // Stateful guard across a meeting.
  const guard = createHallucinationGuard({ meetingLang: "auto", targetLang: "zh", understood: ["en"] });
  assert.equal(guard.inspect({ text: "Good morning everyone.", durationSec: 1.4, lang: "en" }).drop, false);
  assert.equal(guard.inspect({ text: "Let's check the budget.", durationSec: 1.5, lang: "en" }).drop, false);
  assert.equal(guard.inspect({ text: "First slide please.", durationSec: 1.3, lang: "en" }).drop, false);
  assert.deepEqual(guard.inspect({ text: "ขอบคุณครับ", durationSec: 0.7 }), { drop: true, reason: "foreign-script" });
  assert.deepEqual(
    checkHallucination({ text: "Please subscribe to my channel", durationSec: 2.0, meetingLang: "en" }),
    { drop: true, reason: "blacklist" },
  );
});

test("UsageGovernor enforces rolling 5-min defaults, steps degradation ladder on speechBus, and respects maxMeetingCostUsd", () => {
  assert.equal(DEFAULT_USAGE_LIMITS_CHUNKED.maxUploadRatio, 1.3);
  assert.equal(DEFAULT_USAGE_LIMITS_CHUNKED.maxRequestsPerMin, 40);
  assert.equal(DEFAULT_USAGE_LIMITS_DUAL.maxUploadRatio, 2.3);
  assert.equal(DEFAULT_USAGE_LIMITS_DUAL.maxRequestsPerMin, 60);

  let now = 0;
  const bus = createSpeechBus();
  const published = [];
  bus.on("governor", (action) => published.push(action));

  const gov = new UsageGovernor({
    mode: "chunked",
    bus,
    now: () => now,
    startedAt: 0,
  });

  // Normal usage within limits.
  now = 10_000;
  assert.equal(gov.recordUsage({ audioMsSent: 8_000, requests: 2, costUsd: 0.001 }, now), "ok");
  assert.deepEqual(published, []);

  // Breach upload ratio (> 1.3x): step 1 -> "drop-previews".
  now = 20_000;
  assert.equal(gov.recordUsage({ audioMsSent: 25_000, requests: 1 }, now), "drop-previews");

  // Sustained breach (backlog >= 6): step 2 -> "degrade-engine".
  now = 25_000;
  assert.equal(gov.setBacklog(6, now), "degrade-engine");

  // Sustained breach (request burst > 40 req/min): step 3 -> "pause-capture".
  now = 30_000;
  assert.equal(gov.recordUsage({ audioMsSent: 1_000, requests: 40 }, now), "pause-capture");
  assert.deepEqual(published, ["drop-previews", "degrade-engine", "pause-capture"]);

  // After rolling 5-minute window expires and backlog drops, recover to "ok".
  now = 335_000;
  gov.setBacklog(0, now);
  assert.equal(gov.action, "ok");
  assert.equal(published.at(-1), "ok");

  // Meeting cost cap triggers immediate "pause-capture".
  const costBus = createSpeechBus();
  const costEvents = [];
  costBus.on("governor", (action) => costEvents.push(action));
  const costGov = createUsageGovernor({
    mode: "dual",
    limits: { maxMeetingCostUsd: 0.05 },
    bus: costBus,
    now: () => 10_000,
    startedAt: 0,
  });
  assert.equal(costGov.recordUsage({ audioMsSent: 1_000, requests: 1, costUsd: 0.03 }, 10_000), "ok");
  assert.equal(costGov.recordUsage({ audioMsSent: 1_000, requests: 1, costUsd: 0.025 }, 12_000), "pause-capture");
  assert.deepEqual(costEvents, ["pause-capture"]);
});

test("replayAudio runs registered MAI ChunkedEngine and produces format 3 meeting.json with ratio <= 1.05x", async () => {
  // Build 5.5s audio: 0.3s silence + 1.2s tone + 1.0s silence + 1.5s tone + 1.5s silence.
  const samples = new Float32Array(RATE * 5.5);
  const addTone = (startSec, endSec) => {
    for (let i = Math.floor(RATE * startSec); i < Math.floor(RATE * endSec); i++) {
      samples[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    }
  };
  addTone(0.3, 1.5);
  addTone(2.5, 4.0);

  const transcripts = ["First chunked sentence.", "Second chunked sentence."];
  let reqCount = 0;

  registerSpeechEngine(MAI_OPENROUTER_ENGINE_ID, () =>
    createMaiOpenRouterEngine({
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.model, "microsoft/mai-transcribe-2.5");
        assert.equal(body.input_audio.format, "wav");
        return Response.json({ text: transcripts[reqCount++] ?? "Extra." });
      },
    }),
  );

  try {
    const result = await replayAudio({
      samples,
      engine: MAI_OPENROUTER_ENGINE_ID,
      meetingId: "mtg_t3_replay",
      languages: ["en"],
    });

    assert.equal(result.meeting.format, 3);
    assert.equal(result.summary.drafts, 0);
    assert.equal(result.summary.finals, 2);
    assert.equal(result.summary.usageRequests, 2);
    assert.equal(result.meeting.utterances.length, 2);
    assert.equal(result.meeting.utterances[0].en, "First chunked sentence.");
    assert.deepEqual(result.meeting.utterances[0].segmentIds, ["mtg_t3_replay:system:1"]);
    assert.equal(result.meeting.utterances[1].en, "Second chunked sentence.");
    assert.deepEqual(result.meeting.utterances[1].segmentIds, ["mtg_t3_replay:system:2"]);

    // Total voiced span ~2.7s (+ <=500ms trailing silence per segment); verify upload ratio vs heard audio <= 1.05.
    const segmentSpeechMs = result.meeting.utterances.reduce((sum, u) => sum + (u.at - u.spokenAt), 0);
    assert.ok(result.summary.usageAudioMs / segmentSpeechMs <= 1.05);
  } finally {
    registerMaiOpenRouterEngine();
    speechBus.clear();
  }
});
