// OpenAI-compatible services (OpenAI, DeepSeek, SiliconFlow, Groq, relays…):
// only standard OpenAI fields, speech as multipart/form-data. Every call
// takes the service it goes to ({ name, baseUrl, key }).
import { readSSE } from "../src/lib/stream-events.mjs";
import { appendSpeechLanguages } from "./transcription-languages.mjs";
import { geminiNoThinkingEffort, isLocalUrl, namedChat, namedEmbed, namedStt, namedVision } from "../src/lib/providers.mjs";
import { fail } from "./errors.mjs";
import { withRetryAfter, waitForRetry } from "./provider-queue.mjs";
import { parsePacket, transcriptionResult } from "./openrouter.mjs";
import { localFetch } from "./local.mjs";

// The address is used as the user wrote it, with or without /v1.
const base = (provider) => String(provider.baseUrl ?? "").replace(/\/+$/, "");
const auth = (provider) => (provider.key ? { Authorization: `Bearer ${provider.key}` } : {});
/** A local service's requests never follow a redirect (local.mjs). */
const fetchFor = (provider) => (provider.kind === "local" ? localFetch : fetch);
/** A service of this kind needs an address, and a key unless it is a local one. */
function ready(provider) {
  if (!base(provider)) throw fail("config", `「${provider.name}」还没有填接口地址，请在设置 → AI 服务中填写。`);
  if (!provider.key && provider.kind !== "local")
    throw fail("config", `「${provider.name}」还没有填密钥，请在设置 → AI 服务中填写。`);
}
/** An error for a reply the service refused, by its HTTP status. */
function refused(provider, status, detail) {
  const error =
    status === 401 || status === 403
      ? new Error(`「${provider.name}」的密钥无效，请在设置 → AI 服务中更新。`)
      : new Error(`${provider.name} 返回 ${status}：${String(detail || "请求失败").slice(0, 220)}`);
  error.status = status;
  return error;
}

/**
 * The service's model list, with what each model looks able to do by its
 * name. Throws with `status` 404 when the service has no list.
 */
export async function compatModels(provider, signal) {
  ready(provider);
  const timed = AbortSignal.timeout(8000);
  const response = await fetchFor(provider)(`${base(provider)}/models`, {
    headers: auth(provider),
    signal: signal ? AbortSignal.any([signal, timed]) : timed,
  });
  if (!response.ok) throw refused(provider, response.status);
  const data = await response.json().catch(() => ({}));
  const list = Array.isArray(data) ? data : (data.data ?? data.models ?? []);
  return list
    .map((m) => (typeof m === "string" ? m : (m.id ?? m.name ?? m.model)))
    .filter((id) => typeof id === "string" && id)
    .map((id) => ({
      id,
      name: id,
      chat: namedChat(id),
      vision: namedChat(id) && namedVision(id, provider.kind),
      stt: namedStt(id),
      embed: namedEmbed(id),
      reasoning: "none",
    }));
}

const EFFORT_HEADROOM = { low: 2048, medium: 4096, high: 8192 };
const isOpenAIReasoningModel = (model) =>
  /^(?:[^/]+\/)?(?:o[134](?:$|[-.])|gpt-5(?:$|[-.]))/i.test(model);
const isGpt5Model = (model) => /^(?:[^/]+\/)?gpt-5(?:$|[-.])/i.test(model);
const isGpt5Dot1Plus = (model) => /^(?:[^/]+\/)?gpt-5\.[1-9]/i.test(model);
const isGeminiThinkingCompat = (url, model) =>
  /generativelanguage\.googleapis\.com/i.test(url) && /gemini-(?:2\.5|3)/i.test(model);

/**
 * Streams a chat completion from a standard OpenAI-compatible endpoint.
 * Retries once without stream_options if the endpoint rejects it, and adapts
 * token/thinking fields for OpenAI reasoning and Gemini endpoints.
 */
export async function compatChatStream({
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
  ready(provider);
  const url = base(provider);
  const started = performance.now();
  const openaiReasoning = isOpenAIReasoningModel(model);
  const gpt5 = isGpt5Model(model);
  const geminiThinking = !openaiReasoning && isGeminiThinkingCompat(url, model);
  const content = parts
    ? parts.map((p) =>
        p.type === "image"
          ? { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }
          : { type: "text", text: p.text },
      )
    : user;
  const messages = [
    { role: "system", content: system },
    { role: "user", content },
  ];
  const buildBody = (withStreamOptions, reasoningMode) => {
    const body = {
      model,
      stream: true,
      ...(withStreamOptions ? { stream_options: { include_usage: true } } : {}),
      messages,
      ...(extra.response_format ? { response_format: extra.response_format } : {}),
    };
    if (openaiReasoning) {
      const defaultGpt5Effort = isGpt5Dot1Plus(model) ? "none" : "minimal";
      const effectiveEffort =
        reasoningMode === "omit" ? undefined : effort !== "none" ? effort : gpt5 ? defaultGpt5Effort : undefined;
      const headroom = effort !== "none" ? (EFFORT_HEADROOM[effort] ?? 4096) : gpt5 ? 0 : 1024;
      body.max_completion_tokens = maxTokens + headroom;
      if (effectiveEffort) body.reasoning_effort = effectiveEffort;
    } else if (geminiThinking) {
      const defaultGeminiEffort = effort === "none" ? geminiNoThinkingEffort(model) : effort;
      const effectiveEffort =
        reasoningMode === "omit"
          ? undefined
          : reasoningMode === "low"
            ? "low"
            : defaultGeminiEffort;
      const headroom =
        effectiveEffort && effectiveEffort !== "none" && effectiveEffort !== "minimal"
          ? (EFFORT_HEADROOM[effectiveEffort] ?? 4096)
          : 0;
      body.max_tokens = maxTokens + headroom;
      if (effectiveEffort === "none" || effectiveEffort === "minimal") body.temperature = 0;
      if (effectiveEffort) body.reasoning_effort = effectiveEffort;
    } else {
      body.temperature = 0;
      body.max_tokens = maxTokens;
    }
    return body;
  };

  const send = async (body) =>
    fetchFor(provider)(`${url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth(provider) },
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(timeoutMs ?? (effort === "none" ? 60_000 : 120_000)),
      ]),
      body: JSON.stringify(body),
    });

  let streamOptions = true;
  let reasoningMode = "default";
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    const payload = buildBody(streamOptions, reasoningMode);
    response = await send(payload);
    if (response.status !== 400) break;
    const errText = await response.text().catch(() => "");
    if (streamOptions && /stream_options/i.test(errText)) {
      streamOptions = false;
      continue;
    }
    if ("reasoning_effort" in payload && /reasoning_effort|thinking|INVALID_ARGUMENT/i.test(errText)) {
      if (geminiThinking && effort === "none" && reasoningMode === "default") {
        reasoningMode = "low";
        continue;
      }
      if (reasoningMode !== "omit") {
        reasoningMode = "omit";
        continue;
      }
    }
    throw refused(provider, 400, errText || "请求参数不被支持");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw withRetryAfter(refused(provider, response.status, body.error?.message ?? body.message), response);
  }
  if (!response.body) throw new Error("模型没有返回数据流。");

  let text = "",
    refusal = "",
    firstTokenMs = null,
    finishReason = null,
    usage = null,
    ended = false;
  for await (const line of readSSE(response.body)) {
    if (line === "[DONE]") {
      ended = true;
      break;
    }
    const packet = parsePacket(line);
    if (packet.error) throw new Error(packet.error.message || "模型数据流中断。");
    if (packet.usage) usage = packet.usage;
    const choice = packet.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (typeof choice?.delta?.refusal === "string" && choice.delta.refusal) refusal += choice.delta.refusal;
    const delta = choice?.delta?.content;
    if (typeof delta === "string" && delta) {
      firstTokenMs ??= Math.round(performance.now() - started);
      text += delta;
      await onDelta?.(delta, { firstTokenMs, model });
    }
  }
  if (refusal || finishReason === "content_filter" || finishReason === "refusal")
    throw new Error("模型拒绝生成此内容。");
  if (finishReason === "length") {
    const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
    error.code = "OUTPUT_LIMIT";
    throw error;
  }
  if (finishReason === "insufficient_system_resource")
    throw new Error("模型服务资源暂时不足，请稍后重试。");
  if ((!ended && !finishReason) || finishReason === "aborted")
    throw new Error("连接提前断开，内容可能不完整，请重试。");
  if (!text.trim()) throw new Error("模型返回了空内容，请更换模型。");
  return {
    text,
    firstTokenMs,
    totalMs: Math.round(performance.now() - started),
    model,
    usage,
  };
}

/** Transcribes WAV audio via standard multipart/form-data /audio/transcriptions. */
export async function compatTranscribe(provider, audioBase64, model, signal, language, hint, languages) {
  ready(provider);
  const url = base(provider);
  const started = performance.now();
  const bytes = Buffer.from(audioBase64, "base64");
  const once = async (allowHints = true) => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
    form.append("model", model);
    if (allowHints) appendSpeechLanguages(form, model, language, languages);
    if (hint) form.append("prompt", hint.slice(0, 800));
    form.append("temperature", "0");
    const response = await fetchFor(provider)(`${url}/audio/transcriptions`, {
      method: "POST",
      headers: auth(provider),
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(25_000),
      ]),
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 400 && form.has("languages[]") && ["languages", "languages[]"].includes(data.error?.param)
      && ["unknown_parameter", "unsupported_parameter", "invalid_parameter", "unsupported_value"].includes(data.error?.code))
      return once(false);
    if (!response.ok) throw withRetryAfter(refused(provider, response.status, data.error?.message ?? data.message), response);
    if (data.error) throw new Error(data.error.message || "语音转写失败。");
    return data;
  };
  let data;
  try {
    data = await once();
  } catch (error) {
    const transient =
      error.message === "fetch failed" || [429, 500, 502, 503].includes(error.status);
    if (!transient || signal?.aborted) throw error;
    await waitForRetry(error, 800, signal);
    data = await once();
  }
  if (typeof data?.text !== "string") throw new Error("语音转写返回格式异常。");
  return transcriptionResult(data, model, started, audioBase64);
}

/** Standard /embeddings client, for every kind of service that has one. */
export async function compatEmbed({ baseUrl, key, model, inputs, signal, local = false }) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await (local ? localFetch : fetch)(`${cleanBase}/embeddings`, {
    method: "POST",
    headers,
    ...(isLocalUrl(cleanBase) ? { redirect: "error" } : {}),
    body: JSON.stringify({
      model,
      input: inputs,
      ...(/text-embedding-3/i.test(model) ? { dimensions: 512 } : {}),
    }),
    signal: AbortSignal.any([
      signal || new AbortController().signal,
      AbortSignal.timeout(15_000),
    ]),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error)
    throw new Error(result.error?.message || "语义索引不可用");
  const list = Array.isArray(result.data) ? result.data : null;
  if (!list || list.length !== inputs.length) throw new Error("语义索引不可用");
  const ordered = new Array(inputs.length);
  let dims = 0;
  for (const item of list) {
    const idx = item?.index;
    const vec = item?.embedding;
    if (
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= inputs.length ||
      ordered[idx] !== undefined ||
      !Array.isArray(vec) ||
      !vec.length ||
      vec.some((v) => !Number.isFinite(v)) ||
      (dims && vec.length !== dims)
    ) {
      throw new Error("语义索引不可用");
    }
    dims = vec.length;
    ordered[idx] = vec;
  }
  return ordered;
}
