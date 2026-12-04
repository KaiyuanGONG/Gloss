// A photo for the meeting record: turned upright, scaled down and encoded as
// one JPEG the gateway accepts (an inline data URL of at most 3,000,000
// characters, see chatPayload in invite-gateway.mjs).
export const MAX_IMAGE_CHARS = 2_900_000;
const STEPS = [[1600, 0.8], [1280, 0.72], [1024, 0.65]];

function canvasFor(width, height) {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function encode(bitmap, side, quality) {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = canvasFor(width, height);
  const context = canvas.getContext("2d");
  // JPEG has no transparency: a white page under it, as on paper.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: "image/jpeg", quality });
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode"))), "image/jpeg", quality));
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** @returns {Promise<{ image: string, blob: Blob }>} `image` for the model, `blob` for the thumbnail. */
export async function preparePhoto(file) {
  if (!file || !/^image\//.test(file.type || "image/")) throw new Error("请选择一张照片。");
  if (file.size > 40 * 1024 * 1024) throw new Error("这张照片太大，请换一张。");
  let bitmap, imageUrl;
  try {
    if (typeof createImageBitmap === "function") {
      try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
      catch { /* Older WebKit versions can decode the same photo as an image element. */ }
    }
    if (!bitmap) {
      const image = new Image();
      imageUrl = URL.createObjectURL(file);
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = imageUrl;
      });
      bitmap = image;
    }
  } catch {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    throw new Error("这张照片打不开，请重新拍一张。");
  }
  try {
    for (const [side, quality] of STEPS) {
      const blob = await encode(bitmap, side, quality);
      const image = await dataUrl(blob);
      if (image.length <= MAX_IMAGE_CHARS && image.startsWith("data:image/jpeg;base64,")) return { image, blob };
    }
  } catch {
    throw new Error("这张照片没能处理，请重新拍一张。");
  } finally {
    bitmap.close?.();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }
  throw new Error("这张照片太大，请靠近一点重新拍。");
}

/**
 * The model's reply in three parts, by their headings in this order; once the
 * text has begun, a line that looks like a heading is part of it. A reply
 * that ignores the headings is kept whole as the text.
 * @returns {{ title: string, points: string[], text: string }}
 */
export function readPhotoReply(reply) {
  const lines = String(reply ?? "").replace(/\r/g, "").trim().split("\n");
  const heading = /^\s*(TITLE|POINTS|TEXT)\s*[:：]\s*(.*)$/i;
  const order = ["TITLE", "POINTS", "TEXT"];
  if (heading.exec(lines[0])?.[1].toUpperCase() !== "TITLE") return { title: "", points: [], text: lines.join("\n").trim() };
  const parts = { TITLE: [], POINTS: [], TEXT: [] };
  let at = -1;
  for (const line of lines) {
    const found = at < 2 && heading.exec(line);
    const index = found ? order.indexOf(found[1].toUpperCase()) : -1;
    if (index > at) {
      at = index;
      if (found[2].trim()) parts[order[at]].push(found[2].trim());
    } else if (at >= 0) parts[order[at]].push(line);
  }
  return {
    title: parts.TITLE.join(" ").trim(),
    points: parts.POINTS.map((line) => line.replace(/^\s*[-*•·]\s*/, "").trim()).filter(Boolean).slice(0, 6),
    text: parts.TEXT.join("\n").trim(),
  };
}
