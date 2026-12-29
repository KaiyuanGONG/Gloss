// Gloss v1.2.0 — v2 realtime speech pipeline coordinator (pure JS, browser + server safe).

import { parseRef, supportsOpenAiSpeech } from "../providers.mjs";
import { captionLanguage } from "../detect-lang.mjs";
import { createSpeechBus, speechBus } from "./bus.mjs";
import { concatInt16 } from "./chunked-engine.mjs";
import { isDownstreamReady } from "./defaults.mjs";
import {
  MAI_OPENROUTER_ENGINE_ID,
  createMaiOpenRouterEngine,
} from "./engines/mai-openrouter.mjs";
import {
  OPENAI_BATCH_ENGINE_ID,
  createOpenAIBatchEngine,
} from "./engines/openai-batch.mjs";
import {
  OPENAI_LIVE_ENGINE_ID,
  OPENAI_LIVE_MODEL,
  OpenAiLiveEngine,
} from "./engines/openai-live.mjs";
import {
  QWEN_ASR_06B_ENGINE_ID,
  QWEN_ASR_17B_ENGINE_ID,
  QWEN_ASR_ENGINE_ID,
  createQwenAsrEngine,
} from "./engines/qwen-asr.mjs";
import { filterSegmentDisplayText } from "./filler-filter.mjs";
import { createHallucinationGuard, isRepetitionLoop } from "./hallucination-guard.mjs";
import { createSpeechEngine, hasSpeechEngine } from "./registry.mjs";
import {
  SpeakerClusterer,
  channelSpeakerRef,
  cosineSimilarity,
  formatSpeakerDisplay,
} from "./speaker-cluster.mjs";
import { danglingOpening, extractNumbers, normalizeAlignmentTokens, TranscriptAssembler } from "./assembler.mjs";
import { TranslationService } from "./translation-service.mjs";
import { AudioRingBuffer } from "./streaming-base.mjs";
import { pairedFrames } from "./paired-frames.mjs";
import { UsageGovernor } from "./usage-governor.mjs";

/** @typedef {import("./contracts.ts").AudioSpan} AudioSpan */
/** @typedef {import("./contracts.ts").CaptionRow} CaptionRow */
/** @typedef {import("./contracts.ts").ChannelId} ChannelId */
/** @typedef {import("./contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("./contracts.ts").EngineCredentials} EngineCredentials */
/** @typedef {import("./contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("./contracts.ts").GateEvent} GateEvent */
/** @typedef {import("./contracts.ts").GovernorAction} GovernorAction */
/** @typedef {import("./contracts.ts").PcmFrame} PcmFrame */
/** @typedef {import("./contracts.ts").SpeechEngine} SpeechEngine */
/** @typedef {import("./contracts.ts").SpeechError} SpeechError */
/** @typedef {import("./contracts.ts").SpeechSegment} SpeechSegment */
/** @typedef {import("./contracts.ts").SpeakerRef} SpeakerRef */
/** @typedef {import("./contracts.ts").SpeakerRelabel} SpeakerRelabel */
/** @typedef {import("./contracts.ts").SttPlan} SttPlan */
/** @typedef {import("./contracts.ts").TranslationState} TranslationState */
/** @typedef {import("./contracts.ts").UsageLimits} UsageLimits */

/** Per-minute USD list rates matching `server/invite-usage.mjs` and OpenAI batch rate.
 * @type {Readonly<Record<string, number>>} */
export const V2_ENGINE_RATES_PER_MIN = Object.freeze({
  [OPENAI_LIVE_ENGINE_ID]: 0.017,
  [MAI_OPENROUTER_ENGINE_ID]: 0.00167,
  [OPENAI_BATCH_ENGINE_ID]: 0.0045,
  [QWEN_ASR_06B_ENGINE_ID]: 0.0002,
  [QWEN_ASR_ENGINE_ID]: 0.0002,
  [QWEN_ASR_17B_ENGINE_ID]: 0.0004,
  "local:whisper": 0,
});

/** UI choices for Settings -> Advanced -> Recognition plan (`sttPlan`). */
export const STT_PLAN_OPTIONS = Object.freeze([
  {
    value: /** @type {SttPlan} */ ("auto"),
    label: ["自动", "Automatic"],
    hint: [
      "英语、远场或混语自动流式草稿加批量定稿；近场纯法语直连流式；中国大陆邀请优先走 Qwen 分段。",
      "Streaming draft plus batch refinement for English, far-field or multilingual; direct streaming for near-field French; mainland trial uses Qwen chunked.",
    ],
  },
  {
    value: /** @type {SttPlan} */ ("openai-only"),
    label: ["仅流式", "Stream only"],
    hint: [
      "全程实时流式输出，延迟最低，无二次分段改写（需 OpenAI 服务或试用额度）。",
      "Realtime streaming throughout for lowest latency with no second batch pass (requires OpenAI or trial).",
    ],
  },
  {
    value: /** @type {SttPlan} */ ("chunked"),
    label: ["仅分段", "Chunked only"],
    hint: [
      "只在说完一句后分段上传识别，费用最低、零 WebSocket 长连接。",
      "Uploads completed segments only; lowest cost and no persistent WebSocket.",
    ],
  },
  {
    value: /** @type {SttPlan} */ ("mai-hybrid"),
    label: ["混合定稿", "Hybrid refine"],
    hint: [
      "OpenAI 实时流式出草稿，句子结束时用高准确率分段模型原位定稿。",
      "OpenAI live streaming for drafts, refined in place on segment end by batch accuracy.",
    ],
  },
]);

export function normalizeLanguagesList(meetingLang, explicitLanguages) {
  if (Array.isArray(explicitLanguages) && explicitLanguages.length > 0) {
    return explicitLanguages
      .map((item) => String(item ?? "").trim().toLowerCase())
      .filter((code) => code && code !== "auto" && code !== "en-fr");
  }
  const code = String(meetingLang ?? "auto").trim().toLowerCase();
  if (!code || code === "auto") return [];
  if (code === "en-fr") return ["fr", "en"];
  return [code];
}

function resolvedSttProviderId(config) {
  const provider = config?.resolved?.stt?.provider;
  return typeof provider === "string" ? provider : provider?.id;
}

function detectProviders(config = {}, env = {}) {
  const privacy = Boolean(config?.privacy);
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  const invite =
    !privacy && config?.inviteService
      ? providers.find((p) => p?.id === config.inviteService && p?.inviteExpiresAt)
      : null;

  const mainland = Boolean(env?.mainland || invite?.invite?.profile === "mainland");

  const nonInviteSttId = resolvedSttProviderId(config);
  const resolvedProvider = nonInviteSttId
    ? providers.find((p) => p?.id === nonInviteSttId)
    : undefined;

  // An active invitation is its own route, independent of stored personal keys.
  // The speech capability describes the actual transport. Older gateways
  // expose only the source label or a default model.
  const speech = invite?.invite?.speech;
  const source = String(speech?.provider ?? "").trim().toLowerCase() ||
    String(invite?.invite?.sources?.stt ?? "").trim().toLowerCase();
  const hasOpenAI = config.inviteService
    ? Boolean(invite && !mainland && (source === "openai" || (!source && /gpt-.*transcribe/i.test(invite.defaults?.stt ?? ""))))
    : env?.hasOpenAI ?? providers.some(p => supportsOpenAiSpeech(p) && p.usable !== false);
  const hasOpenRouter = config.inviteService
    ? Boolean(invite && !hasOpenAI)
    : env?.hasOpenRouter ?? providers.some(p => !p?.inviteExpiresAt && p?.kind === "openrouter" && p.usable !== false);
  const inviteStream = config.inviteService
    ? Boolean(invite && invite.usable !== false && !(Date.parse(invite.inviteExpiresAt) <= Date.now()) &&
        (speech?.mode === "realtime" || (speech?.mode !== "chunked" && hasOpenAI)))
    : null;
  const hasLocalOnlyStt = Boolean(resolvedProvider?.kind === "local" && !hasOpenAI && !hasOpenRouter);

  return {
    privacy,
    mainland,
    invite,
    inviteStream,
    hasOpenAI,
    hasOpenRouter,
    hasLocalOnlyStt,
  };
}

/**
 * Resolve v2 engine routing from `config.sttPlan`, `config.farField`, language, privacy mode, and keys.
 * @param {any} [config]
 * @param {{ hasOpenAI?: boolean, hasOpenRouter?: boolean, mainland?: boolean, languages?: string[] }} [env]
 */
export function resolveV2SpeechPlan(config = {}, env = {}) {
  const plan = /** @type {SttPlan} */ (
    config?.sttPlan === "mai-hybrid" ||
    config?.sttPlan === "openai-only" ||
    config?.sttPlan === "chunked"
      ? config.sttPlan
      : "auto"
  );
  const farField = Boolean(config?.farField);
  const sttEngine = config?.sttEngine ?? "auto";
  const meetingLang = String(config?.meetingLang ?? "auto").trim().toLowerCase();
  const languages = normalizeLanguagesList(meetingLang, env?.languages);
  const caps = detectProviders(config, env);

  // A local-only installation must run the same Whisper preflight as privacy mode.
  const local = caps.privacy || sttEngine === "local" || caps.hasLocalOnlyStt;
  const stream = !local && !caps.mainland && plan !== "chunked" &&
    (caps.inviteStream ?? (caps.hasOpenAI || (plan !== "auto" && !caps.hasOpenRouter)));
  const expectRefine = stream && (plan === "mai-hybrid" ||
    (plan === "auto" && (farField || meetingLang !== "fr")));
  /** @type {"local" | "stream" | "chunked" | "dual"} */
  const mode = local ? "local" : !stream ? "chunked" : expectRefine ? "dual" : "stream";
  const streamingEngine = stream ? OPENAI_LIVE_ENGINE_ID : null;
  const preferOpenAiBatch = caps.hasOpenAI && (!caps.hasOpenRouter || (meetingLang === "en" && !farField));
  const chunkedEngine = local ? "local:whisper"
    : mode === "stream" ? null
    : caps.mainland ? QWEN_ASR_06B_ENGINE_ID
    : preferOpenAiBatch ? OPENAI_BATCH_ENGINE_ID
    : MAI_OPENROUTER_ENGINE_ID;

  const streamRate = streamingEngine ? (V2_ENGINE_RATES_PER_MIN[streamingEngine] ?? 0) : 0;
  const chunkRate = chunkedEngine ? (V2_ENGINE_RATES_PER_MIN[chunkedEngine] ?? 0) : 0;
  const hourlyUsd = Math.round((streamRate + chunkRate) * 60 * 100) / 100;

  return {
    plan,
    mode,
    streamingEngine,
    chunkedEngine,
    expectRefine,
    usageMode: /** @type {"chunked" | "dual"} */ (mode === "dual" ? "dual" : "chunked"),
    mainland: caps.mainland,
    privacy: caps.privacy,
    farField,
    hourlyUsd,
    languages,
  };
}

/**
 * Estimate hourly STT cost in USD for a candidate `sttPlan` under current config.
 * @param {SttPlan} plan
 * @param {any} [config]
 * @param {any} [env]
 * @returns {number}
 */
export function estimateSttPlanHourlyUsd(plan, config = {}, env = {}) {
  return resolveV2SpeechPlan({ ...config, sttPlan: plan }, env).hourlyUsd;
}

const V2_TRANSCRIBE_TARGETS = Object.freeze({
  [MAI_OPENROUTER_ENGINE_ID]: { kind: "openrouter", model: "microsoft/mai-transcribe-2.5" },
  [QWEN_ASR_06B_ENGINE_ID]: { kind: "openrouter", model: "qwen/qwen3-asr-0.6b" },
  [QWEN_ASR_ENGINE_ID]: { kind: "openrouter", model: "qwen/qwen3-asr" },
  [QWEN_ASR_17B_ENGINE_ID]: { kind: "openrouter", model: "qwen/qwen3-asr-1.7b" },
  "or:qwen/qwen3-asr-flash": { kind: "openrouter", model: "qwen/qwen3-asr-flash" },
  [OPENAI_BATCH_ENGINE_ID]: { kind: "openai", model: "gpt-transcribe" },
});

/**
 * Resolve a v2 chunked/refine engine ID (`or:microsoft/mai-transcribe-2.5`,
 * `openai:gpt-transcribe`, `or:qwen/qwen3-asr*`) to a `<providerId>::<modelId>`
 * reference for `/api/transcribe`, or `null` when an invite gateway or fallback applies.
 * @param {string | undefined | null} engineId
 * @param {any} [config]
 * @returns {string | null}
 */
export function resolveV2TranscribeRef(engineId, config = {}) {
  if (config?.privacy || config?.inviteService) return null;
  const wanted = V2_TRANSCRIBE_TARGETS[String(engineId ?? "").trim()];
  if (!wanted) return null;
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  const preferredId = resolvedSttProviderId(config);
  const match = (p) => p && !p.inviteExpiresAt && p.kind === wanted.kind && p.usable !== false &&
    (wanted.kind !== "openai" || supportsOpenAiSpeech(p));
  const provider =
    (preferredId ? providers.find((p) => p?.id === preferredId && match(p)) : undefined) ??
    providers.find(match);
  return provider?.id ? `${provider.id}::${wanted.model}` : null;
}

/** Reuse the actual engine and batch override for preflight and the data disclosure. */
export function v2SpeechRoutes(config) {
  const plan = resolveV2SpeechPlan(config);
  const providers = config.providers ?? [];
  const selected = resolvedSttProviderId(config);
  const role = (p, model) => p?.id && p.usable !== false && model
    ? { provider: p.id, name: p.name, model } : null;
  const eligible = p => p.usable !== false && supportsOpenAiSpeech(p);
  const live = config.inviteService
    ? providers.find(p => p.id === config.inviteService && p.inviteExpiresAt)
    : providers.find(p => p.id === selected && eligible(p)) ?? providers.find(eligible);
  const ref = parseRef(resolveV2TranscribeRef(plan.chunkedEngine, config));
  const batch = role(providers.find(p => p.id === (ref?.id ?? selected)), ref?.model ?? config.resolved?.stt?.model);
  const primary = plan.mode === "local" ? null : plan.streamingEngine ? role(live, OPENAI_LIVE_MODEL) : batch;
  return { plan, primary, refine: plan.expectRefine ? batch : null };
}

function defaultEngineInstance(engineId, { hasStreamingPeer, governor }) {
  if (engineId === OPENAI_LIVE_ENGINE_ID) {
    return new OpenAiLiveEngine({ preRollMs: 0, postRollMs: 0 });
  }
  if (engineId === MAI_OPENROUTER_ENGINE_ID) {
    return createMaiOpenRouterEngine({
      hasStreamingPeer,
      governor,
      costPerMinuteUsd: V2_ENGINE_RATES_PER_MIN[MAI_OPENROUTER_ENGINE_ID],
    });
  }
  if (engineId === OPENAI_BATCH_ENGINE_ID) {
    return createOpenAIBatchEngine({
      hasStreamingPeer,
      governor,
      costPerMinuteUsd: V2_ENGINE_RATES_PER_MIN[OPENAI_BATCH_ENGINE_ID],
    });
  }
  if (
    engineId === QWEN_ASR_06B_ENGINE_ID ||
    engineId === QWEN_ASR_ENGINE_ID ||
    engineId === QWEN_ASR_17B_ENGINE_ID
  ) {
    return createQwenAsrEngine({
      id: engineId,
      hasStreamingPeer,
      governor,
      costPerMinuteUsd: V2_ENGINE_RATES_PER_MIN[engineId] ?? 0.0002,
    });
  }
  if (hasSpeechEngine(engineId)) {
    return createSpeechEngine(engineId);
  }
  throw new Error(`No factory available for speech engine: ${engineId}`);
}

let captureSeq = 0;

// French number words and standalone replies can be meaningful corrections on their own.
const FRENCH_NUMBER = /^(?:zéro|une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante|septante|huitante|nonante|cents?|mille|millions?|milliards?)$/;
const FRENCH_REPLY = /^(?:(?:oui|non|merci|d'accord)\b|(?:si|bien|parfait|exact|bravo|bien sûr|très bien|ça va|je (?:sais|comprends|refuse)|c'est (?:bon|ça))$)/;

// A batch service can return only the first word of an otherwise complete live turn.
// Prefer the live text only for a matching prefix, never for a different answer.
function truncatedRefine(refine, live, meetingLang = "auto") {
  if (!refine.span || !live?.span) return false;
  const overlap = Math.min(refine.span.end, live.span.end) - Math.max(refine.span.start, live.span.start);
  if (!Number.isFinite(overlap) || overlap < 4000) return false;
  const bilingual = meetingLang === "en-fr";
  const languages = [refine.language, live.language].filter(Boolean).map(lang => String(lang).toLowerCase().split(/[-_]/)[0]);
  if (languages.some(lang => lang !== languages[0] || (lang !== "en" && !(bilingual && lang === "fr")))) return false;
  if (!bilingual && meetingLang !== "en" && !(meetingLang === "auto" && languages.length)) return false;
  const prefix = normalizeAlignmentTokens(refine.text);
  if (!prefix.length || prefix.length > 5 || /[?？!！]/.test(refine.text)) return false;
  // Longer openings are also plausible standalone short answers. Require
  // grammar evidence, matching audio and at least two thirds missing.
  if (prefix.length > 2 && (overlap < 6000 || !danglingOpening(refine.text) ||
      Math.abs(refine.span.start - live.span.start) > 40 || Math.abs(refine.span.end - live.span.end) > 40)) return false;
  const words = prefix.join(" ");
  if (bilingual) {
    if (prefix.some(word => !/^(?:[cdjlmqs]'|qu')?\p{Script=Latin}+$/u.test(word) || FRENCH_NUMBER.test(word)) ||
        FRENCH_REPLY.test(words) || /\b(?:ne|non|pas|jamais|rien|aucune?|ni|sans)\b/.test(words)) return false;
  } else if (!prefix.every(word => /^[a-z]+$/.test(word))) return false;
  if (extractNumbers(words).length) return false;
  if (/\b(?:no|not|never|none|cannot|yes|yeah|okay|ok|thanks|sure|correct|right|agreed)\b/.test(words) ||
      /^(?:thank you|of course|i (?:do|am|would|can|will|agree|disagree|know|see))$/.test(words)) return false;
  const complete = normalizeAlignmentTokens(live.text);
  const evidence = bilingual ? complete.filter(word => /\p{Script=Latin}/u.test(word)) : complete;
  return evidence.length >= Math.max(8, prefix.length * 3) && prefix.every((word, i) => word === complete[i]) &&
    new Set(evidence).size >= 6 && !isRepetitionLoop(live.text, { minRepeats: 2 });
}

/**
 * Instantiate the v2 realtime speech coordinator uniting gate, engines, governor,
 * hallucination/filler filters, speaker clusterer, sentence assembler, and translation.
 * @param {{
 *   meetingId: string,
 *   channel?: ChannelId,
 *   config?: any,
 *   env?: any,
 *   credentials?: EngineCredentials,
 *   glossary?: { term: string, translation?: string, aliases?: string[] }[],
 *   keywords?: string[],
 *   context?: string,
 *   origin?: { channel: "mic" | "system", speaker: "me" | "them" },
 *   bus?: ReturnType<typeof createSpeechBus>,
 *   mirrorToGlobalBus?: boolean,
 *   createEngine?: (engineId: string, ctx: { role: "streaming" | "chunked", hasStreamingPeer: boolean, governor: Pick<UsageGovernor, "setBacklog" | "canPreview">, plan: ReturnType<typeof resolveV2SpeechPlan> }) => SpeechEngine | null | undefined,
 *   translationService?: TranslationService,
 *   translateTransport?: ConstructorParameters<typeof TranslationService>[0]["transport"],
 *   translateEnabled?: boolean,
 *   translationRepair?: boolean,
 *   extractEmbedding?: (input: { samples: Int16Array, sampleRate: number, durationSec: number, segmentId: string, channel: ChannelId }) => Promise<ArrayLike<number> | null> | ArrayLike<number> | null,
 *   extractVoiceprint?: (input: { samples: Int16Array, sampleRate: number, durationSec: number, segmentId: string, channel: ChannelId }) => {vector: number[], seconds: number} | null,
 *   reclusterMeeting?: (input: { clusters: any[], segments: any[], speakerMax: number }) => Promise<{ relabels?: SpeakerRelabel[], assignments?: Record<string, string> } | null>,
 *   usageLimits?: Partial<UsageLimits>,
 *   now?: () => number,
 *   startedAt?: number,
 *   wallOrigin?: number,
 *   onCaption?: (row: CaptionRow, meta: { action: "created" | "updated" | "removed", needsTranslation: boolean, reusedTranslation: boolean, translationDraft?: string }) => void,
 *   onDownstreamRow?: (row: CaptionRow) => void,
 *   onSpeakerRelabel?: (relabel: SpeakerRelabel) => void,
 *   onMetrics?: (metrics: any) => void,
 *   onGovernorAction?: (action: GovernorAction, snapshot: any) => void,
 *   onPauseCapture?: (snapshot: any) => void,
 *   onUnclearSpeech?: () => void,
 *   isEcho?: (row: CaptionRow) => boolean,
 *   onSpeechStatus?: (status: {type:"waiting"|"gap"|"recovered", reason:"rate"|"service"|"connection"|"unclear", waitMs?:number, startMs?:number, endMs?:number}) => void,
 *   onEngineError?: (error: SpeechError, engineId: string) => void,
 * }} options
 */
export function createV2SpeechPipeline(options) {
  if (!options?.meetingId) {
    throw new TypeError("createV2SpeechPipeline requires a meetingId.");
  }
  const meetingId = options.meetingId;
  const channel = options.channel ?? "system";
  const config = options.config ?? {};
  const plan = resolveV2SpeechPlan(config, options.env);
  const bus = options.bus ?? createSpeechBus();
  const mirrorToGlobal = Boolean(options.mirrorToGlobalBus) && bus !== speechBus;
  const now = options.now ?? (() => Date.now());
  const startedAt = options.startedAt ?? Date.now();
  const wallOrigin = options.wallOrigin ?? startedAt;
  // Both engines share one ID namespace per capture, even across pause/resume.
  const captureId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++captureSeq}`;
  // The gate can move a hard cut four seconds back, in addition to the
  // worker's normal three-second scheduling allowance. Keep only this tail.
  const leadIn = new AudioRingBuffer({ maxDurationMs: 7000 });
  let paired = null;
  const isSelfMic = channel === "mic" && options.origin?.speaker === "me";
  const diarizeEnabled = config?.diarize !== false && !isSelfMic;

  /** @type {SpeechEngine | null} */
  let streamingEngine = null;
  /** @type {SpeechEngine | null} */
  let chunkedEngine = null;
  let active = false;
  let starting = false;
  let fallback = false;
  let stopped = false;
  const capture = new AbortController();
  let draining;
  let heardAccumMs = 0;
  let missedTurns = 0;
  let missedMs = 0;
  let warnedUnclear = false;
  let interruption = null;
  let failedTurns = 0;
  function reportInterruption(type, reason, span, waitMs) {
    if (capture.signal.aborted) return;
    // A discarded segment is always a new gap. Don't repeat a waiting
    // notice for every short turn in the same service outage.
    if (type === "waiting" && interruption === reason) return;
    interruption = reason;
    options.onSpeechStatus?.({
      type, reason, ...(waitMs > 0 ? { waitMs } : {}),
      ...(span ? { startMs: span.start, endMs: span.end } : {}),
    });
  }

  let gateSegSeq = 0;
  let activeGateSegId = null;
  let activeGateStartAt = 0;
  let voiceStartAt = 0;
  let voiceSampleCount = 0;
  /** @type {Int16Array[]} */
  let activeGateFrames = [];

  /** @type {Map<string, SpeechSegment>} */
  const rawSegments = new Map();
  // A full second pass can cover an unsent live interval. Keep a bounded
  // record so a replayed tail cannot later veto the full-window result.
  const liveGaps = new Map();
  function reportLiveGaps(id) {
    const ranges = liveGaps.get(id);
    if (!ranges || rawSegments.get(id)?.source === "refine") return;
    for (const span of ranges.splice(0)) reportInterruption("gap", "connection", span);
  }
  const failedRefines = new Set();
  function finishWithoutRefine(id) {
    reportLiveGaps(id);
    if (!id || assembler.finishLive(id) || !assembler.expectRefine) return;
    // The failed batch can arrive before its live counterpart.
    failedRefines.add(id);
    if (failedRefines.size > 400) failedRefines.delete(failedRefines.values().next().value);
  }
  /** @type {Map<string, SpeakerRef>} */
  const segmentSpeakers = new Map();
  // The gate and both recognition engines use different segment identifiers.
  // Keep the mapping when the voiceprint arrives first as well as when it is late.
  const gateForEngine = new Map();
  /** @type {Map<string, AudioSpan>} */
  const engineSegmentSpans = new Map();
  /** @type {{ segmentId: string, embedding: ArrayLike<number>, durationSec: number, span: AudioSpan }[]} */
  const embeddedSegments = [];
  /** @type {Map<string, string>} */
  const lastDownstreamSig = new Map();
  /** @type {Set<Promise<unknown>>} */
  const pendingEmbeddings = new Set();

  const governor = new UsageGovernor({
    mode: plan.usageMode,
    limits: options.usageLimits,
    bus,
    now,
    startedAt,
    onAction: (action, snapshot) => {
      if (mirrorToGlobal) speechBus.emit("governor", action);
      void handleGovernorAction(action, snapshot);
    },
  });

  const hallucinationGuard = createHallucinationGuard({
    meetingLang: config?.meetingLang ?? "auto",
    languages: plan.languages,
    targetLang: config?.targetLang,
    understood: Array.isArray(config?.understood) ? config.understood : [],
  });

  const speakerMax =
    typeof config?.speakerMax === "number" && config.speakerMax > 0
      ? Math.min(8, Math.floor(config.speakerMax))
      : 8;

  const clusterer = new SpeakerClusterer({
    speakerMax,
    voiceprint: Boolean(options.extractVoiceprint),
    separation: config?.separation,
    bus,
    onRelabel: relaySpeakerChange,
  });

  /** @param {SpeakerRelabel} relabel */
  function relaySpeakerChange(relabel) {
    const ids = new Set(relabel.segmentIds);
    for (const [engineId, gateId] of gateForEngine) {
      if (ids.has(gateId)) ids.add(engineId);
    }
    for (const id of ids) {
      const old = segmentSpeakers.get(id);
      if (old && old.id === relabel.from && old.source !== "user") {
        segmentSpeakers.set(id, relabel.speakerRef ?? { ...old, id: relabel.to });
      }
    }
    const change = { ...relabel, segmentIds: [...ids] };
    if (mirrorToGlobal) speechBus.emit("speakerRelabel", change);
    assembler.relabelSpeaker(change);
    options.onSpeakerRelabel?.(change);
  }

  const translateEnabled = options.translateEnabled !== false;
  const translationService =
    options.translationService ??
    (translateEnabled && typeof options.translateTransport === "function"
      // The app transport selects its own route, including provider failover.
      // Calling it again with a different model name just repeats the request.
      ? new TranslationService({ transport: options.translateTransport, fallbackModel: "",
          translationRepair: options.translationRepair === true })
      : undefined);

  const assembler = new TranscriptAssembler({
    bus,
    expectRefine: plan.expectRefine,
    sourceLang: config?.meetingLang ?? "auto",
    targetLang: config?.targetLang ?? "zh",
    glossary: Array.isArray(options.glossary) ? options.glossary : [],
    translationService,
    shouldTranslate: (text, row) => {
      if (options.isEcho?.(row)) return false;
      const language = captionLanguage(text, config.meetingLang ?? "auto");
      return language === "auto" || (language !== config.targetLang &&
        !(config.meetingLang === "auto" && config.understood?.includes(language)));
    },
    startedAt: wallOrigin,
    idPrefix: `${captureId}-${channel}`,
    onCaption: (row, meta) => {
      options.onCaption?.(row, meta);
      if (meta.translationDraft !== undefined) return;
      if (mirrorToGlobal && meta.action !== "removed") {
        speechBus.emit("caption", row);
      }
      if (meta.action !== "removed" && isDownstreamReady(row)) {
        const sig = `${row.text}\0${row.translation?.status ?? ""}\0${row.translation?.text ?? ""}\0${row.speakerRef?.id ?? ""}\0${row.speakerRef?.name ?? ""}`;
        if (lastDownstreamSig.get(row.id) !== sig) {
          lastDownstreamSig.set(row.id, sig);
          options.onDownstreamRow?.(row);
        }
      }
    },
  });

  function getStats() {
    const snap = governor.snapshot();
    // Report what the user actually sees. A live-only stream has no batch
    // previews to disable, and batch-only capture has no live engine to drop.
    let action = governor.action;
    if (action !== "pause-capture") {
      if (fallback) action = "degrade-engine";
      else if (plan.mode === "chunked" && action === "degrade-engine") action = "drop-previews";
      else if (plan.mode !== "chunked" && action === "drop-previews") action = "ok";
    }
    return {
      active,
      plan: plan.plan,
      mode: fallback ? "chunked" : plan.mode,
      primaryEngine: streamingEngine ? plan.streamingEngine : (chunkedEngine ? plan.chunkedEngine : null),
      refineEngine: assembler.expectRefine && chunkedEngine ? plan.chunkedEngine : null,
      uploadRatio: Number.isFinite(snap.uploadRatio) ? snap.uploadRatio : 0,
      estimatedCostUsd: snap.totalCostUsd,
      governorAction: action,
      breaches: snap.breaches,
      rawSegments: rawSegments.size,
      speakers: clusterer.listClusters().length,
    };
  }

  function emitMetrics() {
    options.onMetrics?.(getStats());
  }

  function flushHeard() {
    if (heardAccumMs <= 0) return;
    const ms = heardAccumMs;
    heardAccumMs = 0;
    governor.recordHeard(ms);
  }

  function useBatchOnly(reason) {
    if (!streamingEngine || !chunkedEngine || stopped) return;
    const previous = streamingEngine;
    streamingEngine = null;
    assembler.expectRefine = false;
    fallback = true;
    chunkedEngine.detachStreamingPeer?.();
    if (governor.action !== "ok") chunkedEngine.setPreviewsEnabled?.(false);
    // Drop late socket events before waiting for its shutdown. A failed
    // connection must not block pending batch results or replay old drafts.
    void previous.stop("error").catch(() => {});
    options.onGovernorAction?.("degrade-engine", { ...governor.snapshot(), reason });
    emitMetrics();
  }

  async function handleGovernorAction(action, snapshot) {
    if (stopped) return;
    // Never leave an active microphone after dropping its only engine.
    if (action === "degrade-engine" && streamingEngine && !chunkedEngine) action = "pause-capture";
    if (action === "ok") {
      chunkedEngine?.setPreviewsEnabled?.(true);
    } else if (action === "drop-previews") {
      /** @type {any} */ (chunkedEngine)?.setPreviewsEnabled?.(false);
    } else if (action === "degrade-engine") {
      if (streamingEngine) useBatchOnly("governor");
      return;
    } else if (action === "pause-capture") {
      options.onGovernorAction?.(action, snapshot);
      options.onPauseCapture?.(snapshot);
      await stop("budget");
      return;
    }
    options.onGovernorAction?.(action, snapshot);
    emitMetrics();
  }

  /** @param {SpeechSegment | undefined} seg @param {AudioSpan} span */
  function findSpeakerForSpan(segmentId, span, eventSpeaker) {
    if (isSelfMic) return channelSpeakerRef("mic");
    const exact = segmentSpeakers.get(segmentId);
    if (exact) return exact;
    for (const seg of embeddedSegments) {
      const overlap = Math.min(seg.span.end, span.end) - Math.max(seg.span.start, span.start);
      if (overlap > 150) {
        const existing = segmentSpeakers.get(seg.segmentId);
        if (existing) {
          gateForEngine.set(segmentId, seg.segmentId);
          segmentSpeakers.set(segmentId, existing);
          return existing;
        }
      }
    }
    if (eventSpeaker && diarizeEnabled) {
      const dur = Math.max(0.1, (span.end - span.start) / 1000);
      const res = clusterer.observeEngineSpeaker(eventSpeaker, { segmentId, durationSec: dur });
      segmentSpeakers.set(segmentId, res.speakerRef);
      return res.speakerRef;
    }
    return channelSpeakerRef(channel);
  }

  /**
   * @param {EngineEvent} event
   * @param {"streaming" | "chunked"} role
   * @param {string} engineId
   */
  function handleEngineEvent(event, role, engineId) {
    if (!event || capture.signal.aborted) return;
    bus.emit("engine", event);
    if (mirrorToGlobal) speechBus.emit("engine", event);

    if (event.type === "engine-gap") {
      const id = event.segmentId;
      if (!liveGaps.has(id)) liveGaps.set(id, []);
      liveGaps.get(id).push(event.span);
      if (liveGaps.size > 400) liveGaps.delete(liveGaps.keys().next().value);
      if (!chunkedEngine || failedRefines.has(id)) reportLiveGaps(id);
      return;
    }

    if (event.type === "usage") {
      // Include the fractional second before comparing uploads to capture.
      flushHeard();
      const rate = V2_ENGINE_RATES_PER_MIN[engineId];
      const costUsd =
        typeof event.costUsd === "number" && Number.isFinite(event.costUsd)
          ? event.costUsd
          : typeof rate === "number" && Number.isFinite(event.audioMsSent)
            ? (event.audioMsSent / 60_000) * rate
            : 0;
      // Each live final is metered for audio, but it does not open a new
      // connection. Only session setup and actual batch jobs consume requests.
      if (plan.mode !== "local") governor.onEngineEvent({
        ...event, costUsd, requests: role === "streaming" ? 0 : event.requests,
      });
      emitMetrics();
      return;
    }

    if (event.type === "engine-wait") {
      if (!rawSegments.has(event.segmentId))
        reportInterruption("waiting", event.error.kind === "rate" ? "rate" : "service", event.span, event.waitMs);
      return;
    }

    if (event.type === "engine-error") {
      if (role === "chunked") finishWithoutRefine(event.segmentId);
      // The startup promise below distinguishes refusal from recoverable loss.
      if (role === "streaming" && starting && chunkedEngine) return;
      // Session duration is a limit on one live connection. A refused key or
      // exhausted invitation also prevents batch recognition from working.
      if (!starting && !stopped && !event.error.retryable && !event.error.sessionLimit &&
          ["auth", "quota", "config"].includes(event.error.kind)) {
        options.onEngineError?.(event.error, engineId);
        options.onPauseCapture?.(governor.snapshot());
        void stop("error");
        return;
      }
      if (role === "streaming" && !event.segmentId && !starting && !stopped && !event.error?.retryable && chunkedEngine) {
        useBatchOnly(event.error.sessionLimit ? "session" : "connection");
        return;
      }
      if (role === "streaming" && event.reconnecting && !starting && !stopped) {
        governor.recordReconnect();
        governor.recordUsage({ requests: 1 });
        if (!chunkedEngine) reportInterruption("waiting", "connection");
        // A live ticket renewal is not an account quota refusal.
        if (event.error.sessionLimit) return emitMetrics();
      } else if (role === "chunked" && event.segmentId && !rawSegments.has(event.segmentId)) {
        if (!liveGaps.has(event.segmentId))
          reportInterruption("gap", event.error.kind === "rate" ? "rate" : "service", event.span, event.error.retryAfterMs);
        if (!stopped && !streamingEngine && (event.pause || (!event.overflow && ++failedTurns >= 3))) {
          options.onEngineError?.({ ...event.error, paused: true, retryable: false }, engineId);
          options.onPauseCapture?.(governor.snapshot());
          void stop("error");
          return;
        }
      }
      options.onEngineError?.(event.error, engineId);
      if (role === "streaming" && !chunkedEngine && !event.segmentId && !event.error?.retryable && !stopped) {
        options.onPauseCapture?.(governor.snapshot());
        void stop("error");
      }
      emitMetrics();
      return;
    }

    if (event.type !== "partial" && event.type !== "final") return;

    const prior = rawSegments.get(event.segmentId);
    const replaceTruncatedRefine = !liveGaps.has(event.segmentId) && prior?.source === "refine" && role === "streaming" &&
      event.type === "final" && event.source === "stream" && truncatedRefine(prior, event, config.meetingLang);
    if (prior?.source === "refine" && !replaceTruncatedRefine && (role === "streaming" || event.rev <= prior.rev)) return;
    if (event.type === "final" && role === "chunked" && assembler.expectRefine && !liveGaps.has(event.segmentId)) {
      const live = prior?.source === "stream" ? prior : assembler.getStableLiveDraft(event.segmentId);
      // An unfinished draft still needs its live final or the normal stop/drain path.
      if (truncatedRefine(event, live, config.meetingLang)) return finishWithoutRefine(event.segmentId);
    }
    const span = event.span ?? { start: 0, end: 0 };
    if (event.segmentId) {
      engineSegmentSpans.set(event.segmentId, { ...span });
      if (engineSegmentSpans.size > 400) {
        const oldestKey = engineSegmentSpans.keys().next().value;
        if (oldestKey !== undefined) engineSegmentSpans.delete(oldestKey);
      }
    }
    const durationSec = Math.max(0.05, (span.end - span.start) / 1000);
    const rawText = typeof event.text === "string" ? event.text : "";
    const speakerRef = findSpeakerForSpan(
      event.segmentId,
      span,
      event.type === "final" ? event.speaker : undefined,
    );

    function rejectedFinal() {
      // A dual capture gets two answers for the same turn. Never count an
      // empty refinement against an accepted live caption or count it twice.
      if (!stopped && !prior && (role === "chunked" || !chunkedEngine) && !rawText.trim()) {
        missedTurns++;
        missedMs += Math.max(0, span.end - span.start);
        if (!warnedUnclear && missedTurns >= 3 && missedMs >= 6000) {
          warnedUnclear = true;
          options.onUnclearSpeech?.();
          reportInterruption("gap", "unclear", { start: Math.max(0, span.end - missedMs), end: span.end });
        }
      }
      if (role === "chunked" && (assembler.expectRefine || prior?.source === "stream")) return finishWithoutRefine(event.segmentId);
      return assembler.discardPartial(event.segmentId);
    }
    if (event.type === "final") {
      if (!rawText.trim()) return rejectedFinal();
      const verdict = hallucinationGuard.inspect({
        text: rawText,
        durationSec,
        lang: event.language,
      });
      if (verdict.drop) return rejectedFinal();
    }

    const filterLang =
      event.type === "final" && event.language
        ? event.language
        : plan.languages.length
          ? plan.languages
          : config?.meetingLang ?? "auto";
    const { displayText } = filterSegmentDisplayText(
      { text: rawText, language: event.type === "final" ? event.language : undefined },
      { lang: filterLang },
    );

    if (event.type === "final" && !displayText.trim()) return rejectedFinal();

    /** @type {EngineEvent} */
    const normalizedEvent =
      event.type === "partial"
        ? {
            ...event,
            text: displayText,
            stableChars: Math.max(0, Math.min(event.stableChars ?? 0, displayText.length)),
          }
        : {
            ...event,
            text: displayText,
            source:
              role === "chunked" && assembler.expectRefine && event.source === "chunk"
                ? "refine"
                : event.source,
          };

    if (normalizedEvent.type === "final") {
      failedTurns = 0;
      if (interruption && !stopped) {
        options.onSpeechStatus?.({ type: "recovered", reason: interruption });
        interruption = null;
      }
      missedTurns = 0;
      missedMs = 0;
      warnedUnclear = false;
      rawSegments.set(event.segmentId, {
        id: event.segmentId, channel, span: { ...span },
        wall: { start: Math.round(wallOrigin + span.start), end: Math.round(wallOrigin + span.end) },
        text: rawText, rev: event.rev, source: normalizedEvent.source,
        ...(event.language ? { language: event.language } : {}), speakerRef,
      });
    }
    // Paired native engines share capture/channel/sequence. A delayed adjacent gate
    // may overlap in time but must never replace a different numbered segment.
    assembler.push(normalizedEvent, speakerRef, {
      channel,
      replaceTruncatedRefine,
      matchBySpan: !event.segmentId?.startsWith(`${captureId}:`),
    });
    if (event.type === "final" && failedRefines.delete(event.segmentId)) assembler.finishLive(event.segmentId);
  }

  /** @param {string} engineId @param {"streaming" | "chunked"} role */
  function instantiateEngine(engineId, role) {
    const hasStreamingPeer = role === "chunked" && Boolean(plan.streamingEngine);
    // Usage is already counted once in handleEngineEvent (including fallback rates).
    const backlog = {
      setBacklog: (count) => governor.setBacklog(count),
      canPreview: (ms) => governor.canPreview(ms),
    };
    const custom = options.createEngine?.(engineId, {
      role,
      hasStreamingPeer,
      governor: backlog,
      plan,
    });
    if (custom) return custom;
    return defaultEngineInstance(engineId, { hasStreamingPeer, governor: backlog });
  }

  /** @returns {EngineConfig} */
  function buildEngineConfig() {
    const keywords = Array.isArray(options.keywords)
      ? options.keywords
      : Array.isArray(options.glossary)
        ? options.glossary.map((g) => g.term).filter(Boolean).slice(0, 40)
        : [];
    return {
      meetingId,
      captureId,
      renewSession: Boolean(plan.streamingEngine),
      deferOnRateLimit: plan.mode !== "local",
      channel,
      languages: plan.languages,
      keywords,
      ...(options.context ? { context: String(options.context).slice(0, 400) } : {}),
      credentials: options.credentials ?? { mode: "server-proxy" },
    };
  }

  async function start() {
    if (active || stopped) return;
    active = true;
    starting = true;
    const engineConfig = buildEngineConfig();
    const tasks = [];

    try {
      if (plan.chunkedEngine) {
        const id = plan.chunkedEngine;
        chunkedEngine = instantiateEngine(id, "chunked");
        tasks.push(
          chunkedEngine.start(engineConfig, (ev) => handleEngineEvent(ev, "chunked", id)),
        );
      }
      if (plan.streamingEngine) {
        const id = plan.streamingEngine;
        const live = streamingEngine = instantiateEngine(id, "streaming");
        governor.recordUsage({ requests: 1 });
        tasks.push((async () => {
          try {
            await live.start(engineConfig, (ev) => {
              if (live === streamingEngine) handleEngineEvent(ev, "streaming", id);
            });
          } catch (error) {
            const status = error?.speechError?.status ?? error?.status;
            if (!chunkedEngine || stopped || [401, 402, 403, 429].includes(status) ||
                ["auth", "quota", "rate"].includes(error?.speechError?.kind ?? error?.kind)) throw error;
            useBatchOnly("connection");
          }
        })());
      }
      await Promise.all(tasks);
      if (streamingEngine && chunkedEngine) paired = pairedFrames(dispatchGate, sendFrame);
      emitMetrics();
    } catch (err) {
      await stop("error");
      throw err;
    } finally {
      starting = false;
    }
  }

  /** @param {PcmFrame} frame */
  function pushFrame(frame) {
    if (!active || stopped || !frame) return;
    if (frame.channel !== channel) return;

    const ms = frame.sampleRate > 0 ? (frame.samples.length / frame.sampleRate) * 1000 : 20;
    heardAccumMs += ms;
    if (heardAccumMs >= 1000) {
      flushHeard();
      emitMetrics();
    }

    // Keep a rolling tail even inside an utterance. When a delayed end arrives,
    // its next utterance may already be wholly contained in this tail.
    const entry = leadIn.push(frame);
    if (paired) paired.push(entry);
    else if (activeGateSegId) sendFrame(entry);
  }

  function collectVoice(samples) {
    const remaining = 21 * 16_000 - voiceSampleCount;
    if (remaining <= 0 || !samples.length) return;
    const clip = samples.subarray(0, remaining);
    activeGateFrames.push(clip);
    voiceSampleCount += clip.length;
  }

  function sendFrame(entry) {
    const skip = Math.max(0, Math.round((activeGateStartAt - entry.at) * entry.sampleRate / 1000));
    if (skip >= entry.samples.length) return;
    const frame = {
      channel, at: entry.at + skip * 1000 / entry.sampleRate,
      samples: entry.samples.subarray(skip), sampleRate: entry.sampleRate,
    };
    if (diarizeEnabled && (options.extractEmbedding || options.extractVoiceprint)) {
      collectVoice(frame.samples);
    }

    // Paired slices are disjoint. Standalone replay can revisit a ring entry.
    if (!entry.sent) streamingEngine?.push(frame);
    entry.sent = true;
    chunkedEngine?.push(frame);
  }

  /** @param {GateEvent} event */
  function pushGateEvent(event) {
    if (!active || stopped || !event) return;
    if (event.channel !== channel) return;
    if (paired) return paired.gate(event, event.type === "speech-start" ? leadIn.entries() : []);
    dispatchGate(event);
  }

  /** @param {GateEvent} event */
  function dispatchGate(event, detectedAt = event.at) {
    bus.emit("gate", event);
    if (mirrorToGlobal) speechBus.emit("gate", event);

    streamingEngine?.gate(event);
    chunkedEngine?.gate(event);

    if (event.type === "speech-start") {
      gateSegSeq++;
      activeGateSegId = `${captureId}:${channel}:gate-${gateSegSeq}`;
      activeGateStartAt = event.at;
      activeGateFrames = [];
      voiceSampleCount = 0;
      voiceStartAt = event.at;
      // The VAD worker can return after the previous live upload has
      // crossed this onset. Reclaim the prefix only for local speaker ID.
      if (paired && diarizeEnabled && options.extractVoiceprint && detectedAt < event.at) {
        for (const frame of leadIn.entries()) {
          if (frame.endAt <= detectedAt || frame.at >= event.at) continue;
          const begin = Math.max(0, Math.round((detectedAt - frame.at) * 16));
          const end = Math.round((event.at - frame.at) * 16);
          collectVoice(frame.samples.subarray(begin, end));
        }
        voiceStartAt -= voiceSampleCount / 16;
      }
      if (!paired) for (const frame of leadIn.entries()) {
        if (frame.endAt > event.at) sendFrame(frame);
      }
    } else if (event.type === "speech-end" && activeGateSegId) {
      const segId = activeGateSegId;
      const span = { start: activeGateStartAt, end: Math.max(activeGateStartAt, event.at) };
      const frames = activeGateFrames;
      activeGateSegId = null;
      activeGateFrames = [];

      if (heardAccumMs > 0) {
        const flushMs = heardAccumMs;
        heardAccumMs = 0;
        governor.recordHeard(flushMs);
        emitMetrics();
      }

      const sampleCount = Math.min(voiceSampleCount, Math.round(
        (options.extractVoiceprint ? detectedAt - voiceStartAt : span.end - span.start) * 16,
      ));
      const durationSec = sampleCount / 16_000;
      const extract = options.extractVoiceprint ?? options.extractEmbedding;
      if (diarizeEnabled && extract && frames.length > 0 && durationSec >= 1.0) {
        const samples = concatInt16(frames).subarray(0, sampleCount);
        const task = Promise.resolve().then(() =>
          extract({
            samples,
            sampleRate: 16_000,
            durationSec,
            segmentId: segId,
            channel,
          }),
        )
          .then((result) => {
            const print = result && "vector" in result ? result : null;
            const embedding = print ? print.vector : result;
            if (!embedding || capture.signal.aborted) return;
            const res = clusterer.assign({
              embedding,
              ...(print && { voiceSeconds: print.seconds }),
              segmentId: segId,
              durationSec,
              channel,
            });
            segmentSpeakers.set(segId, res.speakerRef);
            embeddedSegments.push({ segmentId: segId, embedding, durationSec, span });
            if (embeddedSegments.length > 200) embeddedSegments.shift();
            if (res.speakerRef.id) {
              for (const [engId, engSpan] of engineSegmentSpans.entries()) {
                const overlap = Math.min(engSpan.end, span.end) - Math.max(engSpan.start, span.start);
                if (overlap > 150 && !gateForEngine.has(engId)) {
                  gateForEngine.set(engId, segId);
                  segmentSpeakers.set(engId, res.speakerRef);
                }
              }
              relaySpeakerChange({
                from: res.speakerRef.id,
                to: res.speakerRef.id,
                segmentIds: [segId],
                speakerRef: res.speakerRef,
                reason: "merge",
              });
            }
          })
          .catch(() => {})
          .finally(() => {
            pendingEmbeddings.delete(task);
          });
        pendingEmbeddings.add(task);
      }
    }
  }

  /** @param {"user" | "budget" | "error"} [reason] */
  function stop(reason = "user") {
    if (reason !== "user") {
      capture.abort();
      assembler.cancelTranslations();
      if (draining) {
        void streamingEngine?.stop(reason);
        void chunkedEngine?.stop(reason);
      }
    }
    return draining ??= finish(reason);
  }

  async function finish(reason) {
    stopped = true;
    active = false;
    paired?.stop(reason === "user");
    leadIn.clear();
    activeGateFrames = [];

    flushHeard();

    await Promise.allSettled([
      streamingEngine?.stop(reason),
      chunkedEngine?.stop(reason),
      ...pendingEmbeddings,
    ]);
    streamingEngine = null;
    chunkedEngine = null;
    if (!capture.signal.aborted) {
      assembler.flush(channel);
      await assembler.drainTranslations();
    }
    emitMetrics();
  }

  /** @param {string} id @param {string} name */
  function nameSpeaker(id, name) {
    const updated = clusterer.nameSpeaker(id, name);
    if (!updated) return null;
    const cluster = clusterer.getCluster(updated.id ?? id);
    if (cluster?.segmentIds?.length) {
      const relabel = /** @type {SpeakerRelabel} */ ({
        from: cluster.id,
        to: cluster.id,
        segmentIds: cluster.segmentIds,
        reason: "user",
      });
      relaySpeakerChange(relabel);
    }
    return updated;
  }

  /** @param {string} fromId @param {string} toId */
  function mergeSpeakers(fromId, toId) {
    return clusterer.merge(fromId, toId, "user");
  }

  /**
   * Post-meeting offline recluster entry (delegates to native `reclusterMeeting` hook when available,
   * else performs conservative centroid consolidation within `speakerMax`).
   * @param {{ speakerMax?: number, mergeThreshold?: number }} [opts]
   */
  async function recluster(opts = {}) {
    const targetMax =
      typeof opts.speakerMax === "number" && opts.speakerMax > 0
        ? Math.min(8, Math.floor(opts.speakerMax))
        : speakerMax;
    const snapshotClusters = clusterer.snapshot();
    /** @type {SpeakerRelabel[]} */
    const relabels = [];

    if (typeof options.reclusterMeeting === "function") {
      const custom = await options.reclusterMeeting({
        clusters: snapshotClusters,
        segments: embeddedSegments.map((s) => ({
          segmentId: s.segmentId,
          embedding: s.embedding,
          durationSec: s.durationSec,
          span: s.span,
        })),
        speakerMax: targetMax,
      });
      if (Array.isArray(custom?.relabels)) {
        for (const r of custom.relabels) {
          const merged = clusterer.merge(r.from, r.to, r.reason ?? "offline-recluster");
          if (merged) relabels.push(merged);
        }
        return { relabels, clusters: clusterer.listClusters() };
      }
    }

    // Raw MFCC statistics are not unit embeddings. The voiceprint tracker
    // handles similarity in its own scale and supports explicit user merges.
    if (clusterer.voiceprintMode) return { relabels, clusters: clusterer.listClusters() };
    const threshold = opts.mergeThreshold ?? 0.62;
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      const list = clusterer.snapshot();
      if (list.length <= 1) break;
      let bestPair = null;
      let bestSim = threshold;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          if (!a.centroid || !b.centroid) continue;
          if (a.namedByUser && b.namedByUser) continue;
          const sim = cosineSimilarity(a.centroid, b.centroid);
          if (sim >= bestSim) {
            bestSim = sim;
            bestPair = [a, b];
          }
        }
      }
      if (bestPair) {
        const [a, b] = bestPair;
        const to = b.namedByUser ? b : a;
        const from = to === a ? b : a;
        const rel = clusterer.merge(from.id, to.id, "offline-recluster");
        if (rel) {
          relabels.push(rel);
          mergedAny = true;
        }
      }
    }
    return { relabels, clusters: clusterer.listClusters() };
  }

  return {
    plan,
    bus,
    governor,
    assembler,
    clusterer,
    translationService,
    captureSignal: capture.signal,
    start,
    pushFrame,
    pushGateEvent,
    stop,
    getStats,
    nameSpeaker,
    mergeSpeakers,
    recluster,
    formatSpeaker: (speakerRef, opts = {}) =>
      formatSpeakerDisplay(speakerRef, { farField: plan.farField, ...opts }),
    getRawSegments: () => [...rawSegments.values()],
  };
}

// A worklet flush can deliver one more speech-end event. An interrupted sibling
// must stop accepting frames before the worklet is flushed. A user pause still
// drains the final utterance. Check again if the route changed during the flush.
export async function finishSpeechCapture(pipeline, stopCapture, interrupted) {
  const cancelled = interrupted();
  const earlyStop = cancelled ? pipeline.stop("error").catch(() => {}) : null;
  await stopCapture().catch(() => {});
  const aborted = cancelled || interrupted();
  await (earlyStop ?? pipeline.stop(aborted ? "error" : "user").catch(() => {}));
  return !aborted;
}
