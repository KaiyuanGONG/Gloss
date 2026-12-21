// Screenshots of recognized screens, stored as JPEG files next to the meeting
// so a question can attach an earlier screen without uploading it again.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { dataDir } from "./config.mjs";
import { COLOR_H, COLOR_W } from "../src/lib/ocr-text.mjs";

export const screensDir = path.join(dataDir, "screens");
const MAX_SCREENS = 400;

export const validScreenId = (id) =>
  typeof id === "string" && /^[a-z0-9_]{6,64}$/i.test(id);
export const SCREEN_FILE = /^[a-z0-9_]{6,64}(?:-thumb)?\.jpg$/i;

/** Base64 JPEG → Buffer, or an error message for the user. */
export function decodeJpeg(value, maxBytes) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/=]+$/.test(value))
    throw new Error("无效的画面图片。");
  const buffer = Buffer.from(value, "base64");
  if (buffer.length > maxBytes) throw new Error("画面图片过大。");
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8)
    throw new Error("画面图片必须是 JPEG。");
  return buffer;
}

export function saveScreen(id, image, thumb) {
  mkdirSync(screensDir, { recursive: true });
  writeFileSync(path.join(screensDir, `${id}.jpg`), image);
  if (thumb) writeFileSync(path.join(screensDir, `${id}-thumb.jpg`), thumb);
  prune();
}

/** Path of a stored screenshot (for local text recognition). */
export function screenFile(id) {
  if (!validScreenId(id)) throw new Error("无效的画面编号。");
  const full = path.resolve(screensDir, `${id}.jpg`);
  const rel = path.relative(path.resolve(screensDir), full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("无效的画面路径。");
  return full;
}

/** The color grid sent with a screenshot (chroma, then hue), or null. */
export function decodeColors(value) {
  if (typeof value !== "string" || value.length > 16_000) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.length === COLOR_W * COLOR_H * 2 || bytes.length === COLOR_W * COLOR_H
    ? new Uint8Array(bytes)
    : null;
}

export function screenImage(id) {
  if (!validScreenId(id)) return null;
  try {
    return readFileSync(path.join(screensDir, `${id}.jpg`));
  } catch {
    return null;
  }
}

// Delete only the JPEG pairs in this snapshot. Never remove the directory
// (or files created in it after enumeration) during a meeting transition.
export function clearScreens() {
  let files;
  try {
    files = readdirSync(screensDir).filter((name) => SCREEN_FILE.test(name));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const name of files) rmSync(path.join(screensDir, name), { force: true });
}

// Keep the newest screens; a long meeting cannot fill the disk.
function prune() {
  const files = readdirSync(screensDir).filter(
    (f) => f.endsWith(".jpg") && !f.endsWith("-thumb.jpg"),
  );
  if (files.length <= MAX_SCREENS) return;
  const byAge = files
    .map((f) => ({ f, t: statSync(path.join(screensDir, f)).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  for (const { f } of byAge.slice(0, files.length - MAX_SCREENS)) {
    rmSync(path.join(screensDir, f), { force: true });
    rmSync(path.join(screensDir, f.replace(/\.jpg$/, "-thumb.jpg")), {
      force: true,
    });
  }
}
