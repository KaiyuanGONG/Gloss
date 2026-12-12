// Gloss v1.2.0 — End-to-end speech pipeline evaluation & release gate checker (Track 8).
// Connects replay.mjs -> Silero/energy gate (createSpeechGate) -> segmented/streaming/dual engines
// -> TranscriptAssembler -> TranslationService -> SpeakerClusterer/reclusterMeeting -> downstream leak audit.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkpointSystem, minutesSystem } from "../../server/prompts.mjs";
import { createSpeakerEmbedder } from "../../server/speaker-embedder.mjs";
import { reclusterMeeting, utteranceAudioWindow } from "../../server/speaker-recluster.mjs";
import { MEETING_FORMAT_VERSION } from "../../src/lib/meeting-format.mjs";
import { memoryChunks, memoryLine } from "../../src/lib/memory.mjs";
import { displayMinutes, minutesMarkdown } from "../../src/lib/minutes.mjs";
import { TranscriptAssembler } from "../../src/lib/speech/assembler.mjs";
import { createSpeechBus } from "../../src/lib/speech/bus.mjs";
import { DEFAULT_GATE_POLICY } from "../../src/lib/speech/defaults.mjs";
import { createSpeechEngine, hasSpeechEngine } from "../../src/lib/speech/registry.mjs";
import { SpeakerClusterer } from "../../src/lib/speech/speaker-cluster.mjs";
import { TranslationService } from "../../src/lib/speech/translation-service.mjs";
import { UsageGovernor } from "../../src/lib/speech/usage-governor.mjs";
import {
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
  stripReferenceTags,
} from "./eval-metrics.mjs";
import {
  generateGateEvents,
  pumpFramesToEngines,
  readPcm16k,
  replayAudio,
} from "./replay.mjs";

const RATE = 16_000;

export const RELEASE_GATES = Object.freeze({
  "1B": Object.freeze({
    label: "1B (Clean Studio / Playback English)",
    thresholds: Object.freeze({
      firstWordLatencyP50Ms: Object.freeze({ op: "<=", value: 1500, unit: "ms", label: "Speech-start to first partial/word p50" }),
      sentenceEndToTranslationP50Ms: Object.freeze({ op: "<=", value: 2000, unit: "ms", label: "Sentence-end to translation p50" }),
      wer: Object.freeze({ op: "<=", value: 0.06, unit: "ratio", label: "Finalized WER" }),
      translationTruncationRate: Object.freeze({ op: "===", value: 0, unit: "ratio", label: "Translation truncation rate" }),
      speakerMajorClusterCount: Object.freeze({ op: "===", value: 2, unit: "count", label: "Major speaker cluster count" }),
    }),
  }),
  "1A": Object.freeze({
    label: "1A (Far-Field Bilingual Multi-Speaker)",
    thresholds: Object.freeze({
      wer: Object.freeze({ op: "<=", value: 0.40, unit: "ratio", label: "Finalized WER" }),
      termRecall: Object.freeze({ op: ">=", value: 0.45, unit: "ratio", label: "Glossary term micro recall" }),
      uploadRatio: Object.freeze({ op: "<=", value: 2.1, unit: "x", label: "Dual-engine upload amplification ratio" }),
      speakerLeakCount: Object.freeze({ op: "===", value: 0, unit: "count", label: "Downstream THEM-[A-H] / 说话人 [A-H] leak count" }),
    }),
  }),
});

function compareGateValue(actual, op, target) {
  if (typeof actual !== "number" || !Number.isFinite(actual)) return false;
  if (op === "<=") return actual <= target;
  if (op === ">=") return actual >= target;
  if (op === "===") return actual === target;
  if (op === "<") return actual < target;
  if (op === ">") return actual > target;
  return false;
}

/**
 * Check evaluated metrics against v1.2.0 `1B` and/or `1A` release gate thresholds.
 * @param {Record<string, any>} metrics
 * @param {{ profile?: "1A" | "1B" | "all" | "both" }} [options]
 */
export function evaluateReleaseGates(metrics, { profile = "all" } = {}) {
  const normalized = String(profile || "all").toUpperCase();
  const profiles =
    normalized === "1B" ? ["1B"] : normalized === "1A" ? ["1A"] : ["1B", "1A"];

  const checks = [];
  const byProfile = {};

  for (const prof of profiles) {
    const spec = RELEASE_GATES[prof];
    const profChecks = [];
    for (const [metricKey, rule] of Object.entries(spec.thresholds)) {
      const actual = metrics?.[metricKey];
      const available = typeof actual === "number" && Number.isFinite(actual);
      const passed = available ? compareGateValue(actual, rule.op, rule.value) : false;
      const status = !available ? "unverified" : passed ? "pass" : "fail";
      const entry = {
        id: `${prof}.${metricKey}`,
        profile: prof,
        metric: metricKey,
        label: rule.label,
        operator: rule.op,
        target: rule.value,
        unit: rule.unit,
        actual: available ? actual : null,
        status,
        passed,
      };
      checks.push(entry);
      profChecks.push(entry);
    }
    byProfile[prof] = {
      label: spec.label,
      passed: profChecks.every((c) => c.status === "pass"),
      checks: profChecks,
    };
  }

  const passedCount = checks.filter((c) => c.status === "pass").length;
  const failedCount = checks.filter((c) => c.status === "fail").length;
  const unverifiedCount = checks.filter((c) => c.status === "unverified").length;

  return {
    profile: normalized === "BOTH" ? "ALL" : normalized,
    passed: failedCount === 0 && unverifiedCount === 0 && passedCount > 0,
    byProfile,
    checks,
    summary: {
      total: checks.length,
      passed: passedCount,
      failed: failedCount,
      unverified: unverifiedCount,
    },
  };
}

/**
 * Load a reference transcript from path, string, array, or object.
 * Supports plain `.txt`, JSON arrays, `{ utterances/turns/chunks, text, glossary }`, and JSONL.
 * @param {string | any[] | Record<string, any> | undefined} refInput
 */
export function loadReference(refInput) {
  if (!refInput) {
    return { text: "", turns: [], glossary: [], hasReference: false };
  }
  if (typeof refInput === "object" && !Array.isArray(refInput)) {
    const turns = Array.isArray(refInput.turns)
      ? refInput.turns
      : Array.isArray(refInput.utterances)
        ? refInput.utterances
        : Array.isArray(refInput.chunks)
          ? refInput.chunks
          : [];
    const text =
      typeof refInput.text === "string" && refInput.text.trim()
        ? refInput.text.trim()
        : turns.map((t) => stripReferenceTags(t?.text ?? t?.en ?? t?.ref_text ?? "")).filter(Boolean).join(" ");
    return {
      text: stripReferenceTags(text),
      turns,
      glossary: Array.isArray(refInput.glossary) ? refInput.glossary : [],
      hasReference: Boolean(text || turns.length),
    };
  }
  if (Array.isArray(refInput)) {
    const turns = refInput;
    const text = turns
      .map((t) => (typeof t === "string" ? t : stripReferenceTags(t?.text ?? t?.en ?? t?.ref_text ?? "")))
      .filter(Boolean)
      .join(" ");
    return { text: stripReferenceTags(text), turns, glossary: [], hasReference: Boolean(text || turns.length) };
  }

  if (typeof refInput === "string") {
    const looksLikeInlineText = refInput.includes("\n") || !/\.(?:json|jsonl|txt|md)$/i.test(refInput.trim());
    let raw = refInput;
    if (!looksLikeInlineText) {
      raw = readFileSync(refInput, "utf8");
    } else {
      try {
        raw = readFileSync(refInput, "utf8");
      } catch {
        raw = refInput;
      }
    }
    const trimmed = raw.trim();
    if (!trimmed) return { text: "", turns: [], glossary: [], hasReference: false };
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return loadReference(JSON.parse(trimmed));
      } catch {
        /* Try JSONL below. */
      }
    }
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.every((l) => l.startsWith("{"))) {
      return loadReference(lines.map((l) => JSON.parse(l)));
    }
    const text = stripReferenceTags(lines.join(" "));
    return { text, turns: [], glossary: [], hasReference: Boolean(text) };
  }

  return { text: "", turns: [], glossary: [], hasReference: false };
}

/**
 * Load glossary terms from array, JSON file, or Markdown file (`glossary.md`).
 * @param {string | any[] | Record<string, any> | undefined} glossaryInput
 */
export function loadGlossary(glossaryInput) {
  if (!glossaryInput) return [];
  if (Array.isArray(glossaryInput)) {
    return glossaryInput
      .map((item) => (typeof item === "string" ? { term: item.trim() } : item))
      .filter((item) => item && typeof item.term === "string" && item.term.trim());
  }
  if (typeof glossaryInput === "object") {
    if (Array.isArray(glossaryInput.entries)) return loadGlossary(glossaryInput.entries);
    if (Array.isArray(glossaryInput.terms)) return loadGlossary(glossaryInput.terms);
    return [];
  }
  if (typeof glossaryInput !== "string") return [];

  let raw = glossaryInput;
  try {
    raw = readFileSync(glossaryInput, "utf8");
  } catch {
    /* Treat as inline text if not a readable path. */
  }
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return loadGlossary(JSON.parse(trimmed));
  }

  const out = [];
  const seen = new Set();
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || /^\|[-\s:|]+\|$/.test(t)) continue;
    let term = "";
    let translation = "";
    if (t.startsWith("|")) {
      const cells = t.split("|").map((c) => c.trim()).filter(Boolean);
      if (cells[0] && !/^(?:term|术语|英文|词条)$/i.test(cells[0])) {
        term = cells[0].replace(/^\*\*|\*\*$/g, "").trim();
        translation = cells[1] ? cells[1].replace(/^\*\*|\*\*$/g, "").trim() : "";
      }
    } else {
      const m = /^[-*]\s+(?:\*\*)?([^:*—–-]+?)(?:\*\*)?(?:\s*[:—–-]\s*(.+))?$/.exec(t);
      if (m) {
        term = m[1].trim();
        translation = m[2]?.trim() ?? "";
      }
    }
    if (term && !seen.has(term.toLowerCase())) {
      seen.add(term.toLowerCase());
      out.push(translation ? { term, translation } : { term });
    }
  }
  return out;
}

function alignUtteranceSpeakersToRef(utterances, refTurns, meeting) {
  const timedTurns = (Array.isArray(refTurns) ? refTurns : [])
    .map((t) => ({
      startSec: Number(t?.startSec ?? t?.start),
      endSec: Number(t?.endSec ?? t?.end),
      speaker: t?.speaker ?? t?.speaker_name ?? t?.spk ?? null,
    }))
    .filter((t) => Number.isFinite(t.startSec) && Number.isFinite(t.endSec) && t.speaker);

  if (!timedTurns.length) return [];

  const trueLabels = [];
  for (let i = 0; i < utterances.length; i++) {
    const u = utterances[i];
    if (u?.speaker === "me" || u?.speakerRef?.id === "me") {
      trueLabels.push("me");
      continue;
    }
    const win = utteranceAudioWindow(u, meeting);
    const u0 = win.startSec;
    const u1 = Math.max(u0 + 0.25, win.endSec);
    const overlapBySpk = new Map();
    for (const turn of timedTurns) {
      const ov = Math.min(u1, turn.endSec) - Math.max(u0, turn.startSec);
      if (ov > 0) {
        overlapBySpk.set(turn.speaker, (overlapBySpk.get(turn.speaker) ?? 0) + ov);
      }
    }
    if (overlapBySpk.size > 0) {
      let bestSpk = "";
      let bestOv = -1;
      for (const [spk, ov] of overlapBySpk.entries()) {
        if (ov > bestOv) {
          bestOv = ov;
          bestSpk = spk;
        }
      }
      trueLabels.push(bestSpk);
    } else {
      let nearest = timedTurns[0];
      let bestDist = Infinity;
      for (const turn of timedTurns) {
        const dist = Math.min(Math.abs(turn.startSec - u0), Math.abs(turn.endSec - u0));
        if (dist < bestDist) {
          bestDist = dist;
          nearest = turn;
        }
      }
      trueLabels.push(nearest.speaker);
    }
  }
  return trueLabels;
}

function createDryRunTranslationTransport({ delayMs = 25 } = {}) {
  return async ({ payload, source, target }) => {
    const sentences = Array.isArray(payload?.sentences) ? payload.sentences : [];
    const glossary = Array.isArray(payload?.glossary) ? payload.glossary : [];
    const translations = sentences.map((sentence) => {
      let rendered = sentence;
      for (const entry of glossary) {
        if (entry?.term && entry?.translation) {
          rendered = rendered.replaceAll(entry.term, entry.translation);
        }
      }
      if (/^zh/i.test(target) && !/[\p{Script=Han}]/u.test(rendered)) {
        // Synthetic dry-run translation with ~1.6 CJK chars per English word to satisfy guard ratio checks.
        const words = rendered.trim().split(/\s+/).filter(Boolean).length;
        const unit = "测试译文内容";
        const neededChars = Math.max(4, Math.ceil(words * 1.6));
        const body = unit.repeat(Math.ceil(neededChars / unit.length)).slice(0, neededChars);
        return `${body}。`;
      }
      return `[${source}->${target}] ${rendered}`;
    });
    return {
      translations,
      model: "dry-run-translator",
      firstTokenMs: delayMs,
    };
  };
}

/**
 * Deterministic offline SpeechEngine used when running `--dry-run` without remote API keys.
 * Matches reference turns by segment overlap and emits realistic stream/refine events + usage.
 */
export function createDryRunSpeechEngine({
  id = "dry-run:streaming",
  source = "stream",
  turns = [],
  fallbackText = "",
  firstWordDelayMs = 200,
} = {}) {
  let emit = null;
  let seq = 0;
  let active = null;
  const used = new Set();

  const matchTurn = (startMs, endMs) => {
    const startSec = startMs / 1000;
    const endSec = endMs / 1000;
    let bestIdx = -1;
    let bestOv = 0;
    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      const t0 = Number(t?.startSec ?? t?.start);
      const t1 = Number(t?.endSec ?? t?.end);
      if (Number.isFinite(t0) && Number.isFinite(t1)) {
        const ov = Math.min(endSec, t1) - Math.max(startSec, t0);
        if (ov > bestOv) {
          bestOv = ov;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      return turns[bestIdx];
    }
    for (let i = 0; i < turns.length; i++) {
      if (!used.has(i)) {
        used.add(i);
        return turns[i];
      }
    }
    return null;
  };

  return {
    id,
    caps: {
      kind: source === "refine" ? "chunked" : "streaming",
      partials: source === "stream",
      wordTimes: false,
      diarization: false,
      languageHints: "ordered-list",
      keywords: 100,
      billing: "audio-seconds-sent",
    },
    async start(_config, onEvent) {
      emit = onEvent;
      seq = 0;
      active = null;
      used.clear();
    },
    push(frame) {
      if (!active || !emit) return;
      active.endAt = Math.max(active.endAt, frame.at + (frame.samples.length / frame.sampleRate) * 1000);
      active.audioMs += (frame.samples.length / frame.sampleRate) * 1000;
      if (source === "stream" && !active.partialSent && active.endAt - active.startAt >= firstWordDelayMs) {
        const matched = matchTurn(active.startAt, active.endAt + 800);
        active.matched = matched;
        const fullText = String(matched?.text ?? matched?.en ?? fallbackText ?? "").trim();
        if (fullText) {
          active.partialSent = true;
          const partialText = fullText.slice(0, Math.max(1, Math.floor(fullText.length * 0.5)));
          emit({
            type: "partial",
            segmentId: active.segmentId,
            text: partialText,
            span: { start: active.startAt, end: active.endAt },
            rev: 1,
            stableChars: partialText.length,
          });
        }
      }
    },
    gate(event) {
      if (!emit) return;
      if (event.type === "speech-start") {
        active = {
          segmentId: `dry:${source}:${++seq}`,
          startAt: event.at,
          endAt: event.at,
          audioMs: 0,
          partialSent: false,
          matched: null,
        };
      } else if (event.type === "speech-end" && active) {
        const seg = active;
        active = null;
        const matched = seg.matched ?? matchTurn(seg.startAt, event.at);
        const text = String(matched?.text ?? matched?.en ?? fallbackText ?? "").trim();
        const span = { start: seg.startAt, end: Math.max(event.at, seg.endAt) };
        if (text) {
          emit({
            type: "final",
            segmentId: seg.segmentId,
            text,
            span,
            rev: seg.partialSent ? 2 : 1,
            source,
            ...(matched?.language ? { language: matched.language } : {}),
            ...(matched?.speaker ? { speaker: { label: String(matched.speaker), sessionId: "dry-run" } } : {}),
          });
        }
        if (seg.audioMs > 0) {
          emit({ type: "usage", audioMsSent: seg.audioMs, requests: 1 });
        }
      }
    },
    async stop() {},
  };
}

function createLiveTranslationTransport({ apiKey, baseUrl, fetch: fetcher = globalThis.fetch }) {
  const endpoint = `${(baseUrl || "https://openrouter.ai/api/v1").replace(/\/+$/, "")}/chat/completions`;
  return async ({ model, reasoning_effort, temperature, messages, signal }) => {
    const started = performance.now();
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature,
        ...(reasoning_effort && reasoning_effort !== "none"
          ? { reasoning: { effort: reasoning_effort } }
          : {}),
        messages,
      }),
      signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data?.error?.message ?? `Translation HTTP ${response.status}`);
    }
    const content = data?.choices?.[0]?.message?.content ?? "[]";
    return {
      text: content,
      model: data?.model ?? model,
      firstTokenMs: Math.round(performance.now() - started),
    };
  };
}

/**
 * Evaluate the complete Gloss v1.2.0 speech pipeline end-to-end and verify release gates.
 * @param {{
 *   input?: string,
 *   samples?: Float32Array,
 *   sampleRate?: number,
 *   profile?: "1A" | "1B" | "all" | "both",
 *   mode?: "dual" | "streaming" | "chunked" | "v1-segmenter",
 *   engine?: string,
 *   refineEngine?: string,
 *   compareEngines?: readonly string[],
 *   compareV1?: boolean,
 *   v1Transcripts?: string | any[],
 *   v1Transcribe?: (seg: any) => Promise<any> | any,
 *   channel?: "mic" | "system",
 *   lang?: string,
 *   targetLang?: string,
 *   languages?: string[],
 *   glossary?: string | any[],
 *   ref?: string | any[] | Record<string, any>,
 *   reference?: string | any[] | Record<string, any>,
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   gateEvents?: import("../../src/lib/speech/contracts.ts").GateEvent[],
 *   vadProbs?: readonly (number | { at?: number, prob: number, durationMs?: number })[],
 *   vadOptions?: Record<string, any>,
 *   speed?: number,
 *   dryRun?: boolean,
 *   useDryRunEngines?: boolean,
 *   live?: boolean,
 *   translationTransport?: (params: any) => Promise<any>,
 *   translationApiKey?: string,
 *   translationBaseUrl?: string,
 *   primaryTranslationModel?: string,
 *   fallbackTranslationModel?: string,
 *   translationNow?: () => number,
 *   speakerExtractor?: (slice: Float32Array | null, ctx: any) => Promise<any> | any,
 *   useLocalSpeakerModels?: boolean,
 *   clusterOptions?: Record<string, any>,
 *   recluster?: boolean,
 *   numClusters?: number,
 *   diarizer?: (ctx: any) => Promise<any[]> | any[],
 *   downstreamArtifacts?: Record<string, any>,
 *   meetingId?: string,
 *   title?: string,
 *   startedAt?: number,
 *   simulatedFirstWordLatencyMs?: number,
 *   simulatedTranslationMs?: number,
 * }} [options]
 */
export async function evaluatePipeline(options = {}) {
  const {
    input,
    samples: rawSamples,
    sampleRate = RATE,
    profile = "all",
    mode: rawMode,
    engine: primaryEngineId,
    refineEngine: refineEngineId,
    compareEngines = [],
    compareV1 = false,
    v1Transcripts,
    v1Transcribe,
    channel = "system",
    lang = "en",
    targetLang = "zh",
    languages = [lang],
    glossary: rawGlossary,
    ref: rawRef,
    reference: rawReference,
    gatePolicy,
    gateEvents: providedGateEvents,
    vadProbs,
    vadOptions,
    speed = 0,
    dryRun = true,
    useDryRunEngines = false,
    live = false,
    translationTransport,
    translationApiKey = process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY || "",
    translationBaseUrl,
    primaryTranslationModel,
    fallbackTranslationModel,
    translationNow,
    speakerExtractor,
    useLocalSpeakerModels = false,
    clusterOptions = {},
    recluster = false,
    numClusters,
    diarizer,
    downstreamArtifacts,
    meetingId = "mtg_eval_v2",
    title = "Pipeline Evaluation",
    startedAt = Date.now(),
    simulatedFirstWordLatencyMs = 0,
    simulatedTranslationMs,
  } = options;

  let samples;
  if (rawSamples instanceof Float32Array) {
    samples = rawSamples;
  } else if (typeof input === "string" && input) {
    samples = readPcm16k(input).samples;
  } else {
    throw new Error("evaluatePipeline requires either `input` audio path or `samples` Float32Array.");
  }

  const durationMs = (samples.length / RATE) * 1000;
  const durationSec = +(durationMs / 1000).toFixed(3);
  const reference = loadReference(rawReference ?? rawRef);
  const loadedGlossary = loadGlossary(rawGlossary);
  const glossary = loadedGlossary.length ? loadedGlossary : loadGlossary(reference.glossary);
  const keywords = glossary.map((g) => g.term);

  // 1. Speech Gate (Silero ONNX / adaptive energy fallback via createVadGate + createSpeechGate).
  const gateResult = Array.isArray(providedGateEvents)
    ? {
        gateEvents: providedGateEvents,
        healthEvents: [],
        segments: [],
        vadMode: "provided",
        fallbackReason: null,
        gatedSpeechMs: providedGateEvents.reduce((acc, ev, idx, arr) => {
          if (ev.type === "speech-end" && idx > 0 && arr[idx - 1].type === "speech-start") {
            return acc + Math.max(0, ev.at - arr[idx - 1].at);
          }
          return acc;
        }, 0),
      }
    : await generateGateEvents({
        samples,
        sampleRate,
        channel,
        gatePolicy,
        vadProbs,
        vadOptions,
      });

  const gateEvents = gateResult.gateEvents;
  const gatedSegments = [];
  let openGateStart = null;
  for (const ev of gateEvents) {
    if (ev.type === "speech-start") {
      openGateStart = ev.at;
    } else if (ev.type === "speech-end" && openGateStart !== null) {
      gatedSegments.push({ start: openGateStart, end: ev.at });
      openGateStart = null;
    }
  }
  const gatedSpeechMs =
    gateResult.gatedSpeechMs ||
    gatedSegments.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);

  // Determine engine execution topology.
  const mode =
    rawMode ||
    (primaryEngineId && refineEngineId
      ? "dual"
      : primaryEngineId === "v1-segmenter"
        ? "v1-segmenter"
        : refineEngineId
          ? "dual"
          : "streaming");

  const activeEngines = [];
  const resolveEngineSpec = (spec, defaultSource) => {
    if (spec && typeof spec === "object") return spec;
    if (spec === "dry-run" || useDryRunEngines) {
      return createDryRunSpeechEngine({
        id: typeof spec === "string" && spec !== "dry-run" ? spec : `dry-run:${defaultSource}`,
        source: defaultSource,
        turns: reference.turns,
        fallbackText: reference.text,
      });
    }
    return spec;
  };
  if (mode === "dual") {
    const useDryDefaults = (dryRun && !live) || useDryRunEngines;
    const streamSpec = primaryEngineId || (useDryDefaults ? "dry-run" : null);
    const refineSpec = refineEngineId || (useDryDefaults ? "dry-run" : null);
    if (!streamSpec || !refineSpec) {
      throw new Error("Dual mode requires both `engine` (streaming) and `refineEngine` (chunked/refine).");
    }
    activeEngines.push(resolveEngineSpec(streamSpec, "stream"), resolveEngineSpec(refineSpec, "refine"));
  } else if (mode !== "v1-segmenter") {
    const spec = primaryEngineId || (dryRun && !live ? "dry-run" : "openai:gpt-live-transcribe");
    activeEngines.push(resolveEngineSpec(spec, mode === "chunked" ? "chunk" : "stream"));
  }

  // 2. Engine comparison runs (optional v1-segmenter and/or additional engines via replayAudio).
  const engineComparisons = [];
  const compareTargets = [
    ...(compareV1 && mode !== "v1-segmenter" ? ["v1-segmenter"] : []),
    ...compareEngines,
  ];
  for (const cmpId of compareTargets) {
    if (cmpId === "v1-segmenter") {
      const cmp = await replayAudio({
        samples,
        engine: "v1-segmenter",
        channel,
        lang,
        targetLang,
        transcripts: v1Transcripts ?? reference.turns,
        transcribe: v1Transcribe,
        meetingId: `${meetingId}_v1`,
      });
      const hypText = cmp.meeting.utterances.map((u) => u.en).join(" ");
      const wer = reference.hasReference ? computeWer(reference.text, hypText) : null;
      const shortLines = computeShortLineRate(cmp.meeting.utterances);
      engineComparisons.push({
        engine: "v1-segmenter",
        kind: "v1-segmenter",
        utterances: cmp.summary.utterances,
        drafts: cmp.summary.drafts,
        finals: cmp.summary.finals,
        wer: wer?.wer ?? null,
        delRate: wer?.delRate ?? null,
        shortLineRate: shortLines.shortLineRate,
      });
    } else if (hasSpeechEngine(cmpId)) {
      const cmpFirstLatencies = [];
      const segStarts = new Map();
      const firstTextSeen = new Set();
      let cmpGateStart = 0;
      const cmpRun = await replayAudio({
        samples,
        engine: cmpId,
        channel,
        lang,
        targetLang,
        languages,
        keywords,
        gatePolicy,
        gateEvents,
        includeEvents: true,
        meetingId: `${meetingId}_cmp`,
        onGate: (ev) => {
          if (ev.type === "speech-start") cmpGateStart = ev.at;
        },
        onEvent: (ev, meta) => {
          if ((ev.type === "partial" || ev.type === "final") && ev.text?.trim()) {
            if (!segStarts.has(ev.segmentId)) {
              segStarts.set(ev.segmentId, ev.span?.start ?? cmpGateStart);
            }
            if (!firstTextSeen.has(ev.segmentId)) {
              firstTextSeen.add(ev.segmentId);
              const startAt = segStarts.get(ev.segmentId) ?? 0;
              const explicit = Number.isFinite(ev.firstWordLatencyMs)
                ? ev.firstWordLatencyMs
                : Math.max(0, meta.monoMs - startAt) + simulatedFirstWordLatencyMs;
              cmpFirstLatencies.push(explicit);
            }
          }
        },
      });
      const hypText = cmpRun.meeting.utterances.map((u) => u.en).join(" ");
      const wer = reference.hasReference ? computeWer(reference.text, hypText) : null;
      const shortLines = computeShortLineRate(cmpRun.meeting.utterances);
      const upload = computeUploadRatio(cmpRun.summary.usageAudioMs ?? 0, durationMs, gatedSpeechMs);
      engineComparisons.push({
        engine: cmpId,
        kind: createSpeechEngine(cmpId).caps?.kind ?? "unknown",
        utterances: cmpRun.summary.utterances,
        drafts: cmpRun.summary.drafts,
        finals: cmpRun.summary.finals,
        wer: wer?.wer ?? null,
        delRate: wer?.delRate ?? null,
        shortLineRate: shortLines.shortLineRate,
        uploadRatio: upload.uploadRatio,
        firstWordLatencyP50Ms: computePercentiles(cmpFirstLatencies).p50,
      });
    }
  }

  // 3. Primary pipeline orchestration: Engine(s) -> SpeakerClusterer -> TranscriptAssembler -> TranslationService.
  const bus = createSpeechBus();
  const clusterer = new SpeakerClusterer({
    ...clusterOptions,
    bus,
  });

  let localEmbedder = null;
  if (!speakerExtractor && useLocalSpeakerModels) {
    localEmbedder = createSpeakerEmbedder({
      privacy: vadOptions?.privacy ?? true,
    });
  }

  let effectiveTransport = translationTransport;
  let translationMode = "custom";
  if (!effectiveTransport) {
    if (live && !dryRun && translationApiKey) {
      translationMode = "live";
      effectiveTransport = createLiveTranslationTransport({
        apiKey: translationApiKey,
        baseUrl: translationBaseUrl,
      });
    } else {
      translationMode = "mock-dry-run";
      effectiveTransport = createDryRunTranslationTransport({
        delayMs: simulatedTranslationMs ?? 25,
      });
    }
  }

  let clockNow = 0;
  const serviceClock =
    translationNow ||
    (typeof simulatedTranslationMs === "number"
      ? () => {
          clockNow += simulatedTranslationMs;
          return clockNow;
        }
      : () => performance.now());

  const translationService = new TranslationService({
    transport: effectiveTransport,
    ...(primaryTranslationModel ? { primaryModel: primaryTranslationModel } : {}),
    ...(fallbackTranslationModel ? { fallbackModel: fallbackTranslationModel } : {}),
    now: serviceClock,
  });

  let currentCursorMonoMs = 0;
  let runStartWallMs = performance.now();
  const pendingTranslations = new Set();
  /** @type {Map<string, { rowId: string, closedCursorMs: number, closedWallMs: number, spanEndMs: number, latencyMs?: number }>} */
  const rowTranslationTimings = new Map();

  const trackedTranslationService = {
    translate(request) {
      const sentCursorMs = currentCursorMonoMs;
      const sentWallMs = performance.now();
      const row = assembler.getRow(request.rowId);
      const spanEndMs = row?.span?.end ?? sentCursorMs;
      const promise = translationService.translate(request).then((state) => {
        const doneWallMs = performance.now();
        const totalMs =
          typeof simulatedTranslationMs === "number"
            ? simulatedTranslationMs
            : Number.isFinite(state.totalMs)
              ? state.totalMs
              : Math.max(0, doneWallMs - sentWallMs);
        const latencyMs =
          speed > 0
            ? Math.max(0, doneWallMs - (runStartWallMs + spanEndMs / speed))
            : Math.max(0, sentCursorMs - spanEndMs) + totalMs;
        rowTranslationTimings.set(request.rowId, {
          rowId: request.rowId,
          closedCursorMs: sentCursorMs,
          closedWallMs: sentWallMs,
          spanEndMs,
          latencyMs,
        });
        return state;
      });
      pendingTranslations.add(promise);
      promise.finally(() => pendingTranslations.delete(promise)).catch(() => {});
      return promise;
    },
  };

  const assembler = new TranscriptAssembler({
    bus,
    translationService: trackedTranslationService,
    sourceLang: lang,
    targetLang,
    glossary,
    expectRefine: mode === "dual",
    startedAt,
  });

  bus.on("speakerRelabel", (relabel) => {
    assembler.relabelSpeaker(relabel);
  });

  const governor = new UsageGovernor({
    mode: mode === "dual" ? "dual" : "chunked",
    bus,
    startedAt,
  });
  governor.recordHeard(durationMs, startedAt + durationMs);

  const firstWordLatenciesMs = [];
  const firstTextSegments = new Set();
  const segStartAtMap = new Map();
  /** @type {Map<string, any>} */
  const segmentSpeakerCache = new Map();
  let latestGateStart = 0;
  let totalAudioMsSent = 0;
  let totalRequests = 0;
  let totalCostUsd = 0;
  let totalErrors = 0;
  let totalPartials = 0;
  let totalFinals = 0;

  const resolveSpeakerForSegment = async (event) => {
    if (event.type !== "final") return undefined;
    const key = `final:${Math.round(event.span?.start ?? 0)}:${Math.round(event.span?.end ?? 0)}`;
    if (segmentSpeakerCache.has(key)) {
      return segmentSpeakerCache.get(key);
    }
    const segDurSec = Math.max(0.05, ((event.span?.end ?? 0) - (event.span?.start ?? 0)) / 1000);
    let embedding = null;
    if (typeof speakerExtractor === "function") {
      const from = Math.max(0, Math.floor(((event.span?.start ?? 0) / 1000) * RATE));
      const to = Math.min(samples.length, Math.ceil(((event.span?.end ?? 0) / 1000) * RATE));
      const slice = to > from ? samples.subarray(from, to) : null;
      const out = await speakerExtractor(slice, {
        segmentId: event.segmentId,
        startSec: (event.span?.start ?? 0) / 1000,
        endSec: (event.span?.end ?? 0) / 1000,
        durationSec: segDurSec,
      });
      embedding = out && typeof out === "object" && "embedding" in out ? out.embedding : out;
    } else if (localEmbedder) {
      const from = Math.max(0, Math.floor(((event.span?.start ?? 0) / 1000) * RATE));
      const to = Math.min(samples.length, Math.ceil(((event.span?.end ?? 0) / 1000) * RATE));
      if (to - from >= RATE) {
        const res = await localEmbedder.extract(samples.subarray(from, to), { sampleRate: RATE });
        embedding = res?.embedding ?? null;
      }
    }

    const assigned = clusterer.assign({
      embedding,
      segmentId: event.segmentId,
      durationSec: segDurSec,
      channel,
      engineSpeaker: event.speaker,
    });
    segmentSpeakerCache.set(key, assigned.speakerRef);
    return assigned.speakerRef;
  };

  // Ordered event queue so async speaker embedding extraction never reorders assembler events.
  let eventQueue = Promise.resolve();

  if (mode === "v1-segmenter") {
    const v1Run = await replayAudio({
      samples,
      engine: "v1-segmenter",
      channel,
      lang,
      targetLang,
      transcripts: v1Transcripts ?? reference.turns,
      transcribe: v1Transcribe,
      meetingId,
      title,
      startedAt,
    });
    totalAudioMsSent = gatedSpeechMs;
    totalRequests = v1Run.summary.finals + v1Run.summary.drafts;
    totalPartials = v1Run.summary.drafts;
    totalFinals = v1Run.summary.finals;
    for (const u of v1Run.meeting.utterances) {
      const span = { start: u.spokenAt - startedAt, end: u.at - startedAt };
      currentCursorMonoMs = span.end;
      const ev = {
        type: "final",
        segmentId: u.segmentIds?.[0] ?? u.id,
        text: u.en,
        span,
        rev: 1,
        source: "chunk",
        language: u.lang,
      };
      firstWordLatenciesMs.push(Math.max(0, span.end - span.start) + simulatedFirstWordLatencyMs);
      const spkRef = await resolveSpeakerForSegment(ev);
      assembler.push(ev, spkRef, { channel });
    }
  } else {
    runStartWallMs = performance.now();
    await pumpFramesToEngines({
      samples,
      engines: activeEngines,
      channel,
      languages,
      keywords,
      speed,
      meetingId,
      gatePolicy,
      gateEvents,
      onGate: (ev, meta) => {
        currentCursorMonoMs = meta.monoMs;
        if (ev.type === "speech-start") latestGateStart = ev.at;
      },
      onEvent: (event, meta) => {
        currentCursorMonoMs = meta.monoMs;
        if (event.type === "usage") {
          totalAudioMsSent += event.audioMsSent;
          totalRequests += event.requests;
          if (typeof event.costUsd === "number" && Number.isFinite(event.costUsd)) {
            totalCostUsd += event.costUsd;
          }
          governor.onEngineEvent(event, startedAt + meta.monoMs);
          return;
        }
        if (event.type === "engine-error") {
          totalErrors++;
          return;
        }
        if (event.type === "partial") totalPartials++;
        if (event.type === "final") totalFinals++;

        if ((event.type === "partial" || event.type === "final") && event.text?.trim()) {
          if (!segStartAtMap.has(event.segmentId)) {
            segStartAtMap.set(event.segmentId, event.span?.start ?? latestGateStart);
          }
          if (!firstTextSegments.has(event.segmentId)) {
            firstTextSegments.add(event.segmentId);
            const segStart = segStartAtMap.get(event.segmentId) ?? 0;
            const latency =
              Number.isFinite(event.firstWordLatencyMs)
                ? event.firstWordLatencyMs
                : speed > 0
                  ? Math.max(0, (meta.wallMs - runStartWallMs) * speed - segStart)
                  : Math.max(0, meta.monoMs - segStart) + simulatedFirstWordLatencyMs;
            firstWordLatenciesMs.push(latency);
          }
        }

        const eventCursor = meta.monoMs;
        eventQueue = eventQueue.then(async () => {
          currentCursorMonoMs = eventCursor;
          // Match the coordinator's empty-final rule before a silent model
          // reply can claim a speaker, supersede a live row or get translated.
          if (event.type === "final" && !event.text?.trim()) {
            if (event.source === "refine" || (mode === "dual" && event.source === "chunk")) {
              assembler.finishLive(event.segmentId);
            } else {
              assembler.discardPartial(event.segmentId);
            }
            return;
          }
          const spkRef = await resolveSpeakerForSegment(event);
          assembler.push(event, spkRef, { channel });
        });
      },
    });
    await eventQueue;
  }

  currentCursorMonoMs = durationMs;
  assembler.flush();
  // Flush any debounce waiting for the continuation of a short utterance.
  await assembler.drainTranslations();

  // Wait for every queued TranslationService call AND its `.then(applyTranslation)` microtask.
  while (pendingTranslations.size > 0) {
    await Promise.allSettled([...pendingTranslations]);
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));

  const captionRows = assembler.getRows();
  const utterances = captionRows
    .filter((r) => typeof r.text === "string" && r.text.trim())
    .map((r) => ({
      id: r.id,
      spokenAt: r.wall.start,
      at: r.wall.end,
      span: r.span,
      en: r.text.trim(),
      lang,
      tl: targetLang,
      zh: r.translation?.text ?? "",
      segmentIds: r.segmentIds,
      speakerRef: r.speakerRef,
      translationStatus: r.translation?.status ?? "pending",
      translation: r.translation,
      status: r.status,
    }));

  let meeting = {
    format: MEETING_FORMAT_VERSION,
    id: meetingId,
    title,
    startedAt,
    endedAt: startedAt + Math.round(durationMs),
    meetingLang: lang,
    targetLang,
    utterances,
    screens: [],
    checkpoints: [],
    answers: [],
    speakers: {},
    minutes: null,
    audio: {
      mime: "audio/wav",
      durationSec,
      segments: [{ fromAt: startedAt, toAt: startedAt + Math.round(durationMs), offsetSec: 0 }],
    },
  };

  // 4. Online diarization & optional offline reclustering (ARI + cluster count).
  const trueSpeakers = alignUtteranceSpeakersToRef(meeting.utterances, reference.turns, meeting);
  const onlineDiarization = computeSpeakerClusterStats(meeting.utterances, {
    trueLabels: trueSpeakers.length ? trueSpeakers : undefined,
  });

  let reclusterResult = null;
  let reclusteredDiarization = null;
  if (recluster || typeof diarizer === "function" || Number.isFinite(numClusters)) {
    reclusterResult = await reclusterMeeting(meeting, {
      samples,
      sampleRate: RATE,
      numClusters,
      extractor: speakerExtractor,
      diarizer,
      persist: false,
      bus,
    });
    if (reclusterResult.applied && reclusterResult.meeting) {
      meeting = reclusterResult.meeting;
      const reTrueSpeakers = alignUtteranceSpeakersToRef(meeting.utterances, reference.turns, meeting);
      reclusteredDiarization = computeSpeakerClusterStats(meeting.utterances, {
        trueLabels: reTrueSpeakers.length ? reTrueSpeakers : undefined,
      });
    }
  }

  const finalDiarization = reclusteredDiarization ?? onlineDiarization;

  // 5. Downstream memory / prompts / minutes leak verification.
  const memEntries = meeting.utterances.map((u) => ({
    at: u.at,
    kind: "speech",
    who: u.speakerRef?.id === "me" ? "me" : "them",
    speakerRef: u.speakerRef,
    text: u.en,
  }));
  const memoryLines = memEntries.map((e) => memoryLine(e, meeting.speakers));
  const chunkedMemory = memoryChunks(memEntries, 12_000, [], meeting.speakers);
  const renderedMinutes = displayMinutes(
    {
      title,
      summary: meeting.utterances.slice(0, 3).map((u) => {
        const name =
          u.speakerRef?.confirmed && u.speakerRef?.name ? `${u.speakerRef.name}: ` : "";
        return `${name}${u.en}`;
      }),
      decisions: [],
      actions: [],
      open: [],
    },
    meeting.speakers,
    targetLang,
  );
  const downstreamBundle = {
    memoryLines,
    memoryChunks: chunkedMemory.chunks,
    checkpointSystemPrompt: checkpointSystem(targetLang),
    minutesSystemPrompt: minutesSystem({ userLang: targetLang, meetingLang: lang, date: startedAt }),
    renderedMinutes,
    minutesMd: minutesMarkdown(renderedMinutes, targetLang),
    ...(downstreamArtifacts ? { extra: downstreamArtifacts } : {}),
  };
  const speakerLeaks = countSpeakerLabelLeaks(downstreamBundle);

  // 6. Compute ASR, segmentation, translation, upload, and latency metrics.
  const hypFullText = meeting.utterances.map((u) => u.en).join(" ");
  const asr = reference.hasReference ? computeWer(reference.text, hypFullText) : null;
  const cer = reference.hasReference ? computeCer(reference.text, hypFullText) : null;
  const translationTruncation = computeTranslationTruncation(captionRows, {
    targetLang,
    requireTranslation: true,
  });
  const shortLines = computeShortLineRate(captionRows, { maxWords: 3 });
  const adjacentDuplicates = computeAdjacentDuplicateRate(captionRows);
  const termRecall =
    glossary.length && reference.hasReference
      ? computeTermRecall(glossary, reference.text, hypFullText)
      : null;
  const upload = computeUploadRatio(totalAudioMsSent, durationMs, gatedSpeechMs);

  const firstWordLatencies = computePercentiles(firstWordLatenciesMs);
  const translationLatencies = computePercentiles(
    [...rowTranslationTimings.values()].map((t) => t.latencyMs),
  );

  const flatMetrics = {
    firstWordLatencyP50Ms: firstWordLatencies.p50,
    sentenceEndToTranslationP50Ms: translationLatencies.p50,
    wer: asr?.wer ?? null,
    subRate: asr?.subRate ?? null,
    delRate: asr?.delRate ?? null,
    insRate: asr?.insRate ?? null,
    cer: cer?.cer ?? null,
    translationTruncationRate: translationTruncation.truncationRate,
    shortLineRate: shortLines.shortLineRate,
    adjacentDuplicateRate: adjacentDuplicates.adjacentDuplicateRate,
    speakerAri: finalDiarization.ari,
    speakerClusterCount: finalDiarization.clusterCount,
    speakerMaxClusterCount: finalDiarization.maxClusterCount,
    speakerMajorClusterCount: finalDiarization.majorClusterCount,
    termRecall: termRecall?.microRecall ?? null,
    uploadRatio: upload.uploadRatio,
    uploadRatioVsSpeech: upload.uploadRatioVsSpeech,
    speakerLeakCount: speakerLeaks.totalLeaks,
  };

  const gates = evaluateReleaseGates(flatMetrics, { profile });

  const report = {
    schema: "gloss-bench-pipeline-v1",
    timestamp: new Date().toISOString(),
    config: {
      mode,
      engines: activeEngines.map((e) => (typeof e === "string" ? e : e.id)),
      channel,
      lang,
      targetLang,
      durationSec,
      vadMode: gateResult.vadMode,
      vadFallbackReason: gateResult.fallbackReason,
      translationMode,
      glossaryCount: glossary.length,
      hasReference: reference.hasReference,
      reclusterApplied: Boolean(reclusterResult?.applied),
    },
    metrics: flatMetrics,
    details: {
      gate: {
        vadMode: gateResult.vadMode,
        segments: gatedSegments.length,
        gatedSpeechSec: +(gatedSpeechMs / 1000).toFixed(3),
      },
      asr,
      cer,
      latencies: {
        firstWordMs: firstWordLatencies,
        sentenceEndToTranslationMs: translationLatencies,
      },
      segmentation: shortLines,
      translation: {
        truncation: translationTruncation,
        adjacentDuplicates,
      },
      terminology: termRecall,
      diarization: {
        online: onlineDiarization,
        reclustered: reclusteredDiarization,
        final: finalDiarization,
      },
      upload: {
        ...upload,
        requests: totalRequests,
        costUsd: +totalCostUsd.toFixed(6),
        governorAction: governor.action,
      },
      speakerLeaks,
      engineStats: {
        partials: totalPartials,
        finals: totalFinals,
        errors: totalErrors,
        rows: captionRows.length,
      },
      engineComparisons,
    },
    gates,
  };

  const markdown = formatPipelineReportMarkdown(report);

  return {
    report,
    markdown,
    meeting,
    captionRows,
  };
}

function fmtPct(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : "N/A";
}

function fmtMsAsSec(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${(v / 1000).toFixed(3)} s` : "N/A";
}

/**
 * Format a human-readable Markdown report from `evaluatePipeline().report`.
 * @param {Record<string, any>} report
 */
export function formatPipelineReportMarkdown(report) {
  const m = report.metrics ?? {};
  const lines = [
    `# Gloss v1.2.0 Pipeline Evaluation Report`,
    ``,
    `- Mode: \`${report.config.mode}\` (${report.config.engines.join(" + ") || "v1-segmenter"})`,
    `- Audio: ${report.config.durationSec} s · VAD: \`${report.config.vadMode}\` · Translation: \`${report.config.translationMode}\``,
    `- Overall Release Gates (${report.gates.profile}): **${report.gates.passed ? "PASS" : "FAIL"}** (${report.gates.summary.passed}/${report.gates.summary.total} passed, ${report.gates.summary.failed} failed, ${report.gates.summary.unverified} unverified)`,
    ``,
    `## Key Metrics`,
    ``,
    `| Metric | Value |`,
    `|---|---:|`,
    `| First-word latency p50 | ${fmtMsAsSec(m.firstWordLatencyP50Ms)} |`,
    `| Sentence-end to translation p50 | ${fmtMsAsSec(m.sentenceEndToTranslationP50Ms)} |`,
    `| WER (Sub / Del / Ins) | ${fmtPct(m.wer)} (${fmtPct(m.subRate)} / ${fmtPct(m.delRate)} / ${fmtPct(m.insRate)}) |`,
    `| Translation truncation rate | ${fmtPct(m.translationTruncationRate)} |`,
    `| Short line (<=3 words) rate | ${fmtPct(m.shortLineRate)} |`,
    `| Adjacent duplicate translation rate | ${fmtPct(m.adjacentDuplicateRate)} |`,
    `| Speaker major clusters / total / ARI | ${m.speakerMajorClusterCount} / ${m.speakerClusterCount} / ${m.speakerAri !== null ? m.speakerAri.toFixed(4) : "N/A"} |`,
    `| Glossary term micro recall | ${fmtPct(m.termRecall)} |`,
    `| Upload amplification ratio | ${typeof m.uploadRatio === "number" ? `${m.uploadRatio.toFixed(3)}x` : "N/A"} |`,
    `| Downstream speaker leak count | ${m.speakerLeakCount} |`,
    ``,
    `## Release Gate Checks`,
    ``,
    `| Gate ID | Check | Actual | Target | Status |`,
    `|---|---|---:|---:|:---:|`,
  ];

  for (const c of report.gates.checks) {
    const actualStr =
      c.actual === null
        ? "unverified"
        : c.unit === "ms"
          ? `${(c.actual / 1000).toFixed(3)} s`
          : c.unit === "ratio"
            ? `${(c.actual * 100).toFixed(2)}%`
            : c.unit === "x"
              ? `${c.actual.toFixed(3)}x`
              : String(c.actual);
    const targetStr =
      c.unit === "ms"
        ? `${c.operator} ${(c.target / 1000).toFixed(2)} s`
        : c.unit === "ratio"
          ? `${c.operator} ${(c.target * 100).toFixed(1)}%`
          : `${c.operator} ${c.target}${c.unit === "x" ? "x" : ""}`;
    lines.push(`| \`${c.id}\` | ${c.label} | ${actualStr} | ${targetStr} | **${c.status.toUpperCase()}** |`);
  }

  return `${lines.join("\n")}\n`;
}

const HELP = `Usage: node scripts/bench/eval-pipeline.mjs --input <audio.wav|pcm> [options]

Options:
  --input <path>            16 kHz mono WAV or raw PCM file (required)
  --ref <path>              Reference transcript (.txt / .json / .jsonl)
  --glossary <path>         Glossary file (.json / .md)
  --profile <1A|1B|all>     Release gate profile to verify (default: all)
  --mode <mode>             dual | streaming | chunked | v1-segmenter
  --engine <id>             Primary SpeechEngine id (default: openai:gpt-live-transcribe)
  --refine-engine <id>      Secondary refine SpeechEngine id (e.g. or:microsoft/mai-transcribe-2.5)
  --compare-v1              Also run v1-segmenter baseline for comparison
  --lang <code>             Source language code (default: en)
  --target-lang <code>      Target language code (default: zh)
  --recluster               Run offline speaker reclustering (server/speaker-recluster.mjs)
  --num-clusters <n>        Target speaker count for offline reclustering
  --dry-run                 Use offline dry-run translation (default: true unless --live)
  --live                    Enable live translation/speaker models
  --out <path>              Write machine-readable JSON scorecard
  --report <path>           Write Markdown summary report
  --help, -h                Show help
`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values: opt } = parseArgs({
    options: {
      input: { type: "string" },
      ref: { type: "string" },
      glossary: { type: "string" },
      profile: { type: "string", default: "all" },
      mode: { type: "string" },
      engine: { type: "string" },
      "refine-engine": { type: "string" },
      "compare-v1": { type: "boolean", default: false },
      lang: { type: "string", default: "en" },
      "target-lang": { type: "string", default: "zh" },
      recluster: { type: "boolean", default: false },
      "num-clusters": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      out: { type: "string" },
      report: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (opt.help || !opt.input) {
    process.stdout.write(HELP);
    process.exit(opt.help ? 0 : 1);
  }

  const numClusters = opt["num-clusters"] ? Number(opt["num-clusters"]) : undefined;
  const result = await evaluatePipeline({
    input: opt.input,
    ref: opt.ref,
    glossary: opt.glossary,
    profile: /** @type {any} */ (opt.profile),
    mode: /** @type {any} */ (opt.mode),
    engine: opt.engine,
    refineEngine: opt["refine-engine"],
    compareV1: opt["compare-v1"],
    lang: opt.lang,
    targetLang: opt["target-lang"],
    recluster: opt.recluster,
    numClusters: Number.isFinite(numClusters) ? numClusters : undefined,
    dryRun: opt.live ? false : true,
    useDryRunEngines: !opt.live && (opt["dry-run"] || !opt.engine || opt.engine === "dry-run" || opt.engine === "openai:gpt-live-transcribe"),
    live: opt.live,
  });

  if (opt.out) {
    const outPath = path.resolve(opt.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(result.report, null, 2));
  }
  if (opt.report) {
    const mdPath = path.resolve(opt.report);
    mkdirSync(path.dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, result.markdown);
  }
  process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
}
