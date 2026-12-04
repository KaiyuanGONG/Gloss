import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ocrLanguages, ocrSupported, readScreenText } from "./ocr.mjs";
import { localOcrDownloaded, readScreenLocally } from "./ocr-local.mjs";
import { ocrRows, ocrText } from "../src/lib/ocr-text.mjs";

async function localReading(bytes, config, file) {
  if (!ocrSupported) return readScreenLocally(bytes);
  if (file) return readScreenText(file, config);
  const dir = await mkdtemp(path.join(tmpdir(), "gloss-screen-"));
  const temp = path.join(dir, "frame.jpg");
  try {
    await writeFile(temp, bytes, { mode: 0o600 });
    return await readScreenText(temp, config);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** A short-lived, per-server cache lets a confirmed candidate reuse its local OCR. */
export function screenInspector(read = localReading) {
  const cache = new Map();
  return async (bytes, config, file) => {
    const key = createHash("sha256").update(bytes).digest("base64") + ":" + config.meetingLang + ":" + config.targetLang;
    const now = Date.now();
    for (const [id, entry] of cache) if (now - entry.at > 60_000) cache.delete(id);
    if (cache.has(key)) return cache.get(key).value;
    if (cache.size >= 8) cache.delete(cache.keys().next().value);
    const entry = { at: now, value: read(bytes, config, file) };
    cache.set(key, entry);
    try { return await entry.value; }
    catch (error) { if (cache.get(key) === entry) cache.delete(key); throw error; }
  };
}

export function previewOf({ lines, width, height }) {
  return {
    text: ocrText(ocrRows(lines)).slice(0, 8000),
    boxes: lines.slice(0, 512).map(({ x, y, w, h }) => ({ x: x / width, y: y / height, w: w / width, h: h / height })),
  };
}

export async function screenOcrInfo() {
  if (ocrSupported) return { supported: true, languages: await ocrLanguages(), platform: process.platform, engine: "windows" };
  return { supported: true, languages: localOcrDownloaded() ? ["zh", "en"] : [], platform: process.platform, engine: "paddle" };
}
