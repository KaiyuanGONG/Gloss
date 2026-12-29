// Standard USD rates from the providers' model pages (GPT-6 checked 2026-12-29).
// Providers can apply free usage, account discounts and different rates.
export const chatRates = new Map([
  ["gemini::gemini-3.5-flash-lite", { input: 0.30, cached: 0.03, output: 2.50 }],
  ["openai::gpt-5.4-mini", { input: 0.75, cached: 0.075, output: 4.50 }],
  ["openai::gpt-6.2-sol", { input: 2, cached: 0.10, output: 10 }],
  ["openai::gpt-6.3-astra", { input: 8, cached: 0.40, output: 40 }],
  ["openai::gpt-5.4-mini-2026-03-17", { input: 0.75, cached: 0.075, output: 4.50 }],
  ["anthropic::claude-sonnet-5-5", { input: 2, cached: 0.10, output: 10 }],
  ["anthropic::claude-haiku-5-5", { input: 0.10, cached: 0.01, output: 0.50 }],
]);
export const speechRates = new Map([
  ["gpt-live-transcribe", 0.017],
  ["gpt-transcribe", 0.0045],
  ["gpt-4o-mini-transcribe", 0.003],
  ["gpt-4o-transcribe", 0.006],
]);
const openRouterChatRates = new Map([
  ["google/gemini-3.5-flash-lite", { input: 0.30, cached: 0.03, output: 2.50 }],
  ["google/gemini-3.1-flash-lite", { input: 0.25, cached: 0.025, output: 1.50 }],
  ["google/gemini-2.5-flash-lite", { input: 0.10, cached: 0.01, output: 0.40 }],
  ["openai/gpt-5.4-mini", { input: 0.75, cached: 0.075, output: 4.50 }],
  ["openai/gpt-6.2-sol", { input: 2, cached: 0.10, output: 10 }],
  ["openai/gpt-6.3-astra", { input: 8, cached: 0.40, output: 40 }],
  ["anthropic/claude-sonnet-5.5", { input: 2, cached: 0.10, output: 10 }],
  ["anthropic/claude-haiku-5.5", { input: 0.10, cached: 0.01, output: 0.50 }],
  ["qwen/qwen3.6-flash", { input: 0.325, cached: 0.0325, output: 1.95 }],
  ["qwen/qwen3.6-plus", { input: 0.40, cached: 0.04, output: 2.40 }],
]);
const openRouterSpeechRates = new Map([
  ["microsoft/mai-transcribe-2.5", 0.00167],
  ["qwen/qwen3-asr-0.6b", 0.0002],
  ["nvidia/parakeet-tdt-0.6b-v3", 0.0002],
]);
export const searchRates = new Map([
  ["tavily", 0.008],
  ["brave", 0.005],
  ["bocha", 0.005],
  ["deepseek", 0.00075],
  ["searxng", 0],
]);
export const QUOTA_COST_ASSUMPTIONS = {
  segmentsPerMin: 12,
  translateInputTokens: 350,
  translateOutputTokens: 60,
  answerInputTokens: 3000,
  answerOutputTokens: 400,
  deepInputTokens: 6000,
  deepOutputTokens: 1200,
};
const maxMetadataBytes = 64 * 1024;
const count = value => Number.isSafeInteger(value) && value >= 0;
const dollars = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const ratesFor = target => chatRates.get(target.provider + "::" + target.model);

export function listChatRate(target) {
  if (!target) return undefined;
  const direct = ratesFor(target);
  if (direct) return direct;
  if (target.provider === "openrouter") return openRouterChatRates.get(target.model.replace(/:.*$/, ""));
  return undefined;
}

export function listSpeechRate(target) {
  if (!target) return undefined;
  if (target.provider === "openai") return speechRates.get(target.model);
  if (target.provider === "openrouter") {
    const bare = target.model.replace(/:.*$/, "");
    return openRouterSpeechRates.get(bare) ?? speechRates.get(bare);
  }
  return speechRates.get(target.model);
}

export function describeProfilePricing(routing, searchKind = null) {
  const { publicModels, chatChains, sttChain } = routing;
  const sttTarget = sttChain?.[0];
  const translateTarget = chatChains?.get(publicModels?.translate ?? publicModels?.chat)?.[0];
  const chatTarget = chatChains?.get(publicModels?.chat)?.[0];
  const deepTarget = chatChains?.get(publicModels?.deep ?? publicModels?.chat)?.[0];
  const speechPerMinUsd = listSpeechRate(sttTarget) ?? null;
  const translateRate = listChatRate(translateTarget);
  const chatRate = listChatRate(chatTarget);
  const deepRate = listChatRate(deepTarget);
  const { segmentsPerMin, translateInputTokens, translateOutputTokens, answerInputTokens, answerOutputTokens, deepInputTokens, deepOutputTokens } = QUOTA_COST_ASSUMPTIONS;
  const translatePerMinUsd = translateRate
    ? (segmentsPerMin * (translateInputTokens * translateRate.input + translateOutputTokens * translateRate.output)) / 1e6
    : null;
  const answerPerCallUsd = chatRate
    ? (answerInputTokens * chatRate.input + answerOutputTokens * chatRate.output) / 1e6
    : null;
  const deepPerCallUsd = deepRate
    ? (deepInputTokens * deepRate.input + deepOutputTokens * deepRate.output) / 1e6
    : null;
  const searchPerCallUsd = searchKind ? (searchRates.get(searchKind) ?? null) : 0;
  const unpriced = [];
  if (speechPerMinUsd === null) unpriced.push("听写");
  if (translatePerMinUsd === null) unpriced.push("实时翻译");
  if (answerPerCallUsd === null) unpriced.push("普通问答");
  if (deepPerCallUsd === null) unpriced.push("深度问答");
  if (searchKind && searchPerCallUsd === null) unpriced.push("联网查询");
  return {
    speechPerMinUsd,
    translatePerMinUsd,
    answerPerCallUsd,
    deepPerCallUsd,
    searchPerCallUsd,
    searchKind: searchKind ?? null,
    models: {
      stt: sttTarget?.model ?? null,
      translate: translateTarget?.model ?? null,
      chat: chatTarget?.model ?? null,
      deep: deepTarget?.model ?? null,
    },
    unpriced,
  };
}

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
