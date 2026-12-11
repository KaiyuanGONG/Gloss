export const GEMINI_BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000];

// Only the identified Google front-door refusal opens this circuit. Per-grant
// denials and model policy errors do not affect other calls.
export function routeHealth(now = Date.now, backoffMs = GEMINI_BACKOFF_MS) {
  const schedule = Array.isArray(backoffMs) ? backoffMs : [backoffMs];
  const startedAt = now();
  let blockedUntil = 0, probing = false, streak = 0;
  const counts = new Map();
  function count(purpose, event, reason) {
    const key = purpose ?? "legacy";
    if (!counts.has(key)) counts.set(key, { primaryFailures: 0, skipped: 0, backupSuccesses: 0, failures: 0, clientAborted: 0, truncated: 0, reasons: {} });
    const row = counts.get(key);
    row[event]++;
    if (reason) row.reasons[reason] = (row.reasons[reason] ?? 0) + 1;
  }
  return {
    count,
    skipGemini(hasBackup) {
      if (!blockedUntil) return false;
      if ((now() < blockedUntil || probing) && hasBackup) return true;
      if (now() >= blockedUntil) probing = true;
      return false;
    },
    geminiResult(reason) {
      const at = now();
      const wasProbing = probing;
      probing = false;
      if (reason === "provider_endpoint_unavailable") {
        if (!streak) streak = 1;
        else if (wasProbing || at >= blockedUntil) streak = Math.min(streak + 1, schedule.length);
        blockedUntil = Math.max(blockedUntil, at + schedule[streak - 1]);
      } else if (reason !== "aborted") {
        streak = 0;
        blockedUntil = 0;
      }
    },
    summary() {
      return { startedAt, geminiRetryAt: blockedUntil || null, purposes: Object.fromEntries(counts) };
    },
  };
}

/** Classify the outgoing SSE without recording messages, answers, or upstream prose. */
export function streamCompletion() {
  const decoder = new TextDecoder();
  let line = "", skipLine = false, finish = "", done = false, failed = false, hasText = false;
  function read(value) {
    if (!value.startsWith("data:")) return;
    const json = value.slice(5).trim();
    if (json === "[DONE]") { done = true; return; }
    try {
      const packet = JSON.parse(json);
      if (packet.error) failed = true;
      const choice = packet.choices?.[0];
      if (typeof choice?.delta?.content === "string" && choice.delta.content.trim()) hasText = true;
      if (typeof choice?.finish_reason === "string")
        finish = choice.native_finish_reason === "model_context_window_exceeded" ? "context_window" : choice.finish_reason;
    } catch { /* Non-JSON keepalives are ignored by the clients. */ }
  }
  return {
    push(chunk) {
      const pieces = decoder.decode(chunk, { stream: true }).split("\n");
      for (let i = 0; i < pieces.length; i++) {
        if (!skipLine && line.length + pieces[i].length <= 131072) line += pieces[i];
        else { skipLine = true; line = ""; }
        if (i < pieces.length - 1) {
          if (!skipLine) read(line);
          line = ""; skipLine = false;
        }
      }
    },
    result() {
      if (!skipLine && line) read(line);
      if (failed) return "stream_error";
      if ((!done && !finish) || finish === "aborted" || finish === "error") return "incomplete";
      if (finish === "context_window") return "context_window";
      if (finish === "length") return "length";
      if (finish === "content_filter" || finish === "refusal") return "refusal";
      if (!hasText) return "empty";
      return "complete";
    },
  };
}
