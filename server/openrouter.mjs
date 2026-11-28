// OpenRouter, and relays that speak its API: the model catalog with prices and
// capabilities, reasoning settings per model, JSON audio transcription.
// Every call takes the service it goes to ({ id, baseUrl, key }).
import { readSSE } from "../src/lib/stream-events.mjs";
import { fail } from "./errors.mjs";

// OPENROUTER_BASE_URL redirects the service called "openrouter" (a proxy set in .env).
export const openrouterBase = (provider) =>
  (
    (provider.id === "openrouter" && process.env.OPENROUTER_BASE_URL?.trim()) ||
    provider.baseUrl ||
    "https://openrouter.ai/api/v1"
  ).replace(/\/+$/, "");
const base = openrouterBase;
const headers = (provider) => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${provider.key}`,
  "X-Title": "Gloss Local",
});
const NO_KEY_MESSAGE = "尚未配置 OpenRouter API Key。";
export function apiError(status, detail) {
  const error =
    status === 401
      ? new Error("OpenRouter API Key 无效，请在设置 → AI 服务中更新。")
      : status === 402
        ? new Error("OpenRouter 余额不足，请充值或更换 API Key。")
        : status === 429
          ? new Error("模型暂时限流，请换一个模型或稍后重试。")
          : new Error(
              `模型服务返回 ${status}：${String(detail || "请求失败").slice(0, 240)}`,
            );
  error.status = status;
  return error;
}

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
}) {
  if (!provider.key) throw fail("config", NO_KEY_MESSAGE);
  const started = performance.now();
  const timedSignal = AbortSignal.any([
    signal || new AbortController().signal,
    AbortSignal.timeout(timeoutMs ?? (effort === "none" ? 30_000 : 120_000)),
  ]);
  const response = await fetch(`${base(provider)}/chat/completions`, {
    method: "POST",
    headers: headers(provider),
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
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw apiError(response.status, body.error?.message);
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
    if (packet.error)
      throw new Error(packet.error.message || "模型数据流中断。");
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
  if (!text.trim()) throw new Error("模型返回了空内容，请更换模型。");
  if (!ended && !finishReason)
    throw new Error("连接提前断开，内容可能不完整，请重试。");
  if (finishReason === "length") {
    const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
    error.code = "OUTPUT_LIMIT";
    throw error;
  }
  if (finishReason === "content_filter")
    throw new Error("模型拒绝生成此内容。");
  return {
    text,
    firstTokenMs,
    totalMs: Math.round(performance.now() - started),
    model: actualModel,
    usage,
  };
}

/**
 * `hint` is a vocabulary prompt. OpenRouter forwards provider options only to
 * that provider, and only Groq's Whisper documents one, so others ignore it.
 */
export async function transcribe(provider, audioBase64, model, signal, language, hint) {
  if (!provider.key) throw fail("config", NO_KEY_MESSAGE);
  const started = performance.now();
  const once = async () => {
    const response = await fetch(`${base(provider)}/audio/transcriptions`, {
      method: "POST",
      headers: headers(provider),
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(20_000),
      ]),
      body: JSON.stringify({
        model,
        input_audio: { data: audioBase64, format: "wav" },
        ...(language ? { language } : {}),
        temperature: 0,
        ...(hint ? { provider: { options: { groq: { prompt: hint.slice(0, 800) } } } } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw apiError(response.status, data.error?.message);
    if (data.error) throw new Error(data.error.message || "语音转写失败。");
    return data;
  };
  let data;
  try {
    data = await once();
  } catch (error) {
    // A dropped connection or a busy provider: one more try, a moment later.
    const transient =
      error.message === "fetch failed" || [429, 500, 502, 503].includes(error.status);
    if (!transient || signal?.aborted) throw error;
    await new Promise((resolve) => setTimeout(resolve, 800));
    data = await once();
  }
  return {
    text: String(data.text || "").trim(),
    totalMs: Math.round(performance.now() - started),
    model,
  };
}

export async function listModels(provider, modality) {
  const response = await fetch(
    `${base(provider)}/models${modality ? `?output_modalities=${modality}` : ""}`,
    {
      // The list is public; the key only matters to relays that ask for it.
      headers: provider.key ? { Authorization: `Bearer ${provider.key}` } : {},
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!response.ok) throw apiError(response.status);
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
export async function openrouterCatalog(provider) {
  const address = base(provider);
  const cached = catalogs.get(address);
  if (cached && Date.now() - cached.at < 3600_000) return cached;
  const [chat, stt] = await Promise.all([
    listModels(provider),
    listModels(provider, "transcription"),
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
