import { screenSystem, screenUser } from "../../server/prompts.mjs";
import type { AiConfig } from "../lib/ai.ts";
import { localScreen, ocrPrompt, ocrRows, ocrText, screenRoute } from "../lib/ocr-text.mjs";
import { namedVision, parseRef } from "../lib/providers.mjs";
import { blobToBase64, decodeBase64, imageContent, localized, runChat, text, type Send, type Ui } from "./ai-shared.ts";
import { apiError } from "./http.ts";
import type { BrowserProviders } from "./providers.ts";

type NativeTextDetector = { detect(image: ImageBitmap): Promise<Array<{ rawValue: string; boundingBox: DOMRectReadOnly }>> };
const detectorConstructor = () =>
  (globalThis as typeof globalThis & { TextDetector?: new () => NativeTextDetector }).TextDetector;

export const isScreenId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9_]{6,64}$/i.test(id);
export const screenOcrAvailable = () => typeof detectorConstructor() === "function";
export const screenImage = (value: unknown, ui: Ui) => decodeBase64(value, 6_000_000, "image/jpeg", ui);
export const INVITE_IMAGE_BYTES = 2_249_940;

function frameHash(bitmap: ImageBitmap): string {
  const width = 32;
  const height = 18;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return "frame";
  context.drawImage(bitmap, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  let hash = 2166136261;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    for (let channel = 0; channel < 3; channel++) {
      hash = Math.imul(hash ^ (pixels[offset + channel] >> 4), 16777619);
    }
  }
  return String(hash >>> 0);
}

async function readText(bitmap: ImageBitmap) {
  const Detector = detectorConstructor();
  if (!Detector) return [];
  const found = await new Detector().detect(bitmap);
  return found.slice(0, 512).map(({ rawValue, boundingBox }) => ({
    t: text(rawValue, 800),
    x: boundingBox.x,
    y: boundingBox.y,
    w: boundingBox.width,
    h: boundingBox.height,
  })).filter(line => line.t && line.w > 0 && line.h > 0);
}

function ocrUnavailable(ui: Ui) {
  return apiError(localized(ui,
    "此浏览器没有可用的本地画面文字识别。可改用视觉模型或桌面版。",
    "Local screen text recognition is unavailable in this browser. Use a vision model or the desktop app."), 422, "config");
}

async function shrinkImage(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  try {
    const scale = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Unable to prepare the screen image");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  } finally {
    bitmap.close();
  }
}

/** Automatic captures use an on-device fingerprint when there is no OCR. */
export async function inspectScreen(image: Blob, localOnly: boolean, signal: AbortSignal, ui: Ui) {
  signal.throwIfAborted();
  if (localOnly && !screenOcrAvailable()) throw ocrUnavailable(ui);
  const bitmap = await createImageBitmap(image);
  try {
    let lines: Awaited<ReturnType<typeof readText>> = [];
    try {
      lines = await readText(bitmap);
    } catch {
      if (localOnly) throw ocrUnavailable(ui);
    }
    signal.throwIfAborted();
    return {
      text: lines.length ? ocrText(ocrRows(lines)).slice(0, 8000) : localOnly ? "" : `frame ${frameHash(bitmap)}`,
      boxes: lines.map(({ x, y, w, h }) => ({
        x: x / bitmap.width, y: y / bitmap.height, w: w / bitmap.width, h: h / bitmap.height,
      })),
    };
  } finally {
    bitmap.close();
  }
}

export async function describeScreen(
  providers: BrowserProviders, config: AiConfig, input: { image?: unknown; previous?: unknown; colors?: unknown },
  image: Blob, send: Send, signal: AbortSignal, ui: Ui, model?: string,
) {
  const ref = parseRef(model ?? config.resolved.screen?.ref);
  const service = config.providers.find(provider => provider.id === ref?.id);
  const localVision = !!(service?.kind === "local" && ref &&
    (service.defaults.vision === ref.model || namedVision(ref.model, "local")));
  const previous = Array.isArray(input.previous) ? input.previous.slice(-3).map(item => text(item, 200)).filter(Boolean) : [];
  const mustRead = config.screenMode === "local" || (config.privacy && !localVision);
  if (mustRead || (config.screenMode === "smart" && screenOcrAvailable())) {
    if (!screenOcrAvailable()) throw ocrUnavailable(ui);
    const started = performance.now();
    const bitmap = await createImageBitmap(image);
    try {
      const lines = await readText(bitmap).catch(() => {
        if (mustRead) throw ocrUnavailable(ui);
        return [];
      });
      signal.throwIfAborted();
      const { width, height } = bitmap;
      let colors: Uint8Array | undefined;
      if (typeof input.colors === "string" && input.colors.length <= 16_000) {
        try { colors = Uint8Array.from(atob(input.colors), c => c.charCodeAt(0)); }
        catch { /* Missing color information is optional. */ }
      }
      const rows = ocrRows(lines);
      let { route } = screenRoute({ lines, width, height, colors, mode: config.screenMode });
      if (route === "image" && mustRead) route = rows.length && ref ? "text" : "local";
      if (route !== "image") {
        const totalMs = Math.round(performance.now() - started);
        const local = route === "local";
        send({ type: "ocr", route: local ? "local" : "text", ocr: ocrText(rows).slice(0, 4000), ocrMs: totalMs,
          reason: local ? localized(ui, "本机文字识别。", "On-device text recognition.")
            : localized(ui, "画面以文字为主。", "The screen is mostly text.") });
        if (local) {
          const info = { model: "TextDetector", firstTokenMs: totalMs, totalMs };
          send({ type: "delta", delta: localScreen(rows, height), ...info });
          send({ type: "done", ...info });
        } else {
          const { text: _, ...timing } = await runChat(providers, config, "screen", screenSystem(config.targetLang, "text"),
            [{ type: "text", text: screenUser(previous) + "\n\nSCREEN TEXT:\n" + ocrPrompt(rows, height) }],
            { purpose: "screen", model, maxTokens: 700, send, signal, lang: ui, started,
              ...(model ? {} : { expectedRef: config.resolved.screen?.ref, expectedScreenMode: config.screenMode }) });
          send({ type: "done", ...timing });
        }
        return;
      }
    } finally { bitmap.close(); }
  }
  let encoded = typeof input.image === "string" ? input.image : "";
  if (service?.inviteExpiresAt && image.size > INVITE_IMAGE_BYTES) {
    const resized = await shrinkImage(image);
    signal.throwIfAborted();
    if (resized.size > INVITE_IMAGE_BYTES) throw apiError(localized(ui,
      "截图超过邀请服务的大小限制。", "The screenshot exceeds the invitation's image limit."));
    encoded = await blobToBase64(resized);
  }
  send({ type: "ocr", route: "image", reason: localized(ui, "浏览器视觉模型。", "Browser vision model.") });
  const { text: _, ...timing } = await runChat(providers, config, "screen", screenSystem(config.targetLang), [
    imageContent(encoded),
    { type: "text", text: screenUser(previous) },
  ], {
    purpose: "screen", model, maxTokens: 700, send, signal, lang: ui,
    ...(model ? {} : { expectedRef: config.resolved.screen?.ref, expectedScreenMode: config.screenMode }),
  });
  send({ type: "done", ...timing });
}
