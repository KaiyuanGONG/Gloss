// The text of an uploaded document, whatever its kind. Scanned PDF pages and
// pictures are read on this computer: with Windows' own OCR where it has the
// language, and with the PaddleOCR engine (server/ocr-local.mjs) everywhere
// else and for whatever Windows could not read.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isCjkLang, isLang } from "../src/lib/languages.mjs";
import { tidyCjk } from "../src/lib/ocr-text.mjs";
import { decodeText, htmlText, pptxText, xlsxText, XLSX_LIMITS } from "./document-formats.mjs";
import { ocrLanguages, ocrSupported, readPdfText, readScreenText } from "./ocr.mjs";
import { LOCAL_OCR_MB, localOcrDownloaded, readImageLocally, readPdfPagesLocally } from "./ocr-local.mjs";
import { extractPdf } from "./pdf-text.mjs";

export const SUPPORTED_MESSAGE =
  "支持 PDF、Word（DOCX）、PowerPoint（PPTX）、Excel（XLSX）、图片（PNG、JPG、WEBP）、网页（HTML）、TXT、Markdown、CSV 和 JSON 文件。";
const PICTURE = /\.(png|jpe?g|webp)$/i;
const solid = (text) => text.replace(/\s/g, "").length;

/**
 * Which engine reads scans: "auto" (Windows' OCR first, then PaddleOCR),
 * "local" (PaddleOCR only) or "system" (Windows' OCR only, as before).
 * Set with GLOSS_DOC_OCR, for comparing the two on Windows.
 */
export function documentOcr() {
  const choice = process.env.GLOSS_DOC_OCR;
  return choice === "local" || choice === "system" ? choice : "auto";
}

/**
 * Whether OCR languages installed in Windows (BCP-47 tags) can read these
 * language codes: one of them, and every Chinese, Japanese or Korean one among
 * them (without that language Windows reads those pages as Latin letters,
 * which PaddleOCR does not).
 */
export function systemCovers(installed, langs) {
  const have = new Set(installed.map((tag) => tag.toLowerCase().split("-")[0]));
  return langs.some((code) => have.has(code)) && langs.filter((code) => isCjkLang(code)).every((code) => have.has(code));
}

/** Whether Windows' own OCR is here and can read these languages. */
async function systemReads(langs) {
  if (!ocrSupported || documentOcr() === "local") return false;
  return systemCovers(await ocrLanguages(), langs);
}

/**
 * The reader of scanned PDF pages (the `ocr` of extractPdf): Windows' OCR
 * where it can read the language, PaddleOCR for the pages still empty. The
 * engines are parameters so tests can stand in for them.
 */
export function scannedPageReader({ canReadSystem = systemReads, readSystem = readPdfText, readLocal = readPdfPagesLocally, choice = documentOcr } = {}) {
  /**
   * @param {Buffer | Uint8Array} buffer
   * @param {{ lang?: string | string[], pages: number[], maxPages: number }} options
   * @returns {Promise<null | { pageCount?: number, pages: { page: number, text: string }[], failed: number[] }>}
   */
  return async (buffer, { lang, pages, maxPages }) => {
    const wanted = pages.slice(0, maxPages);
    const langs = [lang ?? []].flat().filter(Boolean);
    let result = null;
    let systemError = null;
    if (await canReadSystem(langs)) {
      try {
        result = await readSystem(buffer, { lang: langs, pages: wanted, maxPages });
      } catch (error) {
        systemError = error;
      }
    }
    const read = (result?.pages ?? []).filter((p) => p.text?.trim());
    const missing = wanted.filter((n) => !read.some((p) => p.page === n));
    if (missing.length && choice() !== "system") {
      try {
        const local = await readLocal(buffer, { pages: missing });
        result = { pageCount: local.pageCount, pages: [...read, ...local.pages], failed: local.failed };
      } catch (error) {
        // What Windows read is kept; with nothing read, say why.
        if (!read.length) throw systemError ?? error;
      }
    }
    if (!result && systemError) throw systemError;
    return result;
  };
}
export const readScannedPages = scannedPageReader();

/** The text of a picture: Windows' OCR where it has the language, else PaddleOCR. */
async function readPicture(buffer, name, { meetingLang, targetLang } = {}) {
  const preferred = [...new Set([meetingLang, targetLang, "en"].filter((code) => isLang(code)))];
  // Windows reads PNG and JPEG; WEBP needs a codec it may not have.
  if (!/\.webp$/i.test(name) && (await systemReads(preferred))) {
    const file = path.join(tmpdir(), `gloss-picture-${process.pid}-${randomUUID()}${path.extname(name).toLowerCase()}`);
    writeFileSync(file, buffer);
    try {
      const reply = await readScreenText(file, { meetingLang: isLang(meetingLang) ? meetingLang : "en", targetLang });
      const cjk = isCjkLang(reply.lang.toLowerCase().split("-")[0]);
      const text = reply.lines.map((line) => (cjk ? tidyCjk(line.t) : line.t.trim())).filter(Boolean).join("\n");
      if (solid(text) >= 2 || documentOcr() === "system") return text;
    } catch (error) {
      if (documentOcr() === "system") throw error;
    } finally {
      await rm(file, { force: true, maxRetries: 4, retryDelay: 500 }).catch(() => {});
    }
  }
  if (documentOcr() === "system") throw new Error("本机文字识别使用 Windows 自带的 OCR，其他系统暂不支持。");
  return readImageLocally(buffer);
}

const downloadedNotice = () => `首次使用，已下载本机文字识别模型（约 ${LOCAL_OCR_MB} MB），以后直接在本机识别。`;

/**
 * @param {string} name the file name, which tells its kind
 * @param {Buffer} buffer
 * @param {{ langs?: { meetingLang?: string, targetLang?: string }, keepScans?: boolean }} [options]
 */
export async function extractDocument(name, buffer, { langs = {}, keepScans = false } = {}) {
  if (/\.pdf$/i.test(name)) {
    const fresh = !localOcrDownloaded();
    const pdf = await extractPdf(buffer, { ocr: readScannedPages, langs, keepScans });
    return {
      content: pdf.content,
      scannedPages: pdf.scannedPages,
      ocrPages: pdf.ocrPages,
      ocrRan: pdf.ocrRan,
      ...(pdf.localPages ? { localPages: pdf.localPages } : {}),
      ...(pdf.ocrError ? { ocrError: pdf.ocrError } : {}),
      ...(fresh && localOcrDownloaded() ? { notice: downloadedNotice() } : {}),
    };
  }
  if (/\.docx$/i.test(name)) {
    const mammoth = await import("mammoth");
    return { content: (await mammoth.extractRawText({ buffer })).value };
  }
  if (/\.pptx$/i.test(name)) return { content: (await pptxText(buffer)).content };
  if (/\.xlsx$/i.test(name)) {
    const sheet = await xlsxText(buffer);
    return {
      content: sheet.content,
      ...(sheet.cut
        ? { notice: `表格较大，每张工作表最多收入 ${XLSX_LIMITS.rows.toLocaleString("en-US")} 行，有 ${sheet.cut.toLocaleString("en-US")} 行没有收入。` }
        : {}),
    };
  }
  if (PICTURE.test(name)) {
    const fresh = !localOcrDownloaded();
    let text = "", ocrError;
    try { text = (await readPicture(buffer, name, langs)).trim(); }
    catch (error) {
      if (!keepScans) throw error;
      ocrError = error instanceof Error ? error.message : String(error);
    }
    if (!keepScans && solid(text) < 2) throw new Error("这张图片里没有读出文字。");
    return {
      content: text,
      ...(keepScans ? { localPages: [{ page: 1, text }], scannedPages: [1], ocrPages: solid(text) >= 2 ? [1] : [], ocrRan: true, ocrError } : {}),
      ...(solid(text) >= 2 ? { notice: fresh && localOcrDownloaded() ? downloadedNotice() : "图片里的文字已在本机识别。" } : {}),
    };
  }
  if (/\.html?$/i.test(name)) return { content: htmlText(buffer) };
  if (/\.(txt|md|markdown|csv|json|log)$/i.test(name)) return { content: decodeText(buffer) };
  throw new Error(SUPPORTED_MESSAGE);
}
