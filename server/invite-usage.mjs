// Standard USD rates from the providers' model pages (2026-12-02).
// Providers can apply free usage, account discounts and different rates.
const chatRates = new Map([
  ["gemini::gemini-3.5-flash-lite", { input: 0.30, cached: 0.03, output: 2.50 }],
  ["openai::gpt-5.4-mini", { input: 0.75, cached: 0.075, output: 4.50 }],
  ["openai::gpt-5.4-mini-2026-03-17", { input: 0.75, cached: 0.075, output: 4.50 }],
  ["anthropic::claude-sonnet-5-5", { input: 2, cached: 0.10, output: 10 }],
  ["anthropic::claude-haiku-5-5", { input: 0.10, cached: 0.01, output: 0.50 }],
]);
const speechRates = new Map([["gpt-transcribe", 0.0045], ["gpt-4o-mini-transcribe", 0.003], ["gpt-4o-transcribe", 0.006]]);
const maxMetadataBytes = 64 * 1024;
const count = value => Number.isSafeInteger(value) && value >= 0;
const dollars = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const ratesFor = target => chatRates.get(target.provider + "::" + target.model);

export function includeInviteUsage(target) { return !!ratesFor(target); }

function estimateChat(target, usage, rate) {
  if (!usage) return undefined;
  if (target.provider === "anthropic") {
    const { input_tokens, output_tokens, cache_read_input_tokens = 0, cache_creation_input_tokens = 0 } = usage;
    if (![input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens].every(count)) return undefined;
    if (target.model === "claude-haiku-5-5" && input_tokens + cache_read_input_tokens + cache_creation_input_tokens > 100_000)
      rate = { input: 0.5, cached: 0.05, output: 2.5 };
    // The gateway does not request explicit cache writes. Account for the TTL if Anthropic reports one.
    const hourWrites = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    if (!count(hourWrites) || hourWrites > cache_creation_input_tokens) return undefined;
    const writes = (cache_creation_input_tokens - hourWrites) * 1.25 + hourWrites * 2;
    return (input_tokens + writes) * rate.input + cache_read_input_tokens * rate.cached + output_tokens * rate.output;
  }
  const { prompt_tokens, completion_tokens, prompt_tokens_details } = usage;
  const cached = prompt_tokens_details?.cached_tokens ?? 0;
  if (![prompt_tokens, completion_tokens, cached].every(count) || cached > prompt_tokens) return undefined;
  return (prompt_tokens - cached) * rate.input + cached * rate.cached + completion_tokens * rate.output;
}

export function observeInviteSpend(target, format, speechMs, record) {
  const rate = ratesFor(target);
  const speechRate = speechMs && target.provider === "openai" && speechRates.get(target.model);
  const reported = target.provider === "openrouter";
  if (!rate && !speechRate && !reported) return null;
  const decoder = format === "anthropic-sse" || speechRate ? null : new TextDecoder();
  let buffer = "", usage, anthropicFinal = false;
  const parseUsage = text => {
    if (!text.includes('"usage"')) return;
    try { usage = JSON.parse(text)?.usage ?? usage; } catch { /* Missing usage must not interrupt the meeting. */ }
  };
  function parseEvent(event) {
    if (event.includes('"usage"')) parseUsage(event.split(/\r?\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart()).join("\n"));
  }
  return {
    push(chunk) {
      if (!decoder) return;
      buffer += decoder.decode(chunk, { stream: true });
      if (format !== "json") {
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop();
        for (const event of events) parseEvent(event);
      }
      if (buffer.length > maxMetadataBytes) buffer = "";
    },
    anthropic(packet) {
      if (packet.type === "message_start") usage = packet.message?.usage;
      if (packet.type === "message_delta" && count(packet.usage?.output_tokens)) {
        usage = { ...usage, ...packet.usage };
        anthropicFinal = true;
      }
    },
    finish(completed) {
      if (decoder) buffer += decoder.decode();
      if (format === "json" && completed && reported) parseUsage(buffer);
      if (format === "openai-sse") parseEvent(buffer);
      let micros;
      if (reported && dollars(usage?.cost)) micros = usage.cost * 1_000_000;
      if (speechRate && completed) micros = speechRate * speechMs / 60_000 * 1_000_000;
      if (rate && (format !== "anthropic-sse" || anthropicFinal)) micros = estimateChat(target, usage, rate);
      if (dollars(micros)) record(reported ? "reported" : "estimated", Math.round(micros));
    },
  };
}

export function openRouterKeyStatus(upstream, upstreamFetch) {
  let cached, expiresAt = 0;
  return () => {
    if (!upstream) return null;
    if (Date.now() >= expiresAt) {
      expiresAt = Date.now() + 60_000;
      cached = (async () => {
        try {
          const response = await upstreamFetch(upstream.baseUrl + "/key", {
            headers: { Authorization: "Bearer " + upstream.key }, redirect: "error", signal: AbortSignal.timeout(2500),
          });
          if (response.ok) {
            const { data } = await response.json();
            if (data?.limit_remaining === null) return { remaining: null, low: false };
            if (Number.isFinite(data?.limit_remaining)) return { remaining: Math.max(0, data.limit_remaining), low: data.limit_remaining < 1 };
          } else await response.body?.cancel();
        } catch { /* The other admin data is still available. */ }
        return { unavailable: true };
      })();
    }
    return cached;
  };
}
