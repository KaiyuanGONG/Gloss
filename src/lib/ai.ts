import { readSSE } from "./stream-events.mjs";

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
export type AiConfig = {
  translateModel: string;
  qaModel: string;
  deepModel: string;
  screenModel: string;
  /** Glossary, running summaries and other background notes. */
  notesModel: string;
  sttModel: string;
  qaEffort: Effort;
  deepEffort: Effort;
  /** Spoken language of the meeting, or "auto". */
  meetingLang: string;
  /** The user's language: translations, notes and explanations. */
  targetLang: string;
  /** Translate what is said, only gloss its hard words, or leave it as it is. */
  translateMode: "full" | "gloss" | "off";
  localTranslate: boolean;
  micEngine: "browser" | "cloud";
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
  separation: "fewer" | "normal" | "more";
  /** Meeting type (scenes.mjs) and the user's note about the meeting. */
  scene: string;
  sceneNote: string;
  /** Privacy mode: local speech recognition, local models, local OCR only. */
  privacy: boolean;
  localBaseUrl: string;
  localModel: string;
  localEmbedModel: string;
  localStt: string;
  hfMirror: string;
  openrouterBaseUrl: string;
  customBaseUrl: string;
  customEmbedModel: string;
  available: boolean;
  openrouter: boolean;
  /** An Anthropic API key is configured. */
  anthropic: boolean;
  custom: boolean;
  keys: {
    openrouter: string | null;
    openrouterSource: "app" | "env" | null;
    anthropic: string | null;
    anthropicSource: "app" | "env" | null;
    custom: string | null;
    customSource: "app" | "env" | null;
  };
};
export type ModelOption = {
  id: string;
  name: string;
  created?: number;
  context?: number;
  /** USD per million tokens; null when the price varies by route. */
  input?: number | null;
  output?: number | null;
  vision?: boolean;
  reasoning?: "none" | "optional" | "mandatory";
  /** "anthropic" for models called through the Anthropic API directly. */
  provider?: string;
};
export type ModelCatalog = {
  chat: ModelOption[];
  stt: ModelOption[];
  anthropic?: boolean;
  custom?: boolean;
  privacy?: boolean;
  anthropicError?: string;
  customError?: string;
  cloudError?: string;
  localError?: string;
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
  type: "delta" | "reset" | "done" | "sources" | "error" | "notice" | "stored" | "ocr";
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
  if (!res.ok || value?.error)
    throw new ApiError(
      value?.error || tr(`请求失败 ${res.status}`, `Request failed (${res.status})`),
      value?.kind,
      value?.detail,
    );
  return value as T;
}
export async function streamRequest(
  url: string,
  body: unknown,
  onPacket: (packet: StreamPacket) => void,
  signal: AbortSignal,
) {
  const response = await reach(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...langHeader() },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) {
    const value = await response.json().catch(() => null);
    throw new ApiError(value?.error || tr("请求失败", "Request failed"), value?.kind, value?.detail);
  }
  let complete = false;
  for await (const data of readSSE(response.body)) {
    const packet: StreamPacket = JSON.parse(data);
    if (packet.type === "error")
      throw new ApiError(packet.error || tr("生成失败", "Generation failed"), packet.kind, packet.detail);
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
