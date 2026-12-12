// Gloss v1.2.0 — streaming STT engine base class (browser + server safe, zero node: imports).

import { DEFAULT_GATE_POLICY, DEFAULT_USAGE_LIMITS_DUAL } from "./defaults.mjs";

/** @typedef {import("./contracts.ts").AudioSpan} AudioSpan */
/** @typedef {import("./contracts.ts").EngineCaps} EngineCaps */
/** @typedef {import("./contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("./contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("./contracts.ts").GateEvent} GateEvent */
/** @typedef {import("./contracts.ts").MonoMs} MonoMs */
/** @typedef {import("./contracts.ts").PcmFrame} PcmFrame */
/** @typedef {import("./contracts.ts").SpeechEngine} SpeechEngine */
/** @typedef {import("./contracts.ts").SpeechError} SpeechError */
/** @typedef {import("./contracts.ts").WallMs} WallMs */
/** @typedef {import("./contracts.ts").WordTiming} WordTiming */

/** @typedef {"connecting" | "open" | "draining" | "closed"} StreamingState */

export const STREAMING_STATES = Object.freeze(["connecting", "open", "draining", "closed"]);
export const DEFAULT_RING_BUFFER_MS = 3000;
export const DEFAULT_RECONNECT_WINDOW_MS = 10 * 60 * 1000;
export const DEFAULT_BACKPRESSURE_HIGH_WATER = 256 * 1024;
export const DEFAULT_BACKPRESSURE_LOW_WATER = 64 * 1024;
export const DEFAULT_DRAIN_TIMEOUT_MS = 3000;
export const DEFAULT_BASE_RECONNECT_DELAY_MS = 500;
export const DEFAULT_MAX_RECONNECT_DELAY_MS = 15_000;

const MAX_COMPLETED_CACHE = 500;
const BASE64_CHUNK = 8192;
const OVERLAP_BOUNDARY = /[\s.,!?;:'"()\[\]{}\-–—/，。！？、；：（）「」『』]/;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Encode raw bytes to base64 using only Web/ES globals (no node:buffer).
 * @param {ArrayBufferView} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let binary = "";
  for (let i = 0; i < view.length; i += BASE64_CHUNK) {
    const slice = view.subarray(i, i + BASE64_CHUNK);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Clamp WebSocket close codes to values RFC 6455 allows client/server `.close()` to pass.
 * @param {unknown} code
 * @returns {number}
 */
export function safeCloseCode(code) {
  const n = Number(code);
  if (n === 1000 || (Number.isInteger(n) && n >= 3000 && n <= 4999)) return n;
  return 1000;
}

/**
 * Check if character `ch` marks a safe word/token boundary for overlap trimming.
 * @param {string} ch
 * @returns {boolean}
 */
function isOverlapBoundary(ch) {
  return !ch || OVERLAP_BOUNDARY.test(ch) || CJK_CHAR.test(ch);
}

/**
 * Trim any longest overlapping suffix of `existing` from the head of `incoming`
 * (boundary-aware, case- and whitespace-tolerant) so reconnect replay never duplicates text.
 * @param {string} existing
 * @param {string} incoming
 * @returns {string}
 */
export function trimTranscriptOverlap(existing, incoming) {
  if (typeof incoming !== "string" || !incoming) return "";
  if (typeof existing !== "string" || !existing) return incoming;
  if (incoming.startsWith(existing)) return incoming.slice(existing.length);

  // Build candidate start indices in `existing` that lie at a safe boundary.
  for (let pos = 0; pos < existing.length; pos++) {
    if (pos > 0 && !isOverlapBoundary(existing[pos - 1]) && !CJK_CHAR.test(existing[pos])) {
      continue;
    }
    const suffix = existing.slice(pos).trim();
    if (!suffix) continue;
    const normSuffix = suffix.replace(/\s+/g, " ").toLowerCase();

    // Match `normSuffix` against the beginning of `incoming` (ignoring leading whitespace).
    let ii = 0;
    while (ii < incoming.length && /\s/.test(incoming[ii])) ii++;
    let si = 0;
    let matched = true;
    while (si < normSuffix.length) {
      if (ii >= incoming.length) {
        matched = false;
        break;
      }
      if (normSuffix[si] === " ") {
        if (!/\s/.test(incoming[ii])) {
          matched = false;
          break;
        }
        while (ii < incoming.length && /\s/.test(incoming[ii])) ii++;
        si++;
      } else {
        if (incoming[ii].toLowerCase() !== normSuffix[si]) {
          matched = false;
          break;
        }
        ii++;
        si++;
      }
    }
    if (!matched) continue;

    const nextChar = incoming[ii] ?? "";
    const boundaryAfter = isOverlapBoundary(nextChar);
    if (!boundaryAfter && normSuffix.length < 4) continue;

    let remainder = incoming.slice(ii);
    if (/\s$/.test(existing) && /^\s/.test(remainder)) {
      remainder = remainder.replace(/^\s+/, "");
    }
    return remainder;
  }

  return incoming;
}

/**
 * @typedef {object} RingEntry
 * @property {number} seq
 * @property {MonoMs} at
 * @property {MonoMs} endAt
 * @property {number} sampleRate
 * @property {Int16Array} samples
 * @property {string | null} segmentId
 * @property {boolean} sent
 * @property {number} sentOnEpoch
 */

/**
 * Rolling audio ring buffer retaining up to `maxDurationMs` (default 3 s) of PCM frames
 * for pre-roll extraction and disconnect recovery.
 */
export class AudioRingBuffer {
  /** @param {{ maxDurationMs?: number, onEvict?: (entry: RingEntry) => void }} [options] */
  constructor({ maxDurationMs = DEFAULT_RING_BUFFER_MS, onEvict } = {}) {
    this._maxDurationMs = Math.max(0, maxDurationMs);
    this._onEvict = onEvict;
    /** @type {RingEntry[]} */
    this._entries = [];
    this._totalDurationMs = 0;
    this._seq = 0;
  }

  /** @returns {number} */
  get durationMs() {
    return this._totalDurationMs;
  }

  /** @returns {number} */
  get length() {
    return this._entries.length;
  }

  /**
   * Append a PCM frame copy and evict oldest entries past `maxDurationMs`.
   * @param {PcmFrame} frame
   * @returns {RingEntry}
   */
  push(frame) {
    const samples = new Int16Array(frame.samples);
    const frameDurationMs = (samples.length / frame.sampleRate) * 1000;
    /** @type {RingEntry} */
    const entry = {
      seq: ++this._seq,
      at: frame.at,
      endAt: frame.at + frameDurationMs,
      sampleRate: frame.sampleRate,
      samples,
      segmentId: null,
      sent: false,
      sentOnEpoch: 0,
    };
    this._entries.push(entry);
    this._totalDurationMs += frameDurationMs;

    while (
      this._entries.length > 1 &&
      (this._totalDurationMs > this._maxDurationMs ||
        entry.endAt - this._entries[0].at > this._maxDurationMs)
    ) {
      const removed = this._entries.shift();
      if (removed) {
        this._onEvict?.(removed);
        this._totalDurationMs -= (removed.samples.length / removed.sampleRate) * 1000;
      }
    }
    if (this._totalDurationMs < 0) this._totalDurationMs = 0;
    return entry;
  }

  /**
   * Retrieve unassigned frames overlapping the pre-roll window before `speechStartAt`.
   * @param {MonoMs} speechStartAt
   * @param {number} preRollMs
   * @returns {RingEntry[]}
   */
  preRollFor(speechStartAt, preRollMs) {
    if (preRollMs <= 0) return [];
    const windowStart = speechStartAt - preRollMs;
    return this._entries.filter(
      (entry) => entry.segmentId === null && entry.endAt > windowStart && entry.at < speechStartAt,
    );
  }

  /** @returns {RingEntry[]} */
  entries() {
    return [...this._entries];
  }

  clear() {
    this._entries.length = 0;
    this._totalDurationMs = 0;
  }
}

/**
 * @typedef {object} SegmentRecord
 * @property {string} id
 * @property {number} seq
 * @property {AudioSpan} span
 * @property {"active" | "post-roll" | "committed" | "finalized"} state
 * @property {MonoMs | null} postRollUntil
 * @property {string | null} itemId
 * @property {number} committedOnEpoch
 * @property {boolean} committedAck
 * @property {number} audioMsSent
 * @property {number} audioMsSentOnEpoch
 * @property {number} wireAudioMsSent
 * @property {boolean} usageReported
 * @property {string} deltaText
 * @property {number} rev
 * @property {boolean} hasTranscribedPrefix
 * @property {string} preReconnectPrefix
 * @property {boolean} needsSeamDedupe
 * @property {number | null} lastInputSample
 * @property {{start: number, end: number}} [lost]
 */

/**
 * @typedef {object} ConnectionSpec
 * @property {string} url
 * @property {string[]} [protocols]
 * @property {Record<string, string>} [headers]
 */

/**
 * Abstract base class for streaming SpeechEngines with:
 * - connection state machine (`connecting` / `open` / `draining` / `closed`)
 * - vendor timestamp to `MonoMs` timeline mapping
 * - 3 s rolling audio ring buffer with pre-roll and reconnect replay/deduplication
 * - `bufferedAmount` backpressure detection and drain recovery
 * - out-of-order `item_id` alignment and sliding-window reconnect limits
 *
 * @implements {SpeechEngine}
 */
export class StreamingEngine {
  /**
   * @param {string} id
   * @param {EngineCaps} caps
   * @param {{
   *   vendor?: string,
   *   ringBufferMs?: number,
   *   preRollMs?: number,
   *   postRollMs?: number,
   *   maxReconnectsPer10Min?: number,
   *   reconnectWindowMs?: number,
   *   baseReconnectDelayMs?: number,
   *   maxReconnectDelayMs?: number,
   *   backpressureHighWaterBytes?: number,
   *   backpressureLowWaterBytes?: number,
   *   drainTimeoutMs?: number,
   *   now?: () => MonoMs,
   *   wallNow?: () => WallMs,
   *   setTimeout?: typeof globalThis.setTimeout,
   *   clearTimeout?: typeof globalThis.clearTimeout,
   *   createWebSocket?: (url: string, conn: ConnectionSpec) => any,
   *   onStateChange?: (next: StreamingState, prev: StreamingState) => void,
   * }} [options]
   */
  constructor(id, caps, options = {}) {
    this.id = id;
    this.caps = caps;
    this.vendor = options.vendor ?? id.split(":")[0] ?? "streaming";

    this._preRollMs = options.preRollMs ?? DEFAULT_GATE_POLICY.preRollMs;
    this._postRollMs = options.postRollMs ?? DEFAULT_GATE_POLICY.postRollMs;
    this._maxReconnectsPer10Min =
      options.maxReconnectsPer10Min ?? DEFAULT_USAGE_LIMITS_DUAL.maxReconnectsPer10Min;
    this._reconnectWindowMs = options.reconnectWindowMs ?? DEFAULT_RECONNECT_WINDOW_MS;
    this._baseReconnectDelayMs = options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    this._maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    this._backpressureHighWaterBytes =
      options.backpressureHighWaterBytes ?? DEFAULT_BACKPRESSURE_HIGH_WATER;
    this._backpressureLowWaterBytes =
      options.backpressureLowWaterBytes ?? DEFAULT_BACKPRESSURE_LOW_WATER;
    this._drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;

    this._now = options.now ?? (() => performance.now());
    this._wallNow = options.wallNow ?? (() => Date.now());
    this._setTimeout = options.setTimeout ?? globalThis.setTimeout.bind(globalThis);
    this._clearTimeout = options.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
    this._customCreateWebSocket = options.createWebSocket ?? null;
    this._onStateChange = options.onStateChange ?? null;

    this._ringBuffer = new AudioRingBuffer({
      maxDurationMs: options.ringBufferMs ?? DEFAULT_RING_BUFFER_MS,
      onEvict: entry => {
        // Only a frame assigned to speech and never sent is a definite loss.
        // Do not infer dropped words from a late or missing vendor response.
        if (entry.sent || !entry.segmentId) return;
        const segment = this._segmentsById.get(entry.segmentId);
        if (!segment || segment.state === "finalized") return;
        if (segment.lost && Math.abs(entry.at - segment.lost.end) > 0.1) this._reportLost(segment);
        if (!segment.lost) segment.lost = { start: entry.at, end: entry.endAt };
        else segment.lost.end = entry.endAt;
      },
    });

    /** @type {StreamingState} */
    this._state = "closed";
    /** @type {EngineConfig | null} */
    this._config = null;
    /** @type {((event: EngineEvent) => void) | null} */
    this._emit = null;
    this._ws = null;
    this._wsCleanup = null;
    this._connectionEpoch = 0;
    this._reconnectTimer = null;
    /** @type {number[]} */
    this._reconnectTimestamps = [];
    this._consecutiveFailures = 0;
    this._backpressured = false;
    this._backpressureCount = 0;
    this._stopRequested = false;
    this._nonRetryableStopError = null;

    // Per-connection audio timeline anchors for vendor timestamp -> MonoMs conversion.
    /** @type {{ streamStartMs: number, streamEndMs: number, monoStartMs: MonoMs, monoEndMs: MonoMs }[]} */
    this._streamAnchors = [];
    this._connectionAudioMs = 0;

    // Speech segments & out-of-order item_id correlation.
    this._segmentSeq = 0;
    /** @type {SegmentRecord | null} */
    this._activeSegment = null;
    /** @type {Map<string, SegmentRecord>} */
    this._segmentsById = new Map();
    /** @type {Map<string, SegmentRecord>} */
    this._itemToSegment = new Map();
    /** @type {SegmentRecord[]} */
    this._pendingCommitQueue = [];
    /** @type {Set<string>} */
    this._completedItemIds = new Set();
    /** @type {Set<string>} */
    this._completedSegmentIds = new Set();

    this._drainWaiters = [];
    this._drainTimer = null;
  }

  /** @returns {StreamingState} */
  get state() {
    return this._state;
  }

  /** @returns {boolean} */
  get backpressured() {
    return this._backpressured;
  }

  /** @returns {number} */
  get backpressureCount() {
    return this._backpressureCount;
  }

  /** @returns {number} */
  get reconnectCount() {
    return this._reconnectTimestamps.length;
  }

  /** @param {StreamingState} next */
  _setState(next) {
    if (this._state === next) return;
    const prev = this._state;
    this._state = next;
    this._onStateChange?.(next, prev);
  }

  /** @param {EngineEvent} event */
  _emitEvent(event) {
    try {
      this._emit?.(event);
    } catch {
      /* never let subscriber errors break transport state */
    }
  }

  /**
   * Convert a vendor-reported timestamp into the meeting's `MonoMs` clock.
   * @param {number} vendorTime
   * @param {{ unit?: "ms" | "seconds", mode?: "stream" | "segment-relative" | "wall", segmentId?: string }} [options]
   * @returns {MonoMs}
   */
  vendorTimeToMono(vendorTime, { unit = "ms", mode = "stream", segmentId } = {}) {
    const ms = unit === "seconds" ? vendorTime * 1000 : vendorTime;
    if (!Number.isFinite(ms)) return this._now();

    if (mode === "segment-relative" && segmentId) {
      const seg = this._segmentsById.get(segmentId);
      if (seg) return seg.span.start + ms;
    }

    if (mode === "wall") {
      return ms - (this._wallNow() - this._now());
    }

    if (this._streamAnchors.length > 0) {
      for (let i = 0; i < this._streamAnchors.length; i++) {
        const anchor = this._streamAnchors[i];
        if (ms >= anchor.streamStartMs && ms <= anchor.streamEndMs) {
          return anchor.monoStartMs + (ms - anchor.streamStartMs);
        }
      }
      const first = this._streamAnchors[0];
      if (ms < first.streamStartMs) return first.monoStartMs + (ms - first.streamStartMs);
      const last = this._streamAnchors[this._streamAnchors.length - 1];
      return last.monoEndMs + (ms - last.streamEndMs);
    }

    if (segmentId) {
      const seg = this._segmentsById.get(segmentId);
      if (seg) return seg.span.start + ms;
    }
    return ms;
  }

  /**
   * Convert vendor word timing arrays to `WordTiming[]` on `MonoMs`.
   * @param {readonly { w?: string, word?: string, start: number, end: number, speaker?: string, lang?: string }[]} words
   * @param {{ unit?: "ms" | "seconds", mode?: "stream" | "segment-relative" | "wall", segmentId?: string }} [options]
   * @returns {WordTiming[]}
   */
  mapVendorWords(words, options) {
    if (!Array.isArray(words) || !words.length) return [];
    return words.map((item) => ({
      w: String(item.w ?? item.word ?? ""),
      start: this.vendorTimeToMono(item.start, options),
      end: this.vendorTimeToMono(item.end, options),
      ...(item.speaker ? { speaker: item.speaker } : {}),
      ...(item.lang ? { lang: item.lang } : {}),
    }));
  }

  /**
   * Start streaming engine and establish initial transport connection.
   * @param {EngineConfig} config
   * @param {(e: EngineEvent) => void} emit
   * @returns {Promise<void>}
   */
  async start(config, emit) {
    if (this._state !== "closed") {
      throw new Error(`${this.id} is already ${this._state}.`);
    }
    this._resetSessionState();
    this._config = config;
    this._emit = emit;
    this._stopRequested = false;
    this._setState("connecting");

    try {
      await this._openTransport(false);
    } catch (error) {
      const speechError = error?.speechError ?? this.classifyError(error);
      this._emitEvent({ type: "engine-error", error: speechError });
      this._cleanupTransport();
      this._setState("closed");
      throw error;
    }
  }

  /**
   * Push a 16 kHz mono PCM frame. Kept in the 3 s ring buffer and sent when inside an
   * active or post-roll speech span.
   * @param {PcmFrame} frame
   */
  push(frame) {
    if (this._state === "closed" || this._state === "draining" || !this._config) return;
    if (frame.channel !== this._config.channel) return;

    const entry = this._ringBuffer.push(frame);
    if (this._backpressured) {
      this._checkBackpressureDrain();
    }

    const active = this._activeSegment;
    if (!active) return;

    if (active.state === "active") {
      entry.segmentId = active.id;
      if (entry.endAt > active.span.end) active.span.end = entry.endAt;
      this._flushFrame(entry, active);
    } else if (active.state === "post-roll") {
      entry.segmentId = active.id;
      this._flushFrame(entry, active);
      if (active.postRollUntil !== null && entry.endAt >= active.postRollUntil) {
        this._commitSegment(active);
      }
    }
  }

  /**
   * Apply a speech VAD gate event.
   * @param {GateEvent} event
   */
  gate(event) {
    if (this._state === "closed" || this._state === "draining" || !this._config) return;
    if (event.channel !== this._config.channel) return;

    if (event.type === "speech-start") {
      if (this._activeSegment) {
        this._commitSegment(this._activeSegment);
      }
      const id = `${this._config.captureId ?? this._config.meetingId}:${this._config.channel}:${++this._segmentSeq}`;
      /** @type {SegmentRecord} */
      const segment = {
        id,
        seq: this._segmentSeq,
        span: { start: event.at, end: event.at },
        state: "active",
        postRollUntil: null,
        itemId: null,
        committedOnEpoch: 0,
        committedAck: false,
        audioMsSent: 0,
        audioMsSentOnEpoch: 0,
        wireAudioMsSent: 0,
        usageReported: false,
        deltaText: "",
        rev: 0,
        hasTranscribedPrefix: false,
        preReconnectPrefix: "",
        needsSeamDedupe: false,
        lastInputSample: null,
      };
      this._segmentsById.set(id, segment);
      this._activeSegment = segment;

      const preRoll = this._ringBuffer.preRollFor(event.at, this._preRollMs);
      for (const entry of preRoll) {
        entry.segmentId = segment.id;
        this._flushFrame(entry, segment);
      }
      return;
    }

    if (event.type === "speech-end") {
      const active = this._activeSegment;
      if (!active) return;
      if (event.at > active.span.end) active.span.end = event.at;
      if (event.reason === "flush" || this._postRollMs <= 0) {
        this._commitSegment(active);
      } else {
        active.state = "post-roll";
        active.postRollUntil = event.at + this._postRollMs;
      }
    }
  }

  /**
   * Stop streaming cleanly, optionally draining in-flight committed segments before closing.
   * @param {"user" | "budget" | "error"} reason
   * @returns {Promise<void>}
   */
  async stop(reason) {
    this._stopRequested = true;
    this._clearReconnectTimer();

    if (this._state === "closed") return;

    if (this._state === "open" && reason !== "error") {
      if (this._activeSegment) {
        this._commitSegment(this._activeSegment);
      }
      if (this._hasInFlightSegments()) {
        this._setState("draining");
        await this._waitForDrain();
      }
    }

    this._clearDrainTimer();
    this._resolveDrainWaiters();
    this._cleanupTransport(1000);
    this._setState("closed");
  }

  /**
   * Bind a server `item_id` to the matching segment, handling out-of-order arrival between
   * `committed`, `delta`, and `completed` events.
   * @param {string | undefined | null} itemId
   * @param {{ fromCommit?: boolean }} [options]
   * @returns {SegmentRecord | null}
   */
  bindItemId(itemId, { fromCommit = false } = {}) {
    if (itemId && this._completedItemIds.has(itemId)) return null;
    if (itemId && this._itemToSegment.has(itemId)) {
      const existing = this._itemToSegment.get(itemId) ?? null;
      if (existing && fromCommit) existing.committedAck = true;
      return existing;
    }

    let target = this._pendingCommitQueue.find((seg) => !seg.itemId) ?? null;
    if (!target && this._activeSegment && !this._activeSegment.itemId) {
      target = this._activeSegment;
    }
    if (!target && !itemId) return null;

    if (target && itemId) {
      target.itemId = itemId;
      if (fromCommit) target.committedAck = true;
      this._itemToSegment.set(itemId, target);
    }
    return target;
  }

  /**
   * Handle an incremental append-only transcription delta from the vendor.
   * @param {string | undefined | null} itemId
   * @param {string | undefined | null} delta
   */
  handleTranscriptionDelta(itemId, delta) {
    if (typeof delta !== "string" || !delta) return;
    if (itemId && this._completedItemIds.has(itemId)) return;
    const seg = this.bindItemId(itemId);
    if (!seg || seg.state === "finalized") return;

    let piece = delta;
    if (seg.needsSeamDedupe) {
      piece = trimTranscriptOverlap(seg.deltaText, piece);
      seg.needsSeamDedupe = false;
      if (!piece) return;
    }

    seg.deltaText += piece;
    seg.hasTranscribedPrefix = true;
    seg.rev += 1;
    this._emitEvent({
      type: "partial",
      segmentId: seg.id,
      text: seg.deltaText,
      span: { ...seg.span },
      rev: seg.rev,
      stableChars: seg.deltaText.length,
    });
  }

  /**
   * Handle a completed transcription event, aligning out-of-order `item_id`s, enforcing
   * `source: "stream"`, incrementing `rev` on revision, and emitting usage once per segment.
   * @param {string | undefined | null} itemId
   * @param {string | undefined | null} transcript
   * @param {{
   *   language?: string,
   *   words?: WordTiming[],
   *   speaker?: import("./contracts.ts").EngineSpeaker,
   *   confidence?: number,
   *   audioMsSent?: number,
   * }} [extra]
   */
  handleTranscriptionCompleted(itemId, transcript, extra = {}) {
    if (itemId && this._completedItemIds.has(itemId)) return;
    const seg = this.bindItemId(itemId);
    if (!seg || seg.state === "finalized") return;

    seg.state = "finalized";
    if (this._activeSegment === seg) this._activeSegment = null;
    this._removePendingCommit(seg);
    this._rememberCompleted(seg.id, itemId);

    const rawText = typeof transcript === "string" ? transcript : seg.deltaText;
    let finalText = rawText;
    if (seg.preReconnectPrefix) {
      finalText = seg.preReconnectPrefix + trimTranscriptOverlap(seg.preReconnectPrefix, rawText);
      seg.needsSeamDedupe = false;
    }

    if (seg.rev === 0) {
      seg.rev = 1;
    } else if (finalText !== seg.deltaText) {
      seg.rev += 1;
    }

    this._emitEvent({
      type: "final",
      segmentId: seg.id,
      text: finalText,
      span: { ...seg.span },
      rev: seg.rev,
      ...(extra.language ? { language: extra.language } : {}),
      ...(extra.words ? { words: extra.words } : {}),
      ...(extra.speaker ? { speaker: extra.speaker } : {}),
      ...(extra.confidence !== undefined ? { confidence: extra.confidence } : {}),
      source: "stream",
    });

    if (!seg.usageReported) {
      seg.usageReported = true;
      const reportedAudioMs =
        typeof extra.audioMsSent === "number" && Number.isFinite(extra.audioMsSent)
          ? extra.audioMsSent
          : seg.wireAudioMsSent;
      if (reportedAudioMs > 0) {
        this._emitEvent({
          type: "usage",
          audioMsSent: reportedAudioMs,
          wireAudioMsSent: seg.wireAudioMsSent,
          requests: 1,
        });
      }
    }

    this._pruneFinishedSegment(seg);
    this._maybeResolveDrain();
  }

  /**
   * Handle a segment-level transcription failure from the vendor.
   * @param {string | undefined | null} itemId
   * @param {SpeechError} error
   */
  handleTranscriptionFailed(itemId, error) {
    if (itemId && this._completedItemIds.has(itemId)) return;
    const seg = this.bindItemId(itemId);
    if (seg) {
      seg.state = "finalized";
      if (this._activeSegment === seg) this._activeSegment = null;
      this._removePendingCommit(seg);
      this._rememberCompleted(seg.id, itemId);
      this._pruneFinishedSegment(seg);
    }
    this._emitEvent({
      type: "engine-error",
      ...(seg ? { segmentId: seg.id } : {}),
      error,
    });
    this._maybeResolveDrain();
  }

  /**
   * Abort and close cleanly without attempting further reconnects (used for fatal auth/quota/param errors).
   * @param {SpeechError} error
   * @param {number} [closeCode]
   */
  abortNonRetryable(error, closeCode = 1000) {
    this._nonRetryableStopError = error;
    this._clearReconnectTimer();
    this._emitEvent({ type: "engine-error", error });
    this._cleanupTransport(closeCode);
    this._clearDrainTimer();
    this._resolveDrainWaiters();
    this._setState("closed");
  }

  // ---- Hooks for subclasses -------------------------------------------------

  /**
   * Resolve WebSocket URL, subprotocols, and optional headers for `config.credentials`.
   * @param {EngineConfig} _config
   * @returns {Promise<ConnectionSpec> | ConnectionSpec}
   */
  resolveConnection(_config) {
    throw new Error(`${this.id}: resolveConnection() not implemented.`);
  }

  /**
   * Called when WebSocket transitions to OPEN before replaying buffered frames.
   * @param {any} _ws
   * @param {EngineConfig} _config
   * @returns {Promise<void> | void}
   */
  onTransportOpen(_ws, _config) {}

  /**
   * Transmit one PCM frame over the open WebSocket.
   * @param {any} _ws
   * @param {RingEntry} _entry
   * @param {SegmentRecord} _segment
   */
  sendAudioFrame(_ws, _entry, _segment) {
    throw new Error(`${this.id}: sendAudioFrame() not implemented.`);
  }

  /**
   * Signal end-of-segment commit to the vendor.
   * @param {any} _ws
   * @param {SegmentRecord} _segment
   */
  sendSegmentCommit(_ws, _segment) {}

  /**
   * Handle an incoming message payload from the WebSocket.
   * @param {unknown} _data
   */
  onTransportMessage(_data) {}

  /**
   * Map a thrown connection or transport error into a `SpeechError`.
   * @param {any} error
   * @returns {SpeechError}
   */
  classifyError(error) {
    if (error && typeof error === "object" && typeof error.kind === "string" && typeof error.retryable === "boolean") {
      return error;
    }
    const status = Number(error?.status);
    if (status === 401 || status === 403) {
      return {
        kind: "auth",
        retryable: false,
        status,
        vendor: this.vendor,
        message: String(error?.message || "Authentication failed."),
      };
    }
    if (status === 402) {
      return {
        kind: "quota",
        retryable: false,
        status,
        vendor: this.vendor,
        message: String(error?.message || "Quota exceeded."),
      };
    }
    if (status === 429) {
      return {
        kind: "rate",
        retryable: true,
        status,
        vendor: this.vendor,
        message: String(error?.message || "Rate limit exceeded."),
      };
    }
    return {
      kind: "network",
      retryable: true,
      ...(Number.isFinite(status) ? { status } : {}),
      vendor: this.vendor,
      message: String(error?.message || "Streaming connection error."),
    };
  }

  /**
   * Map a WebSocket close code/reason to a `SpeechError` when closed unexpectedly.
   * @param {number} code
   * @param {string} reason
   * @returns {SpeechError}
   */
  classifyClose(code, reason) {
    if (code === 4401 || code === 4403) {
      return {
        kind: "auth",
        retryable: false,
        status: code === 4401 ? 401 : 403,
        vendor: this.vendor,
        message: reason || "Streaming authentication rejected.",
      };
    }
    if (code === 4402 || code === 4002) {
      return {
        kind: "quota",
        ...(code === 4002 ? { sessionLimit: true } : {}),
        retryable: false,
        status: 402,
        vendor: this.vendor,
        message: reason || "Streaming quota exceeded.",
      };
    }
    if (code === 1008) {
      return {
        kind: "protocol",
        retryable: false,
        vendor: this.vendor,
        message: reason || "Streaming policy or protocol violation.",
      };
    }
    return {
      kind: "network",
      retryable: true,
      vendor: this.vendor,
      message: reason || `Streaming connection closed (${code || 1006}).`,
    };
  }

  // ---- Internal transport & state mechanics --------------------------------

  _resetSessionState() {
    this._clearReconnectTimer();
    this._clearDrainTimer();
    this._resolveDrainWaiters();
    this._ringBuffer.clear();
    this._streamAnchors = [];
    this._connectionAudioMs = 0;
    this._segmentSeq = 0;
    this._activeSegment = null;
    this._segmentsById.clear();
    this._itemToSegment.clear();
    this._pendingCommitQueue = [];
    this._completedItemIds.clear();
    this._completedSegmentIds.clear();
    this._reconnectTimestamps = [];
    this._consecutiveFailures = 0;
    this._backpressured = false;
    this._backpressureCount = 0;
    this._nonRetryableStopError = null;
  }

  /** @param {ConnectionSpec} conn */
  _createSocket(conn) {
    if (this._customCreateWebSocket) {
      return this._customCreateWebSocket(conn.url, conn);
    }
    if (conn.headers && Object.keys(conn.headers).length > 0) {
      // @ts-ignore Node built-in WebSocket accepts an init options object with headers.
      return new WebSocket(conn.url, {
        headers: conn.headers,
        ...(conn.protocols?.length ? { protocols: conn.protocols } : {}),
      });
    }
    if (conn.protocols?.length) {
      return new WebSocket(conn.url, conn.protocols);
    }
    return new WebSocket(conn.url);
  }

  /**
   * Attach event listeners to a WebSocket (WHATWG or EventEmitter) and return cleanup fn.
   * @param {any} ws
   * @param {{ onOpen: () => void, onMessage: (data: unknown) => void, onError: (err: any) => void, onClose: (code: number, reason: string) => void }} handlers
   */
  _bindSocketEvents(ws, handlers) {
    if (typeof ws.addEventListener === "function") {
      const openFn = () => handlers.onOpen();
      const msgFn = (ev) => handlers.onMessage(ev?.data ?? ev);
      const errFn = (ev) => handlers.onError(ev?.error ?? ev);
      const closeFn = (ev) => handlers.onClose(Number(ev?.code ?? 1006), String(ev?.reason ?? ""));
      ws.addEventListener("open", openFn);
      ws.addEventListener("message", msgFn);
      ws.addEventListener("error", errFn);
      ws.addEventListener("close", closeFn);
      return () => {
        ws.removeEventListener("open", openFn);
        ws.removeEventListener("message", msgFn);
        ws.removeEventListener("error", errFn);
        ws.removeEventListener("close", closeFn);
      };
    }

    const openFn = () => handlers.onOpen();
    const msgFn = (data) => handlers.onMessage(data);
    const errFn = (err) => handlers.onError(err);
    const closeFn = (code, reason) =>
      handlers.onClose(Number(code ?? 1006), typeof reason === "string" ? reason : String(reason ?? ""));
    ws.on("open", openFn);
    ws.on("message", msgFn);
    ws.on("error", errFn);
    ws.on("close", closeFn);
    return () => {
      ws.off?.("open", openFn);
      ws.off?.("message", msgFn);
      ws.off?.("error", errFn);
      ws.off?.("close", closeFn);
    };
  }

  /** @param {boolean} isReconnect */
  async _openTransport(isReconnect) {
    if (!this._config) throw new Error("Missing engine configuration.");
    this._cleanupTransport(1000);
    const epoch = ++this._connectionEpoch;
    this._streamAnchors = [];
    this._connectionAudioMs = 0;
    this._backpressured = false;

    const conn = await this.resolveConnection(this._config);
    if (this._stopRequested || epoch !== this._connectionEpoch) return;

    const ws = this._createSocket(conn);
    this._ws = ws;

    await new Promise((resolve, reject) => {
      let settled = false;
      let lastError = null;
      const handshake = this._setTimeout(() => {
        if (settled) return;
        settle(reject, Object.assign(new Error("Realtime connection timed out."), {
          kind: "timeout", retryable: true,
        }));
        this._cleanupTransport();
      }, 8000);
      const settle = (fn, arg) => {
        if (settled) return;
        settled = true;
        this._clearTimeout(handshake);
        fn(arg);
      };

      const handleOpen = async () => {
        if (epoch !== this._connectionEpoch || this._stopRequested) {
          settle(resolve);
          return;
        }
        try {
          await this.onTransportOpen(ws, this._config);
          if (settled || epoch !== this._connectionEpoch || this._stopRequested) {
            settle(resolve);
            return;
          }
          this._consecutiveFailures = 0;
          this._setState("open");
          if (isReconnect) {
            this._replayAfterReconnect();
          }
          settle(resolve);
        } catch (error) {
          settle(reject, error);
        }
      };

      const unbind = this._bindSocketEvents(ws, {
        onOpen: handleOpen,
        onMessage: (data) => {
          if (epoch !== this._connectionEpoch) return;
          this.onTransportMessage(data);
        },
        onError: (err) => {
          if (epoch !== this._connectionEpoch) return;
          lastError = err instanceof Error ? err : new Error(String(err?.message || "WebSocket error"));
        },
        onClose: (code, reason) => {
          if (epoch !== this._connectionEpoch) return;
          const closeErr = this.classifyClose(code, reason);
          if (!settled) {
            settle(reject, Object.assign(lastError ?? new Error(closeErr.message), { speechError: closeErr }));
            return;
          }
          if (this._stopRequested || this._state === "closed") return;
          if (this._state === "draining") {
            this._clearDrainTimer();
            this._resolveDrainWaiters();
            this._setState("closed");
            return;
          }
          if (this._nonRetryableStopError) {
            this._setState("closed");
            return;
          }
          if (!closeErr.retryable) {
            this.abortNonRetryable(closeErr, code);
            return;
          }
          this._consecutiveFailures += 1;
          this._scheduleReconnect(closeErr);
        },
      });

      this._wsCleanup = () => {
        unbind();
        // stop() can remove the open/close listeners before either has fired.
        settle(resolve);
      };
      if (ws.readyState === 1) {
        void handleOpen();
      }
    });
  }

  /** @param {number} [closeCode] */
  _cleanupTransport(closeCode = 1000) {
    if (this._wsCleanup) {
      try {
        this._wsCleanup();
      } catch {
        /* ignore cleanup errors */
      }
      this._wsCleanup = null;
    }
    const ws = this._ws;
    this._ws = null;
    if (ws) {
      try {
        const readyState = ws.readyState;
        if (readyState === 0 || readyState === 1) {
          ws.close(safeCloseCode(closeCode));
        }
      } catch {
        /* ignore close errors */
      }
    }
  }

  /** @param {SpeechError} reasonError */
  _scheduleReconnect(reasonError) {
    if (this._stopRequested || this._state === "draining" || this._state === "closed") return;

    const now = this._now();
    const cutoff = now - this._reconnectWindowMs;
    this._reconnectTimestamps = this._reconnectTimestamps.filter((ts) => ts > cutoff);

    if (this._reconnectTimestamps.length >= this._maxReconnectsPer10Min) {
      this._cleanupTransport(1000);
      this._setState("closed");
      this._emitEvent({
        type: "engine-error",
        error: {
          kind: "network",
          retryable: false,
          vendor: this.vendor,
          message: `Reconnect limit exceeded (${this._maxReconnectsPer10Min} in 10 minutes).`,
        },
      });
      this._resolveDrainWaiters();
      return;
    }

    this._reconnectTimestamps.push(now);
    this._emitEvent({
      type: "engine-error",
      reconnecting: true,
      error: {
        ...reasonError,
        retryable: true,
        vendor: reasonError.vendor ?? this.vendor,
      },
    });
    this._setState("connecting");

    const attempt = Math.max(1, this._consecutiveFailures);
    const delayMs = Math.min(
      this._maxReconnectDelayMs,
      this._baseReconnectDelayMs * 2 ** (attempt - 1),
    );

    this._clearReconnectTimer();
    this._reconnectTimer = this._setTimeout(async () => {
      this._reconnectTimer = null;
      if (this._stopRequested || this._state === "closed" || this._state === "draining") return;
      try {
        await this._openTransport(true);
      } catch (err) {
        if (this._stopRequested || this._state === "closed" || this._state === "draining") return;
        const speechError = err?.speechError ?? this.classifyError(err);
        if (!speechError.retryable) {
          this.abortNonRetryable(speechError);
          return;
        }
        this._consecutiveFailures += 1;
        this._scheduleReconnect(speechError);
      }
    }, delayMs);
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer !== null) {
      this._clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  /**
   * Check whether the transport socket is currently backpressured and pause sends if so.
   * @returns {boolean} true if backpressured
   */
  _checkBackpressurePause() {
    if (!this._ws) return false;
    const buffered = Number(this._ws.bufferedAmount ?? 0);
    if (buffered >= this._backpressureHighWaterBytes) {
      if (!this._backpressured) {
        this._backpressured = true;
        this._backpressureCount += 1;
        this._emitEvent({
          type: "engine-error",
          error: {
            kind: "network",
            retryable: true,
            vendor: this.vendor,
            message: "Streaming send buffer backpressure detected; pausing frames until buffer drains.",
          },
        });
      }
      return true;
    }
    return false;
  }

  _checkBackpressureDrain() {
    if (!this._backpressured || this._state !== "open" || !this._ws) return;
    const buffered = Number(this._ws.bufferedAmount ?? 0);
    if (buffered > this._backpressureLowWaterBytes) return;

    this._backpressured = false;
    this._resumeBufferedAudio();
  }

  /**
   * Attempt to send a single frame immediately if socket is open and not backpressured.
   * @param {RingEntry} entry
   * @param {SegmentRecord} segment
   * @returns {boolean}
   */
  _flushFrame(entry, segment) {
    if (this._state !== "open" || !this._ws || this._ws.readyState !== 1) return false;
    if (this._backpressured) return false;
    return this._sendEntry(entry, segment);
  }

  /**
   * Send `entry` over the active socket, recording timeline anchors and epoch dedupe state.
   * @param {RingEntry} entry
   * @param {SegmentRecord} segment
   * @returns {boolean}
   */
  _sendEntry(entry, segment) {
    if (!this._ws || this._ws.readyState !== 1) return false;
    if (entry.sentOnEpoch === this._connectionEpoch) return true;
    if (this._checkBackpressurePause()) return false;

    const frameMs = (entry.samples.length / entry.sampleRate) * 1000;
    this.sendAudioFrame(this._ws, entry, segment);

    entry.sent = true;
    entry.sentOnEpoch = this._connectionEpoch;
    segment.audioMsSent += frameMs;
    segment.audioMsSentOnEpoch += frameMs;
    segment.wireAudioMsSent += frameMs;

    this._streamAnchors.push({
      streamStartMs: this._connectionAudioMs,
      streamEndMs: this._connectionAudioMs + frameMs,
      monoStartMs: entry.at,
      monoEndMs: entry.endAt,
    });
    this._connectionAudioMs += frameMs;
    return true;
  }

  _replayAfterReconnect() {
    // Vendor item IDs are scoped to a single socket.
    this._itemToSegment.clear();
    this._completedItemIds.clear();
    for (const seg of this._segmentsById.values()) {
      if (seg.state === "finalized") continue;
      seg.itemId = null;
      seg.committedAck = false;
      seg.audioMsSentOnEpoch = 0;
      seg.lastInputSample = null;
      if (seg.hasTranscribedPrefix) {
        seg.preReconnectPrefix = seg.deltaText;
        seg.needsSeamDedupe = true;
      }
    }

    for (const entry of this._ringBuffer.entries()) {
      if (entry.sent && this._segmentsById.get(entry.segmentId)?.hasTranscribedPrefix) {
        entry.sentOnEpoch = this._connectionEpoch;
      }
    }
    this._resumeBufferedAudio();
  }

  _resumeBufferedAudio() {
    // A vendor commit consumes the whole audio buffer. Replay one segment at a time.
    const entries = this._ringBuffer.entries();
    for (const seg of this._segmentsById.values()) {
      if (seg.state === "finalized" || seg.committedOnEpoch === this._connectionEpoch) continue;
      this._reportLost(seg);
      for (const entry of entries) {
        if (entry.segmentId === seg.id && !this._sendEntry(entry, seg)) return;
      }
      if (seg.state !== "committed") continue;
      if (seg.audioMsSentOnEpoch > 0) {
        this.sendSegmentCommit(this._ws, seg);
        seg.committedOnEpoch = this._connectionEpoch;
      } else {
        // Evicted or already transcribed. Never bind a later response to this slot.
        this._removePendingCommit(seg);
        this._pruneFinishedSegment(seg);
      }
    }
  }

  /** @param {SegmentRecord} segment */
  _reportLost(segment) {
    if (!segment.lost) return;
    const span = segment.lost;
    delete segment.lost;
    this._emitEvent({ type: "engine-gap", segmentId: segment.id, span });
  }

  /** @param {SegmentRecord} segment */
  _commitSegment(segment) {
    if (segment.state === "committed" || segment.state === "finalized") return;
    segment.state = "committed";
    segment.postRollUntil = null;
    if (this._activeSegment === segment) this._activeSegment = null;
    // An empty gate produces no vendor item. Preserve unsent PCM awaiting a connection or drain.
    const entries = this._ringBuffer.entries();
    if (segment.audioMsSent === 0 && !entries.some(entry => entry.segmentId === segment.id && entry.samples.length > 0)) {
      this._reportLost(segment);
      this._pruneFinishedSegment(segment);
      return;
    }
    if (!this._pendingCommitQueue.includes(segment)) {
      this._pendingCommitQueue.push(segment);
    }

    if (this._state === "open" && this._ws && this._ws.readyState === 1 && !this._backpressured) {
      // Flush any unsent frames belonging to this segment before committing.
      for (const entry of entries) {
        if (entry.segmentId === segment.id && entry.sentOnEpoch !== this._connectionEpoch) {
          if (!this._sendEntry(entry, segment)) break;
        }
      }
      if (!this._backpressured && segment.audioMsSentOnEpoch > 0) {
        this.sendSegmentCommit(this._ws, segment);
        segment.committedOnEpoch = this._connectionEpoch;
      }
    }
  }

  /** @param {SegmentRecord} seg */
  _removePendingCommit(seg) {
    const idx = this._pendingCommitQueue.indexOf(seg);
    if (idx !== -1) this._pendingCommitQueue.splice(idx, 1);
  }

  /** @param {string} segId @param {string | undefined | null} itemId */
  _rememberCompleted(segId, itemId) {
    this._completedSegmentIds.add(segId);
    if (this._completedSegmentIds.size > MAX_COMPLETED_CACHE) {
      this._completedSegmentIds.delete(this._completedSegmentIds.values().next().value);
    }
    if (itemId) {
      this._completedItemIds.add(itemId);
      if (this._completedItemIds.size > MAX_COMPLETED_CACHE) {
        this._completedItemIds.delete(this._completedItemIds.values().next().value);
      }
    }
  }

  /** @param {SegmentRecord} seg */
  _pruneFinishedSegment(seg) {
    this._segmentsById.delete(seg.id);
    if (seg.itemId) this._itemToSegment.delete(seg.itemId);
  }

  _hasInFlightSegments() {
    return this._pendingCommitQueue.some((seg) => seg.state === "committed" && seg.audioMsSent > 0);
  }

  _waitForDrain() {
    if (!this._hasInFlightSegments()) return Promise.resolve();
    return new Promise((resolve) => {
      this._drainWaiters.push(resolve);
      if (this._drainTimer === null) {
        this._drainTimer = this._setTimeout(() => {
          this._drainTimer = null;
          this._resolveDrainWaiters();
        }, this._drainTimeoutMs);
      }
    });
  }

  _maybeResolveDrain() {
    if (this._state === "draining" && !this._hasInFlightSegments()) {
      this._clearDrainTimer();
      this._resolveDrainWaiters();
    }
  }

  _clearDrainTimer() {
    if (this._drainTimer !== null) {
      this._clearTimeout(this._drainTimer);
      this._drainTimer = null;
    }
  }

  _resolveDrainWaiters() {
    if (!this._drainWaiters.length) return;
    const waiters = this._drainWaiters.splice(0, this._drainWaiters.length);
    for (const resolve of waiters) resolve();
  }
}
