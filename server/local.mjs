// Model servers on this computer or the local network (Ollama, LM Studio,
// llama.cpp server…) through their OpenAI-compatible API. Every call takes
// the service it goes to ({ baseUrl, key? }).
import { readSSE } from "../src/lib/stream-events.mjs";
import { isLocalUrl, namedChat, namedEmbed, namedStt, namedVision } from "../src/lib/providers.mjs";
import { fail } from "./errors.mjs";
import { parsePacket } from "./openrouter.mjs";

export { isLocalUrl };
const base = (provider) => String(provider.baseUrl ?? "").replace(/\/+$/, "");
const auth = (provider) => (provider.key ? { Authorization: `Bearer ${provider.key}` } : {});
export const localVision = (model) => namedVision(model, "local");

/** Models the local server offers; [] when its address is not a local one. */
export async function localModels(provider) {
  if (!isLocalUrl(base(provider))) return [];
  const response = await fetch(`${base(provider)}/models`, { headers: auth(provider), redirect: "error", signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`本机模型服务返回 ${response.status}`);
  const data = await response.json();
  return (data.data ?? data.models ?? [])
    .map((m) => m.id ?? m.name ?? m.model)
    .filter(Boolean)
    .map((id) => ({
      id,
      name: id,
      input: 0,
      output: 0,
      chat: namedChat(id),
      vision: localVision(id),
      stt: namedStt(id),
      embed: namedEmbed(id),
      reasoning: "none",
    }));
}

/**
 * Streams a chat completion from the local server. Same options and result
 * as chatStream in openrouter.mjs; usage is free.
 */
export async function localStream({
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
  if (!isLocalUrl(base(provider))) throw fail("config", "本机模型地址必须是本机或局域网地址。");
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
    response = await fetch(`${base(provider)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth(provider) },
      redirect: "error",
      signal: AbortSignal.any([
        signal || new AbortController().signal,
        // Local models load into memory on first use.
        AbortSignal.timeout(timeoutMs ?? 180_000),
      ]),
      body: JSON.stringify({
        model,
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
    throw fail("network", `连不上本机模型服务（${base(provider)}）。请先启动 Ollama 或 LM Studio。`);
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
    finishReason = null,
    ended = false;
  for await (const line of readSSE(response.body)) {
    if (line === "[DONE]") {
      ended = true;
      break;
    }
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
  if (finishReason === "length") {
    const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
    error.code = "OUTPUT_LIMIT";
    throw error;
  }
  if (finishReason === "content_filter" || finishReason === "refusal")
    throw new Error("本机模型拒绝生成此内容。");
  if (!ended && !finishReason)
    throw new Error("连接提前断开，内容可能不完整，请重试。");
  if (!text.trim()) throw new Error("本机模型返回了空内容。");
  return {
    text,
    firstTokenMs,
    totalMs: Math.round(performance.now() - started),
    model,
    usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
  };
}
