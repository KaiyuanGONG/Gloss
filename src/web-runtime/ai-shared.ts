import type { AiConfig, Role, StreamPacket, Usage } from "../lib/ai.ts";
import { cleanSpeakerRef } from "../lib/meeting-format.mjs";
import type { MemoryEntry } from "../lib/memory.mjs";
import { makeRef } from "../lib/providers.mjs";
import { apiError } from "./http.ts";
import type { BrowserProviders, ChatMessage, ChatOptions } from "./providers.ts";

export type Ui = "zh" | "en";
export type Send = (packet: StreamPacket) => void;
export type Note = { from: number; to: number; title: string; points: string[]; incomplete?: boolean };
type ChatContent = ChatMessage["content"];
type CompletionOptions = ChatOptions & { started?: number; send?: Send; allowTruncate?: boolean; validate?: (text: string) => void };

export function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export const english = (request: Request): Ui => request.headers.get("x-gloss-lang") === "en" ? "en" : "zh";
export const localized = (ui: Ui, zh: string, en: string) => ui === "en" ? en : zh;
export const outputLimit = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "OUTPUT_LIMIT";

export function totalUsage(usages: readonly (Usage | undefined)[]): Usage | undefined {
  if (!usages.length || !usages.every((usage): usage is Usage => !!usage)) return undefined;
  const cost = usages.every(usage => typeof usage.cost === "number")
    ? usages.reduce((total, usage) => total + (usage.cost ?? 0), 0) : undefined;
  return {
    input: usages.reduce((total, usage) => total + usage.input, 0),
    output: usages.reduce((total, usage) => total + usage.output, 0),
    cached: usages.reduce((total, usage) => total + usage.cached, 0),
    ...(cost === undefined ? {} : { cost, estimated: usages.some(usage => usage.estimated) }),
  };
}

export function parseMemory(value: unknown): MemoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-6000).flatMap(entry => {
    const body = text(entry?.text, 4000);
    if (!body || !Number.isFinite(entry?.at)) return [];
    const speakerRef = cleanSpeakerRef(entry?.speakerRef);
    return [{
      at: entry.at,
      kind: entry.kind === "screen" ? "screen" : "speech",
      ...(entry.who === "me" || entry.who === "them" ? { who: entry.who } : {}),
      ...(typeof entry.spk === "string" && /^(?:[A-H]|S[1-9]\d*)$/.test(entry.spk) ? { spk: entry.spk } : {}),
      ...(speakerRef ? { speakerRef } : {}),
      ...(Number.isInteger(entry.n) && entry.n > 0 ? { n: entry.n } : {}),
      text: body,
    }];
  });
}

export function parseNotes(value: unknown): Note[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-200).flatMap(note => Number.isFinite(note?.from) && Number.isFinite(note?.to) ? [{
    from: note.from,
    to: note.to,
    title: text(note.title, 120),
    points: Array.isArray(note.points)
      ? note.points.slice(0, 8).map((point: unknown) => text(point, 400)).filter(Boolean)
      : [],
    incomplete: note.incomplete === true,
  }] : []);
}

export function participantsLine(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const named = value.filter(p => /^(?:[A-H]|S[1-9]\d*)$/.test(p?.id) && text(p?.name, 40) && p?.confirmed !== false)
    .slice(0, 8).map(p => `${p.id} = ${text(p.name, 40)}`);
  return named.length ? `PARTICIPANTS: ${named.join("; ")}` : "";
}

export function imageContent(data: string, mime = "image/jpeg"): Extract<Exclude<ChatContent, string>[number], { type: "image_url" }> {
  return { type: "image_url", image_url: { url: `data:${mime};base64,${data}` } };
}

export function decodeBase64(value: unknown, limit: number, mime: string, ui: Ui): Blob {
  const invalid = mime === "audio/wav"
    ? localized(ui, "无效的音频数据。", "Invalid audio data.")
    : localized(ui, "无效的画面图片。", "Invalid screen image.");
  if (typeof value !== "string" || !value || value.length > Math.ceil(limit / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw apiError(invalid);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const raw = atob(value);
    bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
  } catch {
    throw apiError(invalid);
  }
  if (bytes.length > limit || (mime === "image/jpeg" && (bytes[0] !== 0xff || bytes[1] !== 0xd8))) {
    throw apiError(invalid);
  }
  return new Blob([bytes], { type: mime });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(""));
}

export async function runChat(
  providers: BrowserProviders, config: AiConfig, role: Role, system: string, content: ChatContent,
  { started = performance.now(), send, validate, allowTruncate, ...options }: CompletionOptions = {},
) {
  let reply = "";
  let firstTokenMs: number | undefined;
  let usage: Usage | undefined;
  const resolved = config.resolved[role];
  const provider = config.providers.find(service => service.id === resolved?.provider);
  const inviteMinutes = options.purpose === "minutes" && provider?.inviteExpiresAt
    ? makeRef(provider.id, provider.defaults.deep ?? provider.defaults.chat) : undefined;
  const model = options.model ?? (inviteMinutes || resolved?.ref);
  const messages: ChatMessage[] = [{ role: "system", content: system }, { role: "user", content }];
  try {
    for await (const delta of providers.chat(role, messages, {
      ...options,
      onUsage(value: Usage) { usage = value; options.onUsage?.(value); },
    }, config)) {
      options.signal?.throwIfAborted();
      if (!delta) continue;
      reply += delta;
      validate?.(reply);
      firstTokenMs ??= Math.round(performance.now() - started);
      send?.({ type: "delta", delta, firstTokenMs, model });
    }
  } catch (error) {
    if (allowTruncate && firstTokenMs !== undefined && outputLimit(error) && !options.signal?.aborted) {
      return { text: reply, model, firstTokenMs, totalMs: Math.round(performance.now() - started), truncated: true, usage };
    }
    throw error;
  }
  if (!reply.trim()) {
    throw apiError(localized(options.lang === "en" ? "en" : "zh", "模型没有返回内容。", "The model returned no content."), 502, "provider");
  }
  return { text: reply, model, firstTokenMs, totalMs: Math.round(performance.now() - started), usage };
}

/** Some compatible providers wrap structured replies in Markdown fences. */
export function parseJson<T>(value: string): T {
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start < 0 || end <= start) throw new SyntaxError("No JSON object");
  const body = value.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return JSON.parse(body.replace(/,\s*([}\]])/g, "$1"));
  }
}

export async function runJson<T>(
  providers: BrowserProviders, config: AiConfig, role: Role, system: string, content: ChatContent,
  options: ChatOptions = {},
) {
  const started = performance.now();
  const usages: (Usage | undefined)[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    options.signal?.throwIfAborted();
    const result = await runChat(providers, config, role, system, content, { ...options, started });
    usages.push(result.usage);
    try {
      return { ...result, usage: totalUsage(usages), data: parseJson<T>(result.text) };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw apiError(localized(options.lang === "en" ? "en" : "zh",
    "模型返回的 JSON 无法解析，请重试或换一个模型。", "The model returned invalid JSON. Retry or select another model."), 502, "provider");
}
