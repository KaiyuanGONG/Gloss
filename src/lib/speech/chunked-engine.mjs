// Gloss v1.2.0 — Chunked/Refine STT Engine (Track 3).
// Pure JS (browser + server safe): zero `node:` imports, zero `Buffer` usage.

import { encodeWav } from "../audio-segmenter.mjs";
import { OPENROUTER_IN_FLIGHT_BUDGET, isOpenRouterInFlightBudget } from "../openrouter-budget.mjs";

/** @typedef {import("./contracts.ts").AudioSpan} AudioSpan */
/** @typedef {import("./contracts.ts").EngineCaps} EngineCaps */
/** @typedef {import("./contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("./contracts.ts").EngineCredentials} EngineCredentials */
/** @typedef {import("./contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("./contracts.ts").EngineSpeaker} EngineSpeaker */
/** @typedef {import("./contracts.ts").GateEvent} GateEvent */
/** @typedef {import("./contracts.ts").PcmFrame} PcmFrame */
/** @typedef {import("./contracts.ts").SpeechEngine} SpeechEngine */
/** @typedef {import("./contracts.ts").SpeechError} SpeechError */
/** @typedef {import("./contracts.ts").WordTiming} WordTiming */

export const DEFAULT_MAX_CONCURRENCY = 3;
export const MAX_CONCURRENCY_CAP = 3;
export const DEFAULT_PREVIEW_THRESHOLD_MS = 8_000;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_RETRY_DELAY_MS = 250;
export const DEFAULT_MAX_RETRY_DELAY_MS = 4_000;

/**
 * Concatenate an array of Int16Array chunks into one Int16Array.
 * @param {readonly Int16Array[]} chunks
 * @returns {Int16Array}
 */
export function concatInt16(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Normalize PCM16 samples to [-1, 1] Float32Array for `encodeWav`.
 * @param {Int16Array} samples
 * @returns {Float32Array}
 */
export function int16ToFloat32(samples) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}

/**
 * Encode Int16 PCM chunks into a 16 kHz (or specified rate) mono WAV buffer.
 * @param {readonly Int16Array[]} chunks
 * @param {number} [sampleRate]
 * @returns {{ wav: ArrayBuffer, bytes: Uint8Array, totalSamples: number, durationMs: number }}
 */
export function encodePcm16Wav(chunks, sampleRate = 16_000) {
  const int16 = concatInt16(chunks);
  const floatSamples = int16ToFloat32(int16);
  const wav = encodeWav(floatSamples, sampleRate);
  // Restore exact PCM16LE after writing the WAV header. Encoding through
  // Float32 can truncate a positive input by one bit and defeat a gateway
  // comparison with the realtime PCM derived from the same capture.
  const view = new DataView(wav);
  for (let i = 0; i < int16.length; i++) view.setInt16(44 + 2 * i, int16[i], true);
  const bytes = new Uint8Array(wav);
  const durationMs = sampleRate > 0 ? (int16.length / sampleRate) * 1000 : 0;
  return { wav, bytes, totalSamples: int16.length, durationMs };
}

/**
 * Encode Uint8Array bytes to base64 in 8 KiB chunks (no Node Buffer, no stack overflow).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    const slice = bytes.subarray(offset, offset + 8192);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

/**
 * Parse Retry-After header (seconds or HTTP-date) or JSON `retryAfterSeconds`.
 * @param {Headers | Record<string, string> | null | undefined} headers
 * @param {any} [body]
 * @returns {number | undefined}
 */
export function parseRetryAfterMs(headers, body) {
  const raw = headers && typeof headers.get === "function"
    ? headers.get("retry-after")
    : headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const ms = Number(trimmed) * 1000;
      if (Number.isFinite(ms)) return Math.max(0, ms);
    } else {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) return Math.max(0, parsed - Date.now());
    }
  }
  const bodySeconds = body?.error?.retryAfterSeconds ?? body?.retryAfterSeconds;
  if (typeof bodySeconds === "number" && Number.isFinite(bodySeconds) && bodySeconds >= 0) {
    return bodySeconds * 1000;
  }
  return undefined;
}

/**
 * Strip keys, tokens, and long base64 payloads from error messages.
 * @param {unknown} message
 * @returns {string}
 */
export function redactErrorMessage(message) {
  let text = String(message ?? "Speech transcription failed.");
  text = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|gls|glinv)-[A-Za-z0-9_-]{6,}/gi, "[redacted-key]")
    .replace(/\bgls_[A-Za-z0-9_-]{6,}/gi, "[redacted-key]")
    .replace(/(Ocp-Apim-Subscription-Key\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/[A-Za-z0-9+/]{120,}={0,2}/g, "[redacted-audio]")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "Speech transcription failed.";
  return text.slice(0, 240);
}

/**
 * Detect OpenRouter 402 in-flight concurrency/budget race errors that are safely retryable.
 * @param {number | undefined} status
 * @param {any} [body]
 * @param {any} [error]
 * @returns {boolean}
 */
export function isRetryableOpenRouter402(status, body, error) {
  if (status !== 402) return false;
  if (isOpenRouterInFlightBudget(402, body?.error?.metadata ?? body?.metadata)) return true;
  if (body?.error?.code === OPENROUTER_IN_FLIGHT_BUDGET || body?.code === OPENROUTER_IN_FLIGHT_BUDGET) return true;
  if (error?.code === OPENROUTER_IN_FLIGHT_BUDGET) return true;
  const msg = String(body?.error?.message ?? body?.message ?? error?.message ?? "");
  return /in[-_\s]?flight/i.test(msg);
}

function isSpeechErrorObject(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof value.kind === "string" &&
    typeof value.retryable === "boolean" &&
    typeof value.message === "string" &&
    ["auth", "quota", "config", "rate", "network", "protocol", "unsupported-param", "timeout", "server"].includes(value.kind),
  );
}

/**
 * Map an HTTP response or thrown error into a SpeechError contract object.
 * @param {{ error?: any, status?: number, body?: any, headers?: any, vendor?: string }} input
 * @returns {SpeechError & { retryAfterMs?: number }}
 */
export function classifySpeechError({ error, status, body, headers, vendor } = {}) {
  if (isSpeechErrorObject(error)) {
    return {
      kind: error.kind,
      retryable: error.retryable,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.vendor ?? vendor ? { vendor: error.vendor ?? vendor } : {}),
      message: redactErrorMessage(error.message),
      ...(Number.isFinite(error.retryAfterMs) ? { retryAfterMs: error.retryAfterMs } : {}),
    };
  }
  const effectiveStatus = typeof status === "number" ? status : typeof error?.status === "number" ? error.status : undefined;
  const retryAfterMs = parseRetryAfterMs(headers, body) ?? (Number.isFinite(error?.retryAfterMs) ? error.retryAfterMs : undefined);
  const rawMessage = body?.error?.message ?? body?.message ?? error?.message ?? (effectiveStatus ? `HTTP ${effectiveStatus}` : "Speech request failed.");
  const message = redactErrorMessage(rawMessage);
  const errCode = String(body?.error?.code ?? body?.code ?? error?.code ?? "");
  const errParam = String(body?.error?.param ?? body?.param ?? "");

  if (/^INVITE_(?:SPEECH_)?QUOTA_EXHAUSTED$/.test(errCode)) {
    return { kind: "quota", retryable: false, status: effectiveStatus, ...(vendor ? { vendor } : {}), message };
  }
  if (effectiveStatus === 402) {
    const retryable = isRetryableOpenRouter402(402, body, error);
    return {
      kind: "quota",
      retryable,
      status: 402,
      ...(vendor ? { vendor } : {}),
      message,
      ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  if (effectiveStatus === 401 || effectiveStatus === 403) {
    return { kind: "auth", retryable: false, status: effectiveStatus, ...(vendor ? { vendor } : {}), message };
  }
  if (error?.kind === "config") {
    return { kind: "config", retryable: false, ...(vendor ? { vendor } : {}), message };
  }
  if (effectiveStatus === 400 || effectiveStatus === 422) {
    const unsupported =
      Boolean(errParam) ||
      /unknown_parameter|unsupported_parameter|invalid_parameter|unsupported_value/i.test(`${errCode} ${rawMessage}`);
    return {
      kind: unsupported ? "unsupported-param" : "protocol",
      retryable: false,
      status: effectiveStatus,
      ...(vendor ? { vendor } : {}),
      message,
    };
  }
  if (effectiveStatus === 408 || effectiveStatus === 504 || error?.name === "TimeoutError") {
    return {
      kind: "timeout",
      retryable: true,
      ...(effectiveStatus !== undefined ? { status: effectiveStatus } : {}),
      ...(vendor ? { vendor } : {}),
      message,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  if (effectiveStatus === 429) {
    return {
      kind: "rate",
      retryable: true,
      status: 429,
      ...(vendor ? { vendor } : {}),
      message,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  if (effectiveStatus !== undefined && [500, 502, 503, 529].includes(effectiveStatus)) {
    return {
      kind: "server",
      retryable: true,
      status: effectiveStatus,
      ...(vendor ? { vendor } : {}),
      message,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  if (
    error?.kind === "network" || error?.name === "TypeError" ||
    /fetch failed|network|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(String(error?.message ?? ""))
  ) {
    return { kind: "network", retryable: true, ...(vendor ? { vendor } : {}), message };
  }
  return {
    kind: "server",
    retryable: Boolean(effectiveStatus && effectiveStatus >= 500),
    ...(effectiveStatus !== undefined ? { status: effectiveStatus } : {}),
    ...(vendor ? { vendor } : {}),
    message,
  };
}

/**
 * Resolve auth headers for EngineCredentials without throwing Node-only assumptions.
 * @param {EngineCredentials | undefined} credentials
 * @param {{ apiKey?: string, headerName?: string, scheme?: string, vendor?: string }} [options]
 * @returns {{ ok: true, headers: Record<string, string> } | { ok: false, error: SpeechError }}
 */
export function resolveAuthHeader(credentials, { apiKey, headerName = "Authorization", scheme = "Bearer", vendor } = {}) {
  const formatHeader = (token) => {
    const value = scheme ? `${scheme} ${token}` : token;
    return { [headerName]: value };
  };
  if (!credentials || credentials.mode === "server-proxy") {
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    return { ok: true, headers: key ? formatHeader(key) : {} };
  }
  if (credentials.mode === "byok-browser") {
    const key = typeof credentials.key === "string" ? credentials.key.trim() : "";
    if (!key) {
      return {
        ok: false,
        error: { kind: "auth", retryable: false, ...(vendor ? { vendor } : {}), message: "Missing browser API key." },
      };
    }
    return { ok: true, headers: formatHeader(key) };
  }
  if (credentials.mode === "ephemeral") {
    const token = typeof credentials.token === "string" ? credentials.token.trim() : "";
    if (!token) {
      return {
        ok: false,
        error: { kind: "auth", retryable: false, ...(vendor ? { vendor } : {}), message: "Missing ephemeral token." },
      };
    }
    if (Number.isFinite(credentials.expiresAt) && credentials.expiresAt <= Date.now()) {
      return {
        ok: false,
        error: { kind: "auth", retryable: false, status: 401, ...(vendor ? { vendor } : {}), message: "Ephemeral token expired." },
      };
    }
    return { ok: true, headers: formatHeader(token) };
  }
  return {
    ok: false,
    error: { kind: "auth", retryable: false, ...(vendor ? { vendor } : {}), message: "Unsupported credential mode." },
  };
}

/**
 * Abortable sleep helper usable in both browser and Node.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function abortableSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === "AbortError");
}

/**
 * Chunked & Refine SpeechEngine implementation.
 * Uploads audio ONCE per segment on `speech-end` (zero cumulative draft uploads),
 * optionally emitting at most 1 mid-segment preview when segment > 8 s and no streaming peer exists.
 * @implements {SpeechEngine}
 */
export class ChunkedEngine {
  /**
   * @param {{
   *   id: string,
   *   caps: EngineCaps,
   *   transcribe: (input: {
   *     segmentId: string,
   *     wav: ArrayBuffer,
   *     bytes: Uint8Array,
   *     durationMs: number,
   *     sampleRate: number,
   *     span: AudioSpan,
   *     isPreview: boolean,
   *     config: EngineConfig,
   *     signal: AbortSignal,
   *     attempt: number,
   *   }) => Promise<{
   *     text?: string,
   *     language?: string,
   *     words?: WordTiming[],
   *     speaker?: EngineSpeaker,
   *     confidence?: number,
   *     audioMsSent?: number,
   *     costUsd?: number,
   *   }>,
   *   hasStreamingPeer?: boolean,
   *   maxConcurrency?: number,
   *   previewThresholdMs?: number,
   *   maxRetries?: number,
   *   baseRetryDelayMs?: number,
   *   maxRetryDelayMs?: number,
   *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
   *   allowPreviews?: boolean,
   *   costPerMinuteUsd?: number,
   *   governor?: { onEngineEvent?: (e: EngineEvent) => void, setBacklog?: (n: number) => void, canPreview?: (ms: number) => boolean } | null,
   * }} options
   */
  constructor(options) {
    if (!options || typeof options.id !== "string" || !options.id) {
      throw new TypeError("ChunkedEngine requires a non-empty id.");
    }
    if (typeof options.transcribe !== "function") {
      throw new TypeError("ChunkedEngine requires a transcribe function.");
    }
    this.id = options.id;
    this.hasStreamingPeer = Boolean(options.hasStreamingPeer);
    const allowPreviews = options.allowPreviews !== false && !this.hasStreamingPeer;
    this.caps = Object.freeze({
      kind: "chunked",
      partials: Boolean(options.caps?.partials ?? allowPreviews),
      wordTimes: Boolean(options.caps?.wordTimes),
      diarization: Boolean(options.caps?.diarization),
      languageHints: options.caps?.languageHints ?? "none",
      keywords: options.caps?.keywords ?? 0,
      ...(options.caps?.maxSessionMs !== undefined ? { maxSessionMs: options.caps.maxSessionMs } : {}),
      billing: options.caps?.billing ?? "audio-seconds-sent",
    });
    this._transcribe = options.transcribe;
    this.maxConcurrency = Math.min(
      MAX_CONCURRENCY_CAP,
      Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)),
    );
    this.previewThresholdMs = options.previewThresholdMs ?? DEFAULT_PREVIEW_THRESHOLD_MS;
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
    this.baseRetryDelayMs = Math.max(0, options.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS);
    this.maxRetryDelayMs = Math.max(this.baseRetryDelayMs, options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS);
    this._sleep = options.sleep ?? abortableSleep;
    this._allowPreviews = options.allowPreviews !== false;
    this._previewsEnabled = allowPreviews;
    this._costPerMinuteUsd = options.costPerMinuteUsd;
    this._governor = options.governor ?? null;

    /** @type {EngineConfig | null} */
    this._config = null;
    /** @type {((e: EngineEvent) => void) | null} */
    this._emit = null;
    /** @type {AbortController | null} */
    this._sessionAbort = null;
    this._stopped = false;
    this._seq = 0;
    /** @type {any} */
    this._activeSegment = null;
    /** @type {any[]} */
    this._queue = [];
    /** @type {Set<Promise<void>>} */
    this._inFlight = new Set();
    this._maxObservedConcurrency = 0;
    this._uploadCount = 0;
    this._previewCount = 0;
    this._finalCount = 0;
    this._retryCount = 0;
    this._hold = null;
    this._recovering = false;
  }

  /** @param {boolean} enabled */
  setPreviewsEnabled(enabled) {
    this._previewsEnabled = Boolean(enabled) && this._allowPreviews && !this.hasStreamingPeer;
    if (!this._previewsEnabled) {
      this._queue = this._queue.filter((job) => !job.isPreview);
    }
  }

  detachStreamingPeer() {
    this.hasStreamingPeer = false;
    if (this._allowPreviews) this.caps = Object.freeze({ ...this.caps, partials: true });
    this.setPreviewsEnabled(true);
  }

  getStats() {
    return {
      uploads: this._uploadCount,
      previews: this._previewCount,
      finals: this._finalCount,
      retries: this._retryCount,
      active: this._inFlight.size,
      queued: this._queue.length,
      maxObservedConcurrency: this._maxObservedConcurrency,
    };
  }

  /**
   * @param {EngineConfig} config
   * @param {(e: EngineEvent) => void} emit
   */
  async start(config, emit) {
    this._hold?.abort.abort();
    this._hold = null;
    this._recovering = false;
    this._config = config;
    this._emit = emit;
    this._sessionAbort = new AbortController();
    this._stopped = false;
    this._seq = 0;
    this._activeSegment = null;
    this._queue = [];
    this._inFlight.clear();
    this._maxObservedConcurrency = 0;
    this._uploadCount = 0;
    this._previewCount = 0;
    this._finalCount = 0;
    this._retryCount = 0;
  }

  /** @param {GateEvent} event */
  gate(event) {
    if (!this._config || !this._emit || this._stopped) return;
    if (event.channel && event.channel !== this._config.channel) return;
    if (event.type === "gate-health") return;

    if (event.type === "speech-start") {
      if (this._activeSegment) return;
      const segmentId = `${this._config.captureId ?? this._config.meetingId}:${this._config.channel}:${++this._seq}`;
      this._activeSegment = {
        id: segmentId,
        startAt: event.at,
        lastEndAt: event.at,
        frames: [],
        frameStarts: [],
        totalSamples: 0,
        sampleRate: 16_000,
        rev: 0,
        previewSent: false,
        finalEmitted: false,
        ended: false,
      };
      return;
    }

    if (event.type === "speech-end") {
      const seg = this._activeSegment;
      if (!seg) return;
      this._activeSegment = null;
      seg.ended = true;
      // Drop any queued-not-started preview for this segment now that it has ended.
      this._queue = this._queue.filter((job) => !(job.isPreview && job.segment === seg));
      if (seg.totalSamples === 0) return;

      // The worker can report a boundary after PCM from the next turn has
      // arrived. Cut at the actual sample, including inside a worklet frame.
      // The pipeline keeps the excess for the following speech-start.
      const end = Math.min(event.at, seg.lastEndAt);
      let count = seg.frames.length;
      while (count > 0) {
        const i = count - 1;
        const keep = Math.round((end - seg.frameStarts[i]) * seg.sampleRate / 1000);
        if (keep > 0) {
          if (keep < seg.frames[i].length) seg.frames[i] = seg.frames[i].subarray(0, keep);
          break;
        }
        count--;
      }
      seg.frames.length = count;
      if (!count) return;
      const span = { start: seg.startAt, end };
      this._enqueue({
        segment: seg,
        frames: seg.frames,
        sampleRate: seg.sampleRate,
        span,
        isPreview: false,
      });
    }
  }

  /** @param {PcmFrame} frame */
  push(frame) {
    if (!this._config || !this._emit || this._stopped) return;
    if (frame.channel && frame.channel !== this._config.channel) return;
    const seg = this._activeSegment;
    if (!seg || seg.ended) return;

    const samples = frame.samples instanceof Int16Array ? new Int16Array(frame.samples) : Int16Array.from(frame.samples);
    const sampleRate = frame.sampleRate || seg.sampleRate || 16_000;
    seg.sampleRate = sampleRate;
    seg.frameStarts.push(frame.at);
    seg.frames.push(samples);
    seg.totalSamples += samples.length;
    const frameDurationMs = (samples.length / sampleRate) * 1000;
    seg.lastEndAt = Math.max(seg.lastEndAt, frame.at + frameDurationMs);

    const durationMs = (seg.totalSamples / sampleRate) * 1000;
    if (
      !this.hasStreamingPeer &&
      this._previewsEnabled &&
      this.caps.partials &&
      !seg.previewSent &&
      durationMs > this.previewThresholdMs
    ) {
      seg.previewSent = true;
      if (this._governor?.canPreview?.(durationMs) === false) return;
      const snapshotFrames = seg.frames.slice();
      const span = { start: seg.startAt, end: seg.lastEndAt };
      this._enqueue({
        segment: seg,
        frames: snapshotFrames,
        sampleRate,
        span,
        isPreview: true,
      });
    }
  }

  /** @param {"user" | "budget" | "error"} reason */
  async stop(reason) {
    if (this._stopped && reason === "user") {
      await Promise.allSettled([...this._inFlight]);
      return;
    }

    if (reason === "user") {
      if (this._activeSegment && this._activeSegment.totalSamples > 0) {
        const endAt = this._activeSegment.lastEndAt;
        this.gate({ type: "speech-end", channel: this._config?.channel ?? "system", at: endAt, reason: "flush" });
      } else {
        this._activeSegment = null;
      }
      this._stopped = true;
      // Do not block ending the meeting on a 30–60 s Retry-After.
      if (this._hold) {
        const hold = this._hold;
        this._hold = null;
        hold.abort.abort();
        for (const job of this._queue.splice(0)) this._missed(job, hold.error);
      }
      this._queue = this._queue.filter((job) => !job.isPreview);
      while (this._inFlight.size > 0 || this._queue.length > 0) {
        this._pump();
        if (this._inFlight.size === 0) break;
        await Promise.allSettled([...this._inFlight]);
      }
      return;
    }

    // "budget" or "error": cancel immediately.
    this._stopped = true;
    this._hold?.abort.abort();
    this._hold = null;
    this._activeSegment = null;
    this._queue = [];
    this._sessionAbort?.abort(new DOMException(`Stopped (${reason})`, "AbortError"));
    await Promise.allSettled([...this._inFlight]);
  }

  _emitEvent(event) {
    if (!this._emit) return;
    this._emit(event);
    this._governor?.onEngineEvent?.(event);
  }

  _updateBacklog() {
    this._governor?.setBacklog?.(this._queue.filter((j) => !j.isPreview).length + this._inFlight.size);
  }

  _missed(job, error, pause = false, overflow = false) {
    if (!job.isPreview) this._emitEvent({
      type: "engine-error", segmentId: job.segment.id, span: job.span, error, pause, overflow,
    });
  }

  // One service-wide wait per channel. Extend it only when another request
  // already on the wire returns a later deadline. No PCM is written to disk.
  _coolDown(job, error, ms) {
    const until = Date.now() + ms;
    if (this._hold && this._hold.until >= until) return;
    this._hold?.abort.abort();
    this._recovering = true;
    const abort = new AbortController();
    const hold = { abort, until, error, done: null };
    this._hold = hold;
    this._queue = this._queue.filter(next => !next.isPreview);
    this._trimDelayed();
    this._emitEvent({ type: "engine-wait", segmentId: job.segment.id, span: job.span, error, waitMs: ms });
    hold.done = this._sleep(ms, abort.signal).catch(() => {}).then(() => {
      if (hold !== this._hold) return;
      this._hold = null;
      this._pump();
    });
  }

  _trimDelayed() {
    // Keep the first retry and most recent speech. Overflow is a visible
    // missing span, never a successful empty transcription.
    while (this._hold && this._queue.length && this._queue.length + this._inFlight.size > 5) {
      this._missed(this._queue.shift(), { ...this._hold.error,
        retryAfterMs: Math.max(0, this._hold.until - Date.now()) }, false, true);
    }
  }

  _enqueue(job) {
    if (job.isPreview) {
      if (this._hold || this._recovering) return;
      this._queue.push(job);
    } else {
      // Final jobs take priority over queued previews.
      const firstPreview = this._queue.findIndex((j) => j.isPreview);
      if (firstPreview >= 0) this._queue.splice(firstPreview, 0, job);
      else this._queue.push(job);
    }
    this._trimDelayed();
    this._updateBacklog();
    this._pump();
  }

  _pump() {
    if (!this._config || !this._emit || this._hold) return;
    while (this._inFlight.size < (this._recovering ? 1 : this.maxConcurrency) && this._queue.length > 0) {
      const job = this._queue.shift();
      if (!job) break;
      if (job.isPreview && (job.segment.ended || job.segment.finalEmitted || !this._previewsEnabled)) {
        continue;
      }
      const task = this._runJob(job).finally(() => {
        this._inFlight.delete(task);
        this._updateBacklog();
        this._pump();
      });
      this._inFlight.add(task);
      if (this._inFlight.size > this._maxObservedConcurrency) {
        this._maxObservedConcurrency = this._inFlight.size;
      }
    }
  }

  async _runJob(job) {
    const config = this._config;
    const signal = this._sessionAbort?.signal;
    if (!config || signal?.aborted) return;

    const wavInfo = encodePcm16Wav(job.frames, job.sampleRate);
    const maxAttempts = job.isPreview ? 1 : 1 + (config.deferOnRateLimit ? Math.min(1, this.maxRetries) : this.maxRetries);
    let attempts = 0;
    const failedUsage = () => {
      if (!attempts) return;
      this._emitEvent({ type: "usage", requests: attempts, audioMsSent: 0,
        wireAudioMsSent: wavInfo.durationMs * attempts, costUsd: 0 });
      attempts = 0;
    };

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) return;
      while (this._hold) {
        const hold = this._hold;
        await hold.done;
        if (signal?.aborted) return;
        if (this._stopped) {
          failedUsage();
          this._missed(job, hold.error);
          return;
        }
      }
      if (job.isPreview && (job.segment.ended || job.segment.finalEmitted || !this._previewsEnabled)) {
        return;
      }
      attempts++;
      this._uploadCount++;
      try {
        const result = await this._transcribe({
          segmentId: job.segment.id,
          wav: wavInfo.wav,
          bytes: wavInfo.bytes,
          durationMs: wavInfo.durationMs,
          sampleRate: job.sampleRate,
          span: job.span,
          isPreview: job.isPreview,
          config,
          signal: signal ?? new AbortController().signal,
          attempt,
        });

        if (signal?.aborted) return;
        if (!this._hold) this._recovering = false;

        const audioMsSent = Number.isFinite(result?.audioMsSent) ? result.audioMsSent : wavInfo.durationMs;
        const costUsd = Number.isFinite(result?.costUsd)
          ? result.costUsd
          : typeof this._costPerMinuteUsd === "number" && Number.isFinite(this._costPerMinuteUsd)
            ? (audioMsSent / 60_000) * this._costPerMinuteUsd
            : undefined;

        this._emitEvent({
          type: "usage",
          audioMsSent,
          wireAudioMsSent: wavInfo.durationMs * attempts,
          requests: attempts,
          ...(costUsd !== undefined ? { costUsd } : {}),
        });

        const text = typeof result?.text === "string" ? result.text.trim() : "";

        if (job.isPreview) {
          if (!job.segment.finalEmitted && text) {
            this._previewCount++;
            this._emitEvent({
              type: "partial",
              segmentId: job.segment.id,
              text,
              span: job.span,
              rev: ++job.segment.rev,
              stableChars: 0,
            });
          }
          return;
        }

        job.segment.finalEmitted = true;
        // Even an empty 200 response completes this turn. Let the pipeline
        // clear its draft and track repeated misses without creating a row.
        this._finalCount++;
        this._emitEvent({
          type: "final",
          segmentId: job.segment.id,
          text,
          span: job.span,
          rev: ++job.segment.rev,
          ...(result?.language ? { language: result.language } : {}),
          ...(Array.isArray(result?.words) && result.words.length ? { words: result.words } : {}),
          ...(result?.speaker ? { speaker: result.speaker } : {}),
          ...(typeof result?.confidence === "number" ? { confidence: result.confidence } : {}),
          source: this.hasStreamingPeer ? "refine" : "chunk",
        });
        return;
      } catch (err) {
        if (isAbortError(err, signal)) return;

        const classified = classifySpeechError({ error: err });
        const { retryAfterMs, ...speechError } = classified;
        if (config.deferOnRateLimit && speechError.retryable) {
          failedUsage();
          if (signal?.aborted) return;
          const delay = Math.max(speechError.kind === "rate" ? 1500 : 750, retryAfterMs ?? 0);
          const limited = speechError.kind === "rate" || retryAfterMs > this.maxRetryDelayMs;
          if (limited && (this._stopped || delay > 60_000 || attempt + 1 >= maxAttempts && !job.isPreview)) {
            this._missed(job, classified, true);
            return;
          }
          if (!this._stopped && (limited || attempt + 1 < maxAttempts)) {
            this._coolDown(job, { ...speechError, retryAfterMs: delay }, delay);
            if (job.isPreview) return;
            this._retryCount++;
            continue;
          }
          this._missed(job, classified);
          return;
        }
        // Never retry earlier than a provider asks, or pin a live queue for
        // an unbounded interval. Long waits are surfaced to the caller.
        const canRetry = !job.isPreview && speechError.retryable && attempt + 1 < maxAttempts &&
          (retryAfterMs === undefined || retryAfterMs <= this.maxRetryDelayMs);
        if (canRetry) {
          this._retryCount++;
          const expDelay = this.baseRetryDelayMs * (2 ** attempt);
          const delayMs = Math.min(this.maxRetryDelayMs, Math.max(expDelay, retryAfterMs ?? 0));
          try {
            await this._sleep(delayMs, signal);
            continue;
          } catch (sleepErr) {
            if (isAbortError(sleepErr, signal)) return;
            throw sleepErr;
          }
        }

        failedUsage();
        if (job.isPreview) {
          // A permanent refusal applies to the final as well as the preview.
          if (!speechError.retryable && ["auth", "quota", "config"].includes(speechError.kind)) {
            this._emitEvent({ type: "engine-error", segmentId: job.segment.id, error: speechError });
          }
          return;
        }

        this._missed(job, classified);
        return;
      }
    }
  }
}
