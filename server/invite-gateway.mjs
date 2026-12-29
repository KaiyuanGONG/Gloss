// A standalone service run by the operator. The local meeting server never imports
// the operator's model key, database, or management commands.
import express from "express";
import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DEFAULT_MAINLAND_BUDGET_CENTS, MAX_TRIAL_LIMITS, inviteError, validateTrialLimits } from "./invite-store.mjs";
import { attachInviteLanding } from "./invite-landing.mjs";
import { attachInviteAdmin } from "./invite-admin.mjs";
import { createInviteApplications } from "./invite-admin-applications.mjs";
import { QUOTA_COST_ASSUMPTIONS, describeProfilePricing, includeInviteUsage, observeInviteSpend, openRouterKeyStatus } from "./invite-usage.mjs";
import { createMainlandQuote, mainlandInviteModels } from "./invite-mainland.mjs";
import { scheduleProvider, withRetryAfter } from "./provider-queue.mjs";
import { createCircuitBreaker, isCircuitFailure, retryOpenRouterInFlight } from "./circuit-breaker.mjs";
import { attachInviteRealtime } from "./invite-realtime.mjs";
import { createInviteSpeechCredit } from "./invite-speech-credit.mjs";
import { OPENROUTER_IN_FLIGHT_BUDGET, isOpenRouterInFlightBudget } from "../src/lib/openrouter-budget.mjs";
import { OPENROUTER_MODELS, geminiNoThinkingEffort, isGpt6, openAIReasoning } from "../src/lib/providers.mjs";
import { readSSE } from "../src/lib/stream-events.mjs";
import { SEARCH_NAMES, searchWith } from "./search-services.mjs";
import { classifyUpstream, recentGateRejections, recentUpstreamErrors } from "./invite-upstream-errors.mjs";
import { appendSpeechLanguages, languageHints } from "./transcription-languages.mjs";
import { claudeThinking, directDeepSettings } from "./invite-deep-answer.mjs";
import { routeHealth, streamCompletion } from "./invite-route-health.mjs";

export const defaultInviteModels = {
  chat: OPENROUTER_MODELS.translate,
  vision: OPENROUTER_MODELS.translate,
  stt: "qwen/qwen3-asr-0.6b",
};
const DEFAULT_BASES = {
  openrouter: "https://openrouter.ai/api/v1",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  anthropic: "https://api.anthropic.com",
};
const PROVIDER_LABELS = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
};
const VALID_UPSTREAMS = new Set(Object.keys(DEFAULT_BASES));
const RETRYABLE_UPSTREAM = new Set([402, 429, 500, 502, 503, 504, 529]);
const ROUTER_REQUIRED_REASONING = new Set(["google/gemini-3.5-flash-lite", "anthropic/claude-sonnet-5.5"]);
const bad = (message) => { throw inviteError(400, message); };
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
// Leave time for the backup before the browser's 4.5-second draft deadline.
const SPEECH_PRIMARY_HEADERS_MS = 3500;

const WEB_API_ROUTES = [
  "/v1/invites/redeem", "/v1/invites/status", "/v1/models", "/v1/search",
  "/v1/chat/completions", "/v1/audio/transcriptions", "/v1/realtime/session",
];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseWebOrigins(webOrigins) {
  const entries = Array.isArray(webOrigins) ? webOrigins : webOrigins.split(",");
  const origins = new Set(entries.map(entry => entry.trim()).filter(Boolean));
  for (const origin of origins) {
    const url = URL.parse(origin);
    if (url?.origin !== origin ||
        !(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)))) {
      throw new Error("GLOSS_INVITE_WEB_ORIGINS must contain exact HTTPS or HTTP loopback origins without paths.");
    }
  }
  return origins;
}

function normalizeUpstreams(upstreamKey, upstreams = {}) {
  const pool = {};
  for (const name of VALID_UPSTREAMS) {
    const entry = upstreams?.[name];
    const key = typeof entry === "string" ? entry.trim() : typeof entry?.key === "string" ? entry.key.trim() : "";
    const rawBase = typeof entry?.baseUrl === "string" ? entry.baseUrl.trim() : "";
    const baseUrl = (rawBase || DEFAULT_BASES[name]).replace(/\/+$/, "");
    if (key) pool[name] = { key, baseUrl };
  }
  if (!pool.openrouter?.key && typeof upstreamKey === "string" && upstreamKey.trim()) {
    const rawBase = typeof upstreams?.openrouter?.baseUrl === "string" ? upstreams.openrouter.baseUrl.trim() : "";
    pool.openrouter = {
      key: upstreamKey.trim(),
      baseUrl: (rawBase || DEFAULT_BASES.openrouter).replace(/\/+$/, ""),
    };
  }
  return pool;
}

function parseTargetChain(spec, role, pool) {
  if (typeof spec !== "string" || !spec.trim()) throw new Error("Set a specific model ID for " + role + ".");
  const parts = spec.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error("Set a specific model ID for " + role + ".");
  return parts.map((entry) => {
    const at = entry.indexOf("::");
    const provider = at === -1 ? "openrouter" : entry.slice(0, at).trim().toLowerCase();
    const model = at === -1 ? entry : entry.slice(at + 2).trim();
    if (!VALID_UPSTREAMS.has(provider)) throw new Error("Unsupported upstream provider for " + role + ": " + provider + ".");
    if (!model || !/^[\w./:~-]{1,160}$/.test(model) || (provider === "openrouter" && at === -1 && !/^[\w.-]+\/[\w./:-]+$/.test(model)))
      throw new Error("Set a specific model ID for " + role + ".");
    if (role === "stt" && (provider === "anthropic" || provider === "gemini"))
      throw new Error(provider + " does not support speech transcription.");
    if (!pool[provider]?.key)
      throw new Error("Set an API key for " + provider + " (needed by " + role + ").");
    return { provider, model };
  });
}

async function upstreamFailure(response, target, history, baseUrl) {
  const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
  const error = inviteError(status, "The meeting model is unavailable.");
  if (status === 401 || status === 403) error.code = "INVITE_UPSTREAM_ACCESS";
  if (status === 402) error.code = "INVITE_UPSTREAM_BILLING";
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter && retryAfter.length < 64) {
    error.retryAfter = retryAfter;
    withRetryAfter(error, response);
  }
  const googleEdgePage = status === 403 && target.provider === "gemini" && baseUrl === DEFAULT_BASES.gemini &&
    /^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "");
  if ((!googleEdgePage && ![400, 402, 404, 422, 429].includes(status)) || !response.body) {
    await response.body?.cancel().catch(() => {});
    history.record(target, status, {});
    return error;
  }
  // The upstream error may contain request text. Read only a bounded body
  // and send the client a fixed code, without the upstream message or metadata.
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MAX_ERROR_BYTES) return error;
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    // This is Google's fixed front-door response before a model receives the request.
    // Other 403 pages, credential errors and model policy rejections stay terminal.
    if (googleEdgePage) {
      if (body.includes("<title>Error 403 (Forbidden)!!1</title>") &&
          body.includes("google.com/images/errors/robot.png") &&
          body.includes("Your client does not have permission to get URL <code>/v1beta/openai/chat/completions</code> from this server.")) {
        error.upstreamInfo = { reason: "provider_endpoint_unavailable" };
      }
      return error;
    }
    const parsed = JSON.parse(body);
    const upstream = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
    error.upstreamInfo = classifyUpstream(target.provider, status, upstream);
    if (isOpenRouterInFlightBudget(status, upstream?.metadata)) error.code = OPENROUTER_IN_FLIGHT_BUDGET;
    if (target.provider === "openai" && status === 429 && upstream?.code === "insufficient_quota") {
      // Keep the original 429 in operator history. A short wait cannot restore the operator's credit.
      error.status = 402;
      error.code = "INVITE_UPSTREAM_BILLING";
      delete error.retryAfter;
      delete error.retryAfterMs;
    }
  } catch {
    // Unknown or incomplete upstream response. Keep the generic error.
  } finally { history.record(target, status, error.upstreamInfo); }
  return error;
}

const mainlandEfforts = ["none", "low", "medium", "high"];
const isMainlandQwen = (profile, model) => profile === "mainland" &&
  (model === mainlandInviteModels.chat || model === mainlandInviteModels.deep);

function catalog(models, transcription, profile, deepChoices) {
  const ids = transcription
    ? [models.stt]
    : [...new Set([models.chat, models.vision, models.translate, models.deep, ...deepChoices.keys()].filter(Boolean))];
  return ids.map((id) => {
    const parameters = transcription ? [] : ["max_tokens", "temperature"];
    if (!transcription && id === defaultInviteModels.chat) parameters.push("response_format");
    const hybrid = !transcription && (isMainlandQwen(profile, id) || (profile === "direct" && deepChoices.has(id)));
    if (hybrid) parameters.push("reasoning");
    return {
      id, name: id,
      architecture: {
        input_modalities: transcription ? ["audio"] : id === models.vision ? ["text", "image"] : ["text"],
        output_modalities: [transcription ? "transcription" : "text"],
      },
      supported_parameters: parameters,
      ...(hybrid ? { reasoning: isGpt6(id)
        ? { mandatory: true, supported_efforts: ["low", "medium", "high"] }
        : { mandatory: false, supported_efforts: mainlandEfforts } } : {}),
    };
  });
}

function meetingReasoning(body, profile) {
  if (body.reasoning?.enabled === false) return { enabled: false };
  if (!isMainlandQwen(profile, body.model)) return undefined;
  const effort = body.reasoning?.effort;
  if (mainlandEfforts.includes(effort))
    return effort === "none" ? { enabled: false } : { effort, exclude: true };
  // Clients that loaded the old trial catalog omit reasoning even for fast answers.
  return body.model === mainlandInviteModels.chat ? { enabled: false } : undefined;
}

function chatPayload(body, models, allowedModels, profile, purpose) {
  if (!allowedModels.has(body?.model)) bad("This chat model is not offered by the invitation.");
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 8)
    bad("Expected one to eight meeting messages.");
  let chars = 0, images = 0;
  function plain(value) {
    if (typeof value !== "string") bad("Expected meeting text.");
    chars += value.length;
    if (chars > 128_000) bad("Meeting text is too large.");
    return value;
  }
  const messages = body.messages.map((message) => {
    if (!message || !["user", "assistant", "system"].includes(message.role)) bad("Unsupported message role.");
    if (!Array.isArray(message.content)) return { role: message.role, content: plain(message.content) };
    if (message.content.length > 32) bad("Too many message parts.");
    const content = message.content.map((part) => {
      if (part?.type === "text") return { type: "text", text: plain(part.text) };
      const url = part?.image_url?.url;
      if (part?.type !== "image_url" || typeof url !== "string" || body.model !== models.vision ||
          ++images > 1 || url.length > 3_000_000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/u.test(url))
        bad("Expected a single inline meeting screenshot on the vision model.");
      return { type: "image_url", image_url: { url } };
    });
    return { role: message.role, content };
  });
  if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1) bad("A positive output limit is required.");
  // Build the outbound body from meeting fields. Only the operator chooses the
  // upstream, model catalog and routing policy.
  return { model: body.model, messages, stream: true, max_tokens: Math.min(body.max_tokens, 4096),
    ...(typeof body.temperature === "number" && body.temperature >= 0 && body.temperature <= 2 ? { temperature: body.temperature } : {}),
    ...(body.response_format?.type === "json_object" ? { response_format: { type: "json_object" } } : {}),
    reasoning: meetingReasoning(body, profile),
    ...(profile === "direct" && (purpose === "deep" || purpose === "minutes") ? directDeepSettings(body, purpose) : {}),
    provider: { sort: "latency" }, usage: { include: true } };
}

function speechPayload(body, models) {
  if (body?.model !== models.stt) bad("This speech model is not offered by the invitation.");
  const data = body?.input_audio?.data;
  if (body?.input_audio?.format !== "wav" || typeof data !== "string" ||
      data.length > 1_000_000 || !/^UklGR[A-Za-z0-9+/]+=*$/u.test(data))
    bad("Expected a WAV meeting segment.");
  const bytes = Buffer.from(data, "base64");
  // The Gloss recorder sends mono PCM16 WAV. Cap duration as well as bytes (up to v2 20s hard-max + roll).
  if (bytes.length < 46 || bytes.toString("ascii", 8, 16) !== "WAVEfmt " ||
      bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 ||
      bytes.readUInt16LE(34) !== 16 || bytes.toString("ascii", 36, 40) !== "data" ||
      bytes.readUInt32LE(40) !== bytes.length - 44 ||
      bytes.readUInt32LE(24) < 8000 || bytes.readUInt32LE(24) > 96000 ||
      bytes.length - 44 > bytes.readUInt32LE(24) * 2 * 22)
    bad("Expected a short mono PCM16 meeting segment.");
  if (body.language !== undefined && !/^[a-z]{2,3}$/.test(body.language)) bad("Unsupported language code.");
  const languages = languageHints(body.languages);
  if (body.languages !== undefined && (!languages.length || body.language !== undefined)) bad("Unsupported language hints.");
  const hint = body.provider?.options?.groq?.prompt;
  return {
    model: models.stt, input_audio: { data, format: "wav" }, temperature: 0,
    ...(body.language ? { language: body.language } : {}),
    ...(languages.length ? { languages } : {}),
    ...(typeof hint === "string" && hint ? { provider: { options: { groq: { prompt: hint.slice(0, 800) } } } } : {}),
  };
}

function limitStreamBytes(body, maxBytes) {
  let bytes = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        controller.error(new Error("Meeting response exceeded the size limit."));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
}

async function* anthropicStreamToOpenAI(body, model, observe) {
  let doneSent = false;
  let bytes = 0;
  for await (const line of readSSE(limitStreamBytes(body, MAX_RESPONSE_BYTES))) {
    bytes += Buffer.byteLength(line, "utf8");
    if (bytes > MAX_RESPONSE_BYTES) throw new Error("Meeting response exceeded the size limit.");
    if (!line || line === "[DONE]") continue;
    const packet = JSON.parse(line);
    observe?.(packet);
    if (packet.type === "error") {
      yield `data: ${JSON.stringify({ error: { message: "The meeting model stream was interrupted." } })}\n\n`;
      return;
    }
    if (packet.type === "content_block_delta" && packet.delta?.type === "text_delta" && packet.delta.text) {
      yield `data: ${JSON.stringify({ model, choices: [{ delta: { content: packet.delta.text } }] })}\n\n`;
    } else if (packet.type === "message_delta" && packet.delta?.stop_reason) {
      const stopReason = packet.delta.stop_reason;
      const finish_reason = stopReason === "max_tokens" || stopReason === "model_context_window_exceeded"
        ? "length"
        : stopReason === "refusal"
          ? "content_filter"
          : "stop";
      yield `data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason,
        ...(stopReason === "model_context_window_exceeded" ? { native_finish_reason: stopReason } : {}) }] })}\n\n`;
    } else if (packet.type === "message_stop") {
      doneSent = true;
      yield "data: [DONE]\n\n";
    }
  }
  if (!doneSent) return;
}

function openAICompatChatBody(target, payload) {
  const effort = payload.reasoning?.effort;
  const openaiReasoning = target.provider === "openai" && openAIReasoning(target.model, effort);
  const geminiThinking = target.provider === "gemini" && /gemini-(?:2\.5|3)/i.test(target.model);
  const body = {
    model: target.model,
    messages: payload.messages,
    stream: true,
    ...(includeInviteUsage(target) ? { stream_options: { include_usage: true } } : {}),
    ...(payload.response_format ? { response_format: payload.response_format } : {}),
  };
  if (openaiReasoning) {
    // directDeepSettings already padded explicit efforts. Only a mandatory
    // thinking model handling a no-thinking request needs an allowance here.
    const mandatory = isGpt6(target.model);
    body.max_completion_tokens = mandatory && !effort
      ? Math.min(8192, payload.max_tokens + openaiReasoning.extraTokens) : payload.max_tokens;
    if (openaiReasoning.level && (mandatory || effort || payload.reasoning?.enabled === false))
      body.reasoning_effort = openaiReasoning.level;
  } else {
    body.max_tokens = payload.max_tokens;
    if (typeof payload.temperature === "number") body.temperature = payload.temperature;
    if (geminiThinking && payload.reasoning?.enabled === false) body.reasoning_effort = geminiNoThinkingEffort(target.model);
    else if (geminiThinking && payload.reasoning?.effort) {
      body.reasoning_effort = payload.reasoning.effort === "medium" && /gemini-3(?:\.0)?-pro/.test(target.model)
        ? "low" : payload.reasoning.effort;
      delete body.temperature;
    }
  }
  return { body, geminiThinking };
}

function anthropicChatBody(target, payload, purpose) {
  const systemParts = [];
  const messages = [];
  for (const message of payload.messages) {
    if (message.role === "system") {
      const text = typeof message.content === "string"
        ? message.content
        : message.content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
      if (text) systemParts.push(text);
      continue;
    }
    if (typeof message.content === "string") {
      messages.push({ role: message.role, content: message.content });
      continue;
    }
    messages.push({
      role: message.role,
      content: message.content.map((part) => {
        if (part.type === "text") return { type: "text", text: part.text };
        const data = part.image_url.url.replace(/^data:image\/jpeg;base64,/, "");
        return { type: "image", source: { type: "base64", media_type: "image/jpeg", data } };
      }),
    });
  }
  const effort = payload.reasoning?.effort ?? ((purpose === "deep" || purpose === "minutes") && payload.reasoning?.enabled === false ? "none" : undefined);
  const thinking = claudeThinking(target.model, effort, payload.max_tokens);
  return {
    model: target.model,
    max_tokens: payload.max_tokens,
    stream: true,
    ...thinking,
    ...(systemParts.length ? { system: systemParts.join("\n\n") } : {}),
    messages,
    ...(typeof payload.temperature === "number" && !thinking.thinking && !/^claude-(?:sonnet|haiku|opus)-5(?:-|$)/.test(target.model)
      ? { temperature: payload.temperature }
      : {}),
  };
}

function buildRouting(models, pool, alternatives = []) {
  const merged = { ...defaultInviteModels, ...models };
  const roles = ["chat", "vision", "stt", ...(merged.translate ? ["translate"] : []), ...(merged.deep ? ["deep"] : [])];
  const chains = {};
  for (const role of roles) chains[role] = parseTargetChain(merged[role], role, pool);
  const publicModels = Object.fromEntries(roles.map((role) => [role, chains[role][0].model]));
  const chatChains = new Map();
  for (const role of roles) {
    if (role === "stt") continue;
    const modelId = publicModels[role];
    const existing = chatChains.get(modelId);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(chains[role])) {
        throw new Error("Conflicting fallback chains for model " + modelId + ".");
      }
    } else {
      chatChains.set(modelId, chains[role]);
    }
  }
  const deepId = publicModels.deep ?? publicModels.chat;
  const deepChoices = new Map([[deepId, chatChains.get(deepId)]]);
  for (const spec of alternatives) {
    const chain = parseTargetChain(spec, "deep", pool);
    const model = chain[0].model;
    if (chatChains.has(model) && JSON.stringify(chatChains.get(model)) !== JSON.stringify(chain))
      throw new Error("Conflicting fallback chains for model " + model + ".");
    chatChains.set(model, chain);
    deepChoices.set(model, chain);
  }
  const sources = Object.fromEntries(roles.map((role) => [role, PROVIDER_LABELS[chains[role][0].provider]]));
  return { publicModels, chatChains, deepChoices, sources, sttChain: chains.stt };
}

function meetingPurpose(body, routing, locked) {
  const { publicModels: models, deepChoices } = routing;
  const expected = {
    answer: models.chat, translate: models.translate ?? models.chat, screen: models.vision,
    notes: models.chat, minutes: models.deep ?? models.chat,
  };
  const purpose = body?.gloss_purpose;
  if (purpose === undefined && !locked) return undefined;
  if (purpose === undefined) {
    // Older clients send only a model. Reserve a deep use for any deep-only model.
    if (body?.model === models.chat) return "answer";
    if (body?.model === models.vision) return "screen";
    if (body?.model === models.translate) return "translate";
    if (deepChoices.has(body?.model)) return "deep";
  }
  if (typeof purpose !== "string") bad("This model is not offered for this meeting task.");
  if (purpose === "deep" && deepChoices.has(body?.model)) return purpose;
  if (Object.hasOwn(expected, purpose) && body?.model === expected[purpose]) return purpose;
  bad("This model is not offered for this meeting task.");
}

// Preserve the original signed-up roles and limits. Only model IDs actually
// offered to this grant can act as aliases for an operator-retired deep model.
function currentDeepRequest(body, routing) {
  if (!routing.retiredDeep?.has(body?.model)) return body;
  const purpose = body.gloss_purpose;
  if (purpose !== undefined && purpose !== "deep" && !(purpose === "minutes" && body.model === routing.previousDefault))
    return body;
  return { ...body, model: routing.publicModels.deep };
}

// Reserve a conservative amount per mainland search. DeepSeek's standalone
// Search API lists $0.75 per 1,000 successful queries.
const SEARCH_COST_MICROS = 10_000;
const DEEPSEEK_SEARCH_COST_MICROS = 1_000;

export function createInviteGateway({
  store, upstreamKey, upstreams, models = defaultInviteModels, directModels, directDeepChoices = [], retiredDirectDeep = [],
  mainlandEnabled = false, upstreamFetch = fetch, windowsExe, windowsZip, webappUrl, showGitHub, douyinUrl, xiaohongshuUrl, contactEmail,
  geminiIpv4Fetch, geminiIpv4InviteIds = [],
  admin, applications, search, mainlandSearch, logUpstreamError, webOrigins = process.env.GLOSS_INVITE_WEB_ORIGINS ?? "",
  realtime, circuitBreaker,
}) {
  const allowedWebOrigins = parseWebOrigins(webOrigins);
  const upstreamErrors = recentUpstreamErrors(logUpstreamError);
  const gateRejections = recentGateRejections();
  const health = routeHealth();
  const speechCredit = createInviteSpeechCredit({ now: realtime?.now });
  const breaker = circuitBreaker ?? createCircuitBreaker();
  const pool = normalizeUpstreams(upstreamKey, upstreams);
  const geminiIpv4OnOfficial = Boolean(geminiIpv4Fetch && pool.gemini?.baseUrl === DEFAULT_BASES.gemini);
  const ipv4Invites = new Set(geminiIpv4OnOfficial ? geminiIpv4InviteIds : []);
  // An IPv6 refusal must not cool down a canary pilot's IPv4 connection, or vice versa.
  const ipv4Health = ipv4Invites.size ? routeHealth() : health;
  for (const [name, service] of [["GLOSS_INVITE_SEARCH", search], ["GLOSS_INVITE_SEARCH_MAINLAND", mainlandSearch]]) {
    if (!service) continue;
    if (!Object.hasOwn(SEARCH_NAMES, service.kind)) throw new Error(`${name} must be one of: ${Object.keys(SEARCH_NAMES).join(", ")}.`);
    if (service.kind === "searxng") {
      if (!/^https?:\/\//.test(service.baseUrl ?? "")) throw new Error(`Set ${name}_URL for SearXNG.`);
    } else if (!service.key?.trim()) {
      throw new Error(`Set ${name}_KEY.`);
    }
  }
  const searchFor = (profile) => profile === "mainland" ? mainlandSearch : search;
  const searchCostFor = (profile) => profile === "mainland" && mainlandSearch
    ? (mainlandSearch.kind === "deepseek" ? DEEPSEEK_SEARCH_COST_MICROS : SEARCH_COST_MICROS) : 0;
  if (!Object.keys(pool).length) throw new Error("Set the operator's upstream API key on the gateway.");
  const defaultRouting = buildRouting(models, pool);
  const directRouting = directModels && buildRouting(directModels, pool);
  const mainlandRouting = mainlandEnabled ? buildRouting(mainlandInviteModels, pool) : undefined;
  const quoteMainland = mainlandEnabled ? createMainlandQuote(pool.openrouter, upstreamFetch) : undefined;
  const routes = { default: defaultRouting, direct: directRouting, mainland: mainlandRouting };
  const templates = { default: models, direct: directModels, mainland: mainlandInviteModels };
  const retired = new Set(retiredDirectDeep);
  const firstTarget = spec => typeof spec === "string" ? spec.split(",")[0].trim() : undefined;
  if (retired.size && (!directModels?.deep || retired.has(firstTarget(directModels.deep)) ||
      [...retired].some(spec => !/^(?:anthropic|openai|gemini|openrouter)::[\w./~-]+$/.test(spec)) ||
      directDeepChoices.some(spec => retired.has(firstTarget(spec)))))
    throw new Error("Retired deep targets require a distinct replacement and cannot be offered as direct choices.");
  const routingFor = ({ profile, policy }) => {
    if (!Object.hasOwn(routes, profile) || !routes[profile]) throw inviteError(503, "The invitation profile is unavailable.");
    if (!policy?.models) return routes[profile];
    const previous = firstTarget(policy.models.deep);
    if (profile !== "direct" || !retired.has(previous)) return buildRouting(policy.models, pool, policy.deepChoices);
    // The operator can rotate a discontinued provider without rewriting
    // invitation snapshots or requiring that provider's credentials at boot.
    const choices = policy.deepChoices ?? [];
    const keep = choices.filter(spec => !retired.has(firstTarget(spec)));
    const routing = buildRouting({ ...policy.models, deep: directModels.deep }, pool, [...keep, ...directDeepChoices]);
    const retiredDeep = new Set([previous, ...choices.map(firstTarget)]
      .filter(spec => retired.has(spec)).map(spec => spec.split("::")[1])
      .filter(id => !routing.chatChains.has(id)));
    return { ...routing, retiredDeep, previousDefault: previous.split("::")[1] };
  };
  const deepOptions = directModels ? [...new Set([...Object.values(directModels), ...directDeepChoices])].filter((spec) => {
    if (spec === directModels.stt) return false;
    return parseTargetChain(spec, "deep", pool)[0].provider !== "openrouter";
  }) : [];
  if (directModels) buildRouting(directModels, pool, deepOptions);
  function snapshot(profile, requested) {
    const defaults = store.getDefaultLimits(profile);
    const { budgetCents: defaultBudgetCents, ...baseLimits } = defaults;
    const validated = validateTrialLimits(profile, requested, {
      maxRequests: Math.max(MAX_TRIAL_LIMITS.requests, store.requestLimit),
      allowPartial: true,
    });
    const { budgetCents, ...quotas } = validated;
    const limits = { ...baseLimits, ...quotas };
    const policy = { models: templates[profile], limits, deepChoices: profile === "direct" ? deepOptions : [] };
    if (profile === "mainland") {
      const cents = budgetCents ?? defaultBudgetCents ?? DEFAULT_MAINLAND_BUDGET_CENTS;
      policy.mainlandBudgetMicros = cents * 10_000;
    }
    return policy;
  }
  const app = express();
  const speechQueue = Symbol("invite speech");
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  if (allowedWebOrigins.size) {
    // Handle preflights before authentication and set actual response headers before streaming.
    app.all(WEB_API_ROUTES, (req, res, next) => {
      const origin = req.get("Origin");
      if (!origin) return next();
      const preflight = req.method === "OPTIONS";
      if (!allowedWebOrigins.has(origin)) return preflight ? res.status(403).end() : next();
      res.vary("Origin").set("Access-Control-Allow-Origin", origin);
      if (preflight) {
        return res.set({
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Gloss-Lang",
        }).status(204).end();
      }
      res.set("Access-Control-Expose-Headers", "X-Gloss-Trial-Remaining, X-Gloss-Model, X-Gloss-Upstream, Server-Timing");
      next();
    });
  }
  const issueProfile = directRouting ? "direct" : "default";
  if (applications && !admin) throw new Error("Enable invite administration before configuring trial applications.");
  const trialApplications = applications && createInviteApplications({
    ...applications, store, adminAddress: admin.publicAddress, issueProfile, mainlandEnabled, snapshot,
  });
  attachInviteLanding(app, {
    store, windowsExe, windowsZip, webappUrl, showGitHub, douyinUrl, xiaohongshuUrl, contactEmail, allowApplications: !!trialApplications,
  });
  trialApplications?.registerPublic(app);
  if (admin) attachInviteAdmin(app, {
    ...admin, store, issueProfile, mainlandEnabled, snapshot, trialApplications,
    signingKey: applications?.signingKey,
    upstreamErrors: upstreamErrors.list,
    gateRejections: gateRejections.summary,
    routeHealth: health.summary,
    openRouterStatus: openRouterKeyStatus(pool.openrouter, upstreamFetch),
    pricing: () => ({
      assumptions: QUOTA_COST_ASSUMPTIONS,
      profiles: Object.fromEntries(
        Object.entries(routes)
          .filter(([, routing]) => Boolean(routing))
          .map(([profile, routing]) => [profile, describeProfilePricing(routing, searchFor(profile)?.kind ?? null)]),
      ),
      history: store.historicalPricing(),
    }),
    modelSummary: (profile, policy) => {
      try {
        const { publicModels, sources } = routingFor({ profile, policy });
        return { models: publicModels, sources };
      } catch { return {}; }
    },
  });
  function describe(token, grant, routing) {
    const provider = routing.sttChain[0].provider;
    const realtimeAvailable = grant.profile !== "mainland" && provider === "openai" && Boolean(pool.openai?.key);
    return {
      speech: { provider, mode: realtimeAvailable ? "realtime" : "chunked" },
      expiresAt: new Date(grant.expiresAt).toISOString(), defaults: routing.publicModels,
      profile: grant.profile, sources: routing.sources, remaining: store.remaining(token, searchCostFor(grant.profile)),
      deepChoices: [...routing.deepChoices].map(([model, chain]) => ({ model, source: PROVIDER_LABELS[chain[0].provider] })),
      webSearch: Boolean(searchFor(grant.profile)),
      webSearchProvider: searchFor(grant.profile)?.kind ?? null,
    };
  }
  app.post("/v1/invites/redeem", express.json({ limit: "1kb", inflate: false }), (req, res) => {
    const token = req.body?.token;
    store.redeem(req.body?.code, token, { directEnabled: Boolean(directRouting), mainlandEnabled });
    const grant = store.authorize(token);
    res.json(describe(token, grant, routingFor(grant)));
  });
  function authorize(req, res, next) {
    const token = /^Bearer (gls_[a-f0-9]{64})$/.exec(req.get("authorization") || "")?.[1];
    const grant = store.authorize(token);
    res.locals.invitation = grant;
    res.locals.routing = routingFor(grant);
    res.locals.inviteToken = token;
    next();
  }
  const bodyInFlight = new Map();
  const maxConcurrentReads = Math.max(1, store.maxActive ?? 12);
  function limitBodyReads(req, res, next) {
    const token = res.locals.invitation.id;
    const active = bodyInFlight.get(token) ?? 0;
    if (active >= maxConcurrentReads)
      return next(Object.assign(inviteError(429, "Too many concurrent requests."), { gateReason: "concurrent_limit" }));
    bodyInFlight.set(token, active + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const left = (bodyInFlight.get(token) ?? 1) - 1;
      if (left <= 0) bodyInFlight.delete(token);
      else bodyInFlight.set(token, left);
    };
    res.locals.releaseBodyRead = release;
    res.once("close", release);
    res.once("finish", release);
    next();
  }
  function reserveQuota(token, cost, options) {
    const onQuotaAlerts = alerts => { if (trialApplications) void trialApplications.notifyQuotaAlerts(alerts); };
    const grant = store.reserve(token, cost, { ...options, onQuotaAlerts });
    if (grant.quotaAlerts?.length) onQuotaAlerts(grant.quotaAlerts);
    return grant;
  }
  app.get("/v1/models", authorize, (req, res) =>
    res.json({ data: catalog(res.locals.routing.publicModels, req.query.output_modalities === "transcription",
      res.locals.invitation.profile, res.locals.routing.deepChoices) }));
  app.get("/v1/invites/status", authorize, (_req, res) =>
    res.json(describe(res.locals.inviteToken, res.locals.invitation, res.locals.routing)));
  // One web search for a question, counted against the invitation's searches.
  // The search service gets the query; its key stays here.
  app.post("/v1/search", authorize, limitBodyReads, express.json({ limit: "4kb", inflate: false }), async (req, res) => {
    res.locals.releaseBodyRead?.();
    const profile = res.locals.invitation.profile;
    const service = searchFor(profile);
    if (!service) throw inviteError(404, "This trial does not include web search.");
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
    if (!query || query.length > 300) bad("Invalid search query.");
    const token = res.locals.inviteToken;
    const searchCost = searchCostFor(profile);
    const grant = reserveQuota(token, searchCost, { purpose: "search" });
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const found = await searchWith(service, query, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(grant.timeoutMs)]) });
      res.set("X-Gloss-Trial-Remaining", JSON.stringify(store.remaining(token, searchCost)));
      res.json(found);
    } catch (error) {
      if (!controller.signal.aborted) store.diagnostics?.record({
        inviteId: res.locals.invitation.id, route: "search", provider: service.kind,
        status: error.status, reason: error.name === "TimeoutError" ? "timeout" : undefined,
      });
      throw error;
    } finally {
      grant.release();
    }
  });

  async function invokeUpstream(target, payload, route, signal, purpose, useGeminiIpv4, upstreamErrors) {
    const upstream = pool[target.provider];
    if (target.provider === "openrouter") {
      const body = { ...payload, model: target.model };
      if (route === "audio/transcriptions" && body.languages) {
        if (body.languages.length === 1) body.language = body.languages[0];
        delete body.languages;
      }
      if (isGpt6(target.model)) {
        if (!body.reasoning?.effort) {
          body.reasoning = { effort: "low", exclude: true };
          body.max_tokens = Math.min(8192, body.max_tokens + 2048);
        }
        delete body.temperature;
      } else if (ROUTER_REQUIRED_REASONING.has(target.model)) {
        if (body.reasoning?.enabled === false) body.reasoning = { effort: "low", exclude: true };
        delete body.temperature;
      }
      const response = await upstreamFetch(upstream.baseUrl + "/" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + upstream.key },
        body: JSON.stringify(body),
        redirect: "error",
        signal,
      });
      if (!response.ok || !response.body) throw await upstreamFailure(response, target, upstreamErrors);
      return { response, format: route === "chat/completions" ? "openai-sse" : "json" };
    }
    if (target.provider === "anthropic") {
      const response = await upstreamFetch(upstream.baseUrl + "/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": upstream.key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(anthropicChatBody(target, payload, purpose)),
        redirect: "error",
        signal,
      });
      if (!response.ok || !response.body) throw await upstreamFailure(response, target, upstreamErrors);
      return { response, format: "anthropic-sse" };
    }
    if (route === "audio/transcriptions") {
      const bytes = Buffer.from(payload.input_audio.data, "base64");
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
      form.append("model", target.model);
      appendSpeechLanguages(form, target.model, payload.language, payload.languages);
      const hint = payload.provider?.options?.groq?.prompt;
      if (hint) form.append("prompt", hint);
      form.append("temperature", "0");
      const send = () => upstreamFetch(upstream.baseUrl + "/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: "Bearer " + upstream.key },
        body: form,
        redirect: "error",
        signal,
      });
      let response = await send();
      if (response.status === 400 && form.has("languages[]")) {
        const failure = await upstreamFailure(response, target, upstreamErrors);
        const info = failure.upstreamInfo;
        if (info?.reason !== "unsupported_parameter" || !["languages", "languages[]"].includes(info.param)) throw failure;
        // On compatibility servers that explicitly reject hints, let the same model detect the language.
        form.delete("languages[]");
        response = await send();
      }
      if (!response.ok || !response.body) throw await upstreamFailure(response, target, upstreamErrors);
      return { response, format: "json" };
    }
    const { body, geminiThinking } = openAICompatChatBody(target, payload);
    const fetchChat = useGeminiIpv4 && target.provider === "gemini" ? geminiIpv4Fetch : upstreamFetch;
    const postChat = (reqBody) => fetchChat(upstream.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + upstream.key },
      body: JSON.stringify(reqBody),
      redirect: "error",
      signal,
    });
    let response = await postChat(body);
    if (response.status === 400 && geminiThinking && (body.reasoning_effort === "none" || body.reasoning_effort === "minimal")) {
      const failure = await upstreamFailure(response, target, upstreamErrors, upstream.baseUrl);
      if (failure.upstreamInfo?.reason !== "unsupported_parameter" && failure.upstreamInfo?.type !== "INVALID_ARGUMENT")
        throw failure;
      const retryBody = { ...body, reasoning_effort: "low" };
      delete retryBody.temperature;
      response = await postChat(retryBody);
      if (response.status === 400) {
        const retryFailure = await upstreamFailure(response, target, upstreamErrors, upstream.baseUrl);
        if (retryFailure.upstreamInfo?.type === "INVALID_ARGUMENT" && !retryFailure.upstreamInfo.reason)
          retryFailure.upstreamInfo = { ...retryFailure.upstreamInfo, reason: "unsupported_parameter" };
        throw retryFailure;
      }
    }
    if (!response.ok || !response.body) throw await upstreamFailure(response, target, upstreamErrors, upstream.baseUrl);
    return { response, format: "openai-sse" };
  }

  function relay(route, makePayload) {
    app.post("/v1/" + route, (_req, res, next) => {
      res.locals.forwardingStarted = performance.now();
      next();
    }, authorize, limitBodyReads, express.json({ limit: "4mb", inflate: false }), async (req, res) => {
      res.locals.releaseBodyRead?.();
      const routing = res.locals.routing;
      const { publicModels, sttChain, chatChains } = routing;
      const speech = route === "audio/transcriptions";
      const request = speech ? req.body : currentDeepRequest(req.body, routing);
      const purpose = speech ? "stt" : meetingPurpose(request, routing, Boolean(res.locals.invitation.policy?.models));
      res.locals.diagnosticRoute = purpose ?? "chat";
      const payload = makePayload(request, publicModels, chatChains, res.locals.invitation.profile, purpose);
      let chain = speech ? sttChain : chatChains.get(payload.model);
      const token = res.locals.inviteToken;
      const useGeminiIpv4 = geminiIpv4OnOfficial && (!ipv4Invites.size || ipv4Invites.has(res.locals.invitation.id));
      const geminiHealth = ipv4Invites.size && useGeminiIpv4 ? ipv4Health : health;
      const mainland = res.locals.invitation.profile === "mainland";
      if (purpose === "translate" && !mainland && publicModels.chat !== payload.model) {
        const extra = chatChains.get(publicModels.chat).filter(t =>
          !chain.some(existing => t.provider === existing.provider && t.model === existing.model));
        chain = [...chain, ...extra];
      }
      const cost = mainland ? await quoteMainland(route, payload) : 0;
      if (res.destroyed) return;
      let speechMs = 0;
      let grant;
      if (speech) {
        const wav = Buffer.from(payload.input_audio.data, "base64");
        speechMs = Math.ceil((wav.length - 44) * 500 / wav.readUInt32LE(24));
        // Only the trial duration can be shared. Provider quotes, spend,
        // request limits and concurrency all use the original invocation.
        const reserve = ms => reserveQuota(token, cost, { purpose, speechMs: ms });
        grant = mainland ? reserve(speechMs)
          : speechCredit.reserve(res.locals.invitation.id, wav, speechMs, reserve);
      } else {
        grant = reserveQuota(token, cost, { purpose, speechMs });
      }
      const controller = new AbortController();
      const cancel = () => {
        // A successful HTTP close can fire before the response pipeline resolves.
        if (!res.writableFinished) controller.abort();
      };
      res.once("close", cancel);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(grant.timeoutMs)]);
      let queueMs = 0, upstreamMs = 0;
      const requestId = randomUUID();
      res.set("X-Gloss-Request-Id", requestId);
      let attempts = 0, firstError, lastError, current;
      // One durable event per user request, even when the provider retries or
      // a secondary model recovers. Keep existing per-attempt logs compatible.
      const history = {
        record(target, status, fields) {
          lastError = { provider: target.provider, model: target.model, status,
            reason: fields?.code === "insufficient_quota" ? "billing" : fields?.reason };
          firstError ??= lastError;
          upstreamErrors.record(target, status, fields);
        },
      };
      const report = (outcome, failure) => store.diagnostics?.record({
        inviteId: res.locals.invitation.id, route: purpose ?? "chat", requestId, attempts, outcome, ...failure,
      });

      async function sendUpstream(target, useSpeechDeadline = false) {
        attempts++;
        const start = performance.now();
        const deadline = useSpeechDeadline ? new AbortController() : null;
        const timer = deadline && setTimeout(() => deadline.abort(), SPEECH_PRIMARY_HEADERS_MS);
        const attemptSignal = deadline ? AbortSignal.any([signal, deadline.signal]) : signal;
        try {
          return await invokeUpstream(target, payload, route, attemptSignal, purpose, useGeminiIpv4, history);
        } catch (error) {
          if (!signal.aborted && !Number.isInteger(error?.status) && !error?.upstreamInfo)
            history.record(target, 0, { reason: deadline?.signal.aborted ? "primary_timeout" : "network_error" });
          if (lastError && error.retryAfter) lastError.retryAfterSec = error.retryAfter;
          if (error.status === 402 && error.code !== OPENROUTER_IN_FLIGHT_BUDGET) {
            try { store.noteUpstreamPayment(target.provider); } catch { /* Monitoring must not prevent fallback. */ }
          }
          throw error;
        } finally {
          clearTimeout(timer);
          upstreamMs += performance.now() - start;
        }
      }

      const streamOutcome = async (outcome, target) => {
        res.type(route === "chat/completions" ? "text/event-stream" : "application/json");
        res.set("X-Accel-Buffering", "no");
        res.set("X-Gloss-Upstream", target.provider);
        res.set("X-Gloss-Model", target.model);
        res.set("X-Gloss-Trial-Remaining", JSON.stringify(store.remaining(token, searchCostFor(res.locals.invitation.profile))));
        const relayMs = Math.max(0, performance.now() - res.locals.forwardingStarted - queueMs - upstreamMs);
        res.set("Server-Timing", `vps;dur=${relayMs.toFixed(2)}, queue;dur=${queueMs.toFixed(2)}, upstream;dur=${upstreamMs.toFixed(2)}`);
        res.flushHeaders();
        const spend = observeInviteSpend(target, outcome.format, speechMs, grant.recordCost);
        const completion = speech ? null : streamCompletion();
        const recordSpend = (completed) => {
          try { spend?.finish(completed); } catch { /* Spending estimates must not interrupt the response. */ }
        };
        let bytes = 0;
        const bounded = new Transform({
          transform(chunk, _encoding, done) {
            bytes += chunk.length;
            if (bytes > MAX_RESPONSE_BYTES) return done(new Error("Meeting response exceeded the size limit."));
            spend?.push(chunk);
            completion?.push(chunk);
            done(null, chunk);
          },
          flush(done) { recordSpend(true); done(); },
        });
        const source = outcome.format === "anthropic-sse"
          ? Readable.from(anthropicStreamToOpenAI(outcome.response.body, payload.model, spend?.anthropic))
          : Readable.fromWeb(outcome.response.body);
        try { await pipeline(source, bounded, res, { signal }); }
        catch (error) { recordSpend(false); throw error; }
        return completion?.result() ?? "complete";
      };

      const runTarget = (target, isLast) => {
        const serialize = route === "audio/transcriptions" && target.provider === "openrouter" && target.model === defaultInviteModels.stt;
        const queuedAt = performance.now();
        const execute = async () => {
          queueMs += performance.now() - queuedAt;
          const attempt = async () => {
            signal.throwIfAborted();
            store.authorize(token);
            return await sendUpstream(target, route === "audio/transcriptions" && !isLast);
          };
          const outcome = !mainland && isLast && target.provider === "openrouter"
            ? await retryOpenRouterInFlight(attempt, {
                signal,
                onRetry: (waitMs) => { queueMs += waitMs; },
              })
            : await attempt();
          if (target.provider === "gemini") geminiHealth.geminiResult();
          return streamOutcome(outcome, target);
        };
        return serialize ? scheduleProvider(speechQueue, "live", signal, execute, { serial: true }) : execute();
      };

      const forward = async () => {
        for (let i = 0; i < chain.length; i++) {
          const target = chain[i];
          current = target;
          lastError = undefined;
          const isLast = i === chain.length - 1;
          if (target.provider === "gemini" && geminiHealth.skipGemini(!isLast)) {
            health.count(purpose, "skipped");
            continue;
          }
          const gate = breaker.allow(target.provider);
          if (!gate.allowed) {
            lastError = { provider: target.provider, model: target.model, status: 503,
              reason: "circuit_open", retryAfterSec: Math.ceil(gate.retryAfterMs / 1000) };
            firstError ??= lastError;
            if (!isLast) {
              health.count(purpose, "skipped");
              continue;
            }
            throw Object.assign(
              inviteError(503, "The meeting model is unavailable."),
              gate.retryAfterMs > 0 ? { retryAfter: String(Math.ceil(gate.retryAfterMs / 1000)) } : {},
            );
          }
          try {
            const result = await runTarget(target, isLast);
            breaker.recordSuccess(target.provider);
            if (result === "length" || result === "context_window") health.count(purpose, "truncated", result);
            else if (result !== "complete") {
              if (!i) health.count(purpose, "primaryFailures");
              health.count(purpose, "failures", result);
            }
            else if (i > 0) health.count(purpose, "backupSuccesses");
            if (result !== "complete") report("failed", { provider: target.provider, model: target.model, status: 200, reason: result });
            else if (firstError) report("recovered", firstError);
            return;
          } catch (error) {
            if (target.provider === "gemini") geminiHealth.geminiResult(signal.aborted ? "aborted" : error.upstreamInfo?.reason);
            if (signal.aborted) {
              if (gate.probe) breaker.releaseProbe(target.provider);
            } else if (isCircuitFailure(error)) {
              breaker.recordFailure(target.provider);
            } else if (gate.probe) {
              breaker.releaseProbe(target.provider);
            }
            if (!i && !res.headersSent && !signal.aborted) health.count(purpose, "primaryFailures");
            if (signal.aborted || res.headersSent) throw error;
            if (!isLast && (RETRYABLE_UPSTREAM.has(error.status) || !error.status || (!speech && error.upstreamInfo?.reason))) continue;
            throw error;
          }
        }
      };

      try {
        await forward();
      } catch (error) {
        const timedOut = signal.reason?.name === "TimeoutError";
        if ((timedOut || !controller.signal.aborted) && !error.gateReason) {
          report("failed", !timedOut && !res.headersSent && lastError ? lastError : {
            provider: current?.provider, model: current?.model, status: error.status ?? (timedOut ? 504 : 0),
            reason: timedOut ? "timeout" : res.headersSent ? "incomplete" : undefined,
          });
        }
        if (!res.destroyed || res.writableFinished || signal.reason?.name === "TimeoutError")
          health.count(purpose, "failures", signal.reason?.name === "TimeoutError" ? "timeout" : res.headersSent ? "incomplete" : "request_error");
        else if (controller.signal.aborted)
          health.count(purpose, "clientAborted");
        throw error;
      } finally {
        controller.abort();
        res.off("close", cancel);
        grant.release();
      }
    });
  }
  relay("chat/completions", chatPayload);
  relay("audio/transcriptions", speechPayload);
  attachInviteRealtime(app, {
    store,
    speechCredit,
    pool,
    upstreamFetch,
    authorize,
    reserveQuota,
    limitBodyReads,
    allowedWebOrigins,
    publicAddress: admin?.publicAddress,
    realtime,
    breaker,
  });
  app.use((_req, res) => res.status(404).json({ error: { message: "Unknown meeting endpoint." } }));
  app.use((error, req, res, _next) => {
    const status = Number.isInteger(error.status) ? error.status : 502;
    const gateReason = error.gateReason ?? (typeof error.code === "string" && error.code.endsWith("_QUOTA_EXHAUSTED") ? error.code : null);
    const inviteId = res.locals?.invitation?.id ?? error.inviteId;
    if (gateReason && inviteId) {
      const route = req.path === "/v1/audio/transcriptions" || req.path === "/v1/realtime/session" ? "stt"
        : req.path === "/v1/chat/completions" ? "chat"
        : req.path === "/v1/search" ? "search"
        : "status";
      gateRejections.record({ inviteId, route, status, reason: gateReason });
      store.diagnostics?.record({ kind: "gate", inviteId, route: res.locals.diagnosticRoute ?? route,
        status, reason: gateReason, retryAfterSec: error.retryAfter });
    }
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    // In particular, never echo parse errors containing request text, codes or credentials.
    const message = error.type ? "Invalid meeting request." : error.status ? error.message : "The meeting gateway could not complete this request.";
    const code = ["INVITE_QUOTA_EXHAUSTED", "INVITE_SPEECH_QUOTA_EXHAUSTED", "INVITE_ANSWER_QUOTA_EXHAUSTED", "INVITE_DEEP_QUOTA_EXHAUSTED", "INVITE_SEARCH_QUOTA_EXHAUSTED", "INVITE_RATE_LIMITED", "INVITE_ISSUE_DELETED", "INVITE_UPSTREAM_ACCESS", "INVITE_UPSTREAM_BILLING", OPENROUTER_IN_FLIGHT_BUDGET].includes(error.code) ? error.code : undefined;
    const retryAfterSeconds = code === "INVITE_RATE_LIMITED" ? Number(error.retryAfter)
      : code === OPENROUTER_IN_FLIGHT_BUDGET && error.retryAfterMs > 0 ? Math.ceil(error.retryAfterMs / 1000) : undefined;
    if (error.retryAfter) {
      res.set("Retry-After", error.retryAfter);
      if (res.hasHeader("Access-Control-Allow-Origin")) res.append("Access-Control-Expose-Headers", "Retry-After");
    }
    res.status(status).json({ error: { message, code, retryAfterSeconds } });
  });
  store.startPruning();
  return app;
}
