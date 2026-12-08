// Gloss v1.2.0 — offline/real-time speech pipeline replay harness (Track 0).
// Feeds 16 kHz mono audio (WAV or raw s16le PCM) through either the v1
// AudioSegmenter or any registered SpeechEngine, outputting format v3 meeting.json.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AudioSegmenter, encodeWav, trimSeamRepeat } from "../../src/lib/audio-segmenter.mjs";
import { MEETING_FORMAT_VERSION } from "../../src/lib/meeting-format.mjs";
import { DEFAULT_GATE_POLICY } from "../../src/lib/speech/defaults.mjs";
import { createSpeechEngine, hasSpeechEngine } from "../../src/lib/speech/registry.mjs";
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

function floatToInt16(floatSamples) {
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

async function runRegisteredEngine({
  samples,
  engineId,
  channel,
  languages,
  keywords,
  speed,
  startedAt,
  meetingId,
  lang,
  targetLang,
  gatePolicy,
  gateEvents,
}) {
  if (!hasSpeechEngine(engineId)) {
    throw new Error(`Speech engine not registered: ${engineId}`);
  }
  const engine = createSpeechEngine(engineId);
  /** @type {Map<string, any>} */
  const finals = new Map();
  const errors = [];
  let partials = 0;
  let usageRequests = 0;
  let usageAudioMs = 0;

  await engine.start(
    {
      meetingId,
      channel,
      languages,
      keywords,
      credentials: { mode: "server-proxy" },
    },
    (event) => {
      if (event.type === "partial") partials++;
      else if (event.type === "final") {
        const prev = finals.get(event.segmentId);
        if (!prev || event.rev >= prev.rev) finals.set(event.segmentId, event);
      } else if (event.type === "engine-error") {
        errors.push(event.error);
      } else if (event.type === "usage") {
        usageRequests += event.requests;
        usageAudioMs += event.audioMsSent;
      }
    },
  );

  const int16 = floatToInt16(samples);
  const policy = { ...DEFAULT_GATE_POLICY, ...gatePolicy };
  let gateCursor = 0;
  let inSpeech = false;
  let quietMs = 0;
  let speechStartAt = 0;

  try {
    for (let offset = 0; offset < int16.length; offset += FRAME_SAMPLES) {
      const end = Math.min(int16.length, offset + FRAME_SAMPLES);
      const slice = int16.subarray(offset, end);
      const frame = slice.length === FRAME_SAMPLES ? slice : new Int16Array(slice);
      const monoMs = (offset / RATE) * 1000;
      const frameMs = (frame.length / RATE) * 1000;

      if (Array.isArray(gateEvents)) {
        while (gateCursor < gateEvents.length && gateEvents[gateCursor].at <= monoMs) {
          engine.gate(gateEvents[gateCursor++]);
        }
      } else {
        const rms = simpleEnergy(frame);
        const active = rms > 0.015;
        if (!inSpeech && active) {
          inSpeech = true;
          quietMs = 0;
          speechStartAt = monoMs;
          engine.gate({ type: "speech-start", channel, at: monoMs, prob: Math.min(1, rms * 10) });
        } else if (inSpeech) {
          quietMs = active ? 0 : quietMs + frameMs;
          const durMs = monoMs + frameMs - speechStartAt;
          if (durMs >= policy.hardMaxMs || quietMs >= policy.minSilenceMs || (durMs >= policy.softMaxMs && quietMs >= policy.softPauseMs)) {
            inSpeech = false;
            const reason = durMs >= policy.hardMaxMs ? "hard-max" : durMs >= policy.softMaxMs ? "soft-max" : "pause";
            engine.gate({ type: "speech-end", channel, at: monoMs + frameMs, reason });
          }
        }
      }

      engine.push({ channel, at: monoMs, sampleRate: RATE, samples: frame });
      if (speed > 0) await sleep(frameMs / speed);
    }

    const tailMs = (int16.length / RATE) * 1000;
    if (Array.isArray(gateEvents)) {
      while (gateCursor < gateEvents.length) {
        engine.gate(gateEvents[gateCursor++]);
      }
    } else if (inSpeech) {
      engine.gate({ type: "speech-end", channel, at: tailMs, reason: "flush" });
    }
  } finally {
    await engine.stop("user");
  }

  const utterances = [...finals.values()]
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
    stats: {
      drafts: partials,
      finals: utterances.length,
      errors: errors.length,
      usageRequests,
      usageAudioMs,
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
 *   transcripts?: string | any[],
 *   transcribe?: (seg: any) => Promise<any> | any,
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   gateEvents?: import("../../src/lib/speech/contracts.ts").GateEvent[],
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
    transcripts,
    transcribe,
    gatePolicy,
    gateEvents,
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
      speed,
      startedAt,
      meetingId,
      lang,
      targetLang,
      gatePolicy,
      gateEvents,
    });
    utterances = run.utterances;
    stats = run.stats;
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
