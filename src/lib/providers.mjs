// AI services: the places Gloss can send model requests to. Shared by the
// server (routing, settings) and the browser (the settings pages).
//
// A service has a `kind`, which decides how it is spoken to:
//   openrouter  OpenRouter and relays of it (model catalog with prices)
//   openai      any OpenAI-compatible API
//   anthropic   the Anthropic API, through its SDK
//   local       a model server on this computer or the local network
// A model is referred to as "<service id>::<model id>".

/**
 * @typedef {"openrouter" | "openai" | "anthropic" | "local"} ProviderKind
 * @typedef {{ chat?: string, vision?: string, stt?: string, embed?: string }} ProviderDefaults
 * @typedef {{ text?: boolean, vision?: boolean, stt?: boolean, embed?: boolean }} ProviderCaps
 * @typedef {{ id: string, name: string, kind: ProviderKind, baseUrl: string, preset?: string, defaults: ProviderDefaults, caps?: ProviderCaps, usable?: boolean }} Provider
 * @typedef {"stt" | "translate" | "answer" | "deep" | "screen" | "notes" | "embed"} Role
 * @typedef {Partial<Record<Role, string>>} Roles
 * @typedef {{ ref: string, provider: Provider, model: string, auto: boolean }} Resolved
 */

export const KINDS = ["openrouter", "openai", "anthropic", "local"];
export const PROVIDER_ID = /^[a-z0-9-]{2,32}$/;
export const ROLES = ["stt", "translate", "answer", "deep", "screen", "notes", "embed"];
/** Roles that always have a value; the others follow `answer` or are optional. */
export const REQUIRED_ROLES = ["stt", "translate", "answer", "screen"];

/** Defaults for a newly configured OpenRouter service, one per job. */
export const OPENROUTER_MODELS = {
  translate: "google/gemini-2.5-flash-lite",
  answer: "google/gemini-3.5-flash-lite",
  deep: "openai/gpt-6.2-sol",
  screen: "google/gemini-3.1-flash-lite",
  /** Glossary, running summaries and other background notes. */
  notes: "google/gemini-3.5-flash-lite",
  stt: "nvidia/parakeet-tdt-0.6b-v3",
  embed: "openai/text-embedding-3-small",
};

/**
 * Services offered by name when adding one. `caps` holds only what is known
 * for certain; the rest is read from the service's model list.
 * @type {{ id: string, name: string, nameEn: string, kind: ProviderKind, baseUrl: string, caps?: ProviderCaps, defaults?: ProviderDefaults, keyHint?: string }[]}
 */
export const PRESETS = [
  {
    id: "openrouter",
    name: "OpenRouter",
    nameEn: "OpenRouter",
    kind: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    caps: { text: true, vision: true, stt: true, embed: true },
    defaults: {
      chat: OPENROUTER_MODELS.answer,
      vision: OPENROUTER_MODELS.screen,
      stt: OPENROUTER_MODELS.stt,
      embed: OPENROUTER_MODELS.embed,
    },
    keyHint: "sk-or-…",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    nameEn: "Anthropic",
    kind: "anthropic",
    baseUrl: "",
    caps: { text: true, vision: true, stt: false, embed: false },
    keyHint: "sk-ant-…",
  },
  { id: "deepseek", name: "DeepSeek", nameEn: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com", caps: { text: true } },
  { id: "siliconflow", name: "硅基流动", nameEn: "SiliconFlow", kind: "openai", baseUrl: "https://api.siliconflow.cn/v1", caps: { text: true, stt: true } },
  { id: "bailian", name: "阿里云百炼", nameEn: "Alibaba Cloud Model Studio", kind: "openai", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", caps: { text: true, stt: false } },
  { id: "ark", name: "火山方舟", nameEn: "Volcano Ark", kind: "openai", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", caps: { text: true, stt: false, embed: true } },
  { id: "openai", name: "OpenAI", nameEn: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", caps: { text: true } },
  { id: "gemini", name: "Google Gemini", nameEn: "Google Gemini", kind: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", caps: { text: true, stt: false } },
  { id: "zhipu", name: "智谱", nameEn: "Zhipu AI", kind: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", caps: { text: true } },
  { id: "moonshot", name: "Moonshot", nameEn: "Moonshot (Kimi)", kind: "openai", baseUrl: "https://api.moonshot.cn/v1", caps: { text: true, stt: false } },
  { id: "groq", name: "Groq", nameEn: "Groq", kind: "openai", baseUrl: "https://api.groq.com/openai/v1", caps: { text: true, stt: true } },
  { id: "ollama", name: "Ollama", nameEn: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:11434/v1", caps: { text: true } },
  { id: "lmstudio", name: "LM Studio", nameEn: "LM Studio", kind: "local", baseUrl: "http://127.0.0.1:1234/v1", caps: { text: true } },
];
export const presetOf = (id) => PRESETS.find((p) => p.id === id);

/** "deepseek::deepseek-chat" → { id: "deepseek", model: "deepseek-chat" }, or null. */
export function parseRef(ref) {
  if (typeof ref !== "string") return null;
  const at = ref.indexOf("::");
  if (at < 2) return null;
  const id = ref.slice(0, at),
    model = ref.slice(at + 2);
  return PROVIDER_ID.test(id) && model ? { id, model } : null;
}
/** Read legacy invitation roles and understood-language settings without mutating storage. */
export function readProviderSettings(stored, defaults) {
  const providers = Array.isArray(stored.providers) ? stored.providers.filter(Boolean) : [];
  const roles = { ...defaults.roles, ...stored.roles };
  const invitations = new Set(providers.filter((p) => p.inviteExpiresAt).map((p) => p.id));
  const previous = parseRef(roles.answer)?.id;
  // Explicit null means the user switched back to personal services.
  const inviteService = stored.inviteService === undefined
    ? (invitations.has(previous) ? previous : null)
    : stored.inviteService;
  for (const [role, ref] of Object.entries(roles)) {
    if (invitations.has(parseRef(ref)?.id)) delete roles[role];
  }
  const understood = Array.isArray(stored.understood) ? stored.understood : [];
  const translateMode = stored.translateMode === undefined
    ? (understood.includes(stored.meetingLang ?? defaults.meetingLang) ? "gloss" : defaults.translateMode)
    : stored.translateMode;
  return { providers, roles, inviteService, understood, translateMode };
}

export const makeRef = (id, model) => `${id}::${model}`;
/** A reference with a well-formed service id and model id. */
export const isRef = (ref) => {
  const parsed = parseRef(ref);
  return !!parsed && /^[a-zA-Z0-9_./:~@-]{1,160}$/.test(parsed.model);
};

/** Which default model of a service a job uses. */
const ROLE_CAP = { stt: "stt", translate: "chat", answer: "chat", deep: "chat", notes: "chat", screen: "vision", embed: "embed" };

// OpenRouter translates with the model benchmarked for it until the user
// picks another text model for that service; other services have one text
// model for every job.
const benchmarked = (provider) => provider.kind === "openrouter" && !provider.inviteExpiresAt && provider.defaults?.chat === OPENROUTER_MODELS.answer;

/** The model a service would use for a job when nothing else was chosen. */
export function roleDefault(provider, role, privacy = false) {
  if (role === "translate" && benchmarked(provider)) return OPENROUTER_MODELS.translate;
  const defaults = provider.defaults ?? {};
  // In privacy mode the local text model also gets the screens' text.
  if (role === "screen" && privacy) return defaults.vision || defaults.chat;
  return defaults[ROLE_CAP[role]];
}

/**
 * What each job will actually use. `auto` takes the first usable service, in
 * list order, that has a model for the job; privacy mode only looks at local
 * services. A job nothing can do is null.
 * @param {{ providers?: Provider[], roles?: Roles, privacy?: boolean, inviteService?: string | null, inviteDeepModel?: string }} settings
 * @returns {Record<Role, Resolved | null>}
 */
export function resolveRoles({ providers = [], roles = {}, privacy = false, inviteService, inviteDeepModel }) {
  const found = (provider, model, auto) => (model ? { ref: makeRef(provider.id, model), provider, model, auto } : null);
  if (inviteService && !privacy) {
    const provider = providers.find((p) => p.id === inviteService && p.inviteExpiresAt && p.usable !== false);
    const defaults = provider?.defaults ?? {};
    const deep = provider?.invite?.deepChoices?.some(({ model }) => model === inviteDeepModel) ? inviteDeepModel : defaults.deep ?? defaults.chat;
    return {
      stt: found(provider, defaults.stt, false), translate: found(provider, defaults.translate ?? defaults.chat, false),
      answer: found(provider, defaults.chat, false), deep: found(provider, deep, false),
      screen: found(provider, defaults.vision, false), notes: found(provider, defaults.chat, false), embed: null,
    };
  }
  const pool = providers.filter((p) =>
    (!privacy || (p.kind === "local" && isLoopbackUrl(p.baseUrl))) &&
    (inviteService === undefined || !p.inviteExpiresAt));
  const auto = (role) => {
    for (const provider of pool) {
      if (provider.usable === false) continue;
      const hit = found(provider, roleDefault(provider, role, privacy), true);
      if (hit) return hit;
    }
    return null;
  };
  const pick = (role) => {
    const parsed = parseRef(roles[role]);
    const provider = parsed && pool.find((p) => p.id === parsed.id);
    return provider ? found(provider, parsed.model, false) : auto(role);
  };
  const answer = pick("answer");
  // Deep answers and notes follow the answer model unless they have their own.
  const follow = (role) => {
    const own = parseRef(roles[role]);
    return own && pool.some((p) => p.id === own.id) ? pick(role) : answer;
  };
  // Privacy mode recognizes speech in the browser; no service is asked.
  return {
    stt: privacy ? null : pick("stt"),
    translate: pick("translate"),
    answer,
    deep: follow("deep"),
    screen: pick("screen"),
    notes: follow("notes"),
    embed: pick("embed"),
  };
}

/**
 * Which capabilities a service has: what was set by hand or by its preset,
 * otherwise whether it has a default model for it.
 * @returns {{ text: boolean, vision: boolean, stt: boolean, embed: boolean }}
 */
export function capsOf(provider) {
  const defaults = provider.defaults ?? {},
    caps = provider.caps ?? {};
  return {
    text: caps.text ?? !!defaults.chat,
    vision: caps.vision ?? !!defaults.vision,
    stt: caps.stt ?? !!defaults.stt,
    embed: caps.embed ?? !!defaults.embed,
  };
}

// Strict privacy permits only literal loopback authorities. URL alone would
// normalize aliases such as 127.1, 0x7f000001 and percent-encoded hostnames.
export function isLoopbackUrl(url) {
  if (typeof url !== "string" ||
      !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(url)) return false;
  try {
    const { hostname } = new URL(url);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
}

// Only addresses on this computer or the local network count as local. A
// name is never trusted by how it begins ("127.evil.com" is anyone's): only
// "localhost", [::1] and a complete IPv4 address in a private range pass.
// Shared with the browser, so no node: modules here.
export function isLocalUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const { hostname, protocol } = parsed;
  if (!/^https?:$/.test(protocol)) return false;
  if (hostname === "localhost" || hostname === "[::1]") return true;
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!ip) return false;
  const [a, b, c, d] = ip.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// What a model can do, told from its name when the service does not say.
const VISION = /gpt-4o|gpt-4\.1|gpt-[56]|claude|gemini|vl|vision|pixtral|llava|minicpm-v|qwen.*vl|internvl|glm-4v/i;
const LOCAL_VISION = /llava|vision|-vl|vl:|qwen2\.5vl|qwen3-vl|gemma3|minicpm-v|moondream|bakllava|pixtral|mistral-small3\.[12]|llama3\.2-vision|granite3\.2-vision/i;
const STT_HINT = /whisper|transcribe|asr|sensevoice|parakeet|speech/i;
const EMBED_HINT = /embed|bge-|\bbge\b|\be5-|gte-|m3e/i;
const NOT_CHAT = /rerank|tts|\bimage\b|dall-e|stable-diffusion|flux|kolors|wan-|video|moderation/i;
export const namedVision = (model, kind = "openai") => (kind === "local" ? LOCAL_VISION : VISION).test(model);
export const namedStt = (model) => STT_HINT.test(model);
export const namedEmbed = (model) => EMBED_HINT.test(model) && !/rerank/i.test(model);
/** A model that takes a conversation: not a speech, embedding, reranking or image model. */
export const namedChat = (model) => !namedStt(model) && !namedEmbed(model) && !NOT_CHAT.test(model);

// Keep direct Chat Completions requests consistent in Node, the PWA and
// the invitation gateway. GPT-6.2 Sol and Astra cannot disable reasoning.
export const isGpt6 = (model) => /^(?:[^/]+\/)?gpt-6(?:$|[-.])/i.test(model);
export function gpt6RouterOptions(model, maxTokens, effort) {
  if (!isGpt6(model)) return null;
  const { level, extraTokens } = openAIReasoning(model, effort);
  return { max_tokens: maxTokens + extraTokens, reasoning: { effort: level, exclude: true } };
}
export function openAIReasoning(model, effort = "none") {
  const id = model.replace(/^[^/]+\//, "");
  const gpt6 = isGpt6(id);
  const gpt5 = /^gpt-5(?:$|[-.])(?!chat)/i.test(id);
  if (!gpt6 && !gpt5 && !/^o[134](?:[-.]|$)/i.test(id)) return null;
  const level = effort !== "none" ? effort : gpt6 ? "low"
    : gpt5 ? (/^gpt-5\.[1-9]/i.test(id) ? "none" : "minimal") : undefined;
  const extraTokens = level === "high" ? 8192 : level === "medium" ? 4096
    : level === "low" ? 2048 : level === undefined ? 1024 : 0;
  return { level, extraTokens };
}
/** Lowest non-thinking reasoning_effort supported by a direct Gemini model. */
export const geminiNoThinkingEffort = (model) =>
  /(?:^|\/)gemini-3(?:[.-]|$)/i.test(String(model ?? "").trim()) ? "minimal" : "none";

/** Compatibility with chat completions alone does not imply OpenAI speech support. */
export function supportsOpenAiSpeech(p) {
  if (!p || p.kind !== "openai" || p.inviteExpiresAt) return false;
  if (/^https:\/\/api\.openai\.com(?:\/|$)/i.test(p.baseUrl)) return true;
  if (p.id === "openai" && !p.preset && !p.caps && isLocalUrl(p.baseUrl)) return true;
  if (p.preset && p.preset !== "openai" && p.preset !== "custom") return false;
  return p.caps?.stt !== false && Boolean(p.defaults?.stt || p.caps?.stt || !p.baseUrl);
}

export const STT_ENGINES = ["auto", "cloud", "browser", "local"];
/**
 * How speech is recognized for this meeting, per audio stream.
 *   cloud    a service's speech model
 *   browser  the browser's own recognizer (microphone only, one language)
 *   local    Whisper running in the browser
 * Computer audio can only be heard by `cloud` or `local`.
 * @param {{ setting?: string, privacy?: boolean, cloud?: boolean, browser?: boolean, desktop?: boolean, source?: string, lang?: string }} input
 *   `cloud`: a service can transcribe; `browser`: the browser has a recognizer.
 * @returns {{ mic: "cloud" | "browser" | "local" | null, system: "cloud" | "local" | null }}
 */
export function pickSttEngine({ setting = "auto", privacy = false, cloud = false, browser = false, desktop = false, source = "mic", lang = "en" }) {
  const usesMic = source === "mic" || source === "both",
    usesSystem = source === "tab" || source === "both";
  // The browser's recognizer hears one known language, and not in the desktop app.
  const browserOk = browser && !desktop && lang !== "auto" && lang !== "en-fr";
  const uploaded = cloud ? "cloud" : "local";
  let mic, system;
  if (privacy || setting === "local") mic = system = "local";
  else if (setting === "cloud") mic = system = "cloud";
  else if (setting === "browser") {
    mic = browserOk ? "browser" : uploaded;
    system = uploaded;
  } else {
    mic = cloud ? "cloud" : browserOk && !usesSystem ? "browser" : "local";
    system = uploaded;
  }
  return { mic: usesMic ? mic : null, system: usesSystem ? system : null };
}
