import { GLOBAL_SHORTCUT_LABELS } from "../lib/shortcut-config.mjs";
import { cleanNames } from "../lib/addressed.mjs";
import { isLang, isMeetingLang } from "../lib/languages.mjs";
import {
  capsOf, isLocalUrl, isRef, KINDS, namedVision, parseRef, presetOf, readProviderSettings, REQUIRED_ROLES, ROLES, STT_ENGINES,
} from "../lib/providers.mjs";
import { DEFAULT_REPLY_STYLE, patchMeetingPresetSettings, readMeetingPresetSettings } from "../lib/meeting-presets.mjs";
import { SPEECH_PIPELINES, STT_PLANS } from "../lib/speech/defaults.mjs";
import type { AiConfig, ErrorKind, InviteUsage, Provider, ProviderCaps, ProviderKind, Role, SearchService, SpeechPipeline, SttPlan } from "../lib/ai.ts";
import type { WebStorage } from "./storage.ts";

type Invite = NonNullable<Provider["invite"]> & {
  webSearch: boolean;
  webSearchProvider: DirectSearch | null;
};
export type SavedProvider = Omit<Provider, "usable" | "key" | "keySource" | "caps" | "invite"> & {
  caps?: Partial<ProviderCaps>;
  invite?: Invite;
};
export type DirectSearch = Exclude<SearchService["kind"], "trial">;
type SavedSearch = { kind: DirectSearch; baseUrl?: string };
export type Settings = Omit<AiConfig, "providers" | "available" | "resolved" | "search" | "localBaseUrl" | "localModel" | "localEmbedModel"> & {
  providers: SavedProvider[];
  search?: SavedSearch;
  inviteService: string | null;
  inviteDeepModel: string;
};
export const CONFIG = "config";
export const SEARCH_KEY = "web-search";
export const LOCAL_URL = "http://127.0.0.1:11434/v1";
export const MODEL_ID = /^[a-zA-Z0-9_./:~@-]{1,160}$/;
const SLOTS = ["chat", "vision", "stt", "embed"] as const;
const CAPS = ["text", "vision", "stt", "embed"] as const;
const STT_MODELS = ["tiny", "base", "small"].map((size) => "onnx-community/whisper-" + size);

const defaults: Settings = {
  providers: [], roles: { stt: "auto", translate: "auto", answer: "auto", screen: "auto" },
  inviteService: null, inviteDeepModel: "",
  sttEngine: "auto", speechPipeline: "v2", sttPlan: "auto", farField: false, onboarded: false, saveScreens: false, saveAudio: false,
  qaEffort: "none", deepEffort: "medium", meetingLang: "en", targetLang: "zh",
  translateMode: "full", localTranslate: false, screenSensitivity: "normal", screenMode: "smart",
  myNames: [], alertOn: true, alertScope: "view", alertSound: false,
  autoGlossary: true, checkpoints: true, checkpointMinutes: 2, autoMinutes: true,
  understood: [], annotateLevel: "fewer", diarize: true, speakerMax: 0, separation: "normal",
  scene: "general", sceneNote: "", privacy: false, localStt: "onnx-community/whisper-base", hfMirror: "",
  privacyAllowCompanion: false, globalShortcuts: {},
  replyStyle: DEFAULT_REPLY_STYLE, presets: [], activePresetId: null,
};

export class ProviderError extends Error {
  readonly kind: ErrorKind;
  readonly status: number;
  readonly code?: string;
  constructor(message: string, kind: ErrorKind, status: number, code?: string) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export const localize = (lang: string | undefined, zh: string, en: string) => lang === "en" ? en : zh;
export const inputError = (lang: string | undefined, zh: string, en: string) => new ProviderError(localize(lang, zh, en), "input", 400);
export const configError = (lang: string | undefined, zh: string, en: string) => new ProviderError(localize(lang, zh, en), "config", 400);
export const str = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const mask = (key = "") => !key ? null : "…" + (key.length > 4 ? key.slice(-4) : "");
export const secretKey = (id: string) => "provider:" + id;

// Keep the raw accelerator, including "" for disabled. Resolution and conflicts
// depend on the desktop platform, so validate only the stored shape here.
function desktopSettings(source: Record<string, unknown>, fallback = defaults) {
  const { privacyAllowCompanion, globalShortcuts } = source;
  return {
    privacyAllowCompanion: typeof privacyAllowCompanion === "boolean" ? privacyAllowCompanion : fallback.privacyAllowCompanion,
    globalShortcuts: globalShortcuts && typeof globalShortcuts === "object" && !Array.isArray(globalShortcuts)
      ? Object.fromEntries(Object.entries(globalShortcuts).filter(([action, key]) =>
          Object.hasOwn(GLOBAL_SHORTCUT_LABELS, action) && typeof key === "string" && key.length <= 60))
      : { ...fallback.globalShortcuts },
  };
}

export async function settings(db: WebStorage): Promise<Settings> {
  const saved = await db.get<Settings>("settings", CONFIG);
  const browserLang = !saved && typeof window !== "undefined" ? window.navigator.language.split("-")[0].toLowerCase() : "";
  const targetLang = isLang(browserLang) ? browserLang : defaults.targetLang;
  return {
    ...defaults, targetLang, ...saved, ...readMeetingPresetSettings(saved ?? {}),
    ...readProviderSettings(saved ?? {}, defaults),
    ...desktopSettings(saved ?? {}),
  };
}

export function uniqueId(providers: SavedProvider[], stem: string) {
  let id = stem;
  for (let suffix = 2; providers.some((p) => p.id === id); suffix++) id = `${stem}-${suffix}`;
  return id;
}

export function providerAddress(value: unknown, kind: ProviderKind, lang?: string) {
  const raw = str(value);
  if (!raw && kind === "anthropic") return "";
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.username || url.password || url.search || url.hash ||
    (kind === "local" ? !isLocalUrl(url) : url.protocol !== "https:")) {
    throw inputError(lang, kind === "local" ? "请输入有效的本机模型地址。" : "请输入有效的 HTTPS 接口地址。",
      kind === "local" ? "Enter a valid local model address." : "Enter a valid HTTPS API address.");
  }
  return url.href.replace(/\/+$/, "");
}

export function draftProvider(body: Record<string, unknown>, id: string, saved?: SavedProvider, lang?: string): SavedProvider {
  const kind = saved?.kind ?? body.kind;
  if (typeof kind !== "string" || !KINDS.includes(kind)) throw inputError(lang, "不认识这种服务。", "Unknown AI service type.");
  const preset = presetOf(saved?.preset ?? str(body.preset));
  if (preset && preset.kind !== kind) throw inputError(lang, "服务类型和预设不匹配。", "Service type does not match the preset.");
  const name = str(body.name ?? saved?.name ?? preset?.name).slice(0, 40);
  if (!name) throw inputError(lang, "请给这个服务起个名字。", "Name this service.");
  const baseUrl = providerAddress(body.baseUrl ?? saved?.baseUrl ?? preset?.baseUrl, kind as ProviderKind, lang);
  const defaults = body.defaults === undefined ? { ...preset?.defaults, ...saved?.defaults } : {};
  for (const slot of SLOTS) {
    const model = str(fields(body.defaults)[slot]);
    if (!model) continue;
    if (!MODEL_ID.test(model)) throw inputError(lang, "请输入有效的模型 ID。", "Enter a valid model ID.");
    defaults[slot] = model;
  }
  const caps = { ...preset?.caps, ...saved?.caps };
  for (const cap of CAPS) {
    const value = fields(body.caps)[cap];
    if (typeof value === "boolean") caps[cap] = value;
  }
  return { id, kind: kind as ProviderKind, name, baseUrl, ...(preset ? { preset: preset.id } : {}), defaults, caps };
}

export function publicProvider(provider: SavedProvider, key: string, gateway: string): Provider {
  const usable = provider.inviteExpiresAt
    ? Boolean(key && provider.baseUrl === gateway && Date.parse(provider.inviteExpiresAt) > Date.now())
    : provider.kind === "local" ? isLocalUrl(provider.baseUrl) : Boolean(key);
  return { ...provider, caps: capsOf(provider), key: mask(key), keySource: key ? "app" : null, usable };
}

function patchLocal(next: Settings, body: Record<string, unknown>, lang?: string) {
  const local = next.providers.find((p) => p.kind === "local");
  const baseUrl = typeof body.localBaseUrl === "string"
    ? providerAddress(body.localBaseUrl.trim() || LOCAL_URL, "local", lang) : local?.baseUrl ?? LOCAL_URL;
  const defaults = { ...local?.defaults };
  for (const [field, slot] of [["localModel", "chat"], ["localEmbedModel", "embed"]] as const) {
    if (body[field] === undefined || body[field] === (defaults[slot] ?? "")) continue;
    const model = str(body[field]);
    if (model && !MODEL_ID.test(model)) throw inputError(lang, "请输入有效的本机模型 ID。", "Enter a valid local model ID.");
    if (model) defaults[slot] = model;
    else delete defaults[slot];
    if (slot !== "chat") continue;
    if (model && namedVision(model, "local")) defaults.vision = model;
    else if (defaults.vision === local?.defaults?.chat) delete defaults.vision;
  }
  if (!local && baseUrl === LOCAL_URL && !Object.keys(defaults).length) return;
  const provider: SavedProvider = { ...(local ?? { id: uniqueId(next.providers, "local"), name: "Ollama", kind: "local" }), baseUrl, defaults };
  next.providers = local ? next.providers.map((p) => p === local ? provider : p) : [...next.providers, provider];
}

export function patchSettings(next: Settings, body: Record<string, unknown>, lang?: string) {
  if (body.inviteService === null) next.inviteService = null;
  if (typeof body.inviteService === "string") {
    if (!next.providers.some((p) => p.id === body.inviteService && p.inviteExpiresAt))
      throw configError(lang, "找不到这份邀请。", "This invitation was not found.");
    next.inviteService = body.inviteService;
  }
  if (body.inviteDeepModel !== undefined && next.inviteService) {
    const deep = str(body.inviteDeepModel);
    const invite = next.providers.find((p) => p.id === next.inviteService)?.invite;
    if (deep && !invite?.deepChoices.some(({ model }) => model === deep))
      throw configError(lang, "此邀请不提供这个深度模型。", "This deep-answer model is unavailable for the invitation.");
    next.inviteDeepModel = deep;
  }
  if (body.roles && typeof body.roles === "object" && !Array.isArray(body.roles)) {
    const roles = { ...defaults.roles };
    for (const role of ROLES as Role[]) {
      const ref = str(fields(body.roles)[role]);
      if (!ref || (ref === "auto" && !REQUIRED_ROLES.includes(role))) continue;
      if (ref !== "auto" && !isRef(ref)) throw inputError(lang, "请输入有效的模型 ID。", "Enter a valid model reference.");
      if (!next.providers.some((p) => p.inviteExpiresAt && p.id === parseRef(ref)?.id)) roles[role] = ref;
    }
    next.roles = roles;
  }
  for (const key of ["onboarded", "saveScreens", "saveAudio", "localTranslate", "alertOn", "alertSound",
    "autoGlossary", "checkpoints", "autoMinutes", "diarize", "privacy"] as const) {
    if (typeof body[key] === "boolean") next[key] = body[key];
  }
  function option<K extends keyof Settings>(key: K, options: readonly Settings[K][]) {
    if (options.includes(body[key] as Settings[K])) next[key] = body[key] as Settings[K];
  }
  option("sttEngine", STT_ENGINES as AiConfig["sttEngine"][]);
  option("speechPipeline", SPEECH_PIPELINES as readonly SpeechPipeline[]);
  option("sttPlan", STT_PLANS as readonly SttPlan[]);
  if (typeof body.farField === "boolean") next.farField = body.farField;
  option("qaEffort", ["none", "low", "medium", "high"]);
  option("deepEffort", ["none", "low", "medium", "high"]);
  option("translateMode", ["full", "gloss", "off"]);
  option("screenMode", ["smart", "image", "local"]);
  option("screenSensitivity", ["high", "normal", "low"]);
  option("alertScope", ["name", "view"]);
  option("annotateLevel", ["fewer", "more"]);
  option("separation", ["fewer", "normal", "more"]);
  option("checkpointMinutes", [1, 2, 3, 5]);
  option("localStt", STT_MODELS);
  if (isMeetingLang(body.meetingLang)) next.meetingLang = body.meetingLang as string;
  if (isLang(body.targetLang)) next.targetLang = body.targetLang as string;
  if (Array.isArray(body.understood)) next.understood = [...new Set(body.understood.filter(isLang))];
  if (body.myNames !== undefined) next.myNames = cleanNames(body.myNames);
  if (typeof body.speakerMax === "number" && Number.isInteger(body.speakerMax) && body.speakerMax >= 0 && body.speakerMax <= 8)
    next.speakerMax = body.speakerMax;
  if (typeof body.hfMirror === "string") next.hfMirror = body.hfMirror.trim() ? providerAddress(body.hfMirror, "openai", lang) : "";
  Object.assign(next, desktopSettings(body, next));
  patchLocal(next, body, lang);
  patchMeetingPresetSettings(next, body, lang);
}

export function usageCounts(value: unknown): InviteUsage | undefined {
  const remaining = fields(value);
  const counts = Object.fromEntries(["requests", "webSearches", "speechMs", "answers", "deepAnswers"].flatMap((key) => {
    const count = remaining[key];
    return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? [[key, count]] : [];
  }));
  return typeof counts.requests === "number" ? counts as InviteUsage : undefined;
}
