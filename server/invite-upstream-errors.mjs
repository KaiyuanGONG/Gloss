// Provider error bodies sometimes quote the request. Only these public protocol
// values may enter the operator log. Keep the free-form message in this call.
const errorTypes = new Set(["FAILED_PRECONDITION", "INVALID_ARGUMENT", "NOT_FOUND", "PERMISSION_DENIED",
  "RESOURCE_EXHAUSTED", "invalid_request_error", "not_found_error", "authentication_error", "rate_limit_error"]);
const errorCodes = new Set(["model_not_found", "unsupported_model", "unsupported_parameter", "unknown_parameter", "unsupported_value",
  "invalid_parameter", "insufficient_quota", "content_policy_violation", "rate_limit_exceeded"]);
const parameters = new Set(["model", "max_tokens", "max_completion_tokens", "reasoning_effort",
  "temperature", "response_format", "stream_options", "languages", "languages[]"]);

export function classifyUpstream(provider, status, upstream) {
  const rawType = upstream?.type ?? upstream?.status;
  const type = errorTypes.has(rawType) ? rawType : undefined;
  const rawCode = upstream?.code;
  const code = errorCodes.has(rawCode) || rawCode === status ? rawCode : undefined;
  const param = parameters.has(upstream?.param) ? upstream.param : undefined;
  const message = typeof upstream?.message === "string" ? upstream.message : "";
  let reason;
  if ([400, 404, 422].includes(status)) {
    if (provider === "gemini" && type === "FAILED_PRECONDITION" && /^User location is not supported for the API use\.?$/i.test(message))
      reason = "provider_region_unavailable";
    else if (code === "model_not_found" || code === "unsupported_model" ||
      (status === 404 && (type === "NOT_FOUND" || type === "not_found_error") && /\bmodel\b|\bmodels\//i.test(message)))
      reason = "model_unavailable";
    else if (code === "unsupported_parameter" || (param && ["invalid_parameter", "unsupported_value", "unknown_parameter"].includes(code)) ||
      (provider === "gemini" && type === "INVALID_ARGUMENT" &&
        /(?:thinking[_ ](?:level|budget)|reasoning_effort|temperature|max_tokens)/i.test(message) &&
        /unsupported|not supported|must be|invalid (?:value|argument)/i.test(message)))
      reason = "unsupported_parameter";
  }
  return { type, code, param, reason };
}

export function recentUpstreamErrors(write = line => console.warn(line)) {
  const entries = [];
  return {
    record(target, status, fields) {
      const entry = { at: Date.now(), provider: target.provider, model: target.model, status, ...fields };
      entries.push(entry);
      if (entries.length > 50) entries.shift();
      write(JSON.stringify(entry));
    },
    list: () => [...entries].reverse(),
  };
}

const GATE_REASONS = new Set([
  "concurrent_limit",
  "rate_limit",
  "invite_inactive",
  "INVITE_QUOTA_EXHAUSTED",
  "INVITE_SPEECH_QUOTA_EXHAUSTED",
  "INVITE_ANSWER_QUOTA_EXHAUSTED",
  "INVITE_DEEP_QUOTA_EXHAUSTED",
  "INVITE_SEARCH_QUOTA_EXHAUSTED",
]);

export function recentGateRejections(now = Date.now, write = line => console.warn(line)) {
  const entries = [];
  const totals = {};
  let total = 0;
  return {
    record({ inviteId, route, status, reason }) {
      if (!inviteId || !GATE_REASONS.has(reason)) return;
      const at = now();
      total++;
      totals[reason] = (totals[reason] ?? 0) + 1;
      entries.push({ at, inviteId, route, status, reason });
      if (entries.length > 50) entries.shift();
      write(JSON.stringify({ gate: reason, at, inviteId, route, status }));
    },
    summary: () => ({ total, totals: { ...totals }, entries: [...entries].reverse() }),
  };
}
