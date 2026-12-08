import { setTimeout as delay } from "node:timers/promises";
import { OPENROUTER_IN_FLIGHT_BUDGET, isOpenRouterInFlightBudget } from "../src/lib/openrouter-budget.mjs";

/**
 * Normalize upstream provider names so aliases share one circuit state.
 * @param {string} upstream
 * @returns {string}
 */
export function normalizeUpstream(upstream) {
  const key = String(upstream ?? "").trim().toLowerCase();
  return key === "gemini" ? "google" : key;
}

/**
 * Decide whether an upstream error counts toward opening the circuit breaker.
 * Client/model-policy 4xx errors and deliberate client aborts do not trip it.
 * @param {any} error
 * @returns {boolean}
 */
export function isCircuitFailure(error) {
  if (!error || error.name === "AbortError") return false;
  const status = error.status;
  if (!status) return true;
  if (status >= 500 || status === 429 || status === 402) return true;
  if (status === 403 && error.upstreamInfo?.reason === "provider_endpoint_unavailable") return true;
  return false;
}

/**
 * Per-upstream circuit breaker (`closed` -> `open` -> `half-open` -> `closed`).
 * @param {{ failureThreshold?: number, cooldownMs?: number, halfOpenMaxProbes?: number, now?: () => number }} [options]
 */
export function createCircuitBreaker({
  failureThreshold = 5,
  cooldownMs = 30_000,
  halfOpenMaxProbes = 1,
  now = Date.now,
} = {}) {
  const circuits = new Map();

  function entryFor(upstream) {
    const key = normalizeUpstream(upstream);
    let entry = circuits.get(key);
    if (!entry) {
      entry = {
        state: "closed",
        consecutiveFailures: 0,
        openedAt: 0,
        openUntil: 0,
        probesInFlight: 0,
      };
      circuits.set(key, entry);
    }
    return entry;
  }

  function state(upstream) {
    const key = normalizeUpstream(upstream);
    const entry = circuits.get(key);
    if (!entry) return "closed";
    if (entry.state === "open" && now() >= entry.openUntil) {
      entry.state = "half-open";
      entry.probesInFlight = 0;
    }
    return entry.state;
  }

  function allow(upstream) {
    const entry = entryFor(upstream);
    const at = now();
    if (entry.state === "closed") {
      return { allowed: true, state: "closed", probe: false, retryAfterMs: 0 };
    }
    if (entry.state === "open") {
      if (at < entry.openUntil) {
        return {
          allowed: false,
          state: "open",
          probe: false,
          retryAfterMs: Math.max(1, entry.openUntil - at),
        };
      }
      entry.state = "half-open";
      entry.probesInFlight = 0;
    }
    if (entry.probesInFlight >= halfOpenMaxProbes) {
      return {
        allowed: false,
        state: "half-open",
        probe: false,
        retryAfterMs: Math.min(1000, cooldownMs),
      };
    }
    entry.probesInFlight++;
    return { allowed: true, state: "half-open", probe: true, retryAfterMs: 0 };
  }

  function recordSuccess(upstream) {
    const entry = entryFor(upstream);
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = 0;
    entry.openUntil = 0;
    entry.probesInFlight = 0;
  }

  function recordFailure(upstream) {
    const entry = entryFor(upstream);
    const at = now();
    if (entry.state === "half-open") {
      entry.state = "open";
      entry.openedAt = at;
      entry.openUntil = at + cooldownMs;
      entry.probesInFlight = 0;
      entry.consecutiveFailures = Math.max(entry.consecutiveFailures + 1, failureThreshold);
      return;
    }
    if (entry.state === "open") {
      entry.openedAt = at;
      entry.openUntil = Math.max(entry.openUntil, at + cooldownMs);
      return;
    }
    entry.consecutiveFailures++;
    if (entry.consecutiveFailures >= failureThreshold) {
      entry.state = "open";
      entry.openedAt = at;
      entry.openUntil = at + cooldownMs;
      entry.probesInFlight = 0;
    }
  }

  function releaseProbe(upstream) {
    const key = normalizeUpstream(upstream);
    const entry = circuits.get(key);
    if (entry && entry.state === "half-open" && entry.probesInFlight > 0) {
      entry.probesInFlight--;
    }
  }

  function snapshot() {
    const out = {};
    for (const [key, entry] of circuits.entries()) {
      const currentState = state(key);
      out[key] = {
        state: currentState,
        consecutiveFailures: entry.consecutiveFailures,
        openUntil: entry.openUntil || null,
        probesInFlight: entry.probesInFlight,
      };
    }
    return out;
  }

  return { state, allow, recordSuccess, recordFailure, releaseProbe, snapshot };
}

/**
 * Identify OpenRouter 402 in-flight budget race errors.
 * @param {any} error
 * @returns {boolean}
 */
export function isOpenRouterInFlightError(error) {
  return Boolean(
    error &&
      (error.code === OPENROUTER_IN_FLIGHT_BUDGET ||
        isOpenRouterInFlightBudget(error.status, error.metadata)),
  );
}

/**
 * Retry once after a short backoff when OpenRouter returns a 402 in-flight budget error.
 * @template T
 * @param {() => Promise<T>} run
 * @param {{ signal?: AbortSignal, defaultBackoffMs?: number, maxBackoffMs?: number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>, onRetry?: (waitMs: number) => void | Promise<void> }} [options]
 * @returns {Promise<T>}
 */
export async function retryOpenRouterInFlight(
  run,
  { signal, defaultBackoffMs = 250, maxBackoffMs = 3000, sleep, onRetry } = {},
) {
  try {
    return await run();
  } catch (error) {
    if (signal?.aborted || !isOpenRouterInFlightError(error)) throw error;
    const waitMs = Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : defaultBackoffMs;
    if (waitMs > maxBackoffMs) throw error;
    if (sleep) {
      await sleep(waitMs, signal);
    } else {
      await delay(waitMs, undefined, { signal });
    }
    await onRetry?.(waitMs);
    return await run();
  }
}
