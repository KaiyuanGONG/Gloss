// Tests for Gloss v1.2.0 Track 8 unified evaluation suite (`scripts/bench/`).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import {
  ASSEMBLYAI_STREAMING_ENGINE_ID,
  SONIOX_STREAMING_ENGINE_ID,
} from "../src/lib/speech/engines/streaming-placeholder.mjs";
import {
  DEEPGRAM_NOVA3_ENGINE_ID,
  evaluateStreamingCandidates,
} from "../scripts/bench/eval-streaming-candidates.mjs";
import { evaluateFarfieldAB } from "../scripts/bench/eval-farfield-ab.mjs";
import {
  computeAdjustedRandIndex,
  computeAdjacentDuplicateRate,
  computeCer,
  computePercentiles,
  computeShortLineRate,
  computeSpeakerClusterStats,
  computeTermRecall,
  computeTranslationTruncation,
  computeUploadRatio,
  computeWer,
  countSpeakerLabelLeaks,
} from "../scripts/bench/eval-metrics.mjs";
import { evaluatePipeline } from "../scripts/bench/eval-pipeline.mjs";
import { generateGateEvents, readPcm16k } from "../scripts/bench/replay.mjs";

const RATE = 16_000;

/**
 * Force adaptive energy VAD in tests that synthesize harmonic tones so tests stay
 * fast, offline, and independent of whether Silero ONNX binaries exist locally.
 */
const ENERGY_VAD_OPTIONS = {
  privacy: true,
  ort: {
    InferenceSession: {
      create: async () => {
        throw new Error("synthetic-test-energy-vad");
      },
    },
  },
};

/**
 * Build deterministic 16 kHz mono Float32Array audio with voiced tone bursts at turn spans.
 * @param {readonly { startSec: number, endSec: number, amp?: number, f0?: number }[]} turns
 * @param {number} totalSec
 * @param {number} [noiseAmp]
 */
function buildMultiTurnAudio(turns, totalSec, noiseAmp = 0.0005) {
  const totalSamples = Math.round(totalSec * RATE);
  const out = new Float32Array(totalSamples);
  // Deterministic low-amplitude ambient floor.
  let seed = 0x12345678;
  for (let i = 0; i < totalSamples; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = ((seed & 0xffff) / 32768) - 1;
    out[i] = white * noiseAmp;
  }
  for (const turn of turns) {
    const start = Math.max(0, Math.floor(turn.startSec * RATE));
    const end = Math.min(totalSamples, Math.ceil(turn.endSec * RATE));
    const amp = turn.amp ?? 0.2;
    const f0 = turn.f0 ?? 220;
    for (let i = start; i < end; i++) {
      const t = i / RATE;
      const harmonic =
        0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.3 * Math.sin(2 * Math.PI * f0 * 2.1 * t) +
        0.15 * Math.sin(2 * Math.PI * f0 * 3.4 * t);
      out[i] += amp * harmonic;
    }
  }
  return out;
}

/**
 * Build explicit 32 ms VAD probabilities from timed turns (deterministic gate timing).
 * @param {readonly { startSec: number, endSec: number }[]} turns
 * @param {number} totalSec
 */
function buildVadProbs(turns, totalSec) {
  const frameMs = 32;
  const totalFrames = Math.ceil((totalSec * 1000) / frameMs);
  const probs = [];
  for (let i = 0; i < totalFrames; i++) {
    const midSec = (i * frameMs + frameMs / 2) / 1000;
    const active = turns.some((t) => midSec >= t.startSec && midSec <= t.endSec);
    probs.push(active ? 0.95 : 0.02);
  }
  return probs;
}

/**
 * Build an orthogonal 8-dimensional unit embedding for cluster index k.
 * @param {number} k
 */
function orthoEmbedding(k) {
  const v = new Float32Array(8);
  v[k % 8] = 1;
  return v;
}

/**
 * Create a scripted SpeechEngine that emits deterministic partial + final events from
 * timed segments driven by `gate` events (matching real streaming engines).
 */
function createScriptedEngine({ id, source = "stream", caps = {}, scriptedTurns, usageMultiplier = 1 }) {
  let emit = null;
  let config = null;
  let seq = 0;
  let active = null;
  let audioMsSent = 0;

  function findTurn(startMs, endMs, index) {
    let best = null;
    let bestOv = 0;
    for (const t of scriptedTurns) {
      const tStart = (t.startSec ?? 0) * 1000;
      const tEnd = (t.endSec ?? 0) * 1000;
      const ov = Math.min(endMs, tEnd) - Math.max(startMs, tStart);
      if (ov > bestOv) {
        bestOv = ov;
        best = t;
      }
    }
    return best ?? scriptedTurns[index] ?? null;
  }

  return {
    id,
    caps: {
      kind: source === "chunk" ? "chunk" : "stream",
      languages: ["en", "zh"],
      maxHoursPerSession: 4,
      billing: "audio-seconds-sent",
      ...caps,
    },
    async start(cfg, onEvent) {
      config = cfg;
      emit = onEvent;
      seq = 0;
      audioMsSent = 0;
    },
    gate(ev) {
      if (!emit || !config) return;
      if (ev.type === "speech-start") {
        active = {
          id: `${config.meetingId}:${config.channel}:${++seq}`,
          index: seq - 1,
          span: { start: ev.at, end: ev.at },
          partialEmitted: false,
        };
      } else if (ev.type === "speech-end" && active) {
        active.span.end = Math.max(active.span.end, ev.at);
        const turn = findTurn(active.span.start, active.span.end, active.index);
        const finalText = turn?.text ?? "";
        if (finalText) {
          emit({
            type: "final",
            segmentId: active.id,
            text: finalText,
            span: { ...active.span },
            rev: 2,
            source,
            speaker: turn?.speakerHint,
            language: config.languages?.[0] ?? "en",
          });
        }
        active = null;
      }
    },
    push(frame) {
      if (!active || !emit) return;
      const ms = (frame.samples.length / frame.sampleRate) * 1000;
      active.span.end = Math.max(active.span.end, frame.at + ms);
      audioMsSent += ms * usageMultiplier;

      if (!active.partialEmitted && source === "stream" && frame.at - active.span.start >= 160) {
        active.partialEmitted = true;
        const turn = findTurn(active.span.start, active.span.end + 800, active.index);
        const words = String(turn?.text ?? "").trim().split(/\s+/).filter(Boolean);
        if (words.length > 0) {
          emit({
            type: "partial",
            segmentId: active.id,
            text: words.slice(0, Math.min(3, words.length)).join(" "),
            span: { ...active.span },
            rev: 1,
            stableChars: 0,
            ...(Number.isFinite(turn?.firstWordLatencyMs)
              ? { firstWordLatencyMs: turn.firstWordLatencyMs }
              : {}),
          });
        }
      }
    },
    async stop() {
      if (emit && audioMsSent > 0) {
        emit({ type: "usage", audioMsSent, requests: Math.max(1, seq) });
      }
    },
  };
}

test("eval-metrics: WER/CER, translation truncation, short lines, duplicates, ARI, leaks, term recall, and upload ratio", () => {
  const exact = computeWer(
    "[?] We need Kubernetes [听不清] gRPC retries today.",
    "we need kubernetes grpc retries today",
  );
  assert.equal(exact.wer, 0);
  assert.equal(exact.sub, 0);
  assert.equal(exact.del, 0);
  assert.equal(exact.ins, 0);

  const edits = computeWer("one two three four", "one two five");
  assert.equal(edits.nRef, 4);
  assert.equal(edits.hits, 2);
  assert.equal(edits.sub, 1);
  assert.equal(edits.del, 1);
  assert.equal(edits.ins, 0);
  assert.equal(edits.wer, 0.5);
  assert.equal(edits.delRate, 0.25);

  const cer = computeCer("你好世界", "你好");
  assert.equal(cer.cer, 0.5);
  assert.equal(cer.del, 2);

  const trunc = computeTranslationTruncation(
    [
      {
        text: "Good morning everyone, let us review the launch plan carefully.",
        translation: { text: "各位早上好，我们来仔细回顾一下发布计划。", status: "done" },
      },
      {
        text: "We observed severe buffer underruns when multiple audio channels restarted during reconnect.",
        translation: { text: "好的。", status: "done" }, // 12 EN words -> 2 ZH chars => truncated
      },
      {
        text: "Please check latency.",
        translation: { text: "", status: "done" }, // missing
      },
    ],
    { targetLang: "zh" },
  );
  assert.equal(trunc.evaluatedRows, 3);
  assert.equal(trunc.truncatedCount, 2);
  assert.equal(trunc.missingCount, 1);
  assert.ok(Math.abs(trunc.truncationRate - 2 / 3) < 1e-6);

  const cleanTrunc = computeTranslationTruncation([
    {
      text: "Please review the release checklist before shipping.",
      translation: { text: "请在发布前检查发版核对清单。", status: "done" },
    },
  ]);
  assert.equal(cleanTrunc.truncationRate, 0);

  const short = computeShortLineRate([
    { text: "Okay then." },
    { text: "And because," },
    { text: "This sentence has far more than three words inside it." },
    { text: "Wait..." },
  ]);
  assert.equal(short.totalLines, 4);
  assert.equal(short.shortLines, 3);
  assert.equal(short.shortLineRate, 0.75);
  assert.equal(short.ellipsisLines, 1);

  const dup = computeAdjacentDuplicateRate([
    { text: "First.", translation: { text: "第一句我们需要检查完整的流水线配置参数。" } },
    { text: "First duplicate.", translation: { text: "第一句我们需要检查完整的流水线配置参数。" } },
    { text: "Prefix dup.", translation: { text: "第一句我们需要检查完整的流水线配置参数以及后续的采样路径。" } },
  ]);
  assert.equal(dup.pairsChecked, 2);
  assert.equal(dup.adjacentDuplicates, 2);
  assert.equal(dup.adjacentDuplicateRate, 1);

  // ARI is invariant to arbitrary cluster ID permutations.
  const ariExact = computeAdjustedRandIndex(["A", "A", "B", "B", "A"], ["S2", "S2", "S1", "S1", "S2"]);
  assert.equal(ariExact, 1);
  const ariOverSplit = computeAdjustedRandIndex(["A", "A", "B", "B", "B", "B"], ["C1", "C2", "C3", "C4", "C5", "C4"]);
  assert.ok(ariOverSplit < 1 && ariOverSplit >= 0);

  const clusterStats = computeSpeakerClusterStats(
    [
      { speakerRef: { id: "me" } },
      { speakerRef: { id: "S1", confirmed: false } },
      { speakerRef: { id: "S1", confirmed: false } },
      { speakerRef: { id: "S2", confirmed: true } },
      { speakerRef: { id: "S2", confirmed: true } },
    ],
    { trueLabels: [null, "Alice", "Alice", "Bob", "Bob"] },
  );
  assert.equal(clusterStats.clusterCount, 2);
  assert.equal(clusterStats.majorClusterCount, 2);
  assert.equal(clusterStats.ari, 1);
  assert.equal(clusterStats.confirmedClusterCount, 1);

  const leaks = countSpeakerLabelLeaks({
    promptHeader: "System rule: Never output THEM-X or SPEAKER-X or 说话人 X.",
    badSummary: "THEM-D asked about latency while 说话人 B replied to THEM-S2.",
    badQuote: "SPEAKER-A noted the issue.",
  });
  assert.equal(leaks.counts.themLetter, 1);
  assert.equal(leaks.counts.zhSpeakerLetter, 1);
  assert.equal(leaks.counts.themCluster, 1);
  assert.equal(leaks.counts.speakerLetter, 1);
  assert.equal(leaks.totalLeaks, 4);

  const cleanLeaks = countSpeakerLabelLeaks({
    promptHeader: "System rule: Never output THEM-X or SPEAKER-X or 说话人 X.",
    summary: "Alice asked Bob about end-to-end latency.",
  });
  assert.equal(cleanLeaks.totalLeaks, 0);

  const termRecall = computeTermRecall(
    [{ term: "Kubernetes", aliases: ["k8s"] }, { term: "gRPC" }, { term: "Prometheus" }],
    "Deploy Kubernetes and gRPC telemetry with Prometheus.",
    "Deploy k8s and grpc telemetry.",
  );
  assert.equal(termRecall.termsEvaluated, 3);
  assert.equal(termRecall.totalHypHits, 2);
  assert.ok(Math.abs(termRecall.microRecall - 2 / 3) < 1e-6);

  const pct = computePercentiles([100, 200, 300, 400]);
  assert.equal(pct.p50, 250);
  const upload = computeUploadRatio(16_000, 10_000, 8_000);
  assert.equal(upload.uploadRatio, 1.6);
  assert.equal(upload.uploadRatioVsSpeech, 2);
});

test("eval-pipeline: 1B gate PASS & FAIL on synthesized 16 kHz multi-turn WAV + CLI export", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gloss-bench-1b-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const turns = [
    { startSec: 0.4, endSec: 2.0, speaker: "Alice", text: "We should finalize the release checklist today.", amp: 0.22, f0: 210 },
    { startSec: 2.8, endSec: 4.4, speaker: "Bob", text: "Latency p50 looks healthy under two seconds.", amp: 0.24, f0: 155 },
    { startSec: 5.2, endSec: 6.8, speaker: "Alice", text: "All downstream prompts omit internal tags.", amp: 0.22, f0: 210 },
    { startSec: 7.6, endSec: 9.2, speaker: "Bob", text: "Shipping cleanly without translation truncation.", amp: 0.24, f0: 155 },
  ];
  const samples = buildMultiTurnAudio(turns, 10.0);
  const wavPath = path.join(dir, "1b.wav");
  const refPath = path.join(dir, "1b-ref.json");
  writeFileSync(wavPath, Buffer.from(encodeWav(samples, RATE)));
  writeFileSync(refPath, JSON.stringify({ turns }, null, 2));

  const decoded = readPcm16k(wavPath);
  assert.equal(decoded.sampleRate, RATE);
  assert.equal(decoded.samples.length, samples.length);

  // Energy fallback should segment all 4 turns cleanly.
  const gateCheck = await generateGateEvents({
    samples: decoded.samples,
    vadOptions: ENERGY_VAD_OPTIONS,
  });
  assert.equal(gateCheck.vadMode, "energy");
  assert.equal(gateCheck.segments.length, 4);

  const translations = new Map([
    ["We should finalize the release checklist today.", "我们今天应该最终敲定发版核对清单。"],
    ["Latency p50 looks healthy under two seconds.", "首字延迟 p50 控制在两秒以内，表现健康。"],
    ["All downstream prompts omit internal tags.", "所有下游提示词都会省略内部编号标签。"],
    ["Shipping cleanly without translation truncation.", "整句译文没有截断，可以顺利发布。"],
  ]);

  const speakerExtractor = async (_slice, ctx) => {
    const mid = (ctx.startSec + ctx.endSec) / 2;
    const isAlice = mid < 2.5 || (mid > 4.8 && mid < 7.2);
    return orthoEmbedding(isAlice ? 0 : 1);
  };

  // 1B PASS run
  const passRun = await evaluatePipeline({
    input: wavPath,
    ref: refPath,
    profile: "1B",
    mode: "dual",
    vadOptions: ENERGY_VAD_OPTIONS,
    speakerExtractor,
    recluster: true,
    numClusters: 2,
    simulatedFirstWordLatencyMs: 280,
    simulatedTranslationMs: 180,
    translationTransport: async (req) => ({
      translations: (req.payload?.sentences ?? []).map(
        (s) => translations.get(s) ?? `完整翻译：${s}`,
      ),
      model: "gemini-3.5-flash-lite",
    }),
    compareV1: true,
  });

  assert.equal(passRun.report.gates.profile, "1B");
  assert.equal(passRun.report.gates.passed, true);
  assert.equal(passRun.report.metrics.wer, 0);
  assert.equal(passRun.report.metrics.translationTruncationRate, 0);
  assert.equal(passRun.report.metrics.speakerMajorClusterCount, 2);
  assert.equal(passRun.report.metrics.speakerAri, 1);
  assert.ok(passRun.report.metrics.firstWordLatencyP50Ms <= 1500);
  assert.ok(passRun.report.metrics.sentenceEndToTranslationP50Ms <= 2000);
  assert.equal(passRun.report.metrics.speakerLeakCount, 0);
  assert.equal(passRun.report.details.engineComparisons.length, 1);
  assert.match(passRun.markdown, /PASS/);

  // 1B FAIL run (high latency, WER > 6%, truncated translation, 4 over-split clusters)
  const badTurns = turns.map((turn, idx) => ({
    ...turn,
    text:
      idx % 2 === 0
        ? "corrupted transcript words repeated across this long failing evaluation sentence."
        : turn.text,
    firstWordLatencyMs: 2200,
  }));
  const badStream = createScriptedEngine({
    id: "mock:bad-stream",
    source: "stream",
    scriptedTurns: badTurns,
  });
  const badRefine = createScriptedEngine({
    id: "mock:bad-refine",
    source: "refine",
    scriptedTurns: badTurns,
  });

  let splitCluster = 0;
  const failRun = await evaluatePipeline({
    samples,
    ref: { turns },
    profile: "1B",
    mode: "dual",
    engine: badStream,
    refineEngine: badRefine,
    vadOptions: ENERGY_VAD_OPTIONS,
    speakerExtractor: async () => orthoEmbedding(splitCluster++),
    simulatedTranslationMs: 2600,
    translationTransport: async (req) => ({
      translations: (req.payload?.sentences ?? []).map(() => "好。"),
      model: "gemini-3.5-flash-lite",
    }),
  });
  assert.equal(failRun.report.gates.passed, false);
  const byKey = new Map(failRun.report.gates.checks.map((c) => [c.metric, c]));
  assert.equal(byKey.get("firstWordLatencyP50Ms").status, "fail");
  assert.equal(byKey.get("sentenceEndToTranslationP50Ms").status, "fail");
  assert.equal(byKey.get("wer").status, "fail");
  assert.equal(byKey.get("translationTruncationRate").status, "fail");
  assert.equal(byKey.get("speakerMajorClusterCount").status, "fail");

  // Explicit CLI invocation verifying `--out` JSON scorecard + `--report` Markdown generation.
  const cliJson = path.join(dir, "cli-1b.json");
  const cliMd = path.join(dir, "cli-1b.md");
  execFileSync(
    process.execPath,
    [
      "scripts/bench/eval-pipeline.mjs",
      "--input",
      wavPath,
      "--ref",
      refPath,
      "--profile",
      "1B",
      "--mode",
      "dual",
      "--dry-run",
      "--out",
      cliJson,
      "--report",
      cliMd,
    ],
    { encoding: "utf8" },
  );
  assert.equal(existsSync(cliJson), true);
  assert.equal(existsSync(cliMd), true);
  const parsedCli = JSON.parse(readFileSync(cliJson, "utf8"));
  assert.equal(parsedCli.schema, "gloss-bench-pipeline-v1");
  assert.equal(parsedCli.gates.profile, "1B");
});

test("eval-pipeline: 1A far-field bilingual gate PASS & FAIL (term recall, upload ratio, leak regex)", async () => {
  const turns = [
    {
      startSec: 0.4,
      endSec: 2.2,
      speaker: "S1",
      text: "We need Kubernetes ingress with gRPC health checks and Prometheus alerts.",
    },
    {
      startSec: 3.0,
      endSec: 4.8,
      speaker: "S2",
      text: "我们必须检查 WebSocket 与 WebRTC 的重连 backoff 机制。",
    },
  ];
  const glossary = [
    { term: "Kubernetes" },
    { term: "gRPC" },
    { term: "Prometheus" },
    { term: "WebSocket" },
    { term: "WebRTC" },
  ];
  const samples = buildMultiTurnAudio(turns, 5.4);
  const vadProbs = buildVadProbs(turns, 5.4);

  const passEngine = createScriptedEngine({
    id: "mock:1a-pass-stream",
    source: "stream",
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.2, text: "We need Kubernetes ingress with gRPC health checks and alerts." },
      { startSec: 3.0, endSec: 4.8, text: "我们必须检查 WebSocket 与 WebRTC 的重连 backoff 机制。" },
    ],
    usageMultiplier: 1,
  });
  const passRefine = createScriptedEngine({
    id: "mock:1a-pass-refine",
    source: "refine",
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.2, text: "We need Kubernetes ingress with gRPC health checks and alerts." },
      { startSec: 3.0, endSec: 4.8, text: "我们必须检查 WebSocket 与 WebRTC 的重连 backoff 机制。" },
    ],
    usageMultiplier: 1,
  });

  const pass1A = await evaluatePipeline({
    samples,
    ref: { turns },
    glossary,
    profile: "1A",
    mode: "dual",
    engine: passEngine,
    refineEngine: passRefine,
    vadProbs,
    simulatedTranslationMs: 120,
    translationTransport: async (req) => ({
      translations: (req.payload?.sentences ?? []).map(
        (s) => `我们需要检查关于 ${String(s).slice(0, 12)} 的完整服务监控和重连退避策略说明。`,
      ),
      model: "gemini-3.5-flash-lite",
    }),
  });

  assert.equal(pass1A.report.gates.profile, "1A");
  assert.equal(pass1A.report.gates.passed, true);
  assert.ok(pass1A.report.metrics.wer <= 0.4);
  assert.ok(pass1A.report.metrics.termRecall >= 0.45);
  assert.ok(pass1A.report.metrics.uploadRatio <= 2.1);
  assert.equal(pass1A.report.metrics.speakerLeakCount, 0);

  // 1A FAIL run: high WER, <45% term recall, >2.1x upload ratio, downstream leak.
  const failEngine = createScriptedEngine({
    id: "mock:1a-fail-stream",
    source: "stream",
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.2, text: "um random" },
      { startSec: 3.0, endSec: 4.8, text: "uh something else" },
    ],
    usageMultiplier: 2.4,
  });
  const failRefine = createScriptedEngine({
    id: "mock:1a-fail-refine",
    source: "refine",
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.2, text: "um random" },
      { startSec: 3.0, endSec: 4.8, text: "uh something else" },
    ],
    usageMultiplier: 1.5,
  });

  const fail1A = await evaluatePipeline({
    samples,
    ref: { turns },
    glossary,
    profile: "1A",
    mode: "dual",
    engine: failEngine,
    refineEngine: failRefine,
    vadProbs,
    downstreamArtifacts: {
      leakedMinutes: "THEM-B mentioned retries while 说话人 A disagreed.",
    },
  });

  assert.equal(fail1A.report.gates.passed, false);
  const byKey = new Map(fail1A.report.gates.checks.map((c) => [c.metric, c]));
  assert.equal(byKey.get("wer").status, "fail");
  assert.equal(byKey.get("termRecall").status, "fail");
  assert.equal(byKey.get("uploadRatio").status, "fail");
  assert.equal(byKey.get("speakerLeakCount").status, "fail");
  assert.equal(fail1A.report.metrics.speakerLeakCount, 2);
});

test("eval-streaming-candidates: mock/dry-run comparison across OpenAI, Soniox, AssemblyAI, and Deepgram", async () => {
  const turns = [
    { startSec: 0.4, endSec: 2.0, text: "We need Kubernetes streaming captions with low latency." },
    { startSec: 2.8, endSec: 4.4, text: "AssemblyAI bills by session duration instead of VAD audio." },
  ];
  const samples = buildMultiTurnAudio(turns, 5.2);
  const vadProbs = buildVadProbs(turns, 5.2);

  const openaiEngine = createScriptedEngine({
    id: "openai:gpt-live-transcribe",
    scriptedTurns: turns.map((t) => ({ ...t, firstWordLatencyMs: 290 })),
  });
  const sonioxEngine = createScriptedEngine({
    id: SONIOX_STREAMING_ENGINE_ID,
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.0, text: "We need Kubernetes captions with low latency.", firstWordLatencyMs: 180 },
      { startSec: 2.8, endSec: 4.4, text: "AssemblyAI bills by session duration instead of VAD audio.", firstWordLatencyMs: 200 },
    ],
  });
  const aaiEngine = createScriptedEngine({
    id: ASSEMBLYAI_STREAMING_ENGINE_ID,
    caps: { billing: "session-duration" },
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.0, text: "We need Kubernetes streaming captions with low cost.", firstWordLatencyMs: 310 },
      { startSec: 2.8, endSec: 4.4, text: "AssemblyAI bills by session duration instead of audio.", firstWordLatencyMs: 340 },
    ],
  });
  const deepgramEngine = createScriptedEngine({
    id: DEEPGRAM_NOVA3_ENGINE_ID,
    scriptedTurns: [
      { startSec: 0.4, endSec: 2.0, text: "We need streaming captions.", firstWordLatencyMs: 210 },
      { startSec: 2.8, endSec: 4.4, text: "AssemblyAI bills by session duration.", firstWordLatencyMs: 220 },
    ],
  });

  const { report, markdown } = await evaluateStreamingCandidates({
    samples,
    ref: { turns },
    vadProbs,
    candidates: ["openai", "soniox", "assemblyai", "deepgram"],
    engines: {
      "openai:gpt-live-transcribe": openaiEngine,
      [SONIOX_STREAMING_ENGINE_ID]: sonioxEngine,
      [ASSEMBLYAI_STREAMING_ENGINE_ID]: aaiEngine,
      [DEEPGRAM_NOVA3_ENGINE_ID]: deepgramEngine,
    },
  });

  assert.equal(report.candidates.length, 4);
  assert.equal(report.recommendedCandidateId, "openai:gpt-live-transcribe");

  const byId = new Map(report.candidates.map((c) => [c.id, c]));
  assert.equal(byId.get("openai:gpt-live-transcribe").wer, 0);
  assert.equal(byId.get("openai:gpt-live-transcribe").firstWordLatencyP50Ms, 290);
  assert.ok(byId.get(SONIOX_STREAMING_ENGINE_ID).delRate > 0);
  assert.ok(byId.get(DEEPGRAM_NOVA3_ENGINE_ID).wer > byId.get(SONIOX_STREAMING_ENGINE_ID).wer);

  // Billing model distinction: AssemblyAI uses flat session-duration rate; Soniox scales by gated speech ratio (<1x).
  const aai = byId.get(ASSEMBLYAI_STREAMING_ENGINE_ID);
  const soniox = byId.get(SONIOX_STREAMING_ENGINE_ID);
  assert.equal(aai.billingModel, "session-duration");
  assert.equal(aai.estimatedUsdPerMeetingHour, aai.listUsdPerHour);
  assert.equal(soniox.billingModel, "audio-seconds-sent");
  assert.ok(soniox.estimatedUsdPerMeetingHour < soniox.listUsdPerHour);
  assert.match(markdown, /Deepgram Nova-3/);

  // Verify default --dry-run fixture fallback with no injected engines + CLI export.
  const dryRes = await evaluateStreamingCandidates({
    samples,
    ref: { turns },
    vadProbs,
    candidates: ["openai", "soniox", "assemblyai", "deepgram"],
    dryRun: true,
  });
  assert.equal(dryRes.report.candidates.length, 4);
  for (const c of dryRes.report.candidates) {
    assert.equal(c.mode, "dry-run");
    assert.equal(c.wer, 0);
  }

  const cliDir = mkdtempSync(path.join(os.tmpdir(), "gloss-candidates-cli-"));
  try {
    const cliWav = path.join(cliDir, "in.wav");
    const cliRef = path.join(cliDir, "ref.json");
    const cliJson = path.join(cliDir, "out.json");
    const cliMd = path.join(cliDir, "out.md");
    writeFileSync(cliWav, Buffer.from(encodeWav(samples, RATE)));
    writeFileSync(cliRef, JSON.stringify({ turns }, null, 2));
    execFileSync(
      process.execPath,
      [
        "scripts/bench/eval-streaming-candidates.mjs",
        "--input",
        cliWav,
        "--ref",
        cliRef,
        "--candidates",
        "openai,soniox,assemblyai,deepgram",
        "--dry-run",
        "--out",
        cliJson,
        "--report",
        cliMd,
      ],
      { encoding: "utf8" },
    );
    const cliReport = JSON.parse(readFileSync(cliJson, "utf8"));
    assert.equal(cliReport.schema, "gloss-bench-streaming-candidates-v1");
    assert.equal(cliReport.candidates.length, 4);
    assert.equal(existsSync(cliMd), true);
  } finally {
    rmSync(cliDir, { recursive: true, force: true });
  }
});

test("eval-farfield-ab: T1 dual-track WAV comparison (raw NS/AGC off vs attenuated processed track)", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gloss-farfield-ab-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const turns = [
    { startSec: 0.4, endSec: 2.0, text: "Raw farfield track captures the soft speaker cleanly." },
    { startSec: 2.8, endSec: 4.4, text: "Aggressive noise suppression swallows quiet distant sentences." },
    { startSec: 5.2, endSec: 6.8, text: "Calibrated preprocessing should preserve full segment coverage." },
  ];

  // Raw track preserves all 3 turns clearly; processed track simulates aggressive NS/AGC
  // crushing the middle quiet far-field turn down near ambient floor so energy gate misses it.
  const rawSamples = buildMultiTurnAudio(
    [
      { ...turns[0], amp: 0.16, f0: 210 },
      { ...turns[1], amp: 0.15, f0: 170 },
      { ...turns[2], amp: 0.17, f0: 205 },
    ],
    7.4,
    0.002,
  );
  const procSamples = buildMultiTurnAudio(
    [
      { ...turns[0], amp: 0.16, f0: 210 },
      { ...turns[1], amp: 0.001, f0: 170 }, // over-attenuated turn missed by VAD
      { ...turns[2], amp: 0.16, f0: 205 },
    ],
    7.4,
    0.002,
  );

  const rawPath = path.join(dir, "raw.wav");
  const procPath = path.join(dir, "processed.wav");
  const refPath = path.join(dir, "ref.json");
  writeFileSync(rawPath, Buffer.from(encodeWav(rawSamples, RATE)));
  writeFileSync(procPath, Buffer.from(encodeWav(procSamples, RATE)));
  writeFileSync(refPath, JSON.stringify({ turns }, null, 2));

  const { report, markdown } = await evaluateFarfieldAB({
    dir,
    ref: refPath,
    vadOptions: ENERGY_VAD_OPTIONS,
    lang: "en",
  });

  assert.equal(report.tracks.raw.coverage.refTurnHitRate, 1);
  assert.ok(report.tracks.processed.coverage.refTurnHitRate < 1);
  assert.equal(report.tracks.raw.asr.wer, 0);
  assert.ok(report.tracks.processed.asr.delRate > report.tracks.raw.asr.delRate);
  assert.ok(report.tracks.processed.asr.wer > 0.2);
  assert.equal(report.recommendation.recommendedTrack, "raw");
  assert.equal(report.recommendation.recommendedConstraints.noiseSuppression, false);
  assert.equal(report.recommendation.recommendedConstraints.autoGainControl, false);
  assert.match(markdown, /Recommendation/);

  // CLI verification for eval-farfield-ab.mjs
  const abJson = path.join(dir, "ab.json");
  const abMd = path.join(dir, "ab.md");
  execFileSync(
    process.execPath,
    [
      "scripts/bench/eval-farfield-ab.mjs",
      "--dir",
      dir,
      "--ref",
      refPath,
      "--out",
      abJson,
      "--report",
      abMd,
    ],
    { encoding: "utf8" },
  );
  const parsedAb = JSON.parse(readFileSync(abJson, "utf8"));
  assert.equal(parsedAb.schema, "gloss-bench-farfield-ab-v1");
  assert.equal(existsSync(abMd), true);
});
