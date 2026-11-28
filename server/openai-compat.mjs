// Standard OpenAI-compatible cloud endpoints (OpenAI, Groq, DeepSeek,
// SiliconFlow, custom proxies, etc.). Model IDs look like "custom/gpt-4o-mini".
import { readSSE } from "../src/lib/stream-events.mjs";
import { customKey, settings } from "./config.mjs";
import { fail } from "./errors.mjs";
import { parsePacket } from "./openrouter.mjs";

export const isCustomModel = (model) =>
  typeof model === "string" && model.startsWith("custom/");
export const stripCustomPrefix = (model) => model.slice("custom/".length);
const base = () => settings({ raw: true }).customBaseUrl.replace(/\/+$/, "");

const VISION =
  /gpt-4o|gpt-4\.1|gpt-5|claude|gemini|vl|vision|pixtral|llava|minicpm-v|qwen.*vl|internvl|glm-4v/i;
const STT_HINT = /whisper|transcribe|asr|sensevoice|parakeet|speech/i;
export const customVision = (model) =>
  VISION.test(isCustomModel(model) ? stripCustomPrefix(model) : model);

/** Models offered by the configured custom OpenAI-compatible endpoint. */
export async function customModels() {
  const url = base();
  const key = customKey();
  if (!url || !key) return { chat: [], stt: [] };
  const response = await fetch(`${url}/models`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error(`自定义接口返回 ${response.status}`);
  const data = await response.json();
  const list = (data.data ?? data.models ?? [])
    .map((m) => m.id ?? m.name ?? m.model)
    .filter(Boolean)
    .map((id) => ({
      id: `custom/${id}`,
      name: `自定义 · ${id}`,
      provider: "custom",
      vision: customVision(id),
      reasoning: "none",
    }));
  return {
    chat: list,
    stt: list.filter((m) => STT_HINT.test(m.id)),
  };
}

/**
 * Streams a chat completion from a standard OpenAI-compatible endpoint.
 * Retries once without stream_options if the endpoint rejects it.
 */
export async function customChatStream({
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
  const url = base();
  const key = customKey();
  if (!url || !key)
    throw fail("config", "尚未配置自定义接口地址或 API Key，请在设置 → 密钥与服务中填写。");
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
    fetch(`${url}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(timeoutMs ?? 60_000),
      ]),
      body: JSON.stringify({
        model: stripCustomPrefix(model),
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
      const error = new Error(
        `自定义接口返回 400：${errText.slice(0, 220) || "请求参数不被支持"}`,
      );
      error.status = 400;
      throw error;
    }
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const msg = body.error?.message ?? body.message ?? "请求失败";
    const error = new Error(`自定义接口返回 ${response.status}：${String(msg).slice(0, 220)}`);
    error.status = response.status;
    throw error;
  }
  if (!response.body) throw new Error("自定义接口没有返回数据流。");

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
    if (packet.error) throw new Error(packet.error.message || "自定义接口数据流中断。");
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
export async function customTranscribe(audioBase64, model, signal, language, hint) {
  const url = base();
  const key = customKey();
  if (!url || !key)
    throw fail("config", "尚未配置自定义接口地址或 API Key，请在设置 → 密钥与服务中填写。");
  const started = performance.now();
  const bytes = Buffer.from(audioBase64, "base64");
  const once = async () => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
    form.append("model", stripCustomPrefix(model));
    if (language) form.append("language", language);
    if (hint) form.append("prompt", hint.slice(0, 800));
    form.append("temperature", "0");
    const response = await fetch(`${url}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(25_000),
      ]),
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(
        `自定义语音识别返回 ${response.status}：${String(data.error?.message || "请求失败").slice(0, 220)}`,
      );
      err.status = response.status;
      throw err;
    }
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

/** Standard /embeddings client for OpenRouter, custom OpenAI-compatible, or local Ollama. */
export async function compatEmbed({ baseUrl, key, model, inputs, signal }) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${cleanBase}/embeddings`, {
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
