// Text of an uploaded PDF, page by page. Pages without a text layer (scans,
// photographed slides) are read with local OCR where the computer has it, and
// put back in their place.
import { cjkShare, isCjkLang, isLang } from "../src/lib/languages.mjs";

/** A page with fewer visible characters than this counts as scanned. */
export const SCANNED_BELOW = 20;
/** Scanned pages read per upload; the rest are left empty. */
export const OCR_PAGE_LIMIT = 40;

const solid = (text) => text.replace(/\s/g, "").length;
const count = (text, pattern) => (text.match(pattern) || []).length;

/**
 * The text layer of every page.
 * @param {Uint8Array} buffer
 * @returns {Promise<{ page: number, text: string }[]>}
 */
export async function pdfPages(buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
  });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const words = await page.getTextContent();
      pages.push({
        page: i,
        text: words.items.map((x) => x.str + (x.hasEOL ? "\n" : " ")).join(""),
      });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * Languages to read the scanned pages in, most likely first. The pages that
 * have a text layer show the script; a fully scanned document leaves the
 * meeting language, the user's language and English to choose from.
 * @param {{ text: string }[]} textPages
 * @param {{ meetingLang?: string, targetLang?: string }} langs
 */
export function scanLanguages(textPages, { meetingLang, targetLang } = {}) {
  const text = textPages.map((p) => p.text).join("\n");
  if (solid(text) >= SCANNED_BELOW) {
    if (cjkShare(text) >= 0.3) {
      const hangul = count(text, /\p{Script=Hangul}/gu);
      const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
      const han = count(text, /\p{Script=Han}/gu);
      if (hangul > kana + han) return ["ko"];
      return [kana * 10 > han ? "ja" : "zh"];
    }
    const latin = [meetingLang, targetLang].find((code) => isLang(code) && !isCjkLang(code));
    return [latin ?? "en"];
  }
  return [...new Set([meetingLang, targetLang, "en"].filter((code) => isLang(code)))];
}

/**
 * @typedef {(buffer: Uint8Array, options: { lang: string[], pages: number[], maxPages: number })
 *   => Promise<null | { pages: { page: number, text: string }[] }>} PdfOcr
 */

/**
 * The document text with a `[第 n 页]` heading per page.
 * @param {Uint8Array} buffer
 * @param {{ ocr?: PdfOcr | null, langs?: { meetingLang?: string, targetLang?: string }, keepScans?: boolean }} [options]
 *   `ocr` reads pages of the same PDF; leave it out where there is none.
 */
export async function extractPdf(buffer, { ocr = null, langs = {}, keepScans = false } = {}) {
  const pages = await pdfPages(buffer);
  const scannedPages = pages.filter((p) => solid(p.text) < SCANNED_BELOW).map((p) => p.page);
  const ocrPages = [];
  let ocrError;
  let tried = false;
  if (scannedPages.length && ocr) {
    const wanted = scannedPages.slice(0, OCR_PAGE_LIMIT);
    try {
      const result = await ocr(buffer, {
        lang: scanLanguages(
          pages.filter((p) => !scannedPages.includes(p.page)),
          langs,
        ),
        pages: wanted,
        maxPages: OCR_PAGE_LIMIT,
      });
      tried = !!result;
      for (const { page, text } of result?.pages ?? []) {
        const at = pages[page - 1];
        if (!at || !wanted.includes(page) || typeof text !== "string") continue;
        // Keep what the text layer had when OCR found no more than that.
        if (solid(text) <= solid(at.text)) continue;
        at.text = text.trim();
        ocrPages.push(page);
      }
    } catch (error) {
      tried = true;
      ocrError = error instanceof Error ? error.message : String(error);
    }
  }
  ocrPages.sort((a, b) => a - b);
  const content = pages.map((p) => `[第 ${p.page} 页]\n${p.text}`).join("\n\n");
  if ((!keepScans || !scannedPages.length) && content.replace(/\[第 \d+ 页\]/g, "").trim().length < 8) {
    if (!tried) throw new Error("这是扫描版 PDF，没有可提取的文字。请先 OCR 或粘贴文字。");
    throw new Error(
      `这是扫描版 PDF，本机文字识别也没有读出文字${ocrError ? `（${ocrError}）` : ""}。请粘贴文字。`,
    );
  }
  return {
    content,
    pageCount: pages.length,
    scannedPages,
    ocrPages,
    ocrRan: tried,
    ...(keepScans && scannedPages.length ? { localPages: pages } : {}),
    ...(ocrError ? { ocrError } : {}),
  };
}
