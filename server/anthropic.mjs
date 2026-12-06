// Claude through the Anthropic API (official SDK). Every call takes the
// service it goes to ({ key, baseUrl? }); an empty address is the SDK's own.
import Anthropic from "@anthropic-ai/sdk";
import { fail } from "./errors.mjs";

let client = null,
  clientOf = "";
function sdk(provider) {
  if (!provider.key)
    throw fail("config", "尚未配置 Anthropic API Key，请在设置 → AI 服务中填写。");
  const signature = `${provider.key}\n${provider.baseUrl ?? ""}`;
  if (!client || clientOf !== signature) {
    client = new Anthropic({ apiKey: provider.key, maxRetries: 1, ...(provider.baseUrl ? { baseURL: provider.baseUrl } : {}) });
    clientOf = signature;
  }
  return client;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const HEADROOM = { low: 2048, medium: 4096, high: 8192, xhigh: 16384, max: 16384 };
/** @type {Map<string, { vision: boolean, adaptive: boolean, efforts: string[], maxTokens: number }>} */
const caps = new Map();
const capabilityKey = (provider, model) => `${provider.baseUrl ?? ""}\n${model}`;
function readCaps(model) {
  const c = model.capabilities;
  return {
    vision: c?.image_input?.supported ?? true,
    adaptive: !!c?.thinking?.types?.adaptive?.supported,
    efforts: c?.effort?.supported
      ? EFFORTS.filter((e) => c.effort[e]?.supported)
      : [],
    maxTokens: model.max_tokens ?? 32_000,
  };
}
async function capsFor(provider, model) {
  const key = capabilityKey(provider, model);
  if (!caps.has(key))
    try {
      caps.set(key, readCaps(await sdk(provider).models.retrieve(model)));
    } catch (error) {
      throw friendly(error);
    }
  return caps.get(key);
}
export const directVision = (provider, model) => caps.get(capabilityKey(provider, model))?.vision;

/** Claude models available to this key, for the model picker. */
export async function anthropicModels(provider, signal) {
  if (!provider.key) return [];
  const out = [];
  try {
    for await (const model of sdk(provider).models.list(undefined, signal ? { signal } : undefined)) {
      signal?.throwIfAborted();
      if (model.lifecycle === "retired") continue;
      const c = readCaps(model);
      caps.set(capabilityKey(provider, model.id), c);
      out.push({
        id: model.id,
        name: model.display_name,
        created: Math.round(Date.parse(model.created_at) / 1000) || undefined,
        context: model.max_input_tokens ?? undefined,
        vision: c.vision,
        reasoning: c.adaptive ? "optional" : "none",
      });
    }
  } catch (error) {
    throw friendly(error);
  }
  return out;
}

const nearest = (effort, supported) => {
  if (supported.includes(effort)) return effort;
  const at = EFFORTS.indexOf(effort);
  return (
    EFFORTS.slice(0, at).reverse().find((e) => supported.includes(e)) ??
    EFFORTS.slice(at + 1).find((e) => supported.includes(e))
  );
};

const toBlock = (p) =>
  p.type === "image"
    ? {
        type: "image",
        source: { type: "base64", media_type: p.mime, data: p.data },
      }
    : {
        type: "text",
        text: p.text,
        ...(p.cache ? { cache_control: { type: "ephemeral" } } : {}),
      };

/** Same contract as chatStream in openrouter.mjs. */
export async function anthropicStream({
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
}) {
  const started = performance.now();
  const c = await capsFor(provider, model);
  // Effort "none" asks for the lowest effort: on models whose thinking cannot
  // be switched off it stays short, elsewhere it is not requested at all.
  const level = c.efforts.length
    ? nearest(effort === "none" ? "low" : effort, c.efforts)
    : undefined;
  const params = {
    model,
    max_tokens: Math.min(
      c.maxTokens,
      maxTokens + (c.adaptive ? (HEADROOM[level] ?? 1024) : 0),
    ),
    system,
    messages: [
      {
        role: "user",
        content: (parts ?? [{ type: "text", text: user }]).map(toBlock),
      },
    ],
    ...(level ? { output_config: { effort: level } } : {}),
    ...(c.adaptive && effort !== "none"
      ? { thinking: { type: "adaptive" } }
      : {}),
  };
  try {
    const stream = sdk(provider).messages.stream(params, {
      signal,
      timeout: timeoutMs ?? (effort === "none" ? 30_000 : 120_000),
    });
    let text = "",
      firstTokenMs = null;
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        firstTokenMs ??= Math.round(performance.now() - started);
        text += event.delta.text;
        await onDelta?.(event.delta.text, { firstTokenMs, model });
      }
    }
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal")
      throw new Error("模型拒绝生成此内容。");
    if (["max_tokens", "model_context_window_exceeded"].includes(message.stop_reason)) {
      const error = new Error("模型输出超过长度限制，已显示的内容可能不完整。");
      error.code = "OUTPUT_LIMIT";
      throw error;
    }
    if (!text.trim()) throw new Error("模型返回了空内容，请更换模型。");
    return {
      text,
      firstTokenMs,
      totalMs: Math.round(performance.now() - started),
      model: message.model,
      usage: message.usage,
    };
  } catch (error) {
    throw friendly(error);
  }
}

function friendly(error) {
  if (error instanceof Anthropic.APIUserAbortError) return error;
  const wrapped = describe(error);
  if (error instanceof Anthropic.APIError || typeof error?.status === "number") wrapped.status = error.status;
  return wrapped;
}
function describe(error) {
  if (error instanceof Anthropic.AuthenticationError)
    return new Error("Anthropic API Key 无效，请在设置 → AI 服务中更新。");
  if (error instanceof Anthropic.PermissionDeniedError)
    return new Error("这个 Anthropic Key 没有权限使用该模型。");
  if (error instanceof Anthropic.NotFoundError)
    return new Error("Anthropic 没有这个模型 ID，请在模型设置中重新选择。");
  if (error instanceof Anthropic.RateLimitError)
    return new Error("Anthropic 暂时限流，请稍后重试或换一个模型。");
  if (error instanceof Anthropic.BadRequestError)
    return new Error(`Anthropic 拒绝了请求：${error.message.slice(0, 200)}`);
  if (error instanceof Anthropic.APIConnectionError)
    return fail("network", "无法连接 Anthropic，请检查网络或代理。");
  if (error instanceof Anthropic.APIError)
    return new Error(
      `Anthropic 返回 ${error.status ?? "错误"}：${error.message.slice(0, 200)}`,
    );
  return error;
}
