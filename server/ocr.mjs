// Local text recognition with the OCR engine built into Windows 10/11, through
// one long-running Windows PowerShell process (server/ocr.ps1). Screenshots
// never leave the computer for this step.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cjkShare, isCjkLang, isLang } from "../src/lib/languages.mjs";
import { mergeOcr, tidyCjk } from "../src/lib/ocr-text.mjs";
import { fail as kindError, withKind } from "./errors.mjs";

const SCRIPT = fileURLToPath(new URL("./ocr.ps1", import.meta.url));

/**
 * @typedef {{ t: string, x: number, y: number, w: number, h: number }} OcrLine
 * @typedef {{ lang: string, width: number, height: number, lines: OcrLine[] }} OcrResult
 */

let helper = null;
let seq = 0;

function startHelper() {
  // Passed inline: a script file inside the desktop app's archive is not
  // readable by another process.
  const encoded = Buffer.from(readFileSync(SCRIPT, "utf8"), "utf16le").toString("base64");
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { windowsHide: true },
  );
  // An idle helper never keeps Gloss running (it exits when its input
  // closes); a request in progress does.
  const hold = (on) => {
    for (const handle of [proc, proc.stdin, proc.stdout, proc.stderr])
      on ? handle?.ref?.() : handle?.unref?.();
  };
  const pending = new Map();
  let buffer = "",
    stderr = "",
    resolveReady,
    rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  ready.catch(() => {});
  const self = { proc, ready, pending, hold };
  const fail = (error) => {
    rejectReady(error);
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    pending.clear();
    if (helper === self) helper = null;
  };
  const startup = setTimeout(() => {
    fail(new Error("本机文字识别启动超时。"));
    proc.kill();
  }, 25_000);
  ready.then(
    () => {
      clearTimeout(startup);
      if (!pending.size) hold(false);
    },
    () => clearTimeout(startup),
  );
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.ready) {
        resolveReady({ languages: [message.languages ?? []].flat() });
        continue;
      }
      const job = pending.get(message.id);
      if (!job) continue;
      pending.delete(message.id);
      if (!pending.size) hold(false);
      clearTimeout(job.timer);
      if (message.error) job.reject(new Error(`文字识别失败：${message.error}`));
      else job.resolve({ ...message, lines: [message.lines ?? []].flat() });
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  proc.on("error", (error) => fail(new Error(`无法启动本机文字识别：${error.message}`)));
  proc.on("exit", (code) =>
    fail(
      new Error(
        `本机文字识别已退出（${code}）${stderr.trim() ? `：${stderr.trim().split("\n").at(-1)}` : ""}`,
      ),
    ),
  );
  return self;
}

export const ocrSupported = process.platform === "win32";

function getHelper() {
  if (!ocrSupported)
    throw kindError("config", "本机文字识别使用 Windows 自带的 OCR，其他系统暂不支持。");
  helper ??= startHelper();
  return helper;
}

/** Installed OCR languages, e.g. ["en-US", "zh-Hans-CN"]; [] when unavailable. */
export async function ocrLanguages() {
  if (!ocrSupported) return [];
  try {
    return (await getHelper().ready).languages;
  } catch {
    return [];
  }
}

/**
 * The OCR language to use: the first installed one matching the preferences
 * ("zh" matches "zh-Hans-CN"), else the first installed one.
 * @param {string[]} preferred language codes, most wanted first
 * @param {string[]} installed BCP-47 tags
 */
export function pickOcrLanguage(preferred, installed) {
  for (const code of preferred) {
    const hit = installed.find((tag) => tag.toLowerCase().split("-")[0] === code);
    if (hit) return hit;
  }
  return installed[0] ?? "";
}

/**
 * Sends one request to the helper and waits for its reply.
 * @param {Record<string, unknown>} payload
 * @param {number} timeoutMs
 */
async function ask(payload, timeoutMs) {
  try {
    return await request(payload, timeoutMs);
  } catch (error) {
    // The recognizer failed or timed out: trying again may work.
    throw withKind(error, "provider");
  }
}
async function request(payload, timeoutMs) {
  const current = getHelper();
  await current.ready;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      current.pending.delete(id);
      if (!current.pending.size) current.hold(false);
      reject(new Error("本机文字识别超时。"));
    }, timeoutMs);
    current.pending.set(id, { resolve, reject, timer });
    current.hold(true);
    current.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
  });
}

async function installedLanguages() {
  const { languages } = await getHelper().ready;
  if (!languages.length)
    throw kindError("config", "Windows 里没有安装文字识别语言（设置 → 时间和语言 → 语言）。");
  return languages;
}

/**
 * Text lines with their boxes (pixels of the image).
 * @param {string} path an image file (JPEG or PNG)
 * @param {string[]} preferred language codes, most wanted first
 * @returns {Promise<OcrResult>}
 */
export async function recognizeText(path, preferred = []) {
  const languages = await installedLanguages();
  return ask({ path, lang: pickOcrLanguage(preferred, languages) }, 20_000);
}

/** Pages a scanned PDF may have read in one upload. */
export const PDF_PAGE_LIMIT = 40;
// Pages per request. The helper reads one request at a time, so a long PDF
// goes in small batches and a screenshot taken meanwhile waits for one batch,
// not for the whole document.
const PDF_BATCH = 3;
const isCjkTag = (tag) => isCjkLang(tag.toLowerCase().split("-")[0]);

/**
 * Text of PDF pages, rendered and read on this computer.
 *
 * `lang` is one language code or several, most likely first. When they mix a
 * CJK language with others and nothing says which the document is in, the
 * first page is read with the CJK engine and decides: that engine reads its
 * own script well and Latin text badly, and the others cannot read CJK at all.
 * @param {string} filePath
 * @param {{ lang?: string | string[], pages?: number[], maxPages?: number }} [options]
 *   `pages` are 1-based; all pages when left out. At most `maxPages` are read.
 * @returns {Promise<{ lang: string, pageCount: number, pages: { page: number, text: string }[], failed: number[] }>}
 */
export async function recognizePdfPages(filePath, { lang, pages, maxPages = PDF_PAGE_LIMIT } = {}) {
  const installed = await installedLanguages();
  const limit = Math.max(1, Math.floor(maxPages) || PDF_PAGE_LIMIT);
  const preferred = [lang ?? []].flat().filter(Boolean).map((code) => code.toLowerCase().split("-")[0]);
  const candidates = [...new Set(preferred.map((code) => pickOcrLanguage([code], installed)))].filter(
    (tag) => preferred.includes(tag.toLowerCase().split("-")[0]),
  );
  let wanted = pages
    ? [...new Set(pages.map(Number))].filter((n) => Number.isInteger(n) && n >= 1).slice(0, limit)
    : null;
  if (wanted && !wanted.length) return { lang: "", pageCount: 0, pages: [], failed: [] };

  let pageCount = 0;
  const read = async (numbers, tag) => {
    const reply = await ask(
      { kind: "pdf", path: filePath, lang: tag, pages: numbers, maxPages: numbers.length },
      20_000 + 12_000 * numbers.length,
    );
    pageCount = Number(reply.pageCount) || pageCount;
    return { tag: reply.lang || tag, pages: [reply.pages ?? []].flat() };
  };

  // The first page also tells how many pages there are.
  const head = wanted?.[0] ?? 1;
  const cjk = candidates.find(isCjkTag);
  const other = candidates.find((tag) => !isCjkTag(tag));
  let tag = candidates[0] ?? pickOcrLanguage([], installed);
  let first;
  if (cjk && other) {
    first = await read([head], cjk);
    const sample = first.pages.map((p) => p.text ?? "").join("\n");
    tag = cjkShare(sample) >= 0.3 ? cjk : other;
    if (tag === other) first = await read([head], other);
  } else first = await read([head], tag);
  tag = first.tag;

  wanted = (wanted ?? Array.from({ length: Math.min(pageCount, limit) }, (_, i) => i + 1)).filter(
    (n) => n <= pageCount,
  );
  const replies = [...first.pages];
  const rest = wanted.filter((n) => n !== head);
  for (let i = 0; i < rest.length; i += PDF_BATCH) {
    const batch = rest.slice(i, i + PDF_BATCH);
    try {
      replies.push(...(await read(batch, tag)).pages);
    } catch {
      // Keep what was read; the rest counts as failed.
      break;
    }
  }

  const tidy = isCjkTag(tag) ? tidyCjk : (text) => text.trim();
  const out = [];
  for (const reply of replies) {
    const page = Number(reply?.page);
    if (!wanted.includes(page) || out.some((p) => p.page === page)) continue;
    const text = reply.error ? "" : tidy(String(reply.text ?? ""));
    out.push({ page, text });
  }
  out.sort((a, b) => a.page - b.page);
  const failed = wanted.filter((n) => !out.some((p) => p.page === n && p.text));
  return { lang: tag, pageCount, pages: out, failed };
}

/**
 * Same, for a PDF in memory: it goes to a temporary file the helper can open,
 * deleted afterwards. `null` where local OCR is not available.
 * @param {Buffer | Uint8Array} buffer
 * @param {{ lang?: string | string[], pages?: number[], maxPages?: number }} [options]
 */
export async function readPdfText(buffer, options = {}) {
  if (!ocrSupported) return null;
  const file = path.join(tmpdir(), `gloss-pdf-${process.pid}-${randomUUID()}.pdf`);
  writeFileSync(file, buffer);
  try {
    return await recognizePdfPages(file, options);
  } finally {
    // The helper may still hold the file after a timeout.
    await rm(file, { force: true, maxRetries: 4, retryDelay: 500 }).catch(() => {});
  }
}

/**
 * Read the slide in the meeting language. Supplement a Latin engine with a
 * CJK reading when needed, or re-read Latin-heavy cells on a CJK slide.
 * @param {string} file
 * @param {{ meetingLang: string, targetLang: string }} langs
 */
export async function readScreenText(file, { meetingLang, targetLang }) {
  const meeting = isLang(meetingLang) ? meetingLang : "en";
  const first = await recognizeText(file, [meeting, "en"]);
  const cjk = [meetingLang, targetLang].find(isCjkLang);
  if (!cjk) return first;
  if (first.lang.toLowerCase().startsWith(cjk)) {
    if (!first.lines.some(latinScreenLine)) return first;
    const installed = await ocrLanguages();
    if (!installed.some((tag) => tag.toLowerCase().split("-")[0] === "en")) return first;
    const english = await recognizeText(file, ["en"]).catch(() => null);
    return english ? { ...first, lines: mergeEnglishScreenLines(first.lines, english.lines) } : first;
  }
  const installed = await ocrLanguages();
  if (!installed.some((tag) => tag.toLowerCase().startsWith(cjk))) return first;
  const second = await recognizeText(file, [cjk]);
  return { ...first, lines: mergeOcr(first.lines, second.lines) };
}

// A Chinese/Japanese/Korean page with a short model number or a single Latin
// acronym does not need another OCR pass. An English heading or name often does.
export function latinScreenLine({ t }) {
  return (t.match(/\p{Script=Latin}/gu)?.length ?? 0) >= 4 && cjkShare(t) < 0.3;
}

/** Re-read Latin-heavy cells, keeping the native reading for their neighbours. */
export function mergeEnglishScreenLines(native, english) {
  const lines = native.flatMap((cell) => {
    if (!latinScreenLine(cell)) return [cell];
    const alternatives = english.filter((line) => {
      const x = line.x + line.w / 2, y = line.y + line.h / 2;
      return cell.x <= x && x <= cell.x + cell.w && cell.y <= y && y <= cell.y + cell.h;
    });
    return alternatives.length ? mergeOcr(alternatives, [cell]) : [cell];
  });
  return [...new Set(lines)];
}

/** Stops the helper process (tests, shutdown). */
export function stopOcr() {
  helper?.proc.kill();
  helper = null;
}
