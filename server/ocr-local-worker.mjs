// The on-device OCR engine, in a worker thread: PaddleOCR PP-OCRv6 (small)
// models run by ONNX Runtime's WebAssembly build. A page takes seconds of CPU,
// which must not hold up live transcription or answers on the main thread.
// Pictures are decoded and PDF pages drawn here too, with @napi-rs/canvas.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { parseCharacterDict, readingOrder } from "./ocr-local-text.mjs";

const { modelDir, threads } = workerData;
/** Longest side a picture is read at; larger ones are scaled down first. */
const IMAGE_SIDE = 4000;
/** PDF pages are drawn at 200 dpi, and never longer than this. */
const PAGE_SIDE = 2400;
// Text detection on a downscaled copy: as accurate on documents and three
// times faster than at full size (measured on 200 dpi scans).
const DETECTION = { maxSideLength: 1600, limitType: "max" };

let engine = null;

async function getEngine() {
  engine ??= (async () => {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.numThreads = threads;
    ort.env.logLevel = "error";
    const { PaddleOcrService } = await import("paddleocr");
    const model = (name) => {
      const bytes = readFileSync(path.join(modelDir, name));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    };
    const runtime = {
      Tensor: ort.Tensor,
      InferenceSession: {
        create: (buffer) => ort.InferenceSession.create(buffer, { executionProviders: ["wasm"], graphOptimizationLevel: "all" }),
      },
    };
    return PaddleOcrService.createInstance({
      ort: runtime,
      modelPreset: "PP-OCRv6_small",
      detection: { modelBuffer: model("det.onnx"), ...DETECTION },
      recognition: { modelBuffer: model("rec.onnx"), charactersDictionary: parseCharacterDict(readFileSync(path.join(modelDir, "rec.yml"), "utf8")) },
    });
  })();
  try {
    return await engine;
  } catch (error) {
    engine = null;
    throw error;
  }
}

/** RGBA pixels of a canvas, on white (a transparent PNG would read as black). */
function pixels(canvas) {
  const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

async function read(image) {
  const ocr = await getEngine();
  const results = await ocr.recognize(image);
  return readingOrder(results).join("\n");
}

async function readImage(bytes, layout = false) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  let picture;
  try {
    picture = await loadImage(Buffer.from(bytes));
  } catch {
    throw new Error("图片无法打开，请换成 PNG、JPG 或 WEBP。");
  }
  const scale = Math.min(1, IMAGE_SIDE / Math.max(picture.width, picture.height));
  const width = Math.max(1, Math.round(picture.width * scale));
  const height = Math.max(1, Math.round(picture.height * scale));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(picture, 0, 0, width, height);
  const image = pixels(canvas);
  if (!layout) return read(image);
  const boxes = await (await getEngine()).recognize(image);
  const lines = boxes.filter(b => b.text?.trim() && b.box).map(({ text, box }) =>
    ({ t: text.trim(), x: box.x, y: box.y, w: box.width, h: box.height }));
  return { width, height, lines };
}

const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));

async function readPdf(bytes, pages) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: true,
    // Text drawn on a scanned page (a page number, a stamp) needs these fonts.
    standardFontDataUrl: pathToFileURL(path.join(pdfjsDir, "standard_fonts") + path.sep).href,
    cMapUrl: pathToFileURL(path.join(pdfjsDir, "cmaps") + path.sep).href,
    cMapPacked: true,
  });
  try {
    const doc = await task.promise;
    const wanted = pages.filter((n) => Number.isInteger(n) && n >= 1 && n <= doc.numPages);
    const out = [];
    const failed = [];
    for (const number of wanted) {
      try {
        const page = await doc.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(200 / 72, PAGE_SIDE / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        page.cleanup();
        const text = await read(pixels(canvas));
        out.push({ page: number, text });
        if (!text.trim()) failed.push(number);
      } catch {
        failed.push(number);
      }
    }
    return { pageCount: doc.numPages, pages: out, failed };
  } finally {
    await task.destroy();
  }
}

parentPort.on("message", async ({ id, type, data, pages }) => {
  try {
    if (type === "warm") {
      await getEngine();
      parentPort.postMessage({ id, ok: true });
    } else if (type === "image") parentPort.postMessage({ id, text: await readImage(data) });
    else if (type === "screen") parentPort.postMessage({ id, ...(await readImage(data, true)) });
    else if (type === "pdf") parentPort.postMessage({ id, ...(await readPdf(data, pages ?? [])) });
    else parentPort.postMessage({ id, error: `unknown request ${type}` });
  } catch (error) {
    parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
