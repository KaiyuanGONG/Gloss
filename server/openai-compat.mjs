// OpenAI-compatible services (OpenAI, DeepSeek, SiliconFlow, Groq, relays…):
// only standard OpenAI fields, speech as multipart/form-data. Every call
// takes the service it goes to ({ name, baseUrl, key }).
import { readSSE } from "../src/lib/stream-events.mjs";
import { namedChat, namedEmbed, namedStt, namedVision } from "../src/lib/providers.mjs";
import { fail } from "./errors.mjs";
import { parsePacket } from "./openrouter.mjs";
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
export async function compatModels(provider) {
  ready(provider);
  const response = await fetchFor(provider)(`${base(provider)}/models`, {
    headers: auth(provider),
    signal: AbortSignal.timeout(8000),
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

/**
 * Streams a chat completion from a standard OpenAI-compatible endpoint.
 * Retries once without stream_options if the endpoint rejects it.
 */
export async function compatChatStream({
  provider,
  model,
  system,
  user,
  parts,
  maxTokens = 512,
  timeoutMs,
  signal,
  onDelta,
  extra = {},
}) {
  ready(provider);
  const url = base(provider);
  const started = performance.now();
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
  const call = async (withStreamOptions) =>
    fetchFor(provider)(`${url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth(provider) },
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(timeoutMs ?? 60_000),
      ]),
      body: JSON.stringify({
        model,
        stream: true,
        ...(withStreamOptions ? { stream_options: { include_usage: true } } : {}),
        temperature: 0,
        max_tokens: maxTokens,
        messages,
        ...(extra.response_format ? { response_format: extra.response_format } : {}),
      }),
    });

  let response = await call(true);
  if (response.status === 400) {
    const errText = await response.text().catch(() => "");
    if (/stream_options/i.test(errText)) {
      response = await call(false);
    } else {
      throw refused(provider, 400, errText || "请求参数不被支持");
    }
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw refused(provider, response.status, body.error?.message ?? body.message);
  }
  if (!response.body) throw new Error("模型没有返回数据流。");

  let text = "",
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
    const delta = choice?.delta?.content;
    if (typeof delta === "string" && delta) {
      firstTokenMs ??= Math.round(performance.now() - started);
      text += delta;
      await onDelta?.(delta, { firstTokenMs, model });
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
    model,
    usage,
  };
}

/** Transcribes WAV audio via standard multipart/form-data /audio/transcriptions. */
export async function compatTranscribe(provider, audioBase64, model, signal, language, hint) {
  ready(provider);
  const url = base(provider);
  const started = performance.now();
  const bytes = Buffer.from(audioBase64, "base64");
  const once = async () => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
    form.append("model", model);
    if (language) form.append("language", language);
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
    if (!response.ok) throw refused(provider, response.status, data.error?.message ?? data.message);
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
    await new Promise((resolve) => setTimeout(resolve, 800));
    data = await once();
  }
  return {
    text: String(data.text || "").trim(),
    totalMs: Math.round(performance.now() - started),
    model,
  };
}

/** Standard /embeddings client, for every kind of service that has one. */
export async function compatEmbed({ baseUrl, key, model, inputs, signal, local = false }) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await (local ? localFetch : fetch)(`${cleanBase}/embeddings`, {
    method: "POST",
    headers,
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
  return (result.data ?? []).sort((a, b) => a.index - b.index).map((x) => x.embedding);
}
