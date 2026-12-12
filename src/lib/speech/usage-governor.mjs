// Gloss v1.2.0 — Rolling-window UsageGovernor & degradation ladder (Track 3).
// Pure JS (browser + server safe): zero `node:` imports.

import { speechBus } from "./bus.mjs";
import { DEFAULT_USAGE_LIMITS_CHUNKED, DEFAULT_USAGE_LIMITS_DUAL } from "./defaults.mjs";

/** @typedef {import("./contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("./contracts.ts").GovernorAction} GovernorAction */
/** @typedef {import("./contracts.ts").UsageLimits} UsageLimits */

/** @type {readonly GovernorAction[]} */
export const GOVERNOR_ACTIONS = Object.freeze(["ok", "drop-previews", "degrade-engine", "pause-capture"]);
export const USAGE_WINDOW_MS = 300_000; // rolling 5 minutes
export const RECONNECT_WINDOW_MS = 600_000; // rolling 10 minutes
export const RATE_BURST_WINDOW_MS = 60_000; // rolling 1 minute

/**
 * Resolve effective UsageLimits from mode defaults plus optional overrides.
 * @param {"chunked" | "dual"} [mode]
 * @param {Partial<UsageLimits>} [overrides]
 * @returns {UsageLimits}
 */
export function resolveUsageLimits(mode = "chunked", overrides = {}) {
  const base = mode === "dual" ? DEFAULT_USAGE_LIMITS_DUAL : DEFAULT_USAGE_LIMITS_CHUNKED;
  return {
    maxUploadRatio: typeof overrides?.maxUploadRatio === "number" ? overrides.maxUploadRatio : base.maxUploadRatio,
    maxRequestsPerMin: typeof overrides?.maxRequestsPerMin === "number" ? overrides.maxRequestsPerMin : base.maxRequestsPerMin,
    maxBacklogSegments: typeof overrides?.maxBacklogSegments === "number" ? overrides.maxBacklogSegments : base.maxBacklogSegments,
    maxReconnectsPer10Min: typeof overrides?.maxReconnectsPer10Min === "number" ? overrides.maxReconnectsPer10Min : base.maxReconnectsPer10Min,
    ...(typeof overrides?.maxMeetingCostUsd === "number" && Number.isFinite(overrides.maxMeetingCostUsd)
      ? { maxMeetingCostUsd: overrides.maxMeetingCostUsd }
      : {}),
  };
}

/**
 * Tracks rolling 5-minute upload ratio, request rate, segment backlog,
 * 10-minute reconnects, and cumulative meeting cost, stepping through
 * `GovernorAction` ("ok" -> "drop-previews" -> "degrade-engine" -> "pause-capture")
 * and publishing transitions onto `speechBus`.
 */
export class UsageGovernor {
  /**
   * @param {{
   *   mode?: "chunked" | "dual",
   *   limits?: Partial<UsageLimits>,
   *   bus?: { emit: (topic: "governor", payload: GovernorAction) => void } | null,
   *   now?: () => number,
   *   startedAt?: number,
   *   onAction?: (action: GovernorAction, snapshot: ReturnType<UsageGovernor["snapshot"]>) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.mode = options.mode === "dual" ? "dual" : "chunked";
    /** @type {UsageLimits} */
    this.limits = resolveUsageLimits(this.mode, options.limits);
    this._bus = options.bus === undefined ? speechBus : options.bus;
    this._now = options.now ?? (() => Date.now());
    this._startedAt = typeof options.startedAt === "number" ? options.startedAt : this._now();
    this._onAction = options.onAction;

    /** @type {{ at: number, audioMsSent: number, requests: number, costUsd: number }[]} */
    this._usageEvents = [];
    /** @type {{ at: number, wallMs: number }[]} */
    this._heardEvents = [];
    /** @type {number[]} */
    this._reconnects = [];
    this._backlogSegments = 0;
    this._totalCostUsd = 0;
    this._totalAudioMsSent = 0;
    this._totalRequests = 0;
    /** @type {GovernorAction} */
    this._action = "ok";
    this._pressure = new Map();
  }

  /** @returns {GovernorAction} */
  get action() {
    return this._action;
  }

  _prune(at) {
    const usageCutoff = at - USAGE_WINDOW_MS;
    while (this._usageEvents.length > 0 && this._usageEvents[0].at < usageCutoff) {
      this._usageEvents.shift();
    }
    while (this._heardEvents.length > 0 && this._heardEvents[0].at < usageCutoff) {
      this._heardEvents.shift();
    }
    const reconnectCutoff = at - RECONNECT_WINDOW_MS;
    while (this._reconnects.length > 0 && this._reconnects[0] < reconnectCutoff) {
      this._reconnects.shift();
    }
  }

  /**
   * Record an audio transcription upload and/or cost report.
   * @param {{ audioMsSent?: number, wireAudioMsSent?: number, requests?: number, costUsd?: number }} entry
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  recordUsage(entry = {}, at = this._now()) {
    const audioMsSent = typeof entry.audioMsSent === "number" && Number.isFinite(entry.audioMsSent) && entry.audioMsSent > 0
      ? entry.audioMsSent
      : 0;
    const requests = typeof entry.requests === "number" && Number.isFinite(entry.requests) && entry.requests > 0
      ? entry.requests
      : 0;
    const costUsd = typeof entry.costUsd === "number" && Number.isFinite(entry.costUsd) && entry.costUsd > 0
      ? entry.costUsd
      : 0;

    // Providers can round billable seconds up per turn. The upload guard
    // measures actual PCM duration, while cost and usage retain billed units.
    const wireMs = Number.isFinite(entry.wireAudioMsSent) && entry.wireAudioMsSent >= 0
      ? entry.wireAudioMsSent : audioMsSent;
    this._usageEvents.push({ at, audioMsSent: wireMs, requests, costUsd });
    this._totalAudioMsSent += audioMsSent;
    this._totalRequests += requests;
    this._totalCostUsd += costUsd;
    return this.evaluate(at, "usage");
  }

  /**
   * Record heard capture duration (wall ms) for accurate upload ratio computation.
   * @param {number} wallMs
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  recordHeard(wallMs, at = this._now()) {
    if (typeof wallMs === "number" && Number.isFinite(wallMs) && wallMs > 0) {
      this._heardEvents.push({ at, wallMs });
    }
    return this.evaluate(at, "heard");
  }

  /**
   * Update queued/in-flight segment backlog count.
   * @param {number} count
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  setBacklog(count, at = this._now()) {
    this._backlogSegments = typeof count === "number" && Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    return this.evaluate(at, "backlog");
  }

  /**
   * Record a stream reconnect event within the 10-minute rolling window.
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  recordReconnect(at = this._now()) {
    this._reconnects.push(at);
    return this.evaluate(at, "reconnects");
  }

  /**
   * Convenience listener for `EngineEvent` emissions.
   * @param {EngineEvent} event
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  onEngineEvent(event, at = this._now()) {
    if (event?.type === "usage") {
      return this.recordUsage(
        {
          audioMsSent: event.audioMsSent,
          wireAudioMsSent: event.wireAudioMsSent,
          requests: event.requests,
          costUsd: event.costUsd,
        },
        at,
      );
    }
    return this._action;
  }

  // A preview duplicates the prefix of a future final. Reserve that final
  // first and never compete with queued speech for a request slot.
  canPreview(durationMs) {
    const snap = this.snapshot();
    // A formerly dual session may now have only its batch engine left.
    const limits = this.mode === "dual" ? DEFAULT_USAGE_LIMITS_CHUNKED : this.limits;
    return this.action === "ok" && snap.backlogSegments === 0 &&
      snap.requestsPerMin + 2 <= Math.min(limits.maxRequestsPerMin, this.limits.maxRequestsPerMin) &&
      snap.audioMsSent5Min + 2 * durationMs <= snap.wallMsHeard5Min * Math.min(limits.maxUploadRatio, this.limits.maxUploadRatio);
  }

  /**
   * Compute rolling 5-minute / 10-minute metrics and active breach flags without stepping state.
   * @param {number} [at]
   */
  snapshot(at = this._now()) {
    this._prune(at);

    let audioMsSent5Min = 0;
    let requests5Min = 0;
    let requests1Min = 0;
    const oneMinCutoff = at - RATE_BURST_WINDOW_MS;

    for (const item of this._usageEvents) {
      audioMsSent5Min += item.audioMsSent;
      requests5Min += item.requests;
      if (item.at >= oneMinCutoff) {
        requests1Min += item.requests;
      }
    }

    let heardMs5Min = 0;
    for (const h of this._heardEvents) {
      heardMs5Min += h.wallMs;
    }

    const elapsedMs = Math.max(0, at - this._startedAt);
    const effectiveWallMs = heardMs5Min > 0 ? heardMs5Min : Math.min(USAGE_WINDOW_MS, elapsedMs);
    const uploadRatio = effectiveWallMs > 0
      ? audioMsSent5Min / effectiveWallMs
      : audioMsSent5Min > 0
        ? Infinity
        : 0;

    const windowMinutes = Math.max(1, Math.min(USAGE_WINDOW_MS, elapsedMs) / 60_000);
    const sustainedRequestsPerMin = requests5Min / windowMinutes;
    const requestsPerMin = Math.max(sustainedRequestsPerMin, requests1Min);

    const reconnects10Min = this._reconnects.length;
    const costLimit = this.limits.maxMeetingCostUsd;
    const costExceeded = typeof costLimit === "number" && Number.isFinite(costLimit) && this._totalCostUsd >= costLimit;

    /** @type {string[]} */
    const breaches = [];
    if (uploadRatio > this.limits.maxUploadRatio) breaches.push("upload-ratio");
    if (requestsPerMin > this.limits.maxRequestsPerMin) breaches.push("request-rate");
    if (this._backlogSegments >= this.limits.maxBacklogSegments) breaches.push("backlog");
    if (reconnects10Min >= this.limits.maxReconnectsPer10Min) breaches.push("reconnects");
    if (costExceeded) breaches.push("cost");

    return {
      at,
      mode: this.mode,
      action: this._action,
      limits: this.limits,
      audioMsSent5Min,
      wallMsHeard5Min: effectiveWallMs,
      uploadRatio,
      requests5Min,
      requests1Min,
      requestsPerMin,
      backlogSegments: this._backlogSegments,
      reconnects10Min,
      totalAudioMsSent: this._totalAudioMsSent,
      totalRequests: this._totalRequests,
      totalCostUsd: this._totalCostUsd,
      costExceeded,
      breaches,
    };
  }

  /**
   * Evaluate limits, advance or recover `GovernorAction`, and publish transitions on `speechBus`.
   * @param {number} [at]
   * @returns {GovernorAction}
   */
  evaluate(at = this._now(), cause = "tick") {
    const snap = this.snapshot(at);
    /** @type {GovernorAction} */
    let next = this._action;

    if (snap.costExceeded) {
      next = "pause-capture";
    } else if (snap.breaches.length > 0) {
      // One upload can synchronously trigger several queue and clock updates.
      // Only a new breach or materially worse pressure advances the ladder.
      const levels = {
        "upload-ratio": snap.uploadRatio,
        "request-rate": snap.requestsPerMin,
        backlog: snap.backlogSegments,
        reconnects: snap.reconnects10Min,
      };
      const increasing = snap.breaches.some(key => {
        if (cause !== (key === "upload-ratio" || key === "request-rate" ? "usage" : key)) return false;
        const previous = this._pressure.get(key);
        return previous === undefined || levels[key] > previous && levels[key] >= previous * 1.25;
      });
      if (increasing) {
        for (const key of snap.breaches) this._pressure.set(key, Math.max(levels[key], this._pressure.get(key) ?? 0));
        next = GOVERNOR_ACTIONS[Math.min(GOVERNOR_ACTIONS.length - 1, GOVERNOR_ACTIONS.indexOf(this._action) + 1)];
      }
    } else {
      next = "ok";
      this._pressure.clear();
    }

    if (next !== this._action) {
      this._action = next;
      const updated = { ...snap, action: next };
      this._bus?.emit("governor", next);
      this._onAction?.(next, updated);
    }
    return this._action;
  }

  reset(at = this._now()) {
    this._startedAt = at;
    this._usageEvents = [];
    this._heardEvents = [];
    this._reconnects = [];
    this._pressure.clear();
    this._backlogSegments = 0;
    this._totalCostUsd = 0;
    this._totalAudioMsSent = 0;
    this._totalRequests = 0;
    if (this._action !== "ok") {
      this._action = "ok";
      this._bus?.emit("governor", "ok");
    }
  }
}

/**
 * Factory helper for `UsageGovernor`.
 * @param {ConstructorParameters<typeof UsageGovernor>[0]} [options]
 * @returns {UsageGovernor}
 */
export function createUsageGovernor(options = {}) {
  return new UsageGovernor(options);
}
