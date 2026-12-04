// Page pictures retained on this machine for optional, explicit model-assisted
// transcription. Only scan pages are stored. No original PDF or filename is
// used as a path. documents.json owns the text and the cache's random key.
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./config.mjs";
import { OCR_PAGE_LIMIT } from "./pdf-text.mjs";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// The trial gateway accepts three million base64 characters including the
// data URI prefix. Two MiB of JPEG leaves room for encoding overhead.
const MAX_JPEG = 2 * 1024 * 1024;
const root = path.resolve(dataDir, "document-scans");
const jobs = new Map();
export function beginScanJob(key) {
  if (jobs.has(key)) throw new Error("这份资料已经在精读中。");
  const controller = new AbortController();
  jobs.set(key, controller);
  return { signal: controller.signal, finish: () => jobs.delete(key) };
}
export function scanJobRunning(key) { return jobs.has(key); }
const folder = key => {
  if (!UUID.test(key)) throw new Error("无效的扫描资料编号。");
  return path.join(root, key);
};
const pageFile = (key, page) => {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("无效页码。");
  return path.join(folder(key), page + ".jpg");
};

export function dropScanFiles(key) {
  if (key) {
    jobs.get(key)?.abort();
    rmSync(folder(key), { recursive: true, force: true, maxRetries: 3 });
  }
}

export function scanImage(scan, page) {
  if (!scan.pages.some(p => p.page === page && p.image)) throw new Error("这页没有可供精读的本机页图。");
  return readFileSync(pageFile(scan.key, page));
}

export function scanSummary(scan) {
  if (!scan) return undefined;
  const scans = scan.pages.filter(p => p.scan);
  return {
    pages: scans.map(p => p.page),
    local: scans.filter(p => p.recognized).map(p => p.page),
    available: scans.filter(p => p.image).map(p => p.page),
    refined: scans.filter(p => typeof p.ai === "string").map(p => p.page),
  };
}

export function scanText(scan) {
  return scan.pages.map(p => (scan.pdf ? `[第 ${p.page} 页]\n` : "") + (p.ai ?? p.local)).join("\n\n");
}

export function extendScanFiles(original, addition) {
  if (original.digest !== addition.digest) throw new Error("请选择同一份原始资料。");
  for (const page of addition.pages.filter(p => p.image)) {
    const target = original.pages.find(p => p.page === page.page && p.scan);
    if (target && !target.image) {
      copyFileSync(pageFile(addition.key, page.page), pageFile(original.key, page.page));
      target.image = true;
    }
  }
}

async function renderPages(buffer, pdf, wanted, save) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  async function jpeg(canvas) {
    let bytes = await canvas.encode("jpeg", 85);
    if (bytes.length <= MAX_JPEG) return bytes;
    bytes = await canvas.encode("jpeg", 65);
    if (bytes.length <= MAX_JPEG) return bytes;
    const smaller = createCanvas(Math.max(1, Math.round(canvas.width * 0.65)), Math.max(1, Math.round(canvas.height * 0.65)));
    smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
    return jpeg(smaller);
  }
  if (!pdf) {
    const image = await loadImage(buffer);
    const scale = Math.min(1, 2000 / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    save(1, await jpeg(canvas));
    return;
  }
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false });
  try {
    const doc = await task.promise;
    for (const number of wanted) {
      const page = await doc.getPage(number);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(200 / 72, 2000 / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, background: "white" }).promise;
        save(number, await jpeg(canvas));
      } finally { page.cleanup(); }
    }
  } finally { await task.destroy(); }
}

export async function keepScanFiles(name, buffer, found, selected) {
  if (!found.localPages?.length || !found.scannedPages?.length) return undefined;
  const pdf = /\.pdf$/i.test(name);
  const key = randomUUID();
  const scans = new Set(found.scannedPages), read = new Set(found.ocrPages);
  const pages = found.localPages.map(p => ({
    page: p.page, local: p.text,
    ...(scans.has(p.page) ? { scan: true, recognized: read.has(p.page) } : {}),
  }));
  // The initial upload prepares the same first 40 pages as local OCR. An
  // explicit source re-selection can prepare another group from a long PDF.
  const allowed = selected?.length ? selected : found.scannedPages;
  const wanted = [...new Set(allowed)].filter(n => scans.has(n)).slice(0, OCR_PAGE_LIMIT);
  mkdirSync(folder(key), { recursive: true, mode: 0o700 });
  try {
    await renderPages(buffer, pdf, wanted, (n, bytes) => {
      writeFileSync(pageFile(key, n), bytes, { mode: 0o600 });
      pages[n - 1].image = true;
    });
    return { key, digest: createHash("sha256").update(buffer).digest("hex"), pdf, pages };
  } catch (error) {
    dropScanFiles(key);
    throw error;
  }
}
