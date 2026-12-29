// OpenRouter, and relays that speak its API: the model catalog with prices and
// capabilities, reasoning settings per model, JSON audio transcription.
// Every call takes the service it goes to ({ id, baseUrl, key }).
import { readSSE } from "../src/lib/stream-events.mjs";
import { gpt6RouterOptions } from "../src/lib/providers.mjs";
import { inviteModelFailure, inviteQuotaMessage } from "../src/lib/invite-model-errors.mjs";
import { createInviteFetch, rateLimitMessage, retrySeconds } from "../src/lib/invite-rate-limit.mjs";
import { OPENROUTER_IN_FLIGHT_BUDGET, isOpenRouterInFlightBudget, openrouterBudgetMessage } from "../src/lib/openrouter-budget.mjs";
import { fail } from "./errors.mjs";
import { withRetryAfter, waitForRetry } from "./provider-queue.mjs";

// OPENROUTER_BASE_URL redirects the service called "openrouter" (a proxy set in .env).
export const openrouterBase = (provider) =>
  (
    (provider.id === "openrouter" && process.env.OPENROUTER_BASE_URL?.trim()) ||
    provider.baseUrl ||
    "https://openrouter.ai/api/v1"
  ).replace(/\/+$/, "");
const base = openrouterBase;
export const sendInviteRequest = createInviteFetch();
const headers = (provider) => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${provider.key}`,
  "X-Title": "Gloss Local",
});
const NO_KEY_MESSAGE = "尚未配置 OpenRouter API Key。";
function budgetError(status, detail, metadata) {
  const source = metadata?.limit_source;
  const reason = metadata?.reason;
  if (isOpenRouterInFlightBudget(status, metadata))
    return fail("provider", openrouterBudgetMessage(), { status, code: OPENROUTER_IN_FLIGHT_BUDGET });
  if (source === "openrouter_key_limit")
    return fail("config", "这把 OpenRouter API Key 已达到用量上限。请检查该 Key 的限额及重置时间。", { status });
  if (source === "openrouter_workspace_budget" || source === "openrouter_guardrail_budget")
    return fail("config", "OpenRouter 的工作区预算已达到上限。请检查预算或联系管理员。", { status });
  if (status !== 402) return undefined;
  if (reason === "weight_exceeds_budget" || /requires more credits, or fewer max_tokens/i.test(detail ?? ""))
    return fail("config", "这次请求的预估费用超过 OpenRouter 可用额度。请缩短输入、降低推理强度或选择费用更低的模型。", { status });
  if (source === "openrouter_credits")
    return fail("config", "OpenRouter 的账户余额无法覆盖这次请求。请检查余额或减少请求用量。", { status });
  return fail("config", "OpenRouter 拒绝了这次请求（402）。请检查账户余额及 API Key 限额，或稍后重试。", { status });
}

export function canRetryOpenRouterBudget(error) {
  return error?.code === OPENROUTER_IN_FLIGHT_BUDGET && Number.isFinite(error.retryAfterMs);
}

export function apiError(status, detail, metadata) {
  if (status === 402 || status === 403) {
    const budget = budgetError(status, detail, metadata);
    if (budget) return budget;
  }
  const error =
    status === 401
      ? new Error("OpenRouter API Key 无效，请在设置 → AI 服务中更新。")
      : status === 429
        ? new Error("模型暂时限流，请换一个模型或稍后重试。")
        : new Error(
            `模型服务返回 ${status}：${String(detail || "请求失败").slice(0, 240)}`,
          );
  error.status = status;
  return error;
}

function modelError(provider, status, upstream) {
  const quota = provider.inviteExpiresAt && inviteQuotaMessage(upstream?.code);
  if (quota) return fail("config", quota, { status, code: upstream.code });
  if (provider.inviteExpiresAt && status === 402 && upstream?.code === OPENROUTER_IN_FLIGHT_BUDGET)
    return fail("provider", openrouterBudgetMessage(upstream.retryAfterSeconds), { status });
  if (provider.inviteExpiresAt && [401, 402, 403].includes(status)) {
    const failure = inviteModelFailure(status, upstream);
    if (failure) return fail(failure.accessLost ? "config" : "provider", failure.message, {
      status, ...(upstream?.code === "INVITE_UPSTREAM_BILLING" ? { code: upstream.code } : {}),
    });
    return fail("config", "邀请服务无法继续使用，请联系邀请方或选择自己的服务。", { status });
  }
  return apiError(status, upstream?.message, upstream?.metadata);
}

function responseError(provider, response, upstream) {
  const error = withRetryAfter(modelError(provider, response.status, upstream), response);
  if (response.status === 429 && error.kind !== "config") {
    const invitation = Boolean(provider.inviteExpiresAt && upstream?.code === "INVITE_RATE_LIMITED");
    const seconds = retrySeconds(response, upstream);
    error.kind = "provider";
    if (invitation) error.code = "INVITE_RATE_LIMITED";
    error.message = rateLimitMessage(invitation, seconds);
    if (seconds && error.retryAfterMs === undefined) error.retryAfterMs = seconds * 1000;
  }
  if (canRetryOpenRouterBudget(error) && error.retryAfterMs > 0) {
    error.message = openrouterBudgetMessage(Math.ceil(error.retryAfterMs / 1000));
  }
  return error;
}

export { responseError as providerResponseError };

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
// Output room for thinking at each effort, on top of the answer itself.
export const HEADROOM = {
  minimal: 1024,
  low: 2048,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: 16384,
};

/** The requested effort if supported, else the next lower one, else the next higher one. */
export function closestEffort(effort, supported) {
  if (!supported?.length) return undefined;
  if (supported.includes(effort)) return effort;
  const at = EFFORTS.indexOf(effort);
  for (let i = at - 1; i >= 0; i--)
    if (supported.includes(EFFORTS[i])) return EFFORTS[i];
  return EFFORTS.slice(at + 1).find((e) => supported.includes(e));
}

// Sampling and reasoning settings from the catalog. Effort "none" turns
// optional reasoning off and runs mandatory reasoning at its lowest effort;
// other efforts pick the nearest one the model supports, with room for the
// thinking in max_tokens. Without catalog data, keep the benchmarked defaults.
export function requestOptions(model, info, maxTokens, effort = "none") {
  const required = gpt6RouterOptions(model, maxTokens, effort);
  if (required) return required;
  if (!info) {
    if (effort !== "none")
      return {
        max_tokens: maxTokens + HEADROOM[effort],
        reasoning: { effort, exclude: true },
      };
    return {
      temperature: 0,
      max_tokens: maxTokens,
      reasoning: /gemini-3\.[5-9]|gemini-3-flash|gpt-5|\/o[134]/.test(model)
        ? { effort: "minimal", exclude: true }
        : { enabled: false },
    };
  }
  const options = { max_tokens: maxTokens };
  const reasoning = info.reasoning;
  const supported = (reasoning?.supported_efforts ?? []).filter(
    (e) => e !== "none",
  );
  if (reasoning && effort !== "none") {
    const pick = closestEffort(effort, supported) ?? effort;
    options.reasoning = { effort: pick, exclude: true };
    options.max_tokens += HEADROOM[pick] ?? HEADROOM.medium;
  } else if (reasoning?.mandatory) {
    const lowest = EFFORTS.find((e) => supported.includes(e));
    options.reasoning = lowest
      ? { effort: lowest, exclude: true }
      : { exclude: true };
    options.max_tokens += 1024;
  } else if (reasoning) options.reasoning = { enabled: false };
  // Thinking models ignore or reject sampling settings.
  const thinking = options.reasoning && options.reasoning.enabled !== false;
  if (info.params.includes("temperature") && !thinking) options.temperature = 0;
  return options;
}

/**
 * Prompt parts → OpenAI-style content. Cache breakpoints only go to Anthropic
 * models; Gemini and OpenAI cache matching prefixes on their own.
 * @param {({ type: "text", text: string, cache?: boolean } | { type: "image", mime: string, data: string })[]} parts
 */
export function toContent(parts, model) {
  const anthropic = model.startsWith("anthropic/");
  return parts.map((p) =>
    p.type === "image"
      ? { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }
      : {
          type: "text",
          text: p.text,
          ...(p.cache && anthropic ? { cache_control: { type: "ephemeral" } } : {}),
        },
  );
}

/** One event of a model's stream; anything else means the stream broke. */
export function parsePacket(line) {
  try {
    return JSON.parse(line);
  } catch {
    throw fail("provider", "模型数据流中断。");
  }
}

export async function chatStream({
  provider,
  model,
  system,
  user,
  parts,
  maxTokens = 512,
  effort = "none",
  timeoutMs,
  signal,
  onDelta,
  extra = {},
  purpose,
}) {
  if (!provider.key) throw fail("config", NO_KEY_MESSAGE);
  const started = performance.now();
  const timedSignal = AbortSignal.any([
    signal || new AbortController().signal,
    AbortSignal.timeout(timeoutMs ?? (effort === "none" ? 30_000 : 120_000)),
  ]);
  const response = await sendInviteRequest(fetch, `${base(provider)}/chat/completions`, {
    method: "POST",
    headers: headers(provider),
    ...(provider.inviteExpiresAt ? { redirect: "error" } : {}),
    signal: timedSignal,
    body: JSON.stringify({
      model,
      stream: true,
      ...requestOptions(model, modelInfo(model), maxTokens, effort),
      provider: { sort: "latency" },
      usage: { include: true },
      messages: [
        { role: "system", content: system },
        { role: "user", content: parts ? toContent(parts, model) : user },
      ],
      ...extra,
      ...(provider.inviteExpiresAt && purpose ? { gloss_purpose: purpose } : {}),
      ...(provider.inviteExpiresAt && (purpose === "deep" || purpose === "minutes") ? { gloss_effort: effort, gloss_output_tokens: maxTokens } : {}),
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw responseError(provider, response, body.error);
  }
  if (!response.body) throw new Error("模型没有返回数据流。");
  let text = "",
    firstTokenMs = null,
    finishReason = null,
    usage = null,
    actualModel = model,
    ended = false;
  for await (const line of readSSE(response.body)) {
    if (line === "[DONE]") {
      ended = true;
      break;
    }
    const packet = parsePacket(line);
    if (provider.inviteExpiresAt && (packet.error || packet.type === "error")) {
      const code = packet.error?.code ?? packet.code;
      if (inviteQuotaMessage(code)) throw modelError(provider, 429, { code });
      if (code === "INVITE_UPSTREAM_BILLING" || code === "INVITE_UPSTREAM_ACCESS")
        throw modelError(provider, code === "INVITE_UPSTREAM_BILLING" ? 402 : 403, { code });
      throw fail("provider", "模型数据流中断。", /^INVITE_[A-Z_]{1,65}$/.test(code) ? { code } : {});
    }
    if (packet.error) {
      const streamError = new Error(packet.error.message || "模型数据流中断。");
      if (packet.error.code) streamError.code = packet.error.code;
      const numericCode = Number(packet.error.code);
      if (typeof packet.error.status === "number") streamError.status = packet.error.status;
      else if (Number.isInteger(numericCode) && numericCode >= 400 && numericCode < 600) streamError.status = numericCode;
      throw streamError;
    }
    actualModel = packet.model || actualModel;
    if (packet.usage) usage = packet.usage;
    const choice = packet.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const delta = choice?.delta?.content;
    if (typeof delta === "string" && delta) {
      firstTokenMs ??= Math.round(performance.now() - started);
      text += delta;
      await onDelta?.(delta, { firstTokenMs, model: actualModel });
    }
  }
  if (finishReason === "content_filter" || finishReason === "refusal")
    throw new Error("模型拒绝生成此内容。");
  if (finishReason === "length") {
    const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
    error.code = "OUTPUT_LIMIT";
    throw error;
  }
  if ((!ended && !finishReason) || finishReason === "aborted" || finishReason === "error")
    throw new Error("连接提前断开，内容可能不完整，请重试。");
  if (!text.trim()) throw new Error("模型返回了空内容，请更换模型。");
  return {
    text,
    firstTokenMs,
    totalMs: Math.round(performance.now() - started),
    model: actualModel,
    usage,
  };
}

const nonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : undefined;

// Gloss records mono PCM16 with a canonical 44-byte header. Recover the clip
// duration locally when a relay returns text alone, without decoding its audio.
function recordedSeconds(base64) {
  const header = Buffer.from(base64.slice(0, 60), "base64");
  if (header.length < 44 || header.toString("ascii", 0, 4) !== "RIFF" ||
      header.toString("ascii", 8, 16) !== "WAVEfmt " || header.toString("ascii", 36, 40) !== "data" ||
      header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1 || header.readUInt16LE(34) !== 16)
    return undefined;
  const rate = header.readUInt32LE(24), size = header.readUInt32LE(40);
  if (!rate || size !== Buffer.byteLength(base64, "base64") - 44) return undefined;
  return size / (2 * rate);
}

export function transcriptionResult(data, model, started, audioBase64) {
  if (typeof data?.text !== "string") throw new Error("语音转写返回格式异常。");
  const seconds = nonnegative(data.usage?.seconds) ?? nonnegative(data.duration) ?? recordedSeconds(audioBase64);
  const cost = nonnegative(data.usage?.cost);
  return {
    text: data.text.trim(),
    totalMs: Math.round(performance.now() - started),
    model,
    ...(seconds !== undefined ? { seconds } : {}),
    ...(cost !== undefined ? { cost } : {}),
  };
}

/**
 * `hint` is a vocabulary prompt. OpenRouter forwards provider options only to
 * that provider, and only Groq's Whisper documents one, so others ignore it.
 */
export async function transcribe(provider, audioBase64, model, signal, language, hint, languages) {
  if (!provider.key) throw fail("config", NO_KEY_MESSAGE);
  const started = performance.now();
  const once = async () => {
    const response = await sendInviteRequest(fetch, `${base(provider)}/audio/transcriptions`, {
      method: "POST",
      headers: headers(provider),
      ...(provider.inviteExpiresAt ? { redirect: "error" } : {}),
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(20_000),
      ]),
      body: JSON.stringify({
        model,
        input_audio: { data: audioBase64, format: "wav" },
        ...(provider.inviteExpiresAt && languages?.length > 1 ? { languages } : language ? { language } : {}),
        temperature: 0,
        ...(hint ? { provider: { options: { groq: { prompt: hint.slice(0, 800) } } } } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw responseError(provider, response, data.error);
    if (data.error) throw new Error(data.error.message || "语音转写失败。");
    return data;
  };
  let data;
  try {
    data = await once();
  } catch (error) {
    // A dropped connection or a busy provider: one more try, a moment later.
    const transient =
      error.message === "fetch failed" || [429, 500, 502, 503].includes(error.status) ||
      canRetryOpenRouterBudget(error);
    if (!transient || signal?.aborted || error.kind === "config" || error.code === "INVITE_RATE_LIMITED") throw error;
    await waitForRetry(error, 800, signal);
    data = await once();
  }
  return transcriptionResult(data, model, started, audioBase64);
}

export async function verifyOpenRouterKey(provider, signal) {
  if (provider.inviteExpiresAt) return;
  const timed = AbortSignal.timeout(10_000);
  const response = await fetch(`${base(provider)}/key`, {
    headers: { Authorization: `Bearer ${provider.key}` },
    signal: signal ? AbortSignal.any([signal, timed]) : timed,
  });
  await response.body?.cancel().catch(() => {});
  if (response.status === 404 || response.status === 405) return;
  if (response.status === 401 || response.status === 403) throw apiError(401);
  if (!response.ok) throw apiError(response.status);
}

export async function listModels(provider, modality, signal) {
  const timed = AbortSignal.timeout(12_000);
  const response = await fetch(
    `${base(provider)}/models${modality ? `?output_modalities=${modality}` : ""}`,
    {
      // The list is public; the key only matters to relays that ask for it.
      headers: provider.key ? { Authorization: `Bearer ${provider.key}` } : {},
      ...(provider.inviteExpiresAt ? { redirect: "error" } : {}),
      signal: signal ? AbortSignal.any([signal, timed]) : timed,
    },
  );
  if (!response.ok) throw modelError(provider, response.status);
  return (await response.json()).data;
}

// Request settings per chat model, kept from the last successful catalog load.
const chatInfo = new Map();
export const modelInfo = (id) => chatInfo.get(id);
// USD per million tokens; routers report a negative (variable) price.
const perMillion = (price) => {
  const n = Number(price);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e9) / 1000 : null;
};
// One catalog per address, for an hour.
const catalogs = new Map();
export function invalidateOpenrouterCatalog() {
  catalogs.clear();
}
export async function openrouterCatalog(provider, signal) {
  const address = base(provider);
  const cached = catalogs.get(address);
  if (cached && Date.now() - cached.at < 3600_000) return cached;
  const [chat, stt] = await Promise.all([
    listModels(provider, undefined, signal),
    listModels(provider, "transcription", signal),
  ]);
  const usable = chat.filter(
    (m) =>
      m.architecture?.output_modalities?.includes("text") &&
      !m.id.endsWith(":batch"),
  );
  for (const m of usable)
    chatInfo.set(m.id, {
      params: m.supported_parameters ?? [],
      reasoning: m.reasoning,
      vision: !!m.architecture?.input_modalities?.includes("image"),
      input: perMillion(m.pricing?.prompt),
      output: perMillion(m.pricing?.completion),
    });
  const catalog = {
    at: Date.now(),
    chat: usable.map((m) => ({
      id: m.id,
      name: m.name,
      created: m.created,
      context: m.context_length,
      input: perMillion(m.pricing?.prompt),
      output: perMillion(m.pricing?.completion),
      vision: !!m.architecture?.input_modalities?.includes("image"),
      reasoning: m.reasoning
        ? m.reasoning.mandatory
          ? "mandatory"
          : "optional"
        : "none",
    })),
    stt: stt.map((m) => ({ id: m.id, name: m.name, created: m.created })),
  };
  catalogs.set(address, catalog);
  return catalog;
}
