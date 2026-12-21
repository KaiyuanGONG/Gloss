import { readSSE } from "./stream-events.mjs";
import type { ShortcutBindings } from "./shortcut-config.mjs";
import type { SpeechPipeline, SttPlan } from "./speech/contracts.ts";
export type { SpeechPipeline, SttPlan };

function uiLang(): "zh" | "en" {
  if (typeof document === "undefined") return "zh";
  try {
    const pref = JSON.parse(localStorage.getItem("gloss-appearance") || "{}")?.uiLang;
    if (pref === "en" || pref === "zh") return pref;
  } catch {
    /* private window or blocked storage */
  }
  if (/^en\b/i.test(document.documentElement.lang)) return "en";
  return typeof navigator !== "undefined" && !/^zh\b/i.test(navigator.language) ? "en" : "zh";
}
function tr(zh: string, en: string): string {
  return uiLang() === "en" ? en : zh;
}
/** Tells the server which language to write its messages in. */
const langHeader = () => ({ "X-Gloss-Lang": uiLang() });

export type Effort = "none" | "low" | "medium" | "high";
export type ReplyStyle = "concise" | "balanced" | "detailed";
export type AskMode = "reply" | "explain";
export type MeetingPresetOptions = {
  scene: string;
  sceneNote: string;
  replyStyle: ReplyStyle;
  source: "mic" | "tab" | "both" | "demo";
  screenOn: boolean;
  meetingLang: string;
  targetLang: string;
  translateMode: "full" | "gloss" | "off";
  autoAnswer: boolean;
  alertOn: boolean;
  askMode: AskMode;
};
export type MeetingPreset = MeetingPresetOptions & { id: string; name: string };
export type MeetingPresetAction =
  | { type: "save" | "update"; preset: MeetingPreset }
  | { type: "apply" | "delete"; id: string }
  | { type: "rename"; id: string; name: string };
export type AiConfigPatch = Omit<Partial<AiConfig>, "askMode" | "presets" | "activePresetId"> & {
  askMode?: AskMode | null;
  activePresetId?: null;
  presetAction?: MeetingPresetAction;
};
export type ProviderKind = "openrouter" | "openai" | "anthropic" | "local";
export type ProviderDefaults = { chat?: string; vision?: string; stt?: string; embed?: string };
export type InviteUsage = { requests: number; speechMs?: number; answers?: number; deepAnswers?: number; webSearches?: number };
export type ProviderCaps = { text: boolean; vision: boolean; stt: boolean; embed: boolean };
/** An AI service as the browser sees it: never its key, only the last four characters. */
export type Provider = {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  preset?: string;
  inviteExpiresAt?: string;
  invite?: {
    profile: "default" | "direct" | "mainland";
    speech?: { mode: "realtime" | "chunked"; provider: string };
    sources: Partial<Record<"stt" | "chat" | "vision" | "translate" | "deep", string>>;
    deepChoices: { model: string; source: string }[];
  };
  defaults: ProviderDefaults & { translate?: string; deep?: string };
  caps: ProviderCaps;
  key: string | null;
  keySource: "app" | "env" | null;
  /** It has an address, and a key where one is needed. */
  usable: boolean;
};
export type Role = "stt" | "translate" | "answer" | "deep" | "screen" | "notes" | "embed";
/** "<service id>::<model id>" per job, or "auto". */
export type Roles = Partial<Record<Role, string>>;
/** What a job actually uses; null when no service can do it. */
export type ResolvedRole = { ref: string; provider: string; name: string; model: string; auto: boolean } | null;
export type SttEngine = "auto" | "cloud" | "browser" | "local";
/** One web search result, as the server cleaned it. */
export type WebResult = { title: string; url: string; snippet: string; date?: string };
/** The web search service, without its key (only the last four characters). */
/** `trial`: the invitation in use searches through its gateway (no setup here). */
export type SearchService = {
  kind: "tavily" | "brave" | "searxng" | "bocha" | "deepseek" | "trial";
  name: string;
  baseUrl?: string;
  key: string | null;
  usable: boolean;
  provider?: string | null;
  status?: "ready" | "unavailable" | "expired" | "exhausted" | "privacy";
};
export type AiConfig = {
  providers: Provider[];
  roles: Roles;
  inviteService?: string | null;
  inviteDeepModel?: string;
  resolved: Record<Role, ResolvedRole>;
  /** The search route for the selected service mode. Invitations enable it for manual questions by default. */
  search?: SearchService | null;
  /** How speech is recognized; "auto" picks from what is connected. */
  sttEngine: SttEngine;
  /** Speech pipeline generation: "v1" (legacy) or "v2" (v1.2.0 staged pipeline). */
  speechPipeline?: SpeechPipeline;
  /** STT routing plan for v2 pipeline. */
  sttPlan?: SttPlan;
  /** Optimize capture/STT plan for far-field room audio. */
  farField?: boolean;
  /** The first-run guide was finished or skipped. */
  onboarded: boolean;
  /** Keep the screenshots of a meeting when it is saved. */
  saveScreens: boolean;
  /** Keep the meeting's recording when it is saved (it is only on this device until then). */
  saveAudio: boolean;
  qaEffort: Effort;
  deepEffort: Effort;
  /** Spoken language of the meeting, or "auto". */
  meetingLang: string;
  /** The user's language: translations, notes and explanations. */
  targetLang: string;
  /** Translate what is said, only gloss its hard words, or leave it as it is. */
  translateMode: "full" | "gloss" | "off";
  localTranslate: boolean;
  screenSensitivity: "high" | "normal" | "low";
  /** "smart": local OCR first; "image": always the screenshot; "local": nothing leaves. */
  screenMode: "smart" | "image" | "local";
  /** What colleagues call the user. */
  myNames: string[];
  alertOn: boolean;
  /** "name": alert only when a name is said; "view": also "what do you think?". */
  alertScope: "name" | "view";
  alertSound: boolean;
  /** Build glossary terms from each new document. */
  autoGlossary: boolean;
  /** Running notes every few minutes and at slide changes. */
  checkpoints: boolean;
  checkpointMinutes: 1 | 2 | 3 | 5;
  /** Minutes and a follow-up email when listening stops. */
  autoMinutes: boolean;
  /** Languages the user follows: only hard words are glossed, no translation. */
  understood: string[];
  annotateLevel: "fewer" | "more";
  /** Tell apart the voices on the other side by voiceprint. */
  diarize: boolean;
  speakerMax: number;
  separation: "fewer" | "normal" | "more";
  /** Meeting type (scenes.mjs) and the user's note about the meeting. */
  scene: string;
  sceneNote: string;
  replyStyle: ReplyStyle;
  /** Without an override, the question box opens in the scene's default mode. */
  askMode?: AskMode;
  presets: MeetingPreset[];
  activePresetId: string | null;
  /** Privacy mode: local speech recognition, local models, local OCR only. */
  privacy: boolean;
  /** Explicit opt-in for paired LAN screens while privacy mode is on. */
  privacyAllowCompanion: boolean;
  /** Missing actions use their platform defaults. An empty string disables one. */
  globalShortcuts: ShortcutBindings;
  /** The local service the privacy page edits: its address and models. */
  localBaseUrl: string;
  localModel: string;
  localEmbedModel: string;
  localStt: string;
  hfMirror: string;
  /** Some service can be called (or privacy mode is on). */
  available: boolean;
};
export type ModelOption = {
  /** "<service id>::<model id>". */
  id: string;
  name: string;
  created?: number;
  context?: number;
  /** USD per million tokens; null when the price varies by route. */
  input?: number | null;
  output?: number | null;
  vision?: boolean;
  reasoning?: "none" | "optional" | "mandatory";
  /** The service it belongs to. */
  service?: string;
  serviceName?: string;
  kind?: ProviderKind;
};
export type ModelCatalog = {
  chat: ModelOption[];
  stt: ModelOption[];
  embed: ModelOption[];
  /** Each service, and why its model list could not be loaded, if it could not. */
  services: { id: string; name: string; kind: ProviderKind; usable: boolean; count: number; error?: string }[];
  privacy?: boolean;
};
export type Usage = {
  input: number;
  output: number;
  cached: number;
  /** USD; estimated from list prices for the Anthropic API. */
  cost?: number;
  estimated?: boolean;
};
export type Timing = {
  firstTokenMs?: number;
  totalMs?: number;
  model?: string;
  cached?: boolean;
  usage?: Usage;
};
export type SourceHit = {
  title: string;
  excerpt: string;
  docId?: string;
  offset?: number;
};
export type StreamPacket = Timing & {
  truncated?: boolean;
  type: "delta" | "reset" | "done" | "sources" | "error" | "notice" | "stored" | "ocr" | "web";
  processed?: number;
  total?: number;
  failed?: number[];
  saved?: number;
  /** Web search: the query sent, the service and what it found. */
  query?: string;
  service?: string;
  results?: WebResult[];
  /** Screens: how this one was read ("text": OCR only, "image", "local"). */
  route?: "text" | "image" | "local";
  reason?: string;
  ocr?: string;
  ocrMs?: number;
  delta?: string;
  text?: string;
  error?: string;
  /** With `error`: what kind of failure, and for a bug the detail to report. */
  kind?: ErrorKind;
  code?: string;
  detail?: string;
  notice?: string;
  sources?: SourceHit[];
  retrievalMode?: string;
  imageAttached?: boolean;
};

/** What the user can do about a failure; the server sets it (server/errors.mjs). */
export type ErrorKind = "config" | "network" | "provider" | "input" | "internal";
/** A failed request, with the server's `kind` and, for bugs, the detail to report. */
export class ApiError extends Error {
  kind?: ErrorKind;
  detail?: string;
  status?: number;
  code?: string;
  retryAfterMs?: number;
  constructor(message: string, kind?: ErrorKind, detail?: string) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.detail = detail;
  }
}
/** An error as the banner shows it. */
export type AppError = { message: string; kind?: ErrorKind; detail?: string };
export function appError(error: unknown): AppError {
  if (error instanceof ApiError) return { message: error.message, kind: error.kind, detail: error.detail };
  return { message: error instanceof Error ? error.message : tr("请求失败，请重试。", "Request failed. Please retry.") };
}

// The local server is not answering at all (stopped, or still starting).
async function reach(url: string, init: RequestInit) {
  if (import.meta.env?.VITE_WEB_ONLY === "1") {
    const { reachWebRuntime } = await import("../web-runtime/router");
    return reachWebRuntime(url, init);
  }
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
    throw new ApiError(
      tr("连不上本机的 Gloss 服务，请确认它还在运行。", "Cannot reach the Gloss service on this computer. Check that it is still running."),
      "network",
    );
  }
}

/**
 * Fetch wrapper that routes `/api/*` paths through the in-browser web runtime
 * when `VITE_WEB_ONLY=1` while preserving native `fetch` Response semantics.
 */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const path =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.pathname + input.search
        : "";
  if (path.startsWith("/api/")) {
    const headers = new Headers(init.headers);
    if (!headers.has("X-Gloss-Lang")) headers.set("X-Gloss-Lang", uiLang());
    return reach(path, { ...init, headers });
  }
  return fetch(input, init);
}

export async function api<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await reach(url, {
    ...options,
    headers:
      options.body instanceof FormData
        ? { ...langHeader(), ...options.headers }
        : { "Content-Type": "application/json", ...langHeader(), ...options.headers },
  });
  const value = await res.json().catch(() => null);
  if (!res.ok || value?.error) {
    const error = new ApiError(
      value?.error || tr(`请求失败 ${res.status}`, `Request failed (${res.status})`),
      value?.kind,
      value?.detail,
    );
    if (!res.ok) error.status = res.status;
    if (typeof value?.code === "string" && /^INVITE_[A-Z_]{1,65}$/.test(value.code))
      error.code = value.code;
    const retry = res.headers.get("Retry-After")?.trim();
    const wait = retry && /^\d+$/.test(retry) ? Number(retry) * 1000
      : retry && /GMT$/i.test(retry) ? Date.parse(retry) - Date.now() : value?.retryAfterMs;
    if (Number.isFinite(wait) && wait > 0) error.retryAfterMs = wait;
    throw error;
  }
  return value as T;
}
/** A response that is a file (a recording), with the same error handling as `api`. */
export async function apiBlob(url: string, options: RequestInit = {}): Promise<Blob> {
  const res = await reach(url, { ...options, headers: { ...langHeader(), ...options.headers } });
  if (!res.ok) {
    const value = await res.json().catch(() => null);
    throw new ApiError(value?.error || tr(`请求失败 ${res.status}`, `Request failed (${res.status})`), value?.kind, value?.detail);
  }
  return res.blob();
}
export async function streamRequest(
  url: string,
  body: unknown,
  onPacket: (packet: StreamPacket) => void,
  signal: AbortSignal,
) {
  const response = await reach(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...langHeader() },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) {
    const value = await response.json().catch(() => null);
    const error = new ApiError(value?.error || tr("请求失败", "Request failed"), value?.kind, value?.detail);
    if (!response.ok) error.status = response.status;
    if (typeof value?.code === "string" && /^INVITE_[A-Z_]{1,65}$/.test(value.code)) error.code = value.code;
    throw error;
  }
  let complete = false;
  for await (const data of readSSE(response.body)) {
    const packet: StreamPacket = JSON.parse(data);
    if (packet.type === "error") {
      const error = new ApiError(packet.error || tr("生成失败", "Generation failed"), packet.kind, packet.detail);
      if (typeof packet.code === "string" && /^INVITE_[A-Z_]{1,65}$/.test(packet.code)) error.code = packet.code;
      throw error;
    }
    onPacket(packet);
    if (packet.type === "done") complete = true;
  }
  if (!complete && !signal.aborted) throw new Error(tr("连接中断，请重试。", "Connection interrupted. Please try again."));
}

/** "$0.0012" style, or "" when unknown. */
export function formatCost(usd?: number) {
  if (usd === undefined || !Number.isFinite(usd)) return "";
  if (usd === 0) return "$0";
  if (usd < 0.001) return `$${usd.toFixed(5).replace(/0+$/, "")}`;
  if (usd < 0.1) return `$${usd.toFixed(4).replace(/0+$/, "")}`;
  return `$${usd.toFixed(2)}`;
}
