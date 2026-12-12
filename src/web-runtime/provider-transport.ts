import { appendSpeechLanguages, languageHints } from "../../server/transcription-languages.mjs";
import { claudeThinking } from "../../server/invite-deep-answer.mjs";
import { readSSE } from "../lib/stream-events.mjs";
import { createInviteFetch, rateLimitMessage, retrySeconds } from "../lib/invite-rate-limit.mjs";
import { geminiNoThinkingEffort, namedChat, namedEmbed, namedStt, namedVision } from "../lib/providers.mjs";
import type { AiConfig, Effort, ModelOption, Usage } from "../lib/ai.ts";
import { configError, fields, localize, ProviderError, str, type SavedProvider } from "./provider-settings.ts";

type MessagePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string | MessagePart[] };
export type ChatOptions = {
  signal?: AbortSignal;
  purpose?: "answer" | "deep" | "background" | "translate" | "screen" | "minutes" | "notes" | "other";
  effort?: Effort;
  maxTokens?: number;
  temperature?: number;
  lang?: string;
  model?: string;
  expectedRef?: string;
  expectedScreenMode?: AiConfig["screenMode"];
  firstTokenMs?: number;
  stallMs?: number;
  timeoutMs?: number;
  retry?: boolean;
  onUsage?: (usage: Usage) => void;
};
export type SpeechOptions = {
  signal?: AbortSignal;
  model?: string;
  language?: string;
  languages?: string[];
  meetingLang?: string;
  prompt?: string;
  lang?: string;
};
export type ModelRecord = Omit<ModelOption, "service" | "serviceName" | "kind"> & {
  chat?: boolean;
  stt?: boolean;
  embed?: boolean;
};
export type Target = { provider: SavedProvider; key: string };
export type Send = (url: string, init?: RequestInit, lang?: string, timeout?: number) => Promise<Response>;
const authCode = (status: number) => status === 401 || status === 403;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const THINKING_TOKENS = { none: 0, low: 2048, medium: 4096, high: 8192 };
export const FIRST_WORDS_MS = 25_000, STALL_MS = 30_000, FAST_CAP_MS = 90_000;

function stallWatch(opts: ChatOptions, local: boolean) {
  const effort = opts.effort ?? "none";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, stalled: "first" | "gap") => {
    clearTimeout(timer);
    if (ms) timer = setTimeout(() => controller.abort(Object.assign(
      new DOMException("The model stopped responding.", "TimeoutError"), { stalled })), ms);
  };
  arm(opts.firstTokenMs ?? (!local && effort === "none" ? FIRST_WORDS_MS : 0), "first");
  return {
    signal: controller.signal,
    delta: () => arm(opts.stallMs ?? STALL_MS, "gap"),
    stop: () => clearTimeout(timer),
  };
}

function stallError(stalled: "first" | "gap", lang?: string) {
  return stalled === "first"
    ? new ProviderError(localize(lang,
      "模型 25 秒内没有开始回答，自动重试一次后仍无响应。请稍后再试，或在模型设置中切换。",
      "The model did not start answering within 25 seconds, even after one automatic retry. Try again later or choose another model in Settings."),
      "provider", 504, "STALL_FIRST")
    : new ProviderError(localize(lang,
      "模型回答到一半停住了，请重试。",
      "The model stopped partway through its answer. Please try again."),
      "provider", 504, "STALL_GAP");
}

// Keep only a recognized compatibility hint, never a provider's raw error text.
const rejectedParameter = new WeakMap<ProviderError, "languages" | "effort">();

export function outbound(fetcher: typeof fetch): Send {
  const send = createInviteFetch();
  return async (url, init = {}, lang, timeout = 30_000) => {
    const timer = AbortSignal.timeout(timeout);
    const signal = init.signal ? AbortSignal.any([init.signal, timer]) : timer;
    let response: Response;
    try {
      response = await send(fetcher, url, { ...init, signal, mode: "cors", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    } catch (error) {
      if (init.signal?.aborted) throw init.signal.reason;
      if (timer.aborted || (error instanceof Error && error.name === "TimeoutError"))
        throw new ProviderError(localize(lang, "连接服务超时，请重试。", "The service timed out. Please try again."), "network", 504);
      if (error instanceof TypeError)
        throw new ProviderError(localize(lang,
          "浏览器无法直连接口。该接口可能不支持浏览器跨域访问（CORS），或网络不可用。可改用 OpenRouter 或 Gloss 桌面／本机版。",
          "The browser could not connect. This API may block browser cross-origin access (CORS), or the network may be unavailable. Try OpenRouter or the Gloss desktop/local app."), "network", 502);
      throw new ProviderError(localize(lang, "连不上服务，请检查网络。", "Cannot reach the service. Check your connection."), "network", 502);
    }
    if (!response.ok) {
      // The response can contain upstream credentials, including the credentials
      // of the invitation operator. Derive a user-facing error from the status.
      const body = await response.json().catch(() => null);
      const info = fields(fields(Array.isArray(body) ? body[0] : body).error);
      const code = str(info.code);
      if (code === "INVITE_UPSTREAM_BILLING")
        throw new ProviderError(localize(lang, "邀请方的模型服务出现计费问题，请联系邀请方检查服务额度。",
          "The inviter's model service reported a billing problem. Ask the inviter to check its available credit."), "provider", response.status, code);
      if (code === "INVITE_UPSTREAM_ACCESS")
        throw new ProviderError(localize(lang, "邀请网关的模型服务无法使用，请联系邀请方。",
          "The invitation gateway could not access its model service. Please contact the inviter."), "provider", response.status, code);
      const trialQuotaMessages: Record<string, [string, string]> = {
        INVITE_QUOTA_EXHAUSTED: ["这份邀请的试用额度已用完。", "This invitation's trial quota has been used up."],
        INVITE_SPEECH_QUOTA_EXHAUSTED: ["这份邀请的听写额度已用完。", "This invitation's transcription quota has been used up."],
        INVITE_ANSWER_QUOTA_EXHAUSTED: ["这份邀请的普通问答额度已用完。", "This invitation's answer quota has been used up."],
        INVITE_DEEP_QUOTA_EXHAUSTED: ["这份邀请的深度问答额度已用完。", "This invitation's deep-answer quota has been used up."],
        INVITE_SEARCH_QUOTA_EXHAUSTED: ["这份邀请的联网查询额度已用完。", "This invitation's web search quota has been used up."],
      };
      if (Object.hasOwn(trialQuotaMessages, code)) {
        const [zh, en] = trialQuotaMessages[code];
        throw new ProviderError(localize(lang, zh, en), "config", response.status, code);
      }
      const message = authCode(response.status) ? localize(lang, "服务拒绝访问，请检查凭证或邀请是否到期。", "The service denied access. Check the key or whether your invitation expired.")
        : response.status === 429 ? rateLimitMessage(code === "INVITE_RATE_LIMITED", retrySeconds(response, info), lang)
        : localize(lang, `服务请求失败（${response.status}）。`, `The service request failed (${response.status}).`);
      const error = new ProviderError(message, authCode(response.status) ? "config" : "provider", response.status, /^INVITE_[A-Z_]{1,65}$/.test(code) ? code : undefined);
      if (response.status === 429 || response.status === 503) {
        const delay = retrySeconds(response, info);
        if (delay > 0) Object.assign(error, { retryAfterMs: delay * 1000 });
      }
      if (response.status === 400) {
        const param = str(info.param);
        if (["languages", "languages[]"].includes(param) &&
            ["unknown_parameter", "unsupported_parameter", "invalid_parameter", "unsupported_value"].includes(code))
          rejectedParameter.set(error, "languages");
        else if (param === "reasoning_effort" || (!param && (info.status === "INVALID_ARGUMENT" || /reasoning_effort|thinking|INVALID_ARGUMENT/i.test(str(info.message)))))
          rejectedParameter.set(error, "effort");
      }
      throw error;
    }
    return response;
  };
}

export async function responseData(response: Response, lang?: string): Promise<Record<string, unknown>> {
  try {
    const value = await response.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Treat invalid JSON as an invalid response. */ }
  throw new ProviderError(localize(lang, "服务返回了无法读取的数据。", "The service returned an unreadable response."), "provider", 502);
}

const isAnthropic = (target: Target) => target.provider.kind === "anthropic";
const isGateway = (target: Target) => Boolean(target.provider.inviteExpiresAt);
const isRouter = (target: Target) => target.provider.kind === "openrouter";
const apiBase = (target: Target) => {
  const { baseUrl } = target.provider;
  if (!isAnthropic(target)) return baseUrl;
  return !baseUrl ? "https://api.anthropic.com/v1" : /\/v1$/.test(baseUrl) ? baseUrl : baseUrl + "/v1";
};
const auth = (target: Target): Record<string, string> => isAnthropic(target) ? {
  "x-api-key": target.key,
  "anthropic-version": "2023-06-01",
  "anthropic-dangerous-direct-browser-access": "true",
} : target.key ? { Authorization: "Bearer " + target.key } : {};
export function jsonPost(body: unknown, signal?: AbortSignal, headers?: Record<string, string>): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal };
}

function price(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price * 1_000_000 : null;
}

function modelRecord(item: unknown, target: Target, modality?: "transcription"): ModelRecord[] {
  const raw = fields(item);
  if (raw.lifecycle === "retired") return [];
  const id = typeof item === "string" ? item : str(raw.id || raw.name || raw.model);
  if (!id) return [];
  const inputs = fields(raw.architecture).input_modalities;
  const outputs = fields(raw.architecture).output_modalities;
  const parameters = raw.supported_parameters;
  const capabilities = fields(raw.capabilities);
  const image = fields(capabilities.image_input).supported;
  const vision = Array.isArray(inputs) ? inputs.includes("image")
    : isAnthropic(target) ? image !== false : namedVision(id, target.provider.kind);
  const stt = modality === "transcription" || (!isAnthropic(target) && !Array.isArray(outputs) && namedStt(id));
  const embed = !isAnthropic(target) && namedEmbed(id);
  const chat = !stt && !embed && (Array.isArray(outputs) ? outputs.includes("text") : isAnthropic(target) || namedChat(id));
  const reasoning = (Array.isArray(parameters) && parameters.includes("reasoning"))
    || fields(fields(fields(capabilities.thinking).types).adaptive).supported ? "optional" : "none";
  const pricing = fields(raw.pricing);
  return [{ id, name: str(raw.display_name || raw.name) || id, chat, vision, stt, embed, reasoning,
    created: number(raw.created) ?? (Date.parse(str(raw.created_at)) / 1000 || undefined), context: number(raw.context_length ?? raw.max_input_tokens),
    input: price(pricing.prompt), output: price(pricing.completion) }];
}

export async function verifyRouterKey(send: Send, target: Target, signal?: AbortSignal, lang?: string) {
  if (!isRouter(target) || isGateway(target)) return;
  try {
    const response = await send(apiBase(target) + "/key", { headers: auth(target), signal }, lang, 10_000);
    await response.body?.cancel().catch(() => {});
  } catch (error) {
    if (error instanceof ProviderError && (error.status === 404 || error.status === 405)) return;
    throw error;
  }
}

export async function fetchModels(send: Send, target: Target, signal?: AbortSignal, lang?: string, timeout = 10_000) {
  const list = async (modality?: "transcription") => {
    const query = modality ? "?output_modalities=transcription" : "";
    const response = await send(apiBase(target) + "/models" + query, { headers: auth(target), signal }, lang, timeout);
    const raw: unknown = await response.json().catch(() => undefined);
    const { data, models } = fields(raw);
    const items = Array.isArray(raw) ? raw : data ?? models;
    return Array.isArray(items) ? items.flatMap((item) => modelRecord(item, target, modality)) : [];
  };
  if (!isRouter(target)) return list();
  const [chat, speech] = await Promise.allSettled([list(), list("transcription")]);
  // Some OpenRouter-compatible relays only publish a text model list.
  if (chat.status === "rejected") throw chat.reason;
  return [...chat.value, ...(speech.status === "fulfilled" ? speech.value : [])];
}

function anthropicBody(model: string, messages: ChatMessage[], opts: ChatOptions, maxTokens: number) {
  const plain = (content: ChatMessage["content"]) => typeof content === "string" ? content
    : content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const effort = opts.effort ?? "none";
  const thinking = effort === "none" ? {} : claudeThinking(model, effort, maxTokens + THINKING_TOKENS[effort]);
  return {
    model, stream: true, max_tokens: maxTokens + (thinking.thinking ? THINKING_TOKENS[effort] : 0),
    ...thinking,
    system: messages.filter(({ role }) => role === "system").map(({ content }) => plain(content)).join("\n\n"),
    messages: messages.filter(({ role }) => role !== "system").map(({ role, content }) => ({
      role,
      content: typeof content === "string" ? content : content.map((part) => {
        if (part.type === "text") return part;
        const image = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(part.image_url.url);
        if (!image) throw configError(opts.lang, "视觉模型需要有效的图片数据。", "The vision model requires valid image data.");
        return { type: "image", source: { type: "base64", media_type: image[1], data: image[2] } };
      }),
    })),
    ...(thinking.thinking || /^claude-(sonnet|haiku|opus)-5(?:[-.]|$)/.test(model) ? {} : { temperature: opts.temperature ?? 0 }),
  };
}

const isGemini = (target: Target, model: string) => target.provider.kind === "openai"
  && new URL(target.provider.baseUrl).hostname === "generativelanguage.googleapis.com" && /gemini-(?:2\.5|3)/i.test(model);

function openAIBody(target: Target, model: string, messages: ChatMessage[], opts: ChatOptions, maxTokens: number, purpose?: string) {
  const effort = opts.effort ?? "none";
  const gpt5 = /^gpt-5(?:$|[-.])(?!chat)/i.test(model);
  const openAI = target.provider.kind === "openai" && (gpt5 || /^o[134](?:[-.]|$)/i.test(model));
  const gemini = isGemini(target, model);
  const geminiEffort = gemini ? (effort === "none" ? geminiNoThinkingEffort(model) : effort) : effort;
  const reasoning = openAI ? {
    max_completion_tokens: maxTokens + THINKING_TOKENS[effort] + (!gpt5 && effort === "none" ? 1024 : 0),
    ...(effort !== "none" ? { reasoning_effort: effort }
      : gpt5 ? { reasoning_effort: /^gpt-5\.[1-9]/i.test(model) ? "none" : "minimal" } : {}),
  } : {
    max_tokens: maxTokens + (gemini ? THINKING_TOKENS[effort] : 0),
    ...(!gemini || effort === "none" ? { temperature: opts.temperature ?? 0 } : {}),
    ...(gemini ? { reasoning_effort: geminiEffort } : {}),
  };
  return {
    model, stream: true, messages, ...reasoning,
    ...(isRouter(target) ? { reasoning: effort === "none" ? { enabled: false } : { effort, exclude: true } } : {}),
    ...(isRouter(target) && !isGateway(target) ? { usage: { include: true } } : {}),
    ...(isGateway(target) ? { gloss_purpose: purpose, ...(purpose === "deep" ? { gloss_effort: effort, gloss_output_tokens: maxTokens } : {}) } : {}),
  };
}

function publishUsage(raw: unknown, opts: ChatOptions) {
  if (!opts.onUsage || !raw) return;
  const usage = fields(raw);
  const input = number(usage.prompt_tokens) ?? number(usage.input_tokens);
  const output = number(usage.completion_tokens) ?? number(usage.output_tokens);
  const cached = number(fields(usage.prompt_tokens_details).cached_tokens) ?? number(usage.cache_read_input_tokens) ?? 0;
  const cost = number(usage.cost);
  if (input !== undefined || output !== undefined) opts.onUsage({ input: input ?? 0, output: output ?? 0, cached, ...(cost !== undefined ? { cost } : {}) });
}

export async function* chatStream(send: Send, target: Target, model: string, messages: ChatMessage[], opts: ChatOptions, purpose?: string) {
  const maxTokens = Math.max(1, Math.floor(opts.maxTokens ?? 1024));
  const anthropic = isAnthropic(target);
  const local = target.provider.kind === "local";
  const effort = opts.effort ?? "none";
  const capMs = opts.timeoutMs ?? (!local && effort === "none" ? FAST_CAP_MS : 180_000);
  const payload = anthropic ? anthropicBody(model, messages, opts, maxTokens) : openAIBody(target, model, messages, opts, maxTokens, purpose);
  const watch = stallWatch(opts, local);
  const attemptSignal = opts.signal ? AbortSignal.any([opts.signal, watch.signal]) : watch.signal;
  let sse: AsyncGenerator<string> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const post = (body: unknown) => send(apiBase(target) + (anthropic ? "/messages" : "/chat/completions"), jsonPost(body, attemptSignal, auth(target)), opts.lang, capMs);
    const response = await post(payload).catch(error => {
      if (rejectedParameter.get(error) !== "effort" || effort !== "none" || !isGemini(target, model)) throw error;
      attemptSignal.throwIfAborted();
      return post(openAIBody(target, model, messages, { ...opts, effort: "low" }, maxTokens, purpose));
    });
    if (!response.body) throw new ProviderError(localize(opts.lang, "模型未返回内容。", "The model returned no response body."), "provider", 502);
    const type = response.headers.get("Content-Type") ?? "";
    if (type.includes("application/json")) {
      const packet = await responseData(response, opts.lang);
      const first = fields(Array.isArray(packet.choices) ? packet.choices[0] : null);
      const message = fields(first.message);
      const text = anthropic && Array.isArray(packet.content)
        ? packet.content.map(fields).map(({ type, text }) => type === "text" && typeof text === "string" ? text : "").join("")
        : typeof message.content === "string" ? message.content : "";
      if (text) {
        watch.delta();
        yield text;
      }
      publishUsage(packet.usage, opts);
      ensureFinish(str(first.finish_reason || packet.stop_reason), Boolean(text.trim()), true, opts.lang);
      return;
    }
    let finish = "";
    let ended = false;
    let wrote = false;
    let usage: Record<string, unknown> = {};
    sse = readSSE(response.body);
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(attemptSignal.reason);
      if (attemptSignal.aborted) onAbort();
      else attemptSignal.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});
    while (true) {
      attemptSignal.throwIfAborted();
      const { value: data, done } = await Promise.race([sse.next(), aborted]);
      if (done) break;
      attemptSignal.throwIfAborted();
      if (data === "[DONE]") { ended = true; break; }
      let packet: Record<string, unknown>;
      try { packet = fields(JSON.parse(data)); }
      catch { throw new ProviderError(localize(opts.lang, "模型返回了无效的流数据。", "The model returned invalid stream data."), "provider", 502); }
      if (packet.error || packet.type === "error")
        throw new ProviderError(localize(opts.lang, "模型在生成过程中失败，请重试。", "The model failed while generating. Please try again."), "provider", 502);
      const choice = fields(Array.isArray(packet.choices) ? packet.choices[0] : undefined);
      const delta = fields(packet.delta ?? choice.delta);
      const reason = str(delta.stop_reason ?? choice.finish_reason);
      if (reason) finish = reason;
      const text = anthropic && packet.type === "content_block_delta" && delta.type === "text_delta" ? delta.text : delta.content;
      if (typeof text === "string" && text) {
        wrote ||= Boolean(text.trim());
        watch.delta();
        yield text;
      }
      usage = { ...usage, ...fields(fields(packet.message).usage), ...fields(packet.usage) };
      if (packet.type === "message_stop") { ended = true; break; }
    }
    publishUsage(usage, opts);
    ensureFinish(finish, wrote, ended, opts.lang);
  } catch (error) {
    if (watch.signal.aborted && !opts.signal?.aborted) {
      const reason = watch.signal.reason as { stalled?: "first" | "gap" } | undefined;
      throw stallError(reason?.stalled === "gap" ? "gap" : "first", opts.lang);
    }
    throw error;
  } finally {
    if (onAbort) attemptSignal.removeEventListener("abort", onAbort);
    watch.stop();
    if (sse) {
      if (attemptSignal.aborted) void sse.return(undefined).catch(() => {});
      else await sse.return(undefined).catch(() => {});
    }
  }
}

function ensureFinish(reason: string, wrote: boolean, ended: boolean, lang?: string) {
  if (["length", "max_tokens", "context_window", "model_context_window_exceeded"].includes(reason))
    throw new ProviderError(localize(lang, "模型输出达到长度限制。", "The model reached its output limit."), "provider", 502, "OUTPUT_LIMIT");
  if (["error", "aborted", "insufficient_system_resource", "content_filter", "refusal"].includes(reason))
    throw new ProviderError(localize(lang, "模型无法完成生成。", "The model could not finish generating."), "provider", 502);
  if (!ended && !reason)
    throw new ProviderError(localize(lang, "连接提前断开，请重试。", "The stream ended early. Please try again."), "network", 502);
  if (!wrote) throw new ProviderError(localize(lang, "模型返回了空内容。", "The model returned an empty response."), "provider", 502);
}

function base64(bytes: Uint8Array) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return btoa(chunks.join(""));
}

function wavSeconds(bytes: Uint8Array) {
  if (bytes.length < 44 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "RIFF" ||
    new TextDecoder().decode(bytes.subarray(8, 16)) !== "WAVEfmt " ||
    new TextDecoder().decode(bytes.subarray(36, 40)) !== "data") return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteRate = view.getUint32(28, true);
  const size = view.getUint32(40, true);
  if (byteRate && size === bytes.length - 44) return size / byteRate;
}

export async function transcribeAudio(send: Send, target: Target, model: string, audio: Blob, opts: SpeechOptions) {
  const started = performance.now();
  const bytes = new Uint8Array(await audio.arrayBuffer());
  const hints = languageHints(opts.languages);
  const language = hints.length === 1 ? hints[0] : hints.length ? undefined : opts.language;
  let init: RequestInit;
  if (isRouter(target)) {
    init = jsonPost({
      model, input_audio: { data: base64(bytes), format: "wav" }, temperature: 0,
      ...(isGateway(target) && hints.length > 1 ? { languages: hints } : language ? { language } : {}),
      ...(opts.prompt ? { provider: { options: { groq: { prompt: opts.prompt.slice(0, 800) } } } } : {}),
    }, opts.signal, auth(target));
  } else {
    const form = new FormData();
    form.append("file", audio, "audio.wav");
    form.append("model", model);
    appendSpeechLanguages(form, model, language, hints);
    form.append("temperature", "0");
    if (opts.prompt) form.append("prompt", opts.prompt.slice(0, 800));
    init = { method: "POST", headers: auth(target), body: form, signal: opts.signal };
  }
  const post = () => send(apiBase(target) + "/audio/transcriptions", init, opts.lang, 25_000);
  const response = await post().catch(error => {
    if (rejectedParameter.get(error) !== "languages" || !(init.body instanceof FormData) || !init.body.has("languages[]")) throw error;
    opts.signal?.throwIfAborted();
    init.body.delete("languages[]");
    return post();
  });
  const data = await responseData(response, opts.lang);
  if (typeof data.text !== "string")
    throw new ProviderError(localize(opts.lang, "语音转写返回格式异常。", "The transcription response had an invalid format."), "provider", 502);
  const usage = fields(data.usage);
  const totalMs = Math.round(performance.now() - started);
  return { text: data.text.trim(), language: str(data.language) || undefined, model, ms: totalMs, totalMs,
    seconds: number(usage.seconds) ?? number(data.duration) ?? wavSeconds(bytes), cost: number(usage.cost),
    ...(target.provider.kind === "local" ? { local: true } : {}) };
}
