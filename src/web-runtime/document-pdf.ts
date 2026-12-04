import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

const resource = (path: string) => new URL(`pdfjs/${path}/`, document.baseURI).href;

async function openPdf(file: Blob) {
  return getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: resource("cmaps"),
    standardFontDataUrl: resource("standard_fonts"),
    iccUrl: resource("iccs"),
    wasmUrl: resource("wasm"),
    maxImageSize: 24_000_000,
  });
}

export async function readPdfPages(file: Blob, signal?: AbortSignal) {
  const task = await openPdf(file);
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(n);
      const words = await page.getTextContent();
      const text = words.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      pages.push({ page: n, text, scanned: text.replace(/\s/g, "").length < 20 });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Reuse the same document while transcribing several scanned pages. */
export async function withPdfImages<T>(file: Blob, work: (image: (page: number, signal: AbortSignal) => Promise<string>) => Promise<T>) {
  const task = await openPdf(file);
  try {
    const pdf = await task.promise;
    return await work(async (n, signal) => {
      signal.throwIfAborted();
      const page = await pdf.getPage(n);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 1800 / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const render = page.render({ canvas, viewport, background: "white" });
      const cancel = () => render.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await render.promise;
        signal.throwIfAborted();
        return canvas.toDataURL("image/jpeg", 0.8);
      } finally {
        signal.removeEventListener("abort", cancel);
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    });
  } finally {
    await task.destroy();
  }
}
