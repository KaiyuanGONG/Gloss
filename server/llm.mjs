// One entry point for models. A model is "<service id>::<model id>"; the
// service's kind picks the adapter: OpenRouter, any OpenAI-compatible API,
// the Anthropic SDK, or a local model server.
import { providerKey, providerUsable, settings } from "./config.mjs";
import { fail, redact, withKind } from "./errors.mjs";
import { scheduleProvider, waitForRetry } from "./provider-queue.mjs";
import { localModels, localStream, localVision } from "./local.mjs";
import {
  canRetryOpenRouterBudget,
  chatStream,
  invalidateOpenrouterCatalog,
  modelInfo,
  openrouterCatalog,
  transcribe,
} from "./openrouter.mjs";
import { anthropicModels, anthropicStream, directVision } from "./anthropic.mjs";
import { compatChatStream, compatModels, compatTranscribe } from "./openai-compat.mjs";
import { FALLBACK_STT, sttModelFor } from "../src/lib/languages.mjs";
import { OPENROUTER_MODELS, isLocalUrl, isLoopbackUrl, makeRef, namedVision, parseRef } from "../src/lib/providers.mjs";

const NO_SERVICE_MESSAGE = "还没有能做这件事的 AI 服务。请在 设置 → AI 服务 里添加一个，或给已有的服务选一个模型。";
const PRIVATE_MESSAGE = "本地隐私模式不会调用云端模型。请在 设置 → 隐私 里选择本机模型。";
const LOCAL_ADDRESS_MESSAGE = "本机模型地址必须是本机或局域网地址。";
const loopbackMessage = [
  "隐私模式下，本机模型地址只能使用 127.0.0.1、localhost 或 [::1]。",
  "In privacy mode, use 127.0.0.1, localhost or [::1] for local models.",
].join(" / ");

/**
 * Whether a request may go to this service at all. Every way out to a model
 * service (chat, speech, screens, embeddings, model lists, checks) asks here,
 * so privacy mode restricts local services to loopback. LAN models are
 * available only outside privacy mode.
 * @param {{ kind?: string, baseUrl?: string } | undefined} provider
 * @param {boolean} privacy
 * @param {string} [privateMessage] what to say when privacy mode refuses it
 */
export function guardProvider(provider, privacy, privateMessage = PRIVATE_MESSAGE) {
  if (privacy && provider?.kind !== "local") throw fail("config", privateMessage);
  if (provider?.kind === "local" && !(privacy ? isLoopbackUrl(provider.baseUrl) : isLocalUrl(provider.baseUrl)))
    throw fail("config", privacy ? loopbackMessage : LOCAL_ADDRESS_MESSAGE);
}

// LAN calls also need to stop when the user enables privacy mid-stream.
const onDevice = (provider) => provider.kind === "local" && isLoopbackUrl(provider.baseUrl);
/** guardProvider as a yes or no. */
export function allowed(provider, privacy) {
  try {
    guardProvider(provider, privacy);
    return true;
  } catch {
    return false;
  }
}

/**
 * The service (with its key) and the model a reference points to. Throws,
 * saying what to do, when there is none or privacy mode forbids it.
 */
export function target(ref) {
  const raw = settings({ raw: true });
  const parsed = parseRef(ref);
  const found = parsed && raw.providers.find((p) => p.id === parsed.id);
  // Privacy mode: nothing may reach a cloud service, whatever asked for it.
  if (raw.privacy && !found) throw fail("config", PRIVATE_MESSAGE);
  if (found) guardProvider(found, raw.privacy);
  if (!parsed) throw fail("config", NO_SERVICE_MESSAGE);
  if (!found)
    throw fail("config", `模型 ${parsed.model} 所属的 AI 服务已经不在了，请在 设置 → AI 服务 里重新选择。`);
  if (found.inviteExpiresAt && Date.parse(found.inviteExpiresAt) <= Date.now())
    throw fail("config", "七天邀请已到期。请在 AI 服务里使用新邀请码或选择自己的服务。");
  return { provider: { ...found, key: providerKey(found.id, found) }, model: parsed.model };
}
/** The kind of service a reference goes to, or undefined. */
export function kindOf(ref) {
  const parsed = parseRef(ref);
  return parsed ? settings({ raw: true }).providers.find((p) => p.id === parsed.id)?.kind : undefined;
}

// Keep the destination of an in-progress request stable across retrieval,
// queueing and retries. A newly redeemed invitation may reuse a provider id.
export function captureChatRoute(ref, raw = settings({ raw: true })) {
  const parsed = parseRef(ref);
  const before = parsed && raw.providers.find(p => p.id === parsed.id);
  const key = before && providerKey(before.id, before);
  return ({ provider, model }) => {
    if (!before || provider.id !== before.id || provider.baseUrl !== before.baseUrl ||
        provider.kind !== before.kind || model !== parsed.model || provider.key !== key ||
        settings({ raw: true }).inviteService !== raw.inviteService)
      throw fail("config", "AI 服务已切换，请重试。");
  };
}

// "claude-sonnet-5-5" is listed on OpenRouter as "anthropic/claude-sonnet-5.5".
const openrouterTwin = (id) =>
  `anthropic/${id.replace(/-\d{8}$/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2")}`;

/** USD per million tokens, when known (from an OpenRouter catalog). */
function priceOf(kind, model) {
  const info = modelInfo(kind === "anthropic" ? openrouterTwin(model) : model);
  return info ? { input: info.input, output: info.output } : null;
}

/**
 * Token counts and cost in one shape for every service. OpenRouter reports
 * the charged cost; for the Anthropic API it is estimated from list prices.
 */
export function summarizeUsage(kind, model, usage) {
  if (!usage) return undefined;
  if (kind === "anthropic") {
    const read = usage.cache_read_input_tokens ?? 0,
      write = usage.cache_creation_input_tokens ?? 0;
    const input = (usage.input_tokens ?? 0) + read + write;
    const price = priceOf(kind, model);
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
// A call fails when the model stalls, not while a long answer is still
// arriving. With the fastest effort (no thinking before the first words) the
// first words must come within FIRST_WORDS_MS; once streaming, no gap may last
// STALL_MS. The provider's own limit stays the cap on the whole call.
export const FIRST_WORDS_MS = 25_000, STALL_MS = 30_000, FAST_CAP_MS = 90_000;

function stallWatch(options, local) {
  const effort = options.effort ?? "none";
  const controller = new AbortController();
  let timer;
  const arm = (ms, stalled) => {
    clearTimeout(timer);
    if (ms) timer = setTimeout(() => controller.abort(Object.assign(
      new DOMException("The model stopped responding.", "TimeoutError"), { stalled })), ms);
  };
  arm(options.firstTokenMs ?? (!local && effort === "none" ? FIRST_WORDS_MS : 0), "first");
  return {
    signal: controller.signal,
    delta: () => arm(options.stallMs ?? STALL_MS, "gap"),
    stop: () => clearTimeout(timer),
  };
}
const STREAMS = { openrouter: chatStream, openai: compatChatStream, anthropic: anthropicStream, local: localStream };
const activeCloud = new Set();
let resourceAbort = new AbortController();

// Check at the network boundary, after any asynchronous cache lookup. Keep the
// signal live until response bodies finish streaming, including model downloads.
export async function fetchCloudResource(url, init = {}) {
  if (settings({ raw: true }).privacy) throw fail("config", PRIVATE_MESSAGE);
  const signal = init.signal ? AbortSignal.any([resourceAbort.signal, init.signal]) : resourceAbort.signal;
  return fetch(url, { ...init, signal });
}

/** Registers an abort controller for a cloud request so privacy mode cancels it immediately. */
export function registerCloudAbort(signal) {
  const controller = new AbortController();
  activeCloud.add(controller);
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    release: () => activeCloud.delete(controller),
  };
}

/** Cancels all in-flight cloud model requests (e.g. when switching to privacy mode). */
export function abortCloudRequests() {
  resourceAbort.abort(fail("config", PRIVATE_MESSAGE));
  resourceAbort = new AbortController();
  for (const controller of activeCloud) controller.abort(fail("config", PRIVATE_MESSAGE));
  activeCloud.clear();
}

/**
 * Streams a chat completion; `model` is a reference, the other options are
 * those of chatStream in openrouter.mjs. Retries once when the provider is
 * busy and nothing has been streamed yet.
 */
export async function chat({ checkRoute, ...options }) {
  const id = parseRef(options.model)?.id ?? "";
  const verify = checkRoute ?? captureChatRoute(options.model);
  const queued = performance.now();
  return scheduleProvider(id, options.priority ?? "live", options.signal, () =>
    runChat(options, Math.round(performance.now() - queued), verify));
}

async function runChat(options, queueMs, verify) {
  const { provider, model } = target(options.model);
  verify({ provider, model });
  const call = STREAMS[provider.kind];
  const cloud = onDevice(provider) ? null : registerCloudAbort(options.signal);
  const combinedSignal = cloud ? cloud.signal : options.signal;
  let streamed = false;
  let watch;
  /** One attempt, watched for stalls; a stall fails as a TimeoutError whatever the provider client makes of the abort. */
  const attempt = async (stream, provider, model) => {
    const effort = options.effort ?? "none";
    watch = stallWatch(options, provider.kind === "local");
    try {
      return await stream({
        ...options,
        signal: combinedSignal ? AbortSignal.any([combinedSignal, watch.signal]) : watch.signal,
        // The provider's short default for the fastest effort would cut off a long answer still streaming.
        timeoutMs: options.timeoutMs ?? (effort === "none" && provider.kind !== "local" ? FAST_CAP_MS : undefined),
        provider,
        model,
        onDelta: (delta, info) => {
          streamed = true;
          watch.delta();
          return options.onDelta?.(delta, { ...info, firstTokenMs: info.firstTokenMs + queueMs });
        },
      });
    } catch (error) {
      throw watch.signal.aborted && !combinedSignal?.aborted ? watch.signal.reason : error;
    } finally {
      watch.stop();
    }
  };
  let result;
  try {
    try {
      result = await attempt(call, provider, model);
    } catch (error) {
      // No first words in time: usually a stuck connection or a busy route, worth one fresh try.
      const silent = error?.name === "TimeoutError" && error.stalled === "first";
      const inviteLimit = error.code === "INVITE_RATE_LIMITED" || /^INVITE_.*QUOTA_EXHAUSTED$/.test(error.code ?? "");
      const retryable = silent || (!inviteLimit && (RETRY.has(error.status) || canRetryOpenRouterBudget(error)));
      if (options.retry === false || streamed || !retryable || combinedSignal?.aborted) throw error;
      if (!silent) await waitForRetry(error, 1500, combinedSignal);
      combinedSignal?.throwIfAborted();
      const fresh = target(options.model);
      verify(fresh);
      result = await attempt(STREAMS[fresh.provider.kind], fresh.provider, fresh.model);
    }
  } catch (error) {
    // Whatever a model call fails with and does not explain is the provider's.
    throw withKind(error, "provider");
  } finally {
    cloud?.release();
  }
  return { ...result, queueMs, firstTokenMs: result.firstTokenMs == null ? result.firstTokenMs : result.firstTokenMs + queueMs,
    totalMs: result.totalMs + queueMs, usage: summarizeUsage(provider.kind, model, result.usage) };
}

/**
 * The speech model a meeting in `meetingLang` is heard by. On OpenRouter a
 * model that only hears European languages gives way to one that hears all.
 */
export function sttTarget(ref, meetingLang) {
  const { provider, model } = target(ref);
  return { provider, model: provider.kind === "openrouter" && !provider.inviteExpiresAt ? sttModelFor(meetingLang, model) : model };
}

export async function transcribeAudio(audioBase64, ref, signal, language, hint, meetingLang = language, languages) {
  try {
    const queued = sttTarget(ref, meetingLang);
    // Qwen can hit OpenRouter's in-flight budget on the second audio upload.
    const serial = queued.provider.kind === "openrouter" && !queued.provider.inviteExpiresAt &&
      queued.model === FALLBACK_STT;
    return await scheduleProvider(queued.provider.id, "live", signal, async () => {
      // Recheck the live settings after waiting, including privacy and keys.
      const { provider, model } = sttTarget(ref, meetingLang);
      if (provider.kind === "anthropic")
        throw fail("config", `「${provider.name}」不提供语音识别。请在 设置 → AI 服务 里给「听写」换一个服务。`);
      const recognize = provider.kind === "openrouter" ? transcribe : compatTranscribe;
      const cloud = onDevice(provider) ? null : registerCloudAbort(signal);
      const combinedSignal = cloud ? cloud.signal : signal;
      try {
        const result = await recognize(provider, audioBase64, model, combinedSignal, language, hint, languages);
        return provider.kind === "local" ? { ...result, local: true } : result;
      } finally {
        cloud?.release();
      }
    }, { serial });
  } catch (error) {
    throw withKind(error, "provider");
  }
}

const VISION_NAMES =
  /gemini|claude|gpt-4\.1|gpt-4o|gpt-[56]|qwen.*vl|llama-4|grok-4|pixtral|mistral-(small|medium|large)/i;
/** Whether a screenshot can be sent to this model. */
export function supportsVision(ref) {
  const parsed = parseRef(ref);
  const provider = parsed && settings({ raw: true }).providers.find((p) => p.id === parsed.id);
  if (!provider) return false;
  const { model } = parsed;
  // The model the user set for reading screens is taken at their word.
  if (provider.defaults?.vision === model) return true;
  if (provider.inviteExpiresAt) return false;
  if (provider.kind === "local") return localVision(model);
  if (provider.kind === "openai") return namedVision(model);
  return (
    (provider.kind === "anthropic" ? directVision(provider, model) : modelInfo(model)?.vision) ?? VISION_NAMES.test(model)
  );
}

// Model lists of services that have no cache of their own, by service id.
const lists = new Map();
/** Drops cached model lists after services, keys or addresses change. */
export function invalidateCatalog() {
  lists.clear();
  invalidateOpenrouterCatalog();
}

/** What one service offers: { chat, stt, embed } with bare model IDs. */
async function serviceModels(provider) {
  const cloud = provider.kind === "local" ? null : registerCloudAbort();
  const signal = cloud?.signal;
  try {
    if (provider.kind === "openrouter") {
      const catalog = await openrouterCatalog(provider, signal);
      return {
        at: catalog.at,
        chat: catalog.chat,
        stt: catalog.stt,
        embed: provider.inviteExpiresAt ? [] : [{ id: OPENROUTER_MODELS.embed, name: OPENROUTER_MODELS.embed }],
      };
    }
    if (provider.kind === "anthropic") {
      if (!lists.has(provider.id)) lists.set(provider.id, await anthropicModels(provider, signal));
      const models = lists.get(provider.id).map((m) => ({ ...m, ...priceOf("anthropic", m.id) }));
      return { chat: models, stt: [], embed: [] };
    }
    let models;
    if (provider.kind === "local") models = await localModels(provider);
    else {
      if (!lists.has(provider.id)) lists.set(provider.id, await compatModels(provider, signal));
      models = lists.get(provider.id);
    }
    return {
      chat: models.filter((m) => m.chat),
      stt: models.filter((m) => m.stt),
      embed: models.filter((m) => m.embed),
    };
  } finally {
    cloud?.release();
  }
}

/**
 * Every model the configured services offer, as references, with the service
 * each belongs to. A service that cannot be reached is reported in
 * `services` and still lists the models set as its defaults.
 */
export async function modelCatalog() {
  const raw = settings({ raw: true });
  // Privacy mode stays offline: never touch cloud catalogs.
  const providers = raw.providers
    .filter((p) => allowed(p, raw.privacy))
    .map((p) => ({ ...p, key: providerKey(p.id, p) }));
  const loaded = await Promise.allSettled(
    providers.map((p) => (providerUsable(p) ? serviceModels(p) : Promise.resolve({ chat: [], stt: [], embed: [] }))),
  );
  const out = { at: Date.now(), chat: [], stt: [], embed: [], services: [], privacy: raw.privacy };
  providers.forEach((provider, i) => {
    const result = loaded[i];
    const models = result.status === "fulfilled" ? result.value : { chat: [], stt: [], embed: [] };
    if (models.at) out.at = models.at;
    const tag = (m) => ({ ...m, id: makeRef(provider.id, m.id), service: provider.id, serviceName: provider.name, kind: provider.kind });
    const withDefault = (list, slot, extra = {}) => {
      const id = provider.defaults?.[slot];
      return id && !list.some((m) => m.id === id) ? [...list, { id, name: id, ...extra }] : list;
    };
    const chat = withDefault(withDefault(models.chat, "chat"), "vision", { vision: true });
    out.chat.push(...chat.map(tag));
    out.stt.push(...withDefault(models.stt, "stt").map(tag));
    out.embed.push(...withDefault(models.embed, "embed").map(tag));
    out.services.push({
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      usable: providerUsable(provider),
      count: models.chat.length + models.stt.length,
      // A service without a model list is not an error; its models are typed in.
      ...(result.status === "rejected" && result.reason?.status !== 404 ? { error: redact(result.reason.message) } : {}),
    });
  });
  return out;
}
