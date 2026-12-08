import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import {
  MEETING_FORMAT_VERSION,
  cleanSegmentIds,
  cleanSpeakerRef,
  cleanTranslationStatus,
  hasFormat3Fields,
  migrateMeetingRecord,
  normalizeSavedLine,
} from "../src/lib/meeting-format.mjs";
import { createSpeechBus, speechBus } from "../src/lib/speech/bus.mjs";
import {
  DEFAULT_GATE_POLICY,
  DEFAULT_USAGE_LIMITS_CHUNKED,
  DEFAULT_USAGE_LIMITS_DUAL,
  SPEECH_PIPELINES,
  STT_PLANS,
  isDownstreamReady,
} from "../src/lib/speech/defaults.mjs";
import {
  clearSpeechEngines,
  createSpeechEngine,
  hasSpeechEngine,
  listSpeechEngines,
  registerSpeechEngine,
} from "../src/lib/speech/registry.mjs";
import { createWebRuntime } from "../src/web-runtime/router.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { replayAudio } from "../scripts/bench/replay.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-speech-contracts-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");

const configMod = await import("../server/config.mjs");
const historyMod = await import("../server/history.mjs");
const appMod = await import("../server/app.mjs");

test.after(() => {
  clearSpeechEngines();
  speechBus.clear();
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("speech defaults and downstream readiness guard match frozen contracts", () => {
  assert.deepEqual(SPEECH_PIPELINES, ["v1", "v2"]);
  assert.deepEqual(STT_PLANS, ["auto", "mai-hybrid", "openai-only", "chunked"]);
  assert.deepEqual(DEFAULT_GATE_POLICY, {
    onProb: 0.5,
    offProb: 0.35,
    minSilenceMs: 500,
    softMaxMs: 12_000,
    softPauseMs: 250,
    hardMaxMs: 20_000,
    preRollMs: 200,
    postRollMs: 200,
  });
  assert.deepEqual(DEFAULT_USAGE_LIMITS_CHUNKED, {
    maxUploadRatio: 1.3,
    maxRequestsPerMin: 40,
    maxBacklogSegments: 6,
    maxReconnectsPer10Min: 5,
  });
  assert.deepEqual(DEFAULT_USAGE_LIMITS_DUAL, {
    maxUploadRatio: 2.3,
    maxRequestsPerMin: 60,
    maxBacklogSegments: 6,
    maxReconnectsPer10Min: 5,
  });
  assert.equal(isDownstreamReady(null), false);
  assert.equal(isDownstreamReady({ status: "partial" }), false);
  assert.equal(isDownstreamReady({ status: "closed" }), false);
  assert.equal(isDownstreamReady({ status: "final" }), true);
});

test("speech engine registry and event bus isolate handlers safely", () => {
  clearSpeechEngines();
  assert.throws(() => registerSpeechEngine("", () => ({})), TypeError);
  assert.throws(() => registerSpeechEngine("mock", "not-a-fn"), TypeError);
  assert.throws(() => createSpeechEngine("missing"), /Unknown speech engine/);

  registerSpeechEngine("mock:test", () => ({
    id: "mock:test",
    caps: {
      kind: "chunked",
      partials: false,
      wordTimes: false,
      diarization: false,
      languageHints: "none",
      keywords: 0,
      billing: "audio-seconds-sent",
    },
    async start() {},
    push() {},
    gate() {},
    async stop() {},
  }));
  assert.equal(hasSpeechEngine("mock:test"), true);
  assert.deepEqual(listSpeechEngines(), ["mock:test"]);
  assert.equal(createSpeechEngine("mock:test").id, "mock:test");
  clearSpeechEngines();
  assert.deepEqual(listSpeechEngines(), []);

  const bus = createSpeechBus();
  const seen = [];
  let offFirst;
  offFirst = bus.on("gate", (event) => {
    seen.push(`1:${event.type}`);
    offFirst();
  });
  bus.on("gate", (event) => seen.push(`2:${event.type}`));
  bus.emit("gate", { type: "speech-start", channel: "system", at: 100, prob: 0.9 });
  bus.emit("gate", { type: "speech-end", channel: "system", at: 400, reason: "pause" });
  assert.deepEqual(seen, ["1:speech-start", "2:speech-start", "2:speech-end"]);
  bus.clear("gate");
  bus.emit("gate", { type: "gate-health", channel: "system", vad: "energy", level: 0 });
  assert.equal(seen.length, 3);
});

test("settings maintain dual-runtime parity with v1 default and validate v2 options", async () => {
  assert.equal(configMod.defaults.speechPipeline, "v1");
  assert.equal(configMod.defaults.sttPlan, "auto");
  assert.equal(configMod.defaults.farField, false);

  const initialServer = configMod.publicConfig();
  assert.equal(initialServer.speechPipeline, "v1");
  assert.equal(initialServer.sttPlan, "auto");
  assert.equal(initialServer.farField, false);

  const updatedServer = configMod.updateSettings({
    speechPipeline: "v2",
    sttPlan: "mai-hybrid",
    farField: true,
  });
  assert.equal(updatedServer.speechPipeline, "v2");
  assert.equal(updatedServer.sttPlan, "mai-hybrid");
  assert.equal(updatedServer.farField, true);

  const ignoredServer = configMod.updateSettings({
    speechPipeline: "v99",
    sttPlan: "invalid-plan",
    farField: "yes",
  });
  assert.equal(ignoredServer.speechPipeline, "v2");
  assert.equal(ignoredServer.sttPlan, "mai-hybrid");
  assert.equal(ignoredServer.farField, true);
  configMod.updateSettings({ speechPipeline: "v1", sttPlan: "auto", farField: false });

  const runtime = createWebRuntime({ db: createMemoryStorage() });
  const getInitial = await (await runtime.request("/api/config", { method: "GET" })).json();
  assert.equal(getInitial.speechPipeline, "v1");
  assert.equal(getInitial.sttPlan, "auto");
  assert.equal(getInitial.farField, false);

  await runtime.request("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ speechPipeline: "v2", sttPlan: "openai-only", farField: true }),
  });
  await runtime.request("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ speechPipeline: "bogus", sttPlan: "bogus", farField: 1 }),
  });
  const getAfter = await (await runtime.request("/api/config", { method: "GET" })).json();
  assert.equal(getAfter.speechPipeline, "v2");
  assert.equal(getAfter.sttPlan, "openai-only");
  assert.equal(getAfter.farField, true);

  const app = appMod.createApp();
  assert.equal(app.locals.speech.bus, speechBus);
  assert.equal(runtime.speech.bus, speechBus);
  assert.equal(typeof app.locals.speech.registerEngine, "function");
  assert.equal(typeof runtime.speech.createEngine, "function");
});

test("meeting.json format 3 migration preserves legacy format 2 data losslessly across disk and web runtime", async () => {
  const legacy = {
    format: 2,
    id: "mtg_legacy_1",
    title: "Legacy sync",
    startedAt: 1000,
    endedAt: 5000,
    utterances: [
      { id: "u1", at: 1200, en: "Hello team", zh: "大家好", speaker: "them", spk: "A" },
      { id: "u2", at: 2200, en: "Hold on", draftZh: "稍等", speaker: "me" },
    ],
    screens: [{ at: 1500, n: 1, title: "Agenda", summary: "Kickoff", points: ["Q1"] }],
    checkpoints: [{ from: 1000, to: 3000, title: "Intro", points: ["Started"] }],
    answers: [{ at: 2000, question: "Budget?", raw: "100k" }],
    speakers: { A: { name: "Alice" } },
    minutes: { summary: ["Covered budget"], decisions: [], actions: [], questions: [] },
  };
  const migrated = migrateMeetingRecord(legacy);
  assert.equal(legacy.format, 2, "does not mutate caller object");
  assert.equal(migrated.format, MEETING_FORMAT_VERSION);
  assert.deepEqual(migrated.screens, legacy.screens);
  assert.deepEqual(migrated.checkpoints, legacy.checkpoints);
  assert.deepEqual(migrated.answers, legacy.answers);
  assert.deepEqual(migrated.minutes, legacy.minutes);
  assert.deepEqual(migrated.utterances[0].speakerRef, {
    id: "A",
    confirmed: true,
    name: "Alice",
    source: "embedding",
  });
  assert.equal(migrated.utterances[0].translationStatus, "final");
  assert.deepEqual(migrated.utterances[1].speakerRef, {
    id: "me",
    confirmed: true,
    source: "channel",
  });
  assert.equal(migrated.utterances[1].translationStatus, "streaming");

  assert.equal(cleanSegmentIds(["  seg-1 ", "", 42]).length, 1);
  assert.equal(cleanSpeakerRef({ id: "S1", confirmed: true, source: "bogus" }), undefined);
  assert.equal(cleanTranslationStatus("incomplete"), "incomplete");
  assert.equal(cleanTranslationStatus("unknown"), undefined);
  assert.equal(hasFormat3Fields({}, [{ translationStatus: "incomplete" }]), true);
  assert.equal(Object.hasOwn(normalizeSavedLine({ at: 1, en: "hi" }), "speakerRef"), false);

  // Disk persistence: pure v1 stays format 2, v2/format-3 session writes format 3.
  historyMod.archiveMeeting({
    utterances: [{ id: "u_v1", at: 1000, en: "Legacy line", status: "final" }],
  }, "mtg_v1_stay2");
  assert.equal(historyMod.getMeeting("mtg_v1_stay2").format, 2);

  historyMod.archiveMeeting({
    utterances: [{
      id: "u_v2",
      at: 1000,
      en: "Long unverified sentence",
      status: "incomplete",
      segmentIds: ["mtg_v2_fmt3:system:1"],
      speakerRef: { id: "S1", confirmed: true, source: "embedding", score: 0.91 },
    }],
  }, "mtg_v2_fmt3");
  const diskSaved = historyMod.getMeeting("mtg_v2_fmt3");
  assert.equal(diskSaved.format, 3);
  assert.deepEqual(diskSaved.utterances[0].segmentIds, ["mtg_v2_fmt3:system:1"]);
  assert.equal(diskSaved.utterances[0].translationStatus, "incomplete");
  assert.equal(diskSaved.utterances[0].speakerRef.score, 0.91);

  // Web runtime IndexedDB storage: v3 fields round-trip cleanly with format 3.
  const runtime = createWebRuntime({ db: createMemoryStorage() });
  const archiveRes = await runtime.request("/api/meetings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "mtg_web_fmt3",
      session: {
        utterances: [{
          id: "u_web_1",
          at: 3000,
          en: "French and English phrase",
          status: "incomplete",
          segmentIds: ["mtg_web_fmt3:system:1", "mtg_web_fmt3:system:2"],
          speakerRef: { id: "S2", confirmed: false, source: "channel" },
        }],
      },
    }),
  });
  assert.equal(archiveRes.status, 200);
  const fetched = await (await runtime.request("/api/meetings/mtg_web_fmt3", { method: "GET" })).json();
  assert.equal(fetched.format, 3);
  assert.equal(fetched.utterances[0].translationStatus, "incomplete");
  assert.deepEqual(fetched.utterances[0].segmentIds, ["mtg_web_fmt3:system:1", "mtg_web_fmt3:system:2"]);
});

test("bench replay harness replays 16k WAV through v1-segmenter and registered SpeechEngine", async () => {
  const rate = 16_000;
  const samples = new Float32Array(rate * 3); // 0.3s silence + 1.2s tone + 1.5s silence
  for (let i = Math.floor(rate * 0.3); i < Math.floor(rate * 1.5); i++) {
    samples[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / rate);
  }
  const wavPath = path.join(dir, "sample.wav");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(wavPath, Buffer.from(encodeWav(samples, rate)));

  const v1Run = await replayAudio({
    input: wavPath,
    engine: "v1-segmenter",
    transcripts: [{ text: "First segmented utterance." }],
  });
  assert.equal(v1Run.meeting.format, 3);
  assert.equal(v1Run.summary.finals, 1);
  assert.equal(v1Run.meeting.utterances[0].en, "First segmented utterance.");
  assert.deepEqual(v1Run.meeting.utterances[0].segmentIds, ["mtg_bench_replay:system:1"]);

  registerSpeechEngine("mock:replay-engine", () => {
    let emit;
    const gateEvents = [];
    return {
      id: "mock:replay-engine",
      caps: {
        kind: "streaming",
        partials: true,
        wordTimes: false,
        diarization: false,
        languageHints: "ordered-list",
        keywords: 10,
        billing: "audio-seconds-sent",
      },
      async start(_cfg, onEvent) {
        emit = onEvent;
      },
      push() {},
      gate(event) {
        gateEvents.push(event);
        if (event.type === "speech-start") {
          emit({
            type: "partial",
            segmentId: "seg_1",
            text: "Mock",
            span: { start: event.at, end: event.at + 200 },
            rev: 1,
            stableChars: 4,
          });
        } else if (event.type === "speech-end") {
          emit({
            type: "final",
            segmentId: "seg_1",
            text: "Mock streaming result.",
            span: { start: 300, end: event.at },
            rev: 2,
            source: "stream",
            speaker: { label: "S1", sessionId: "sess1" },
          });
        }
      },
      async stop() {},
    };
  });

  try {
    const outPath = path.join(dir, "replay-out", "meeting.json");
    const v2Run = await replayAudio({
      input: wavPath,
      engine: "mock:replay-engine",
      meetingId: "mtg_mock_v2",
    });
    assert.equal(v2Run.meeting.format, 3);
    assert.equal(v2Run.summary.drafts >= 1, true);
    assert.equal(v2Run.meeting.utterances[0].en, "Mock streaming result.");
    assert.equal(v2Run.meeting.utterances[0].speakerRef.id, "S1");

    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const cliOut = execFileSync(process.execPath, [
      "scripts/bench/replay.mjs",
      "--input",
      wavPath,
      "--engine",
      "v1-segmenter",
      "--out",
      outPath,
    ], { cwd: repoRoot, encoding: "utf8" });
    const summary = JSON.parse(cliOut.trim());
    assert.equal(summary.engine, "v1-segmenter");
    assert.equal(summary.finals, 1);
    const written = JSON.parse(readFileSync(outPath, "utf8"));
    assert.equal(written.format, 3);
  } finally {
    clearSpeechEngines();
  }
});
