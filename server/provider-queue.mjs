// A busy meeting can translate, transcribe, answer and read slides on one service.
// Keep one of its four slots available for speech or a person waiting for an answer.
import { setTimeout as delay } from "node:timers/promises";

const services = new Map();
const order = { live: 0, caption: 1, background: 2 };

export function withRetryAfter(error, response) {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return error;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(ms)) error.retryAfterMs = Math.max(0, ms);
  return error;
}

export async function waitForRetry(error, fallbackMs, signal) {
  // Keep a long provider cooldown from holding a live meeting slot. The caller
  // can retry the saved clip or question later, after the cooldown.
  const wait = error.retryAfterMs ?? fallbackMs;
  if (wait > 3000) throw error;
  await delay(wait, undefined, { signal });
}

export function scheduleProvider(id, priority, signal, run, { serial = false } = {}) {
  signal?.throwIfAborted();
  let state = services.get(id);
  if (!state) {
    state = { active: 0, background: 0, serialActive: false, waiting: [] };
    services.set(id, state);
  }
  return new Promise((resolve, reject) => {
    const job = { priority, serial, start, cancel };
    function cancel() {
      const index = state.waiting.indexOf(job);
      if (index === -1) return;
      state.waiting.splice(index, 1);
      reject(signal.reason);
    }
    function start() {
      signal?.removeEventListener("abort", cancel);
      state.active++;
      if (priority === "background") state.background++;
      if (serial) state.serialActive = true;
      Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return run();
      }).then(resolve, reject).finally(() => {
        state.active--;
        if (priority === "background") state.background--;
        if (serial) state.serialActive = false;
        pump();
      });
    }
    function pump() {
      while (state.active < 4) {
        const next = state.waiting.findIndex(({ priority: p, serial: jobSerial }) =>
          !(jobSerial && state.serialActive) &&
          (p === "live" || (state.active < 3 && (p !== "background" || state.background < 1))));
        if (next < 0) break;
        state.waiting.splice(next, 1)[0].start();
      }
      if (!state.active && !state.waiting.length) services.delete(id);
    }
    state.waiting.push(job);
    state.waiting.sort((a, b) => order[a.priority] - order[b.priority]);
    signal?.addEventListener("abort", cancel, { once: true });
    pump();
  });
}
