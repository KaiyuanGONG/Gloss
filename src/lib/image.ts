import { INVITE_IMAGE_BYTES, SAMPLE_H, SAMPLE_W, lumaSample } from "./frame-diff.mjs";
import { COLOR_H, COLOR_W } from "./ocr-text.mjs";
import { tr } from "./i18n";

export { INVITE_IMAGE_BYTES };
/** Preserve full HD text while keeping the pixel budget bounded for larger shares. */
export const FULL_EDGE = 2048;
const TARGET_BYTES = 350 * 1024;
const TEXT_EDGE = 1568;
export const THUMB_WIDTH = 384;

type Canvas = OffscreenCanvas | HTMLCanvasElement;
function canvas(width: number, height: number): Canvas {
  return typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement("canvas"), { width, height });
}
function context(c: Canvas) {
  const ctx = c.getContext("2d") as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) throw new Error(tr("浏览器无法处理画面图片。", "The browser can't process the screen image."));
  return ctx;
}
async function toJpeg(c: Canvas, quality: number): Promise<Blob> {
  if ("convertToBlob" in c)
    return c.convertToBlob({ type: "image/jpeg", quality });
  return new Promise((resolve, reject) =>
    c.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(tr("图片编码失败。", "Could not encode the image.")))),
      "image/jpeg",
      quality,
    ),
  );
}

type Drawable = ImageBitmap | HTMLVideoElement | HTMLImageElement | VideoFrame;
const sizeOf = (image: Drawable) =>
  "displayWidth" in image
    ? { width: image.displayWidth, height: image.displayHeight }
    : "videoWidth" in image
      ? { width: image.videoWidth, height: image.videoHeight }
      : "naturalWidth" in image
        ? { width: image.naturalWidth, height: image.naturalHeight }
        : { width: image.width, height: image.height };

/** A lossless comparison must use the authorized crop, before resizing or JPEG. */
export function pixelsOf(
  image: Drawable,
  sx = 0,
  sy = 0,
  sw = sizeOf(image).width,
  sh = sizeOf(image).height,
): ImageData {
  const c = canvas(sw, sh);
  try {
    const ctx = context(c);
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    return ctx.getImageData(0, 0, sw, sh);
  } finally {
    c.width = 0;
  }
}

function jpegCanvas(image: ImageBitmap | HTMLImageElement, max: number, byWidth = false) {
  const { width: w, height: h } = sizeOf(image);
  const scale = Math.min(1, max / (byWidth ? w : Math.max(w, h)));
  const c = canvas(
    Math.max(1, Math.round(w * scale)),
    Math.max(1, Math.round(h * scale)),
  );
  const ctx = context(c);
  ctx.imageSmoothingQuality = "high";
  // Transparent PNGs would turn black in JPEG.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(image, 0, 0, c.width, c.height);
  return c;
}

/** Re-encode an image as JPEG, fitting the long edge (or the width) into `max`. */
export async function encodeJpeg(
  image: ImageBitmap | HTMLImageElement,
  max: number,
  quality: number,
  byWidth = false,
) {
  return toJpeg(jpegCanvas(image, max, byWidth), quality);
}

/** Try quality changes on the same pixels before sacrificing text resolution.
 * Dense screens may exceed the soft target. Only the invitation cap is strict. */
async function screenJpeg(image: ImageBitmap | HTMLImageElement, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const c = jpegCanvas(image, FULL_EDGE);
  let edge = Math.max(c.width, c.height);
  let result = await toJpeg(c, 0.92);
  for (const quality of [0.85, 0.78]) {
    signal?.throwIfAborted();
    if (result.size <= TARGET_BYTES) break;
    result = await toJpeg(c, quality);
  }
  signal?.throwIfAborted();
  if (result.size > TARGET_BYTES && edge > TEXT_EDGE) {
    edge = Math.max(TEXT_EDGE, Math.floor(edge * Math.sqrt(TARGET_BYTES / result.size)));
    result = await encodeJpeg(image, edge, 0.78);
  }
  // Always redraw from the source, without compounding JPEG artifacts.
  while (result.size > INVITE_IMAGE_BYTES && edge > 256) {
    signal?.throwIfAborted();
    edge = Math.max(256, Math.floor(edge * 0.8));
    result = await encodeJpeg(image, edge, 0.78);
  }
  signal?.throwIfAborted();
  if (result.size > INVITE_IMAGE_BYTES)
    throw new Error(tr("截图超过邀请服务的大小限制。", "The screenshot exceeds the invitation's image limit."));
  return result;
}

let sampler: { c: Canvas; ctx: ReturnType<typeof context> } | null = null;
/** Grayscale sample used for change detection (see frame-diff.mjs). */
export function sampleOf(
  image: Drawable,
  sx = 0,
  sy = 0,
  sw = sizeOf(image).width,
  sh = sizeOf(image).height,
) {
  if (!sampler) {
    const c = canvas(SAMPLE_W, SAMPLE_H);
    sampler = { c, ctx: context(c) };
  }
  sampler.ctx.imageSmoothingQuality = "medium";
  sampler.ctx.drawImage(image, sx, sy, sw, sh, 0, 0, SAMPLE_W, SAMPLE_H);
  return lumaSample(sampler.ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data);
}

export type Shot = {
  full: Blob;
  thumb: Blob;
  sample: Uint8Array;
  /** Colorfulness per cell (see COLOR_W), to tell charts and photos from text. */
  colors: Uint8Array;
  at: number;
  scrolled?: boolean;
};

let colorer: { c: Canvas; ctx: ReturnType<typeof context> } | null = null;
/**
 * Color of each cell of a COLOR_W × COLOR_H grid: first how colorful it is
 * (chroma 0-255) for every cell, then its hue in 10° steps (0-35).
 */
export function colorGrid(image: Drawable) {
  if (!colorer) {
    const c = canvas(COLOR_W, COLOR_H);
    colorer = { c, ctx: context(c) };
  }
  colorer.ctx.imageSmoothingQuality = "medium";
  colorer.ctx.drawImage(image, 0, 0, COLOR_W, COLOR_H);
  const rgba = colorer.ctx.getImageData(0, 0, COLOR_W, COLOR_H).data;
  const cells = COLOR_W * COLOR_H;
  const out = new Uint8Array(cells * 2);
  for (let i = 0; i < cells; i++) {
    const r = rgba[i * 4],
      g = rgba[i * 4 + 1],
      b = rgba[i * 4 + 2];
    const max = Math.max(r, g, b),
      chroma = max - Math.min(r, g, b);
    out[i] = chroma;
    let hue = 0;
    if (chroma)
      hue =
        max === r
          ? ((g - b) / chroma + 6) % 6
          : max === g
            ? (b - r) / chroma + 2
            : (r - g) / chroma + 4;
    out[cells + i] = Math.floor(hue * 6) % 36;
  }
  return out;
}

/** A screenshot in the two sizes Gloss stores, plus its change-detection sample. */
export async function shotFromBitmap(bitmap: ImageBitmap | HTMLImageElement): Promise<Shot> {
  const sample = sampleOf(bitmap);
  const colors = colorGrid(bitmap);
  const [full, thumb] = await Promise.all([
    screenJpeg(bitmap),
    encodeJpeg(bitmap, THUMB_WIDTH, 0.72, true),
  ]);
  return { full, thumb, sample, colors, at: Date.now() };
}

async function withImage<T>(file: Blob, process: (image: ImageBitmap | HTMLImageElement) => Promise<T>) {
  if (typeof createImageBitmap !== "function") {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return await process(image);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const bitmap = await createImageBitmap(file);
  try {
    return await process(bitmap);
  } finally {
    bitmap.close();
  }
}

/** Pasted or dropped image files. */
export function shotFromFile(file: Blob) {
  return withImage(file, shotFromBitmap);
}

/** Also covers previously encoded images coming from storage or imported meetings. */
export async function fitInviteImage(blob: Blob, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  if (blob.size <= INVITE_IMAGE_BYTES) return blob;
  return withImage(blob, image => screenJpeg(image, signal));
}

/** Renders SVG markup (demo slides) to a bitmap. */
export async function bitmapFromSvg(svg: string) {
  const img = new Image();
  img.decoding = "async";
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return createImageBitmap(img);
}

/** Base64 body of a Blob, without the data: prefix. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error(tr("读取图片失败。", "Could not read the image.")));
    reader.readAsDataURL(blob);
  });
}
