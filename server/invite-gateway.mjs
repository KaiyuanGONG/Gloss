// A standalone service run by the operator. The local meeting server never imports
// the operator's model key, database, or management commands.
import express from "express";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DEFAULT_TRIAL_LIMITS, inviteError } from "./invite-store.mjs";
import { attachInviteLanding } from "./invite-landing.mjs";
import { attachInviteAdmin } from "./invite-admin.mjs";
import { createInviteApplications } from "./invite-admin-applications.mjs";
import { includeInviteUsage, observeInviteSpend, openRouterKeyStatus } from "./invite-usage.mjs";
import { createMainlandQuote, mainlandInviteModels } from "./invite-mainland.mjs";
import { scheduleProvider, waitForRetry, withRetryAfter } from "./provider-queue.mjs";
import { OPENROUTER_IN_FLIGHT_BUDGET, isOpenRouterInFlightBudget } from "../src/lib/openrouter-budget.mjs";
import { OPENROUTER_MODELS } from "../src/lib/providers.mjs";
import { readSSE } from "../src/lib/stream-events.mjs";
import { SEARCH_NAMES, searchWith } from "./search-services.mjs";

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

async function upstreamFailure(response, inspectQuota = false) {
  const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
  const error = inviteError(status, "The meeting model is unavailable.");
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter && retryAfter.length < 64) {
    error.retryAfter = retryAfter;
    withRetryAfter(error, response);
  }
  if ((status !== 402 && !(status === 429 && inspectQuota)) || !response.body) {
    await response.body?.cancel().catch(() => {});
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
    const upstream = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.error;
    if (isOpenRouterInFlightBudget(status, upstream?.metadata)) error.code = OPENROUTER_IN_FLIGHT_BUDGET;
    if (status === 429 && upstream?.code === "insufficient_quota") error.payment = true;
  } catch {
    // Unknown or incomplete upstream response. Keep the generic error.
  }
  return error;
}

function catalog(models, transcription) {
  const ids = transcription
    ? [models.stt]
    : [...new Set([models.chat, models.vision, models.translate, models.deep].filter(Boolean))];
  return ids.map((id) => ({
    id, name: id,
    architecture: {
      input_modalities: transcription ? ["audio"] : id === models.vision ? ["text", "image"] : ["text"],
      output_modalities: [transcription ? "transcription" : "text"],
    },
    supported_parameters: transcription ? [] : id === defaultInviteModels.chat
      ? ["max_tokens", "temperature", "response_format"] : ["max_tokens", "temperature"],
  }));
}

function chatPayload(body, models, allowedModels) {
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
    ...(body.reasoning?.enabled === false ? { reasoning: { enabled: false } } : {}),
    provider: { sort: "latency" }, usage: { include: true } };
}

function speechPayload(body, models) {
  if (body?.model !== models.stt) bad("This speech model is not offered by the invitation.");
  const data = body?.input_audio?.data;
  if (body?.input_audio?.format !== "wav" || typeof data !== "string" ||
      data.length > 500_000 || !/^UklGR[A-Za-z0-9+/]+=*$/u.test(data))
    bad("Expected a WAV meeting segment.");
  const bytes = Buffer.from(data, "base64");
  // The Gloss recorder sends mono PCM16 WAV. Cap duration as well as bytes.
  if (bytes.length < 46 || bytes.toString("ascii", 8, 16) !== "WAVEfmt " ||
      bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 ||
      bytes.readUInt16LE(34) !== 16 || bytes.toString("ascii", 36, 40) !== "data" ||
      bytes.readUInt32LE(40) !== bytes.length - 44 ||
      bytes.readUInt32LE(24) < 8000 || bytes.readUInt32LE(24) > 96000 ||
      bytes.length - 44 > bytes.readUInt32LE(24) * 2 * 12)
    bad("Expected a short mono PCM16 meeting segment.");
  if (body.language !== undefined && !/^[a-z]{2,3}$/.test(body.language)) bad("Unsupported language code.");
  const hint = body.provider?.options?.groq?.prompt;
  return {
    model: models.stt, input_audio: { data, format: "wav" }, temperature: 0,
    ...(body.language ? { language: body.language } : {}),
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
      yield `data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason }] })}\n\n`;
    } else if (packet.type === "message_stop") {
      doneSent = true;
      yield "data: [DONE]\n\n";
    }
  }
  if (!doneSent) return;
}

function openAICompatChatBody(target, payload) {
  const openaiReasoning = target.provider === "openai" && /^(?:o[134](?:$|[-.])|gpt-5(?:$|[-.]))/i.test(target.model);
  const gpt5 = target.provider === "openai" && /^gpt-5(?:$|[-.])/i.test(target.model);
  const gpt5Dot1Plus = target.provider === "openai" && /^gpt-5\.[1-9]/i.test(target.model);
  const geminiThinking = target.provider === "gemini" && /gemini-(?:2\.5|3)/i.test(target.model);
  const body = {
    model: target.model,
    messages: payload.messages,
    stream: true,
    ...(includeInviteUsage(target) ? { stream_options: { include_usage: true } } : {}),
    ...(payload.response_format ? { response_format: payload.response_format } : {}),
  };
  if (openaiReasoning) {
    body.max_completion_tokens = payload.max_tokens;
    if (gpt5 && payload.reasoning?.enabled === false) body.reasoning_effort = gpt5Dot1Plus ? "none" : "minimal";
  } else {
    body.max_tokens = payload.max_tokens;
    if (typeof payload.temperature === "number") body.temperature = payload.temperature;
    if (geminiThinking && payload.reasoning?.enabled === false) body.reasoning_effort = "none";
  }
  return { body, geminiThinking };
}

function anthropicChatBody(target, payload) {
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
  return {
    model: target.model,
    max_tokens: payload.max_tokens,
    stream: true,
    ...(systemParts.length ? { system: systemParts.join("\n\n") } : {}),
    messages,
    ...(typeof payload.temperature === "number" && !/^claude-sonnet-5-5(?:-|$)/.test(target.model)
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
  const usedProviders = [...new Set(roles.flatMap((role) => chains[role].map((t) => PROVIDER_LABELS[t.provider])))];
  const sources = Object.fromEntries(roles.map((role) => [role, PROVIDER_LABELS[chains[role][0].provider]]));
  return { publicModels, chatChains, deepChoices, sources, sttChain: chains.stt, usedProviders };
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

// A mainland invitation's dollar budget is reserved per request: a web search
// takes a flat, conservative share (search services charge about a cent or less).
const SEARCH_COST_MICROS = 10_000;

export function createInviteGateway({ store, upstreamKey, upstreams, models = defaultInviteModels, directModels, directDeepChoices = [], mainlandEnabled = false, upstreamFetch = fetch, windowsZip, webappUrl, admin, applications, search }) {
  const pool = normalizeUpstreams(upstreamKey, upstreams);
  // Web search for invitations, with the operator's search service and key.
  if (search) {
    if (!Object.hasOwn(SEARCH_NAMES, search.kind)) throw new Error("GLOSS_INVITE_SEARCH must be tavily, brave, bocha or searxng.");
    if (search.kind === "searxng" ? !/^https?:\/\//.test(search.baseUrl ?? "") : !search.key)
      throw new Error("Set GLOSS_INVITE_SEARCH_KEY, or GLOSS_INVITE_SEARCH_URL for SearXNG.");
  }
  if (!Object.keys(pool).length) throw new Error("Set the operator's upstream API key on the gateway.");
  const defaultRouting = buildRouting(models, pool);
  const directRouting = directModels && buildRouting(directModels, pool);
  const mainlandRouting = mainlandEnabled ? buildRouting(mainlandInviteModels, pool) : undefined;
  const quoteMainland = mainlandEnabled ? createMainlandQuote(pool.openrouter, upstreamFetch) : undefined;
  const routes = { default: defaultRouting, direct: directRouting, mainland: mainlandRouting };
  const templates = { default: models, direct: directModels, mainland: mainlandInviteModels };
  const routingFor = ({ profile, policy }) => {
    if (!Object.hasOwn(routes, profile) || !routes[profile]) throw inviteError(503, "The invitation profile is unavailable.");
    return policy?.models ? buildRouting(policy.models, pool, policy.deepChoices) : routes[profile];
  };
  const deepOptions = directModels ? [...new Set([...Object.values(directModels), ...directDeepChoices])].filter((spec) => {
    if (spec === directModels.stt) return false;
    return parseTargetChain(spec, "deep", pool)[0].provider !== "openrouter";
  }) : [];
  if (directModels) buildRouting(directModels, pool, deepOptions);
  function snapshot(profile, requested) {
    const limits = { ...DEFAULT_TRIAL_LIMITS, requests: store.requestLimit };
    for (const key of Object.keys(limits)) {
      if (requested?.[key] === undefined) continue;
      const value = requested[key];
      if (!Number.isSafeInteger(value) || value < (key === "deepAnswers" || key === "webSearches" ? 0 : 1) || value > (key === "requests" ? store.requestLimit : 10_000))
        bad("Invalid invitation quota.");
      limits[key] = value;
    }
    return { models: templates[profile], limits, deepChoices: profile === "direct" ? deepOptions : [] };
  }
  const providerLabel = [...new Set([...defaultRouting.usedProviders, ...(directRouting?.usedProviders ?? [])])].join("、");

  const app = express();
  const speechQueue = Symbol("invite speech");
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const issueProfile = directRouting ? "direct" : "default";
  if (applications && !admin) throw new Error("Enable invite administration before configuring trial applications.");
  const trialApplications = applications && createInviteApplications({
    ...applications, store, adminAddress: admin.publicAddress, issueProfile, mainlandEnabled, snapshot,
  });
  attachInviteLanding(app, { store, windowsZip, webappUrl, providerLabel, allowApplications: !!trialApplications });
  trialApplications?.registerPublic(app);
  if (admin) attachInviteAdmin(app, {
    ...admin, store, issueProfile, mainlandEnabled, snapshot, trialApplications,
    openRouterStatus: openRouterKeyStatus(pool.openrouter, upstreamFetch),
    modelSummary: (profile, policy) => {
      try {
        const { publicModels, sources } = routingFor({ profile, policy });
        return { models: publicModels, sources };
      } catch { return {}; }
    },
  });
  function describe(token, grant, routing) {
    return {
      expiresAt: new Date(grant.expiresAt).toISOString(), defaults: routing.publicModels,
      profile: grant.profile, sources: routing.sources, remaining: store.remaining(token),
      deepChoices: [...routing.deepChoices].map(([model, chain]) => ({ model, source: PROVIDER_LABELS[chain[0].provider] })),
      webSearch: Boolean(search),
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
  function limitBodyReads(req, res, next) {
    const token = res.locals.invitation.id;
    const active = bodyInFlight.get(token) ?? 0;
    if (active >= 6) return next(inviteError(429, "Too many concurrent requests."));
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
  app.get("/v1/models", authorize, (req, res) =>
    res.json({ data: catalog(res.locals.routing.publicModels, req.query.output_modalities === "transcription") }));
  app.get("/v1/invites/status", authorize, (_req, res) =>
    res.json(describe(res.locals.inviteToken, res.locals.invitation, res.locals.routing)));
  // One web search for a question, counted against the invitation's searches.
  // The search service gets the query; its key stays here.
  app.post("/v1/search", authorize, limitBodyReads, express.json({ limit: "4kb", inflate: false }), async (req, res) => {
    res.locals.releaseBodyRead?.();
    if (!search) throw inviteError(404, "This trial does not include web search.");
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
    if (!query || query.length > 300) bad("Invalid search query.");
    const token = res.locals.inviteToken;
    const mainland = res.locals.invitation.profile === "mainland";
    const grant = store.reserve(token, mainland ? SEARCH_COST_MICROS : 0, { purpose: "search" });
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const found = await searchWith(search, query, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(grant.timeoutMs)]) });
      res.set("X-Gloss-Trial-Remaining", JSON.stringify(store.remaining(token)));
      res.json(found);
    } finally {
      grant.release();
    }
  });

  async function invokeUpstream(target, payload, route, signal) {
    const upstream = pool[target.provider];
    if (target.provider === "openrouter") {
      const body = { ...payload, model: target.model };
      if (ROUTER_REQUIRED_REASONING.has(target.model)) {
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
      if (!response.ok || !response.body) throw await upstreamFailure(response);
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
        body: JSON.stringify(anthropicChatBody(target, payload)),
        redirect: "error",
        signal,
      });
      if (!response.ok || !response.body) throw await upstreamFailure(response);
      return { response, format: "anthropic-sse" };
    }
    if (route === "audio/transcriptions") {
      const bytes = Buffer.from(payload.input_audio.data, "base64");
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
      form.append("model", target.model);
      if (payload.language) {
        const usesLanguageList = /^gpt-transcribe(?:-|$)/.test(target.model);
        form.append(usesLanguageList ? "languages[]" : "language", payload.language);
      }
      const hint = payload.provider?.options?.groq?.prompt;
      if (hint) form.append("prompt", hint);
      form.append("temperature", "0");
      const response = await upstreamFetch(upstream.baseUrl + "/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: "Bearer " + upstream.key },
        body: form,
        redirect: "error",
        signal,
      });
      if (!response.ok || !response.body) throw await upstreamFailure(response, true);
      return { response, format: "json" };
    }
    const { body, geminiThinking } = openAICompatChatBody(target, payload);
    let response = await upstreamFetch(upstream.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + upstream.key },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
    if (response.status === 400 && geminiThinking && body.reasoning_effort === "none") {
      await response.body?.cancel().catch(() => {});
      const retryBody = { ...body, reasoning_effort: "low" };
      delete retryBody.temperature;
      response = await upstreamFetch(upstream.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + upstream.key },
        body: JSON.stringify(retryBody),
        redirect: "error",
        signal,
      });
    }
    if (!response.ok || !response.body) throw await upstreamFailure(response, target.provider === "openai");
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
      const purpose = speech ? "stt" : meetingPurpose(req.body, routing, Boolean(res.locals.invitation.policy?.models));
      const payload = makePayload(req.body, publicModels, chatChains);
      const chain = speech ? sttChain : chatChains.get(payload.model);
      const token = res.locals.inviteToken;
      const mainland = res.locals.invitation.profile === "mainland";
      const cost = mainland ? await quoteMainland(route, payload) : 0;
      if (res.destroyed) return;
      let speechMs = 0;
      if (speech) {
        const wav = Buffer.from(payload.input_audio.data, "base64");
        speechMs = Math.ceil((wav.length - 44) * 500 / wav.readUInt32LE(24));
      }
      const grant = store.reserve(token, cost, { purpose, speechMs });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(grant.timeoutMs)]);
      let queueMs = 0, upstreamMs = 0;

      async function sendUpstream(target, useSpeechDeadline = false) {
        const start = performance.now();
        const deadline = useSpeechDeadline ? new AbortController() : null;
        const timer = deadline && setTimeout(() => deadline.abort(), SPEECH_PRIMARY_HEADERS_MS);
        const attemptSignal = deadline ? AbortSignal.any([signal, deadline.signal]) : signal;
        try {
          return await invokeUpstream(target, payload, route, attemptSignal);
        } catch (error) {
          if ((error.status === 402 && error.code !== OPENROUTER_IN_FLIGHT_BUDGET) || error.payment) {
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
        res.set("X-Gloss-Trial-Remaining", JSON.stringify(store.remaining(token)));
        const relayMs = Math.max(0, performance.now() - res.locals.forwardingStarted - queueMs - upstreamMs);
        res.set("Server-Timing", `vps;dur=${relayMs.toFixed(2)}, queue;dur=${queueMs.toFixed(2)}, upstream;dur=${upstreamMs.toFixed(2)}`);
        res.flushHeaders();
        const spend = observeInviteSpend(target, outcome.format, speechMs, grant.recordCost);
        const recordSpend = (completed) => {
          try { spend?.finish(completed); } catch { /* Spending estimates must not interrupt the response. */ }
        };
        let bytes = 0;
        const bounded = new Transform({
          transform(chunk, _encoding, done) {
            bytes += chunk.length;
            if (bytes > MAX_RESPONSE_BYTES) return done(new Error("Meeting response exceeded the size limit."));
            spend?.push(chunk);
            done(null, chunk);
          },
          flush(done) { recordSpend(true); done(); },
        });
        const source = outcome.format === "anthropic-sse"
          ? Readable.from(anthropicStreamToOpenAI(outcome.response.body, payload.model, spend?.anthropic))
          : Readable.fromWeb(outcome.response.body);
        try { await pipeline(source, bounded, res, { signal }); }
        catch (error) { recordSpend(false); throw error; }
      };

      const runTarget = (target, isLast) => {
        const serialize = route === "audio/transcriptions" && target.provider === "openrouter" && target.model === defaultInviteModels.stt;
        const queuedAt = performance.now();
        const execute = async () => {
          queueMs += performance.now() - queuedAt;
          let outcome;
          try {
            signal.throwIfAborted();
            store.authorize(token);
            outcome = await sendUpstream(target, route === "audio/transcriptions" && !isLast);
          } catch (error) {
            if (!mainland && !signal.aborted && isLast && target.provider === "openrouter" && error.code === OPENROUTER_IN_FLIGHT_BUDGET && Number.isFinite(error.retryAfterMs)) {
              const retryAt = performance.now();
              try { await waitForRetry(error, 0, signal); }
              finally { queueMs += performance.now() - retryAt; }
              signal.throwIfAborted();
              store.authorize(token);
              outcome = await sendUpstream(target);
            } else {
              throw error;
            }
          }
          await streamOutcome(outcome, target);
        };
        return serialize ? scheduleProvider(speechQueue, "live", signal, execute, { serial: true }) : execute();
      };

      const forward = async () => {
        for (let i = 0; i < chain.length; i++) {
          const target = chain[i];
          const isLast = i === chain.length - 1;
          try {
            await runTarget(target, isLast);
            return;
          } catch (error) {
            if (signal.aborted || res.headersSent) throw error;
            if (!isLast && (RETRYABLE_UPSTREAM.has(error.status) || !error.status)) continue;
            throw error;
          }
        }
      };

      try {
        await forward();
      } finally {
        controller.abort();
        res.off("close", cancel);
        grant.release();
      }
    });
  }
  relay("chat/completions", chatPayload);
  relay("audio/transcriptions", speechPayload);
  app.use((_req, res) => res.status(404).json({ error: { message: "Unknown meeting endpoint." } }));
  app.use((error, _req, res, _next) => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    const status = Number.isInteger(error.status) ? error.status : 502;
    // In particular, never echo parse errors containing request text, codes or credentials.
    const message = error.type ? "Invalid meeting request." : error.status ? error.message : "The meeting gateway could not complete this request.";
    const code = ["INVITE_QUOTA_EXHAUSTED", "INVITE_SPEECH_QUOTA_EXHAUSTED", "INVITE_ANSWER_QUOTA_EXHAUSTED", "INVITE_DEEP_QUOTA_EXHAUSTED", "INVITE_SEARCH_QUOTA_EXHAUSTED", OPENROUTER_IN_FLIGHT_BUDGET].includes(error.code) ? error.code : undefined;
    const retryAfterSeconds = code === OPENROUTER_IN_FLIGHT_BUDGET && error.retryAfterMs > 0
      ? Math.ceil(error.retryAfterMs / 1000) : undefined;
    if (error.retryAfter) res.set("Retry-After", error.retryAfter);
    res.status(status).json({ error: { message, code, retryAfterSeconds } });
  });
  return app;
}
