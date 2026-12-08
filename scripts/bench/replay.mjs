// Gloss v1.2.0 — offline/real-time speech pipeline replay harness (Track 0).
// Feeds 16 kHz mono audio (WAV or raw s16le PCM) through either the v1
// AudioSegmenter or any registered SpeechEngine, outputting format v3 meeting.json.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AudioSegmenter, encodeWav, trimSeamRepeat } from "../../src/lib/audio-segmenter.mjs";
import { MEETING_FORMAT_VERSION } from "../../src/lib/meeting-format.mjs";
import { DEFAULT_GATE_POLICY } from "../../src/lib/speech/defaults.mjs";
import { createSpeechGate } from "../../src/lib/speech/gate-policy.mjs";
import { createSpeechEngine, hasSpeechEngine } from "../../src/lib/speech/registry.mjs";
import { createVadGate } from "../../src/lib/speech/silero-vad.mjs";
import { to16k, wavSamples } from "../../src/lib/voiceprint.mjs";

const RATE = 16_000;
const FRAME_SAMPLES = 320; // 20 ms at 16 kHz (matches PcmFrame contract)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Load a `.wav` (RIFF PCM16) or raw 16 kHz mono s16le `.pcm` file as Float32Array @ 16 kHz.
 * @param {string} filePath
 * @returns {{ samples: Float32Array, sampleRate: 16000 }}
 */
export function readPcm16k(filePath) {
  const buf = readFileSync(filePath);
  if (buf.length >= 44 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") {
    const decoded = wavSamples(buf);
    if (!decoded) {
      throw new Error(`Unsupported or corrupted WAV file: ${filePath}`);
    }
    return {
      samples: to16k(decoded.samples, decoded.rate),
      sampleRate: RATE,
    };
  }
  const total = Math.floor(buf.length / 2);
  const samples = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    samples[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return { samples, sampleRate: RATE };
}

function loadTranscriptRows(transcripts) {
  if (!transcripts) return [];
  if (Array.isArray(transcripts)) return transcripts;
  if (typeof transcripts !== "string") return [];
  const raw = readFileSync(transcripts, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[") || raw.startsWith("{")) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.utterances)) return parsed.utterances;
    return [];
  }
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function matchTranscriptRow(rows, used, startSec, endSec, fallbackIndex) {
  let best = -1;
  let bestOverlap = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rStart = row?.start ?? row?.startSec;
    const rEnd = row?.end ?? row?.endSec;
    if (!Number.isFinite(rStart) || !Number.isFinite(rEnd)) continue;
    const overlap = Math.min(endSec, rEnd) - Math.max(startSec, rStart);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  }
  if (best >= 0) return rows[best];
  for (let i = fallbackIndex; i < rows.length; i++) {
    if (!used.has(i)) {
      used.add(i);
      return rows[i];
    }
  }
  return null;
}

class TracedSegmenter extends AudioSegmenter {
  constructor(sampleRate, strategy, onRecorded) {
    super(sampleRate, () => {}, strategy);
    this._pos = 0;
    this._winAt = 0;
    this._onRecorded = onRecorded;
  }

  step(samples) {
    this._winAt = this._pos;
    this._pos += samples.length;
    return super.step(samples);
  }

  segment(win) {
    win.at = this._winAt;
    return super.segment(win);
  }

  send(windows, voicedLength, overlap, draft = false, shortTail = false, final = false) {
    const minEmit = shortTail ? 0.06 : 0.2;
    const minVoice = shortTail ? 0.04 : 0.18;
    const totalSamples = windows.reduce((sum, w) => sum + w.samples.length, 0);
    if (totalSamples < this.sampleRate * minEmit || voicedLength < this.sampleRate * minVoice) return;
    const pcm = new Float32Array(totalSamples);
    let offset = 0;
    for (const w of windows) {
      pcm.set(w.samples, offset);
      offset += w.samples.length;
    }
    const startSec = windows[0].at / this.sampleRate;
    const last = windows[windows.length - 1];
    const endSec = (last.at + last.samples.length) / this.sampleRate;
    this._onRecorded({
      draft: Boolean(draft),
      final: Boolean(final),
      startSec,
      endSec,
      emitSec: this._pos / this.sampleRate,
      overlapSec: overlap / this.sampleRate,
      voicedSec: voicedLength / this.sampleRate,
      pcm,
      wav: encodeWav(pcm, this.sampleRate),
    });
  }
}

export function floatToInt16(floatSamples) {
  const out = new Int16Array(floatSamples.length);
  for (let i = 0; i < floatSamples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, floatSamples[i]));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

function simpleEnergy(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const x = frame[i] / 32768;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, frame.length));
}

function pairGateSegments(gateEvents) {
  const segments = [];
  let openStart = null;
  for (const ev of gateEvents) {
    if (ev.type === "speech-start") {
      if (openStart === null) openStart = ev.at;
    } else if (ev.type === "speech-end" && openStart !== null) {
      const endAt = Math.max(openStart, ev.at);
      segments.push({
        index: segments.length,
        startAt: openStart,
        endAt,
        durationMs: endAt - openStart,
        reason: ev.reason ?? "pause",
      });
      openStart = null;
    }
  }
  const gatedSpeechMs = segments.reduce((sum, s) => sum + s.durationMs, 0);
  return { segments, gatedSpeechMs };
}

/**
 * Generate speech-gate events from 16 kHz audio via `createVadGate` (Silero VAD v5 +
 * energy fallback) or directly from precomputed VAD probabilities via `createSpeechGate`.
 * @param {{
 *   samples: Float32Array | Int16Array,
 *   sampleRate?: number,
 *   channel?: "mic" | "system",
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   vadProbs?: readonly (number | { at?: number, prob: number, durationMs?: number })[],
 *   vadOptions?: Record<string, any>,
 * }} options
 */
export async function generateGateEvents(options) {
  const {
    samples,
    sampleRate = RATE,
    channel = "system",
    gatePolicy,
    vadProbs,
    vadOptions = {},
  } = options;

  if (Array.isArray(vadProbs)) {
    const gate = createSpeechGate(gatePolicy ?? DEFAULT_GATE_POLICY);
    const gateEvents = [];
    let lastAt = 0;
    for (let i = 0; i < vadProbs.length; i++) {
      const item = vadProbs[i];
      const prob = typeof item === "number" ? item : item.prob;
      const dur = typeof item === "object" && item?.durationMs ? item.durationMs : 32;
      const at = typeof item === "object" && Number.isFinite(item?.at) ? item.at : i * dur;
      lastAt = at + dur;
      gateEvents.push(...gate.push(channel, at, prob, dur));
    }
    gateEvents.push(...gate.flush(lastAt, channel));
    const { segments, gatedSpeechMs } = pairGateSegments(gateEvents);
    return {
      gateEvents,
      healthEvents: [],
      segments,
      vadMode: "probs",
      fallbackReason: null,
      gatedSpeechMs,
      durationMs: lastAt,
    };
  }

  const floatSamples =
    samples instanceof Float32Array
      ? (sampleRate === RATE ? samples : to16k(samples, sampleRate))
      : null;
  const int16 = samples instanceof Int16Array ? samples : floatToInt16(floatSamples ?? new Float32Array(0));
  const durationMs = (int16.length / RATE) * 1000;

  const gateEvents = [];
  const healthEvents = [];
  const vadGate = createVadGate({
    channel,
    policy: gatePolicy,
    privacy: vadOptions.privacy ?? true,
    bus: null,
    ...vadOptions,
    onEvent: (event) => {
      vadOptions.onEvent?.(event);
      if (event.type === "gate-health") healthEvents.push(event);
      else gateEvents.push(event);
    },
  });

  try {
    const initStatus = await vadGate.init();
    for (let offset = 0; offset < int16.length; offset += FRAME_SAMPLES) {
      const end = Math.min(int16.length, offset + FRAME_SAMPLES);
      const slice = int16.subarray(offset, end);
      const frame = slice.length === FRAME_SAMPLES ? slice : new Int16Array(slice);
      const monoMs = (offset / RATE) * 1000;
      await vadGate.pushFrame({ channel, at: monoMs, samples: frame });
    }
    await vadGate.flush(durationMs);
    const { segments, gatedSpeechMs } = pairGateSegments(gateEvents);
    return {
      gateEvents,
      healthEvents,
      segments,
      vadMode: initStatus.vad,
      fallbackReason: initStatus.fallbackReason,
      gatedSpeechMs,
      durationMs,
    };
  } finally {
    await vadGate.dispose();
  }
}

/**
 * Pump 16 kHz mono PCM frames and gate events through one or more SpeechEngines simultaneously.
 * @param {{
 *   samples: Float32Array,
 *   engines: readonly (string | import("../../src/lib/speech/contracts.ts").SpeechEngine)[],
 *   channel?: "mic" | "system",
 *   languages?: string[],
 *   keywords?: string[],
 *   context?: string,
 *   credentials?: import("../../src/lib/speech/contracts.ts").EngineCredentials,
 *   speed?: number,
 *   meetingId?: string,
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   gateEvents?: import("../../src/lib/speech/contracts.ts").GateEvent[],
 *   onEvent?: (event: import("../../src/lib/speech/contracts.ts").EngineEvent, meta: { engineIndex: number, engineId: string, monoMs: number, wallMs: number }) => void,
 *   onGate?: (event: import("../../src/lib/speech/contracts.ts").GateEvent, meta: { monoMs: number, wallMs: number }) => void,
 *   onFrame?: (frame: import("../../src/lib/speech/contracts.ts").PcmFrame) => void,
 * }} options
 */
export async function pumpFramesToEngines(options) {
  const {
    samples,
    engines: engineSpecs,
    channel = "system",
    languages = ["en"],
    keywords = [],
    context,
    credentials = { mode: "server-proxy" },
    speed = 0,
    meetingId = "mtg_bench_replay",
    gatePolicy,
    gateEvents,
    onEvent,
    onGate,
    onFrame,
  } = options;

  const instances = engineSpecs.map((spec) => {
    if (typeof spec === "string") {
      if (!hasSpeechEngine(spec)) {
        throw new Error(`Speech engine not registered: ${spec}`);
      }
      return createSpeechEngine(spec);
    }
    return spec;
  });

  const states = instances.map((engine) => ({
    engine,
    finals: new Map(),
    errors: [],
    partials: 0,
    usageRequests: 0,
    usageAudioMs: 0,
    usageCostUsd: 0,
    events: [],
  }));

  let cursorMonoMs = 0;

  await Promise.all(
    states.map((st, engineIndex) =>
      st.engine.start(
        {
          meetingId,
          channel,
          languages,
          keywords,
          ...(context ? { context } : {}),
          credentials,
        },
        (event) => {
          const wallMs = performance.now();
          st.events.push({ ...event, meta: { monoMs: cursorMonoMs, wallMs } });
          if (event.type === "partial") {
            st.partials++;
          } else if (event.type === "final") {
            const prev = st.finals.get(event.segmentId);
            if (!prev || event.rev >= prev.rev) st.finals.set(event.segmentId, event);
          } else if (event.type === "engine-error") {
            st.errors.push(event.error);
          } else if (event.type === "usage") {
            st.usageRequests += event.requests;
            st.usageAudioMs += event.audioMsSent;
            if (typeof event.costUsd === "number" && Number.isFinite(event.costUsd)) {
              st.usageCostUsd += event.costUsd;
            }
          }
          onEvent?.(event, { engineIndex, engineId: st.engine.id, monoMs: cursorMonoMs, wallMs });
        },
      ),
    ),
  );

  const int16 = floatToInt16(samples);
  const policy = { ...DEFAULT_GATE_POLICY, ...gatePolicy };
  let gateCursor = 0;
  let inSpeech = false;
  let quietMs = 0;
  let speechStartAt = 0;
  const dispatchedGates = [];

  const dispatchGate = (ev, monoMs) => {
    dispatchedGates.push(ev);
    const wallMs = performance.now();
    onGate?.(ev, { monoMs, wallMs });
    for (const st of states) {
      st.engine.gate(ev);
    }
  };

  try {
    for (let offset = 0; offset < int16.length; offset += FRAME_SAMPLES) {
      const end = Math.min(int16.length, offset + FRAME_SAMPLES);
      const slice = int16.subarray(offset, end);
      const frame = slice.length === FRAME_SAMPLES ? slice : new Int16Array(slice);
      const monoMs = (offset / RATE) * 1000;
      const frameMs = (frame.length / RATE) * 1000;
      cursorMonoMs = monoMs;

      if (Array.isArray(gateEvents)) {
        while (gateCursor < gateEvents.length && gateEvents[gateCursor].at <= monoMs) {
          dispatchGate(gateEvents[gateCursor++], monoMs);
        }
      } else {
        const rms = simpleEnergy(frame);
        const active = rms > 0.015;
        if (!inSpeech && active) {
          inSpeech = true;
          quietMs = 0;
          speechStartAt = monoMs;
          dispatchGate({ type: "speech-start", channel, at: monoMs, prob: Math.min(1, rms * 10) }, monoMs);
        } else if (inSpeech) {
          quietMs = active ? 0 : quietMs + frameMs;
          const durMs = monoMs + frameMs - speechStartAt;
          if (durMs >= policy.hardMaxMs || quietMs >= policy.minSilenceMs || (durMs >= policy.softMaxMs && quietMs >= policy.softPauseMs)) {
            inSpeech = false;
            const reason = durMs >= policy.hardMaxMs ? "hard-max" : durMs >= policy.softMaxMs ? "soft-max" : "pause";
            dispatchGate({ type: "speech-end", channel, at: monoMs + frameMs, reason }, monoMs + frameMs);
          }
        }
      }

      const pcmFrame = { channel, at: monoMs, sampleRate: RATE, samples: frame };
      onFrame?.(pcmFrame);
      for (const st of states) {
        st.engine.push(pcmFrame);
      }
      if (speed > 0) await sleep(frameMs / speed);
    }

    const tailMs = (int16.length / RATE) * 1000;
    cursorMonoMs = tailMs;
    if (Array.isArray(gateEvents)) {
      while (gateCursor < gateEvents.length) {
        dispatchGate(gateEvents[gateCursor++], tailMs);
      }
    } else if (inSpeech) {
      dispatchGate({ type: "speech-end", channel, at: tailMs, reason: "flush" }, tailMs);
    }
  } finally {
    await Promise.all(states.map((st) => st.engine.stop("user")));
  }

  return { states, gateEvents: dispatchedGates };
}

async function runRegisteredEngine({
  samples,
  engineId,
  channel,
  languages,
  keywords,
  context,
  credentials,
  speed,
  startedAt,
  meetingId,
  lang,
  targetLang,
  gatePolicy,
  gateEvents,
  useVadGate,
  vadOptions,
  onEvent,
  onGate,
}) {
  let activeGateEvents = gateEvents;
  let vadInfo = null;
  if (!Array.isArray(activeGateEvents) && useVadGate) {
    vadInfo = await generateGateEvents({
      samples,
      channel,
      gatePolicy,
      vadOptions,
    });
    activeGateEvents = vadInfo.gateEvents;
  }

  const { states, gateEvents: dispatchedGates } = await pumpFramesToEngines({
    samples,
    engines: [engineId],
    channel,
    languages,
    keywords,
    context,
    credentials,
    speed,
    meetingId,
    gatePolicy,
    gateEvents: activeGateEvents,
    onEvent,
    onGate,
  });

  const st = states[0];
  const utterances = [...st.finals.values()]
    .sort((a, b) => a.span.start - b.span.start)
    .filter((f) => typeof f.text === "string" && f.text.trim())
    .map((f, index) => ({
      id: `u${index + 1}`,
      spokenAt: startedAt + Math.round(f.span.start),
      at: startedAt + Math.round(f.span.end),
      en: f.text.trim(),
      lang: f.language || lang,
      tl: targetLang,
      zh: "",
      segmentIds: [f.segmentId],
      speakerRef: f.speaker
        ? { id: f.speaker.label, confirmed: true, source: "engine" }
        : { id: null, confirmed: false, source: "channel" },
      translationStatus: "pending",
    }));

  return {
    utterances,
    events: st.events,
    gateEvents: dispatchedGates,
    vadInfo,
    stats: {
      drafts: st.partials,
      finals: utterances.length,
      errors: st.errors.length,
      usageRequests: st.usageRequests,
      usageAudioMs: st.usageAudioMs,
      usageCostUsd: st.usageCostUsd,
    },
  };
}

/**
 * Replay PCM audio through v1-segmenter or a registered SpeechEngine and emit
 * a format v3 meeting JSON structure + summary.
 * @param {{
 *   input?: string,
 *   samples?: Float32Array,
 *   sampleRate?: number,
 *   engine?: string,
 *   strategy?: string,
 *   channel?: "mic" | "system",
 *   speed?: number,
 *   lang?: string,
 *   targetLang?: string,
 *   languages?: string[],
 *   keywords?: string[],
 *   context?: string,
 *   credentials?: import("../../src/lib/speech/contracts.ts").EngineCredentials,
 *   transcripts?: string | any[],
 *   transcribe?: (seg: any) => Promise<any> | any,
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   gateEvents?: import("../../src/lib/speech/contracts.ts").GateEvent[],
 *   useVadGate?: boolean,
 *   vadOptions?: Record<string, any>,
 *   onEvent?: (event: import("../../src/lib/speech/contracts.ts").EngineEvent, meta: { engineIndex: number, engineId: string, monoMs: number, wallMs: number }) => void,
 *   onGate?: (event: import("../../src/lib/speech/contracts.ts").GateEvent, meta: { monoMs: number, wallMs: number }) => void,
 *   includeEvents?: boolean,
 *   meetingId?: string,
 *   title?: string,
 *   startedAt?: number,
 * }} options
 */
export async function replayAudio(options = {}) {
  const {
    input,
    samples: rawSamples,
    sampleRate = RATE,
    engine = "v1-segmenter",
    strategy = "adaptive",
    channel = "system",
    speed = 0,
    lang = "en",
    targetLang = "zh",
    languages = [lang],
    keywords = [],
    context,
    credentials,
    transcripts,
    transcribe,
    gatePolicy,
    gateEvents,
    useVadGate = false,
    vadOptions,
    onEvent,
    onGate,
    includeEvents = false,
    meetingId = "mtg_bench_replay",
    title = "Bench Replay",
    startedAt = Date.now(),
  } = options;

  let samples;
  if (rawSamples instanceof Float32Array) {
    samples = sampleRate === RATE ? rawSamples : to16k(rawSamples, sampleRate);
  } else if (typeof input === "string" && input) {
    samples = readPcm16k(input).samples;
  } else {
    throw new Error("replayAudio requires either `input` path or `samples` Float32Array.");
  }

  const durationSec = +(samples.length / RATE).toFixed(3);
  const endedAt = startedAt + Math.round(durationSec * 1000);
  let utterances = [];
  let stats;
  let runEvents;
  let runGateEvents;
  let vadInfo;

  if (engine === "v1-segmenter") {
    const recorded = [];
    let draftCount = 0;
    const seg = new TracedSegmenter(RATE, strategy, (item) => {
      if (item.draft) draftCount++;
      else recorded.push(item);
    });
    for (let offset = 0; offset < samples.length; offset += FRAME_SAMPLES) {
      const end = Math.min(samples.length, offset + FRAME_SAMPLES);
      seg.push(samples.subarray(offset, end));
      if (speed > 0) await sleep(((end - offset) / RATE) * 1000 / speed);
    }
    seg.flush();

    const rows = loadTranscriptRows(transcripts);
    const used = new Set();
    let prevText = "";
    for (let i = 0; i < recorded.length; i++) {
      const item = recorded[i];
      const segId = `${meetingId}:${channel}:${i + 1}`;
      let result = null;
      if (typeof transcribe === "function") {
        result = await transcribe({ ...item, index: i, segmentId: segId });
      } else if (rows.length) {
        result = matchTranscriptRow(rows, used, item.startSec, item.endSec, i);
      }
      let text = typeof result === "string" ? result : (result?.text ?? result?.en ?? "");
      text = String(text || "").trim();
      if (item.overlapSec > 0 && text) text = trimSeamRepeat(prevText, text);
      if (!text) continue;
      prevText = text;
      const obj = typeof result === "object" && result ? result : {};
      const segIds = Array.isArray(obj.segmentIds) && obj.segmentIds.length ? obj.segmentIds : [segId];
      const spk = typeof obj.spk === "string" && /^[A-H]$/.test(obj.spk) ? obj.spk : undefined;
      const speakerRef = obj.speakerRef ?? (spk
        ? { id: spk, confirmed: true, source: "embedding" }
        : { id: null, confirmed: false, source: "channel" });
      utterances.push({
        id: obj.id || `u${utterances.length + 1}`,
        spokenAt: startedAt + Math.round(item.startSec * 1000),
        at: startedAt + Math.round(item.endSec * 1000),
        en: text,
        ...(spk ? { spk } : {}),
        lang: obj.lang || obj.language || lang,
        tl: obj.tl || targetLang,
        zh: obj.zh || "",
        segmentIds: segIds,
        speakerRef,
        translationStatus: obj.translationStatus || (obj.zh ? "final" : "pending"),
      });
    }
    stats = { drafts: draftCount, finals: recorded.length, errors: 0 };
  } else {
    const run = await runRegisteredEngine({
      samples,
      engineId: engine,
      channel,
      languages,
      keywords,
      context,
      credentials,
      speed,
      startedAt,
      meetingId,
      lang,
      targetLang,
      gatePolicy,
      gateEvents,
      useVadGate,
      vadOptions,
      onEvent,
      onGate,
    });
    utterances = run.utterances;
    stats = run.stats;
    runEvents = run.events;
    runGateEvents = run.gateEvents;
    vadInfo = run.vadInfo;
  }

  const meeting = {
    format: MEETING_FORMAT_VERSION,
    id: meetingId,
    title,
    startedAt,
    endedAt,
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
      segments: [{ fromAt: startedAt, toAt: endedAt, offsetSec: 0 }],
    },
  };

  return {
    meeting,
    summary: {
      engine,
      strategy: engine === "v1-segmenter" ? strategy : undefined,
      durationSec,
      utterances: utterances.length,
      ...stats,
    },
    ...(includeEvents ? { events: runEvents ?? [], gateEvents: runGateEvents ?? [], vadInfo } : {}),
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--input" || arg === "--wav") {
      opts.input = argv[++i];
    } else if (arg === "--engine") {
      opts.engine = argv[++i];
    } else if (arg === "--strategy") {
      opts.strategy = argv[++i];
    } else if (arg === "--speed") {
      opts.speed = Number(argv[++i]);
    } else if (arg === "--lang") {
      opts.lang = argv[++i];
    } else if (arg === "--target-lang") {
      opts.targetLang = argv[++i];
    } else if (arg === "--transcripts") {
      opts.transcripts = argv[++i];
    } else if (arg === "--out") {
      opts.out = argv[++i];
    } else if (arg === "--id") {
      opts.meetingId = argv[++i];
    } else if (arg === "--title") {
      opts.title = argv[++i];
    }
  }
  return opts;
}

const HELP = `Usage: node scripts/bench/replay.mjs --input <audio.wav|audio.pcm> [options]

Options:
  --input, --wav <path>    16 kHz mono s16le PCM or WAV file
  --engine <id>            "v1-segmenter" (default) or registered SpeechEngine ID
  --strategy <name>        AudioSegmenter strategy for v1-segmenter (default: adaptive)
  --speed <multiplier>     0 for fastest offline replay (default), 1 for real-time pacing
  --lang <code>            Source language code (default: en)
  --target-lang <code>     Target language code (default: zh)
  --transcripts <path>     JSON / JSONL segment texts to map onto emitted segments
  --out <path>             Write format v3 meeting.json to file or directory
  --id <meetingId>         Output meeting id (default: mtg_bench_replay)
  --title <title>          Output meeting title (default: Bench Replay)
`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    process.stdout.write(HELP);
    process.exit(opts.help ? 0 : 1);
  }
  const { meeting, summary } = await replayAudio(opts);
  if (opts.out) {
    let outFile = path.resolve(opts.out);
    let isDir = false;
    try {
      isDir = statSync(outFile).isDirectory();
    } catch {
      isDir = !outFile.toLowerCase().endsWith(".json");
    }
    if (isDir) outFile = path.join(outFile, "meeting.json");
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(meeting, null, 2));
  }
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}
