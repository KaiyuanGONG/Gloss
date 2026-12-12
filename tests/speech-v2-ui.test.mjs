import assert from "node:assert/strict";
import test from "node:test";
import { createSpeechBus } from "../src/lib/speech/bus.mjs";
import { isDownstreamReady } from "../src/lib/speech/defaults.mjs";
import { MAI_OPENROUTER_ENGINE_ID } from "../src/lib/speech/engines/mai-openrouter.mjs";
import { OPENAI_BATCH_ENGINE_ID } from "../src/lib/speech/engines/openai-batch.mjs";
import { OPENAI_LIVE_ENGINE_ID } from "../src/lib/speech/engines/openai-live.mjs";
import { QWEN_ASR_06B_ENGINE_ID } from "../src/lib/speech/engines/qwen-asr.mjs";
import {
  createV2SpeechPipeline,
  estimateSttPlanHourlyUsd,
  resolveV2SpeechPlan,
  resolveV2TranscribeRef,
} from "../src/lib/speech/v2-pipeline.mjs";
import {
  alwaysLocal,
  dataRoutes,
  describeRoute,
  localSpeechModelsNote,
} from "../src/lib/data-routes.mjs";

const openaiProv = { id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", usable: true };
const orProv = { id: "openrouter", name: "OpenRouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", usable: true };
const mainlandInvite = {
  id: "inv-cn",
  name: "Gloss 试用",
  kind: "openrouter",
  baseUrl: "https://try.meetgloss.com/v1",
  inviteExpiresAt: "2026-12-30T00:00:00Z",
  invite: { profile: "mainland", sources: { stt: "openrouter", chat: "gemini" }, deepChoices: [] },
};

test("resolveV2SpeechPlan covers auto, farField, mainland, pure en/fr, privacy, and explicit plans", () => {
  // Near-field English auto pairs OpenAI streaming drafts with gpt-transcribe batch refine.
  const enPlan = resolveV2SpeechPlan({ providers: [openaiProv, orProv], sttPlan: "auto", meetingLang: "en", farField: false });
  assert.equal(enPlan.mode, "dual");
  assert.equal(enPlan.streamingEngine, OPENAI_LIVE_ENGINE_ID);
  assert.equal(enPlan.chunkedEngine, OPENAI_BATCH_ENGINE_ID);
  assert.equal(enPlan.expectRefine, true);

  // Near-field English with mai-hybrid also prefers openai:gpt-transcribe when OpenAI is configured.
  const enHybrid = resolveV2SpeechPlan({ providers: [openaiProv, orProv], sttPlan: "mai-hybrid", meetingLang: "en", farField: false });
  assert.equal(enHybrid.mode, "dual");
  assert.equal(enHybrid.chunkedEngine, OPENAI_BATCH_ENGINE_ID);

  // Near-field French goes direct streaming when OpenAI is configured.
  const frPlan = resolveV2SpeechPlan({ providers: [openaiProv, orProv], sttPlan: "auto", meetingLang: "fr", farField: false });
  assert.equal(frPlan.mode, "stream");
  assert.equal(frPlan.streamingEngine, OPENAI_LIVE_ENGINE_ID);

  // Far-field auto goes dual streaming draft + MAI refine when both keys exist.
  const farDual = resolveV2SpeechPlan({ providers: [openaiProv, orProv], sttPlan: "auto", meetingLang: "en", farField: true });
  assert.equal(farDual.mode, "dual");
  assert.equal(farDual.streamingEngine, OPENAI_LIVE_ENGINE_ID);
  assert.equal(farDual.chunkedEngine, MAI_OPENROUTER_ENGINE_ID);
  assert.equal(farDual.expectRefine, true);
  assert.equal(farDual.usageMode, "dual");

  // Without OpenRouter, dual falls back to openai:gpt-transcribe for refinement.
  const noOrDual = resolveV2SpeechPlan({ providers: [openaiProv], sttPlan: "auto", meetingLang: "en", farField: true });
  assert.equal(noOrDual.mode, "dual");
  assert.equal(noOrDual.streamingEngine, OPENAI_LIVE_ENGINE_ID);
  assert.equal(noOrDual.chunkedEngine, OPENAI_BATCH_ENGINE_ID);

  // Mainland invite routes to Qwen3-ASR chunked.
  const cnPlan = resolveV2SpeechPlan({
    providers: [mainlandInvite],
    inviteService: mainlandInvite.id,
    sttPlan: "auto",
    meetingLang: "zh",
  });
  assert.equal(cnPlan.mainland, true);
  assert.equal(cnPlan.mode, "chunked");
  assert.equal(cnPlan.chunkedEngine, QWEN_ASR_06B_ENGINE_ID);
  assert.equal(cnPlan.streamingEngine, null);

  // Privacy mode forces on-device local Whisper with $0/hr estimate.
  const privPlan = resolveV2SpeechPlan({
    providers: [openaiProv, orProv],
    sttPlan: "mai-hybrid",
    privacy: true,
    meetingLang: "en",
  });
  assert.equal(privPlan.mode, "local");
  assert.equal(privPlan.chunkedEngine, "local:whisper");
  assert.equal(privPlan.hourlyUsd, 0);

  // Explicit plans + hourly cost sanity.
  const openaiOnlyUsd = estimateSttPlanHourlyUsd("openai-only", { providers: [openaiProv, orProv], meetingLang: "en" });
  const chunkedUsd = estimateSttPlanHourlyUsd("chunked", { providers: [openaiProv, orProv], meetingLang: "en" });
  const hybridUsd = estimateSttPlanHourlyUsd("mai-hybrid", { providers: [openaiProv, orProv], meetingLang: "en" });
  assert.ok(chunkedUsd > 0 && chunkedUsd < openaiOnlyUsd);
  assert.ok(hybridUsd > openaiOnlyUsd);

  // en-fr prioritizes French before English so gpt-transcribe preserves mixed speech.
  const enFrPlan = resolveV2SpeechPlan({ providers: [openaiProv, orProv], sttPlan: "auto", meetingLang: "en-fr" });
  assert.deepEqual(enFrPlan.languages, ["fr", "en"]);

  // v2 batch/refine engineId resolves to matching usable non-invite provider ref.
  assert.equal(
    resolveV2TranscribeRef(MAI_OPENROUTER_ENGINE_ID, { providers: [openaiProv, orProv] }),
    "openrouter::microsoft/mai-transcribe-2.5",
  );
  assert.equal(
    resolveV2TranscribeRef(OPENAI_BATCH_ENGINE_ID, { providers: [openaiProv, orProv] }),
    "openai::gpt-transcribe",
  );
  assert.equal(
    resolveV2TranscribeRef(MAI_OPENROUTER_ENGINE_ID, { providers: [openaiProv] }),
    null,
  );
  assert.equal(
    resolveV2TranscribeRef(MAI_OPENROUTER_ENGINE_ID, { providers: [openaiProv, orProv], inviteService: "inv-cn" }),
    null,
  );
});

test("createV2SpeechPipeline coordinates partial->closed->final in-place alignment, downstream gating, filters, and far-field speakers", async () => {
  const bus = createSpeechBus();
  /** @type {{ row: any, action: string }[]} */
  const captions = [];
  /** @type {any[]} */
  const downstream = [];
  /** @type {any} */
  let streamEmit = null;
  /** @type {any} */
  let chunkEmit = null;
  const stoppedEngines = [];

  const pipeline = createV2SpeechPipeline({
    meetingId: "mtg-test",
    channel: "system",
    bus,
    config: {
      speechPipeline: "v2",
      sttPlan: "mai-hybrid",
      farField: true,
      speakerMax: 2,
      meetingLang: "en",
      targetLang: "zh",
      providers: [openaiProv, orProv],
      understood: [],
    },
    startedAt: 1_000_000,
    createEngine: (id, { role }) => ({
      id,
      caps: {
        kind: role === "streaming" ? "streaming" : "chunked",
        partials: role === "streaming",
        wordTimes: false,
        diarization: false,
        languageHints: "ordered-list",
        keywords: 0,
        billing: "audio-seconds-sent",
      },
      async start(_cfg, emit) {
        if (role === "streaming") streamEmit = emit;
        else chunkEmit = emit;
      },
      push() {},
      gate() {},
      async stop(reason) {
        stoppedEngines.push({ id, reason });
      },
    }),
    translateTransport: async ({ payload }) => ({
      translations: payload.sentences.map((s) => `[zh] ${s}`),
      model: "gemini-3.5-flash-lite",
      firstTokenMs: 42,
    }),
    extractEmbedding: async ({ durationSec }) => (durationSec >= 1 ? [1, 0, 0, 0] : null),
    onCaption: (row, meta) => captions.push({ row, action: meta.action }),
    onDownstreamRow: (row) => downstream.push(row),
  });

  await pipeline.start();

  // Drive a >1.2s segment on the gate so embedding runs.
  pipeline.pushGateEvent({ type: "speech-start", channel: "system", at: 100, prob: 0.9 });
  const frame = { channel: "system", at: 100, sampleRate: 16000, samples: new Int16Array(320) };
  for (let i = 0; i < 65; i++) {
    pipeline.pushFrame({ ...frame, at: 100 + i * 20 });
  }
  pipeline.pushGateEvent({ type: "speech-end", channel: "system", at: 1400, reason: "pause" });
  await new Promise((r) => setTimeout(r, 15));

  // 1. Streaming partial with filler -> filtered in UI, raw text kept in segment store, NOT downstream.
  streamEmit({
    type: "partial",
    segmentId: "seg-1",
    text: "Uh, we need fifteen",
    span: { start: 100, end: 800 },
    rev: 1,
    stableChars: 0,
  });
  const firstCaption = captions.find((c) => c.row.status === "partial")?.row;
  assert.ok(firstCaption);
  assert.equal(firstCaption.text, "We need fifteen");
  assert.equal(downstream.length, 0, "partial must never trigger downstream consumers");

  // 2. Streaming closes sentence in stable prefix -> status becomes `closed`, translation starts, still NOT downstream.
  streamEmit({
    type: "final",
    segmentId: "seg-1",
    text: "Uh, we need fifteen slots.",
    span: { start: 100, end: 1400 },
    rev: 2,
    source: "stream",
    language: "en",
  });
  await new Promise((r) => setTimeout(r, 20));
  const closedCaption = captions.findLast((c) => c.row.id === firstCaption.id && c.row.status === "closed")?.row;
  assert.ok(closedCaption, "stream final with expectRefine=true emits closed row");
  assert.equal(closedCaption.translation?.text, "[zh] We need fifteen slots.");
  assert.equal(downstream.length, 0, "closed row only translates subtitles, must NOT enter downstream");
  // Raw text preserved unmodified inside rawSegments.
  assert.equal(pipeline.getRawSegments().find((s) => s.id === "seg-1")?.text, "Uh, we need fifteen slots.");

  // 3. Batch refine finishes -> replaces SAME row.id in place as `final`, fires downstream once.
  chunkEmit({
    type: "final",
    segmentId: "refine-1",
    text: "We need 15 slots.",
    span: { start: 100, end: 1400 },
    rev: 1,
    source: "refine",
    language: "en",
  });
  await new Promise((r) => setTimeout(r, 25));
  const finalRows = pipeline.assembler.getRows();
  assert.equal(finalRows.length, 1, "refine must replace in place without adding rows");
  assert.equal(finalRows[0].id, firstCaption.id);
  assert.equal(finalRows[0].status, "final");
  assert.equal(isDownstreamReady(finalRows[0]), true);
  assert.equal(finalRows[0].text, "We need 15 slots.");
  assert.ok(downstream.some((d) => d.id === firstCaption.id && isDownstreamReady(d)));

  // 4. Hallucination guard drops blacklisted short clip cleanly.
  chunkEmit({
    type: "final",
    segmentId: "hallu-1",
    text: "Thank you for watching",
    span: { start: 5000, end: 5600 },
    rev: 1,
    source: "refine",
    language: "en",
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pipeline.assembler.getRows().length, 1);

  // 5. Far-field hides A/B/C until named by user.
  const unnamedDisplay = pipeline.formatSpeaker(finalRows[0].speakerRef);
  assert.equal(unnamedDisplay.showLetter, false);
  assert.equal(unnamedDisplay.showLabel, false);
  if (finalRows[0].speakerRef.id) {
    const namedRef = pipeline.nameSpeaker(finalRows[0].speakerRef.id, "Alice");
    const namedDisplay = pipeline.formatSpeaker(namedRef);
    assert.equal(namedDisplay.showLabel, true);
    assert.equal(namedDisplay.label, "Alice");
  }

  await pipeline.stop("user");
  assert.equal(stoppedEngines.length, 2);
});

test("UsageGovernor escalates ok -> drop-previews -> degrade-engine -> pause-capture in pipeline", async () => {
  const actions = [];
  let previewsEnabled = true;
  let paused = false;
  let chunkEmit = null;

  const pipeline = createV2SpeechPipeline({
    meetingId: "mtg-gov",
    channel: "system",
    config: {
      speechPipeline: "v2",
      sttPlan: "mai-hybrid",
      providers: [openaiProv, orProv],
      meetingLang: "en",
      targetLang: "zh",
    },
    usageLimits: {
      maxUploadRatio: 1.5,
      maxMeetingCostUsd: 0.05,
    },
    translateEnabled: false,
    createEngine: (id, { role }) => {
      const eng = {
        id,
        caps: {
          kind: role === "streaming" ? "streaming" : "chunked",
          partials: role === "streaming",
          wordTimes: false,
          diarization: false,
          languageHints: "none",
          keywords: 0,
          billing: "audio-seconds-sent",
        },
        async start(_cfg, emit) {
          if (role === "chunked") chunkEmit = emit;
        },
        push() {},
        gate() {},
        async stop() {},
        setPreviewsEnabled(v) {
          previewsEnabled = v;
        },
      };
      return eng;
    },
    onGovernorAction: (action) => actions.push(action),
    onPauseCapture: () => {
      paused = true;
    },
  });

  await pipeline.start();
  // Seed 2s wall heard.
  pipeline.governor.recordHeard(2000);

  // Breach uploadRatio repeatedly -> steps ok -> drop-previews -> degrade-engine.
  chunkEmit({ type: "usage", audioMsSent: 6000, requests: 1, costUsd: 0.001 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(actions.at(-1), "drop-previews");
  assert.equal(previewsEnabled, false);

  chunkEmit({ type: "usage", audioMsSent: 6000, requests: 1, costUsd: 0.001 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(actions.at(-1), "degrade-engine");
  assert.equal(pipeline.assembler.expectRefine, false);

  // Exceed cost limit -> immediate pause-capture.
  chunkEmit({ type: "usage", audioMsSent: 1000, requests: 1, costUsd: 0.1 });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(actions.at(-1), "pause-capture");
  assert.equal(paused, true);
});

test("data-routes.mjs reflects v2 WebSocket routes and blocks external connections in privacy mode", () => {
  const baseCfg = {
    providers: [openaiProv, orProv],
    resolved: {
      stt: { provider: orProv.id, name: orProv.name, model: "nvidia/parakeet-tdt-0.6b-v3" },
      translate: { provider: orProv.id, name: orProv.name, model: "google/gemini-3.5-flash-lite" },
      answer: { provider: orProv.id, name: orProv.name, model: "google/gemini-3.5-flash-lite" },
      deep: null,
      screen: null,
      notes: null,
      embed: null,
    },
    privacy: false,
    sttEngine: "auto",
    speechPipeline: "v2",
    sttPlan: "mai-hybrid",
    farField: true,
    meetingLang: "en",
    targetLang: "zh",
    translateMode: "full",
    localTranslate: false,
    screenMode: "smart",
    checkpoints: true,
    localStt: "onnx-community/whisper-base",
  };

  const cloud = dataRoutes(baseCfg);
  assert.equal(cloud.routes.length, 8);
  const sttCloud = cloud.routes.find((r) => r.job === "stt");
  assert.equal(sttCloud?.how, "v2Hybrid");
  assert.equal(sttCloud.model, "gpt-live-transcribe");
  assert.equal(sttCloud.refine.service, orProv.name);
  assert.equal(sttCloud.refine.model, "microsoft/mai-transcribe-2.5");
  for (const lang of ["zh", "en"]) {
    assert.match(describeRoute(sttCloud, lang), /OpenRouter/);
    assert.match(describeRoute(sttCloud, lang), /mai-transcribe-2\.5/);
  }
  assert.match(describeRoute(sttCloud, "zh"), /WebSocket/);
  assert.match(describeRoute(sttCloud, "en"), /WebSocket/);

  const ollama = { id: "local", name: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:11434/v1" };
  const priv = dataRoutes({
    ...baseCfg,
    privacy: true,
    providers: [openaiProv, orProv, ollama],
    resolved: {
      stt: null,
      translate: { provider: ollama.id, name: ollama.name, model: "qwen3:8b" },
      answer: { provider: ollama.id, name: ollama.name, model: "qwen3:8b" },
      deep: { provider: ollama.id, name: ollama.name, model: "qwen3:8b" },
      screen: null,
      notes: { provider: ollama.id, name: ollama.name, model: "qwen3:8b" },
      embed: null,
    },
  }, { ocr: true });
  assert.equal(priv.mode, "device");
  assert.equal(priv.routes.length, 8);
  for (const r of priv.routes) {
    assert.ok(r.place === "device" || r.place === "off", `${r.job} had place=${r.place}`);
  }

  const noteZh = localSpeechModelsNote("zh", { privacy: true });
  assert.match(noteZh, /Silero VAD/);
  assert.match(noteZh, /CAM\+\+/);
  assert.match(noteZh, /pyannote/);
  assert.match(noteZh, /本机/);
  assert.doesNotMatch(noteZh, /本地/);
  assert.ok(Array.isArray(alwaysLocal("zh")));
});
