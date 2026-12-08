// Gloss v1.2.0 — Unified streaming STT candidate comparison harness (Track 8).
// Compares OpenAI gpt-live-transcribe against Soniox Realtime, AssemblyAI Streaming, and Deepgram Nova-3
// across first-word latency, Del%, WER, and estimated $/h (with --dry-run / mock replay support).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { TranscriptAssembler } from "../../src/lib/speech/assembler.mjs";
import { createSpeechBus } from "../../src/lib/speech/bus.mjs";
import { OPENAI_LIVE_CAPS, OPENAI_LIVE_ENGINE_ID, OpenAiLiveEngine } from "../../src/lib/speech/engines/openai-live.mjs";
import {
  ASSEMBLYAI_STREAMING_CAPS,
  ASSEMBLYAI_STREAMING_ENGINE_ID,
  SONIOX_STREAMING_CAPS,
  SONIOX_STREAMING_ENGINE_ID,
} from "../../src/lib/speech/engines/streaming-placeholder.mjs";
import {
  computePercentiles,
  computeShortLineRate,
  computeUploadRatio,
  computeWer,
} from "./eval-metrics.mjs";
import { createDryRunSpeechEngine, loadGlossary, loadReference } from "./eval-pipeline.mjs";
import { generateGateEvents, pumpFramesToEngines, readPcm16k } from "./replay.mjs";

const RATE = 16_000;

export const DEEPGRAM_NOVA3_ENGINE_ID = "deepgram:nova-3";
export const DEEPGRAM_NOVA3_CAPS = Object.freeze({
  kind: "streaming",
  partials: true,
  wordTimes: true,
  diarization: true,
  languageHints: "ordered-list",
  keywords: 100,
  billing: "audio-seconds-sent",
});

export const STREAMING_CANDIDATES = Object.freeze({
  [OPENAI_LIVE_ENGINE_ID]: Object.freeze({
    id: OPENAI_LIVE_ENGINE_ID,
    vendor: "openai",
    label: "OpenAI gpt-live-transcribe",
    aliases: Object.freeze(["openai", "gpt-live-transcribe", OPENAI_LIVE_ENGINE_ID]),
    envKey: "OPENAI_API_KEY",
    caps: OPENAI_LIVE_CAPS,
    pricing: Object.freeze({
      listUsdPerHour: 0.36,
      billing: "audio-seconds-sent",
      note: "Estimated $0.006/min ($0.36/h) on gated speech audio sent",
    }),
  }),
  [SONIOX_STREAMING_ENGINE_ID]: Object.freeze({
    id: SONIOX_STREAMING_ENGINE_ID,
    vendor: "soniox",
    label: "Soniox Realtime",
    aliases: Object.freeze(["soniox", "soniox-rt", SONIOX_STREAMING_ENGINE_ID]),
    envKey: "SONIOX_API_KEY",
    caps: SONIOX_STREAMING_CAPS,
    pricing: Object.freeze({
      listUsdPerHour: 0.12,
      billing: "audio-seconds-sent",
      note: "Estimated $0.12/h on gated speech audio sent",
    }),
  }),
  [ASSEMBLYAI_STREAMING_ENGINE_ID]: Object.freeze({
    id: ASSEMBLYAI_STREAMING_ENGINE_ID,
    vendor: "assemblyai",
    label: "AssemblyAI Universal-Streaming",
    aliases: Object.freeze(["assemblyai", "aai", ASSEMBLYAI_STREAMING_ENGINE_ID]),
    envKey: "ASSEMBLYAI_API_KEY",
    caps: ASSEMBLYAI_STREAMING_CAPS,
    pricing: Object.freeze({
      listUsdPerHour: 0.15,
      billing: "session-duration",
      note: "Estimated $0.15/h billed over open WebSocket session duration",
    }),
  }),
  [DEEPGRAM_NOVA3_ENGINE_ID]: Object.freeze({
    id: DEEPGRAM_NOVA3_ENGINE_ID,
    vendor: "deepgram",
    label: "Deepgram Nova-3",
    aliases: Object.freeze(["deepgram", "nova-3", DEEPGRAM_NOVA3_ENGINE_ID]),
    envKey: "DEEPGRAM_API_KEY",
    caps: DEEPGRAM_NOVA3_CAPS,
    pricing: Object.freeze({
      listUsdPerHour: 0.462,
      billing: "audio-seconds-sent",
      note: "Estimated $0.0077/min ($0.462/h) pay-as-you-go multilingual audio sent",
    }),
  }),
});

export const DEFAULT_CANDIDATE_IDS = Object.freeze([
  OPENAI_LIVE_ENGINE_ID,
  SONIOX_STREAMING_ENGINE_ID,
  ASSEMBLYAI_STREAMING_ENGINE_ID,
  DEEPGRAM_NOVA3_ENGINE_ID,
]);

/**
 * Resolve shorthand candidate name (`openai`, `soniox`, `assemblyai`, `deepgram`) to canonical ID.
 * @param {string} name
 */
export function resolveCandidateId(name) {
  const key = String(name ?? "").trim().toLowerCase();
  for (const spec of Object.values(STREAMING_CANDIDATES)) {
    if (spec.aliases.includes(key)) return spec.id;
  }
  throw new Error(`Unknown streaming candidate: ${name}`);
}

/**
 * Estimate $/h cost per meeting hour and run cost under the candidate's billing model.
 * @param {{
 *   billing: "audio-seconds-sent" | "session-duration" | "tokens",
 *   listUsdPerHour: number,
 *   audioMsSent: number,
 *   sessionDurationMs: number,
 *   wallDurationMs: number,
 * }} input
 */
export function estimateCandidateHourlyCost({
  billing,
  listUsdPerHour,
  audioMsSent,
  sessionDurationMs,
  wallDurationMs,
}) {
  const rate = Number.isFinite(listUsdPerHour) && listUsdPerHour >= 0 ? listUsdPerHour : 0;
  const wall = Number.isFinite(wallDurationMs) && wallDurationMs > 0 ? wallDurationMs : 0;
  const billedMs = billing === "session-duration" ? Math.max(0, sessionDurationMs) : Math.max(0, audioMsSent);
  const billedRatio = wall > 0 ? billedMs / wall : 1;
  return {
    billingModel: billing,
    listUsdPerHour: rate,
    billedRatio: +billedRatio.toFixed(4),
    estimatedUsdPerMeetingHour: +(rate * billedRatio).toFixed(4),
    estimatedRunCostUsd: +((billedMs / 3_600_000) * rate).toFixed(6),
  };
}

function int16ToBytes(int16) {
  return new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
}

/**
 * Build a live WebSocket streaming adapter for Soniox, AssemblyAI v3, or Deepgram Nova-3.
 * Used only when explicit `--live` and valid credentials / custom wsUrl are passed.
 */
function createVendorLiveEngine(candidateId, { apiKey, wsUrl, fetch: fetcher = globalThis.fetch, createWebSocket } = {}) {
  const spec = STREAMING_CANDIDATES[candidateId];
  if (!spec) throw new Error(`Unsupported candidate: ${candidateId}`);

  if (candidateId === OPENAI_LIVE_ENGINE_ID) {
    return new OpenAiLiveEngine({
      ...(wsUrl ? { realtimeUrl: wsUrl } : {}),
      fetch: fetcher,
      createWebSocket,
    });
  }

  let ws = null;
  let emit = null;
  let config = null;
  let seq = 0;
  let activeSeg = null;
  let audioMsSent = 0;
  let closedPromise = Promise.resolve();
  let resolveClosed = () => {};

  const openWs = (url, protocols) => {
    if (typeof createWebSocket === "function") return createWebSocket(url, { protocols });
    return protocols ? new WebSocket(url, protocols) : new WebSocket(url);
  };

  return {
    id: candidateId,
    caps: spec.caps,
    async start(cfg, onEvent) {
      config = cfg;
      emit = onEvent;
      seq = 0;
      activeSeg = null;
      audioMsSent = 0;

      const key =
        apiKey ||
        (cfg.credentials?.mode === "byok-browser" ? cfg.credentials.key : "") ||
        (cfg.credentials?.mode === "ephemeral" ? cfg.credentials.token : "");

      let url = wsUrl;
      let protocols;

      if (candidateId === SONIOX_STREAMING_ENGINE_ID) {
        url = url || "wss://stt-rt.soniox.com/transcribe-websocket";
      } else if (candidateId === DEEPGRAM_NOVA3_ENGINE_ID) {
        if (!url) {
          const params = new URLSearchParams({
            model: "nova-3",
            encoding: "linear16",
            sample_rate: String(RATE),
            channels: "1",
            interim_results: "true",
            punctuate: "true",
            diarize: "true",
          });
          if (cfg.languages?.length === 1) params.set("language", cfg.languages[0]);
          else if (cfg.languages?.length > 1) params.set("language", "multi");
          for (const kw of (cfg.keywords ?? []).slice(0, 100)) {
            params.append("keyterm", kw);
          }
          url = `wss://api.deepgram.com/v1/listen?${params.toString()}`;
        }
        if (key) protocols = ["token", key];
      } else if (candidateId === ASSEMBLYAI_STREAMING_ENGINE_ID) {
        if (!url) {
          const res = await fetcher("https://streaming.assemblyai.com/v3/token?expires_in_seconds=600", {
            method: "GET",
            headers: { Authorization: key },
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok || !body?.token) {
            throw new Error(`AssemblyAI token request failed (${res.status}).`);
          }
          url = `wss://streaming.assemblyai.com/v3/ws?sample_rate=${RATE}&format_turns=true&token=${encodeURIComponent(body.token)}`;
        }
      }

      ws = openWs(url, protocols);
      closedPromise = new Promise((resolve) => {
        resolveClosed = resolve;
      });

      await new Promise((resolve, reject) => {
        let settled = false;
        ws.addEventListener("open", () => {
          settled = true;
          if (candidateId === SONIOX_STREAMING_ENGINE_ID) {
            ws.send(
              JSON.stringify({
                api_key: key,
                model: "stt-rt-preview",
                audio_format: "pcm_s16le",
                sample_rate: RATE,
                num_channels: 1,
                enable_speaker_diarization: true,
                ...(cfg.languages?.length ? { language_hints: cfg.languages } : {}),
                ...(cfg.context ? { context: cfg.context } : {}),
              }),
            );
          }
          resolve();
        });
        ws.addEventListener("error", (err) => {
          if (!settled) {
            settled = true;
            reject(new Error(`${spec.label} WebSocket connection failed.`));
          } else {
            emit?.({
              type: "engine-error",
              error: { kind: "network", retryable: true, vendor: spec.vendor, message: String(err?.message ?? "WS error") },
            });
          }
        });
        ws.addEventListener("close", () => resolveClosed());
        ws.addEventListener("message", (msgEv) => {
          let data;
          try {
            data = JSON.parse(String(msgEv.data ?? "{}"));
          } catch {
            return;
          }
          if (!activeSeg) return;

          if (candidateId === SONIOX_STREAMING_ENGINE_ID) {
            const tokens = Array.isArray(data?.tokens) ? data.tokens : [];
            const finalTokens = tokens.filter((t) => t.is_final).map((t) => t.text ?? "").join("");
            const nonFinal = tokens.filter((t) => !t.is_final).map((t) => t.text ?? "").join("");
            if (finalTokens) activeSeg.stableText += finalTokens;
            const full = `${activeSeg.stableText}${nonFinal}`.trim();
            if (full) {
              emit({
                type: "partial",
                segmentId: activeSeg.id,
                text: full,
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                stableChars: activeSeg.stableText.length,
              });
            }
            if (data?.finished) {
              emit({
                type: "final",
                segmentId: activeSeg.id,
                text: activeSeg.stableText.trim(),
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                source: "stream",
              });
            }
          } else if (candidateId === DEEPGRAM_NOVA3_ENGINE_ID) {
            const alt = data?.channel?.alternatives?.[0];
            const transcript = String(alt?.transcript ?? "").trim();
            if (!transcript) return;
            if (data?.is_final) {
              activeSeg.stableText = `${activeSeg.stableText} ${transcript}`.trim();
              emit({
                type: data?.speech_final ? "final" : "partial",
                segmentId: activeSeg.id,
                text: activeSeg.stableText,
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                ...(data?.speech_final ? { source: "stream" } : { stableChars: activeSeg.stableText.length }),
              });
            } else {
              const combined = `${activeSeg.stableText} ${transcript}`.trim();
              emit({
                type: "partial",
                segmentId: activeSeg.id,
                text: combined,
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                stableChars: activeSeg.stableText.length,
              });
            }
          } else if (candidateId === ASSEMBLYAI_STREAMING_ENGINE_ID) {
            const transcript = String(data?.transcript ?? "").trim();
            if (!transcript) return;
            if (data?.end_of_turn) {
              emit({
                type: "final",
                segmentId: activeSeg.id,
                text: transcript,
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                source: "stream",
              });
            } else {
              emit({
                type: "partial",
                segmentId: activeSeg.id,
                text: transcript,
                span: { ...activeSeg.span },
                rev: ++activeSeg.rev,
                stableChars: 0,
              });
            }
          }
        });
      });
    },
    gate(ev) {
      if (!config || !ws) return;
      if (ev.type === "speech-start") {
        activeSeg = {
          id: `${config.meetingId}:${config.channel}:${++seq}`,
          span: { start: ev.at, end: ev.at },
          rev: 0,
          stableText: "",
        };
      } else if (ev.type === "speech-end" && activeSeg) {
        activeSeg.span.end = Math.max(activeSeg.span.end, ev.at);
        if (ws.readyState === 1) {
          if (candidateId === DEEPGRAM_NOVA3_ENGINE_ID) ws.send(JSON.stringify({ type: "Finalize" }));
          else if (candidateId === ASSEMBLYAI_STREAMING_ENGINE_ID) ws.send(JSON.stringify({ type: "ForceEndpoint" }));
        }
      }
    },
    push(frame) {
      if (!activeSeg || !ws || ws.readyState !== 1) return;
      const ms = (frame.samples.length / frame.sampleRate) * 1000;
      activeSeg.span.end = Math.max(activeSeg.span.end, frame.at + ms);
      audioMsSent += ms;
      ws.send(int16ToBytes(frame.samples));
    },
    async stop() {
      if (ws && ws.readyState === 1) {
        try {
          if (candidateId === SONIOX_STREAMING_ENGINE_ID) ws.send("");
          else if (candidateId === DEEPGRAM_NOVA3_ENGINE_ID) ws.send(JSON.stringify({ type: "CloseStream" }));
          else if (candidateId === ASSEMBLYAI_STREAMING_ENGINE_ID) ws.send(JSON.stringify({ type: "Terminate" }));
        } catch {
          /* ignore */
        }
        await Promise.race([closedPromise, new Promise((r) => setTimeout(r, 400))]);
        try {
          ws.close(1000);
        } catch {
          /* ignore */
        }
      }
      if (audioMsSent > 0) {
        emit?.({ type: "usage", audioMsSent, requests: Math.max(1, seq) });
      }
    },
  };
}

/**
 * Create a deterministic mock/dry-run SpeechEngine adapter from fixture segments or reference turns.
 */
function createCandidateFixtureEngine(candidateId, { fixture, turns, fallbackText }) {
  const spec = STREAMING_CANDIDATES[candidateId];
  const segments = Array.isArray(fixture?.segments) ? fixture.segments : null;
  if (!segments) {
    const dry = createDryRunSpeechEngine({
      id: candidateId,
      source: "stream",
      turns,
      fallbackText,
      firstWordDelayMs: fixture?.firstWordDelayMs ?? 240,
    });
    return {
      ...dry,
      caps: spec.caps,
    };
  }

  let emit = null;
  let seq = 0;
  let active = null;

  return {
    id: candidateId,
    caps: spec.caps,
    async start(_cfg, onEvent) {
      emit = onEvent;
      seq = 0;
      active = null;
    },
    push(frame) {
      if (!active || !emit) return;
      const ms = (frame.samples.length / frame.sampleRate) * 1000;
      active.endAt = Math.max(active.endAt, frame.at + ms);
      active.audioMs += ms;
      const item = segments[active.index];
      if (!item) return;
      const delay = item.firstWordLatencyMs ?? fixture?.firstWordLatencyMs ?? 250;
      if (!active.partialSent && active.endAt - active.startAt >= delay) {
        active.partialSent = true;
        const partial = item.partialText ?? item.text.slice(0, Math.max(1, Math.floor(item.text.length * 0.5)));
        if (partial) {
          emit({
            type: "partial",
            segmentId: active.id,
            text: partial,
            span: { start: active.startAt, end: active.endAt },
            rev: 1,
            stableChars: item.stableChars ?? partial.length,
            ...(Number.isFinite(item.firstWordLatencyMs) ? { firstWordLatencyMs: item.firstWordLatencyMs } : {}),
          });
        }
      }
    },
    gate(ev) {
      if (!emit) return;
      if (ev.type === "speech-start") {
        active = {
          index: seq++,
          id: `${candidateId}:seg:${seq}`,
          startAt: ev.at,
          endAt: ev.at,
          audioMs: 0,
          partialSent: false,
        };
      } else if (ev.type === "speech-end" && active) {
        const seg = active;
        active = null;
        const item = segments[seg.index];
        const text = String(item?.text ?? "").trim();
        if (text) {
          emit({
            type: "final",
            segmentId: seg.id,
            text,
            span: { start: seg.startAt, end: Math.max(ev.at, seg.endAt) },
            rev: seg.partialSent ? 2 : 1,
            source: "stream",
            ...(item?.language ? { language: item.language } : {}),
            ...(item?.words ? { words: item.words } : {}),
            ...(item?.speaker ? { speaker: { label: String(item.speaker), sessionId: candidateId } } : {}),
            ...(!seg.partialSent && Number.isFinite(item?.firstWordLatencyMs)
              ? { firstWordLatencyMs: item.firstWordLatencyMs }
              : {}),
          });
        }
        const sent = Number.isFinite(item?.audioMsSent) ? item.audioMsSent : seg.audioMs;
        if (sent > 0) {
          emit({ type: "usage", audioMsSent: sent, requests: 1 });
        }
      }
    },
    async stop() {},
  };
}

/**
 * Evaluate and compare OpenAI `gpt-live-transcribe` with secondary streaming candidates
 * (Soniox Realtime, AssemblyAI Streaming, Deepgram Nova-3).
 * @param {{
 *   input?: string,
 *   samples?: Float32Array,
 *   sampleRate?: number,
 *   candidates?: readonly string[],
 *   ref?: string | any[] | Record<string, any>,
 *   reference?: string | any[] | Record<string, any>,
 *   glossary?: string | any[],
 *   lang?: string,
 *   languages?: string[],
 *   channel?: "mic" | "system",
 *   gatePolicy?: Partial<import("../../src/lib/speech/contracts.ts").GatePolicy>,
 *   gateEvents?: import("../../src/lib/speech/contracts.ts").GateEvent[],
 *   vadProbs?: readonly (number | { at?: number, prob: number, durationMs?: number })[],
 *   vadOptions?: Record<string, any>,
 *   dryRun?: boolean,
 *   live?: boolean,
 *   speed?: number,
 *   apiKeys?: Record<string, string>,
 *   wsUrls?: Record<string, string>,
 *   pricingOverrides?: Record<string, number>,
 *   engines?: Record<string, import("../../src/lib/speech/contracts.ts").SpeechEngine>,
 *   fixtures?: Record<string, any> | string,
 *   simulatedFirstWordLatencyMs?: number,
 *   meetingId?: string,
 * }} [options]
 */
export async function evaluateStreamingCandidates(options = {}) {
  const {
    input,
    samples: rawSamples,
    sampleRate = RATE,
    candidates: rawCandidates = DEFAULT_CANDIDATE_IDS,
    ref: rawRef,
    reference: rawReference,
    glossary: rawGlossary,
    lang = "en",
    languages = [lang],
    channel = "system",
    gatePolicy,
    gateEvents: providedGateEvents,
    vadProbs,
    vadOptions,
    dryRun = true,
    live = false,
    speed = 0,
    apiKeys = {},
    wsUrls = {},
    pricingOverrides = {},
    engines = {},
    fixtures: rawFixtures,
    simulatedFirstWordLatencyMs = 0,
    meetingId = "mtg_stream_cmp",
  } = options;

  let samples;
  if (rawSamples instanceof Float32Array) {
    samples = rawSamples;
  } else if (typeof input === "string" && input) {
    samples = readPcm16k(input).samples;
  } else {
    throw new Error("evaluateStreamingCandidates requires either `input` path or `samples` Float32Array.");
  }

  let fixtures = {};
  if (typeof rawFixtures === "string" && rawFixtures) {
    fixtures = JSON.parse(readFileSync(rawFixtures, "utf8"));
  } else if (rawFixtures && typeof rawFixtures === "object") {
    fixtures = rawFixtures;
  }

  const durationMs = (samples.length / RATE) * 1000;
  const durationSec = +(durationMs / 1000).toFixed(3);
  const reference = loadReference(rawReference ?? rawRef);
  const glossary = loadGlossary(rawGlossary);
  const keywords = glossary.map((g) => g.term);

  const gateResult = Array.isArray(providedGateEvents)
    ? { gateEvents: providedGateEvents, vadMode: "provided", gatedSpeechMs: 0 }
    : await generateGateEvents({
        samples,
        sampleRate,
        channel,
        gatePolicy,
        vadProbs,
        vadOptions,
      });

  const gateEvents = gateResult.gateEvents;
  const candidateIds = rawCandidates.map(resolveCandidateId);
  const results = [];

  for (const candidateId of candidateIds) {
    const spec = STREAMING_CANDIDATES[candidateId];
    const envKey = process.env[spec.envKey] ?? "";
    const providedKey = apiKeys[candidateId] ?? apiKeys[spec.vendor] ?? envKey;

    let runMode = "dry-run";
    let engineInstance = engines[candidateId] ?? engines[spec.vendor];
    if (engineInstance) {
      runMode = "mock";
    } else if (live && !dryRun && (providedKey || wsUrls[candidateId] || wsUrls[spec.vendor])) {
      runMode = "live";
      engineInstance = createVendorLiveEngine(candidateId, {
        apiKey: providedKey,
        wsUrl: wsUrls[candidateId] ?? wsUrls[spec.vendor],
      });
    } else {
      runMode = fixtures[candidateId] || fixtures[spec.vendor] ? "mock" : "dry-run";
      engineInstance = createCandidateFixtureEngine(candidateId, {
        fixture: fixtures[candidateId] ?? fixtures[spec.vendor],
        turns: reference.turns,
        fallbackText: reference.text,
      });
    }

    const bus = createSpeechBus();
    const assembler = new TranscriptAssembler({
      bus,
      sourceLang: lang,
      expectRefine: false,
    });

    const firstWordLatencies = [];
    const firstTextSeen = new Set();
    const segStarts = new Map();
    let latestGateStart = 0;
    let totalAudioMsSent = 0;
    let totalErrors = 0;

    const credentials =
      runMode === "live" && providedKey
        ? { mode: /** @type {const} */ ("byok-browser"), key: providedKey }
        : { mode: /** @type {const} */ ("server-proxy") };

    const runStartedWall = performance.now();
    await pumpFramesToEngines({
      samples,
      engines: [engineInstance],
      channel,
      languages,
      keywords,
      credentials,
      speed,
      meetingId: `${meetingId}_${spec.vendor}`,
      gatePolicy,
      gateEvents,
      onGate: (ev) => {
        if (ev.type === "speech-start") latestGateStart = ev.at;
      },
      onEvent: (event, meta) => {
        if (event.type === "usage") {
          totalAudioMsSent += event.audioMsSent;
          return;
        }
        if (event.type === "engine-error") {
          totalErrors++;
          return;
        }
        if (event.type === "partial" || event.type === "final") {
          if (event.text?.trim()) {
            if (!segStarts.has(event.segmentId)) {
              segStarts.set(event.segmentId, event.span?.start ?? latestGateStart);
            }
            if (!firstTextSeen.has(event.segmentId)) {
              firstTextSeen.add(event.segmentId);
              const startAt = segStarts.get(event.segmentId) ?? 0;
              const latency = Number.isFinite(event.firstWordLatencyMs)
                ? event.firstWordLatencyMs
                : speed > 0
                  ? Math.max(0, (meta.wallMs - runStartedWall) * speed - startAt)
                  : Math.max(0, meta.monoMs - startAt) + simulatedFirstWordLatencyMs;
              firstWordLatencies.push(latency);
            }
          }
          assembler.push(event, undefined, { channel });
        }
      },
    });
    assembler.flush();

    const rows = assembler.getRows();
    const transcript = rows.map((r) => r.text).join(" ").trim();
    const wer = reference.hasReference ? computeWer(reference.text, transcript) : null;
    const shortLines = computeShortLineRate(rows, { maxWords: 3 });
    const latencies = computePercentiles(firstWordLatencies);
    const listRate =
      pricingOverrides[candidateId] ??
      pricingOverrides[spec.vendor] ??
      spec.pricing.listUsdPerHour;
    const upload = computeUploadRatio(totalAudioMsSent, durationMs, gateResult.gatedSpeechMs);
    const cost = estimateCandidateHourlyCost({
      billing: spec.caps.billing,
      listUsdPerHour: listRate,
      audioMsSent: totalAudioMsSent,
      sessionDurationMs: durationMs,
      wallDurationMs: durationMs,
    });

    results.push({
      id: candidateId,
      vendor: spec.vendor,
      label: spec.label,
      mode: runMode,
      caps: spec.caps,
      firstWordLatencyP50Ms: latencies.p50,
      firstWordLatencyP95Ms: latencies.p95,
      firstWordLatencyMeanMs: latencies.mean,
      wer: wer?.wer ?? null,
      subRate: wer?.subRate ?? null,
      delRate: wer?.delRate ?? null,
      insRate: wer?.insRate ?? null,
      mer: wer?.mer ?? null,
      shortLineRate: shortLines.shortLineRate,
      audioMsSent: totalAudioMsSent,
      sessionDurationMs: durationMs,
      uploadRatio: upload.uploadRatio,
      billingModel: cost.billingModel,
      listUsdPerHour: cost.listUsdPerHour,
      estimatedUsdPerMeetingHour: cost.estimatedUsdPerMeetingHour,
      estimatedRunCostUsd: cost.estimatedRunCostUsd,
      pricingNote: spec.pricing.note,
      utteranceCount: rows.length,
      errors: totalErrors,
      transcript,
    });
  }

  const ranked = [...results].sort((a, b) => {
    const werA = a.wer ?? Infinity;
    const werB = b.wer ?? Infinity;
    if (Math.abs(werA - werB) > 1e-6) return werA - werB;
    const delA = a.delRate ?? Infinity;
    const delB = b.delRate ?? Infinity;
    if (Math.abs(delA - delB) > 1e-6) return delA - delB;
    const latA = a.firstWordLatencyP50Ms ?? Infinity;
    const latB = b.firstWordLatencyP50Ms ?? Infinity;
    if (Math.abs(latA - latB) > 1e-6) return latA - latB;
    return a.estimatedUsdPerMeetingHour - b.estimatedUsdPerMeetingHour;
  });

  const report = {
    schema: "gloss-bench-streaming-candidates-v1",
    timestamp: new Date().toISOString(),
    config: {
      durationSec,
      vadMode: gateResult.vadMode,
      hasReference: reference.hasReference,
      lang,
      candidateCount: results.length,
    },
    candidates: results,
    ranking: ranked.map((c, idx) => ({
      rank: idx + 1,
      id: c.id,
      wer: c.wer,
      delRate: c.delRate,
      firstWordLatencyP50Ms: c.firstWordLatencyP50Ms,
      estimatedUsdPerMeetingHour: c.estimatedUsdPerMeetingHour,
    })),
    recommendedCandidateId: ranked[0]?.id ?? null,
  };

  const markdown = formatStreamingComparisonMarkdown(report);
  return { report, markdown };
}

/**
 * Format streaming candidate comparison table as Markdown.
 * @param {Record<string, any>} report
 */
export function formatStreamingComparisonMarkdown(report) {
  const lines = [
    `# Gloss v1.2.0 Streaming STT Candidate Comparison`,
    ``,
    `- Audio duration: ${report.config.durationSec} s · VAD: \`${report.config.vadMode}\``,
    ``,
    `| Candidate | Mode | First-Word p50 | WER | Del% | Est. \\$/h (Meeting) | Billing |`,
    `|---|---|---:|---:|---:|---:|---|`,
  ];
  for (const c of report.candidates) {
    const lat = c.firstWordLatencyP50Ms !== null ? `${(c.firstWordLatencyP50Ms / 1000).toFixed(3)} s` : "N/A";
    const wer = c.wer !== null ? `${(c.wer * 100).toFixed(2)}%` : "N/A";
    const del = c.delRate !== null ? `${(c.delRate * 100).toFixed(2)}%` : "N/A";
    lines.push(
      `| ${c.label} (\`${c.id}\`) | ${c.mode} | ${lat} | ${wer} | ${del} | \\$${c.estimatedUsdPerMeetingHour.toFixed(3)}/h | \`${c.billingModel}\` |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

const HELP = `Usage: node scripts/bench/eval-streaming-candidates.mjs --input <audio.wav|pcm> [options]

Options:
  --input <path>            16 kHz mono WAV or PCM file (required)
  --ref <path>              Reference transcript (.txt / .json / .jsonl)
  --glossary <path>         Glossary (.json / .md)
  --candidates <list>       Comma-separated: openai,soniox,assemblyai,deepgram
  --fixtures <path>         JSON fixture map per candidate for offline replay
  --lang <code>             Language hint (default: en)
  --dry-run                 Force offline dry-run/mock replay (default when keys absent)
  --live                    Use live WebSocket endpoints when API keys are set
  --out <path>              Write JSON comparison report
  --report <path>           Write Markdown table
  --help, -h                Show help
`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values: opt } = parseArgs({
    options: {
      input: { type: "string" },
      ref: { type: "string" },
      glossary: { type: "string" },
      candidates: { type: "string" },
      fixtures: { type: "string" },
      lang: { type: "string", default: "en" },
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

  const candidates = opt.candidates
    ? opt.candidates.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_CANDIDATE_IDS;

  const { report, markdown } = await evaluateStreamingCandidates({
    input: opt.input,
    ref: opt.ref,
    glossary: opt.glossary,
    candidates,
    fixtures: opt.fixtures,
    lang: opt.lang,
    dryRun: opt.live ? false : true,
    live: opt.live,
  });

  if (opt.out) {
    const outPath = path.resolve(opt.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2));
  }
  if (opt.report) {
    const mdPath = path.resolve(opt.report);
    mkdirSync(path.dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, markdown);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
