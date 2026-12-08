// Gloss v1.2.0 — shared speech pipeline defaults & invariants (browser + server safe).

/** @typedef {import("./contracts.ts").GatePolicy} GatePolicy */
/** @typedef {import("./contracts.ts").UsageLimits} UsageLimits */
/** @typedef {import("./contracts.ts").CaptionRow} CaptionRow */

export const SPEECH_PIPELINES = Object.freeze(["v1", "v2"]);
export const STT_PLANS = Object.freeze(["auto", "mai-hybrid", "openai-only", "chunked"]);

/** @type {Readonly<GatePolicy>} */
export const DEFAULT_GATE_POLICY = Object.freeze({
  onProb: 0.5,
  offProb: 0.35,
  minSilenceMs: 500,
  softMaxMs: 12_000,
  softPauseMs: 250,
  hardMaxMs: 20_000,
  preRollMs: 200,
  postRollMs: 200,
});

/** @type {Readonly<UsageLimits>} */
export const DEFAULT_USAGE_LIMITS_CHUNKED = Object.freeze({
  maxUploadRatio: 1.3,
  maxRequestsPerMin: 40,
  maxBacklogSegments: 6,
  maxReconnectsPer10Min: 5,
});

/** @type {Readonly<UsageLimits>} */
export const DEFAULT_USAGE_LIMITS_DUAL = Object.freeze({
  maxUploadRatio: 2.3,
  maxRequestsPerMin: 60,
  maxBacklogSegments: 6,
  maxReconnectsPer10Min: 5,
});

/**
 * Only `final` rows may feed downstream consumers (Interpreter TTS, auto-answer,
 * checkpoints, and minutes); `closed` rows only trigger UI subtitle translation.
 * @param {Pick<CaptionRow, "status"> | null | undefined} row
 */
export function isDownstreamReady(row) {
  return Boolean(row && row.status === "final");
}
