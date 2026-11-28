// One entry point for chat models: Anthropic API IDs ("claude-…") go to the
// official SDK, "local/…" to the local model server, everything else to
// OpenRouter.
import { anthropicKey, apiKey, customKey, settings } from "./config.mjs";
import { fail, withKind } from "./errors.mjs";
import { isLocalModel, localModels, localStream, localVision } from "./local.mjs";
import {
  chatStream,
  invalidateOpenrouterCatalog,
  modelInfo,
  openrouterCatalog,
  transcribe,
} from "./openrouter.mjs";
import {
  anthropicModels,
  anthropicStream,
  directVision,
  isDirectModel,
} from "./anthropic.mjs";
import {
  customChatStream,
  customModels,
  customTranscribe,
  customVision,
  isCustomModel,
} from "./openai-compat.mjs";

export { isCustomModel, isDirectModel };

// "claude-sonnet-5-5" is listed on OpenRouter as "anthropic/claude-sonnet-5.5".
const openrouterTwin = (id) =>
  `anthropic/${id.replace(/-\d{8}$/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2")}`;

/** USD per million tokens, when known. */
function priceOf(model) {
  const info = modelInfo(isDirectModel(model) ? openrouterTwin(model) : model);
  return info ? { input: info.input, output: info.output } : null;
}

/**
 * Token counts and cost in one shape for both providers. OpenRouter reports
 * the charged cost; for the Anthropic API it is estimated from list prices.
 */
export function summarizeUsage(model, usage) {
  if (!usage) return undefined;
  if (isDirectModel(model)) {
    const read = usage.cache_read_input_tokens ?? 0,
      write = usage.cache_creation_input_tokens ?? 0;
    const input = (usage.input_tokens ?? 0) + read + write;
    const price = priceOf(model);
    const cost =
      price?.input != null && price?.output != null
        ? ((usage.input_tokens ?? 0) * price.input +
            write * price.input * 1.25 +
            read * price.input * 0.1 +
            (usage.output_tokens ?? 0) * price.output) /
          1e6
        : undefined;
    return { input, output: usage.output_tokens ?? 0, cached: read, cost, estimated: true };
  }
  return {
    input: usage.prompt_tokens ?? 0,
    output: usage.completion_tokens ?? 0,
    cached: usage.prompt_tokens_details?.cached_tokens ?? 0,
    cost: typeof usage.cost === "number" ? usage.cost : undefined,
  };
}

// Rate limits and overloaded providers are usually gone a moment later.
const RETRY = new Set([429, 500, 502, 503, 529]);

/**
 * Streams a chat completion; same options as chatStream in openrouter.mjs.
 * Retries once when the provider is busy and nothing has been streamed yet.
 */
export async function chat(options) {
  // Privacy mode: nothing may reach a cloud model, whatever asked for it.
  if (settings({ raw: true }).privacy && !isLocalModel(options.model))
    throw fail("config", "本地隐私模式不会调用云端模型。请在 设置 → 隐私 里选择本机模型。");
  const call = isLocalModel(options.model)
    ? localStream
    : isCustomModel(options.model)
      ? customChatStream
      : isDirectModel(options.model)
        ? anthropicStream
        : chatStream;
  let streamed = false;
  const tracked = {
    ...options,
    onDelta: (delta, info) => {
      streamed = true;
      return options.onDelta?.(delta, info);
    },
  };
  let result;
  try {
    try {
      result = await call(tracked);
    } catch (error) {
      if (streamed || !RETRY.has(error.status) || options.signal?.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      options.signal?.throwIfAborted();
      result = await call(tracked);
    }
  } catch (error) {
    // Whatever a model call fails with and does not explain is the provider's.
    throw withKind(error, "provider");
  }
  return { ...result, usage: summarizeUsage(options.model, result.usage) };
}

export async function transcribeAudio(audioBase64, model, signal, language, hint) {
  try {
    if (isCustomModel(model))
      return await customTranscribe(audioBase64, model, signal, language, hint);
    return await transcribe(audioBase64, model, signal, language, hint);
  } catch (error) {
    throw withKind(error, "provider");
  }
}

const VISION_NAMES =
  /gemini|claude|gpt-4\.1|gpt-4o|gpt-5|qwen.*vl|llama-4|grok-4|pixtral|mistral-(small|medium|large)/i;
/** Whether a screenshot can be sent to this model. */
export function supportsVision(model) {
  if (isLocalModel(model)) return localVision(model);
  if (isCustomModel(model)) return customVision(model);
  return (
    (isDirectModel(model) ? directVision(model) : modelInfo(model)?.vision) ??
    VISION_NAMES.test(model)
  );
}

let direct = null;
let customCache = null;
/** Drops cached provider catalogs after keys or URLs change. */
export function invalidateCatalog() {
  direct = null;
  customCache = null;
  invalidateOpenrouterCatalog();
}

export async function modelCatalog() {
  const raw = settings({ raw: true });
  const local = await Promise.allSettled([localModels()]);
  const locals = local[0].status === "fulfilled" ? local[0].value : [];
  const localError = local[0].status === "rejected" ? local[0].reason.message : undefined;
  // Privacy mode stays offline: never touch cloud catalogs.
  if (raw.privacy) {
    return {
      at: Date.now(),
      chat: locals,
      stt: [],
      anthropic: false,
      custom: false,
      privacy: true,
      localError,
    };
  }
  const hasCustom = !!(customKey() && raw.customBaseUrl);
  const wantOpenRouter = !!apiKey() || (!anthropicKey() && !hasCustom);
  const [baseRes, customRes] = await Promise.allSettled([
    wantOpenRouter ? openrouterCatalog() : Promise.resolve({ at: Date.now(), chat: [], stt: [] }),
    hasCustom ? (customCache ?? customModels()) : Promise.resolve({ chat: [], stt: [] }),
  ]);
  if (hasCustom && customRes.status === "fulfilled") customCache = customRes.value;
  let claude = [],
    anthropicError;
  if (anthropicKey()) {
    try {
      direct ??= await anthropicModels();
      claude = direct.map((m) => ({ ...m, ...priceOf(m.id) }));
    } catch (error) {
      anthropicError = error.message;
    }
  }
  const custom = customRes.status === "fulfilled" ? customRes.value : { chat: [], stt: [] };
  const customError = customRes.status === "rejected" ? customRes.reason.message : undefined;
  const cloud = baseRes.status === "fulfilled" ? baseRes.value : { at: Date.now(), chat: [], stt: [] };
  const cloudError = baseRes.status === "rejected" ? baseRes.reason.message : undefined;
  if (
    baseRes.status === "rejected" &&
    !locals.length &&
    !claude.length &&
    !custom.chat.length
  )
    throw baseRes.reason;
  return {
    at: cloud.at,
    chat: [...locals, ...custom.chat, ...claude, ...cloud.chat],
    stt: [...custom.stt, ...cloud.stt],
    anthropic: !!anthropicKey(),
    custom: hasCustom,
    anthropicError,
    customError,
    cloudError,
    localError,
  };
}
