// Models running on this computer (Ollama, LM Studio, llama.cpp server…)
// through their OpenAI-compatible API. Model IDs look like "local/qwen3:8b".
import { readSSE } from "../src/lib/stream-events.mjs";
import { settings } from "./config.mjs";
import { fail } from "./errors.mjs";
import { parsePacket } from "./openrouter.mjs";

export const isLocalModel = (model) => typeof model === "string" && model.startsWith("local/");
const nameOf = (model) => model.slice("local/".length);
const base = () => settings({ raw: true }).localBaseUrl.replace(/\/+$/, "");

// Only addresses on this computer or the local network count as local.
export function isLocalUrl(url) {
  try {
    const { hostname, protocol } = new URL(url);
    return (
      /^https?:$/.test(protocol) &&
      (hostname === "localhost" ||
        hostname === "[::1]" ||
        /^127\./.test(hostname) ||
        /^10\./.test(hostname) ||
        /^192\.168\./.test(hostname) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(hostname))
    );
  } catch {
    return false;
  }
}

// Names of models that read images, by family.
const VISION = /llava|vision|-vl|vl:|qwen2\.5vl|qwen3-vl|gemma3|minicpm-v|moondream|bakllava|pixtral|mistral-small3\.[12]|llama3\.2-vision|granite3\.2-vision/i;
export const localVision = (model) => VISION.test(model);

/** Models the local server offers, as catalog entries; [] when it is not running. */
export async function localModels() {
  if (!isLocalUrl(base())) return [];
  const response = await fetch(`${base()}/models`, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`本机模型服务返回 ${response.status}`);
  const data = await response.json();
  return (data.data ?? data.models ?? [])
    .map((m) => m.id ?? m.name ?? m.model)
    .filter(Boolean)
    .map((id) => ({
      id: `local/${id}`,
      name: `本机 · ${id}`,
      provider: "local",
      input: 0,
      output: 0,
      vision: localVision(id),
      reasoning: "none",
    }));
}

/**
 * Streams a chat completion from the local server. Same options and result
 * as chatStream in openrouter.mjs; usage is free.
 */
export async function localStream({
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
  if (!isLocalUrl(base())) throw fail("config", "本机模型地址必须是本机或局域网地址。");
  const started = performance.now();
  const content = parts
    ? parts.map((p) =>
        p.type === "image"
          ? { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }
          : { type: "text", text: p.text },
      )
    : user;
  let response;
  try {
    response = await fetch(`${base()}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        // Local models load into memory on first use.
        AbortSignal.timeout(timeoutMs ?? 180_000),
      ]),
      body: JSON.stringify({
        model: nameOf(model),
        stream: true,
        temperature: 0,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: system },
          { role: "user", content },
        ],
        ...(extra.response_format ? { response_format: extra.response_format } : {}),
      }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw fail("network", `连不上本机模型服务（${base()}）。请先启动 Ollama 或 LM Studio。`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(
      `本机模型服务返回 ${response.status}：${String(body.error?.message ?? body.error ?? "请求失败").slice(0, 200)}`,
    );
    error.status = response.status;
    throw error;
  }
  let text = "",
    firstTokenMs = null,
    finishReason = null;
  for await (const line of readSSE(response.body)) {
    if (line === "[DONE]") break;
    const packet = parsePacket(line);
    if (packet.error) throw new Error(packet.error.message || "本机模型出错。");
    const choice = packet.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const delta = choice?.delta?.content;
    if (typeof delta === "string" && delta) {
      firstTokenMs ??= Math.round(performance.now() - started);
      text += delta;
      await onDelta?.(delta, { firstTokenMs, model });
    }
  }
  if (!text.trim()) throw new Error("本机模型返回了空内容。");
  if (finishReason === "length") {
    const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
    error.code = "OUTPUT_LIMIT";
    throw error;
  }
  return {
    text,
    firstTokenMs,
    totalMs: Math.round(performance.now() - started),
    model,
    usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
  };
}
