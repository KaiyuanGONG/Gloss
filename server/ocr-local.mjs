// On-device text recognition on every system, for scanned documents and
// pictures: PaddleOCR's PP-OCRv6 small models (Apache-2.0) run in a worker
// thread with ONNX Runtime's WebAssembly build. The models are downloaded the
// first time they are needed, from Hugging Face or the mirror set in Settings,
// and checked against fixed hashes; after that nothing leaves the computer,
// so privacy mode can use it (like the browser's Whisper model).
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { once } from "node:events";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { fetchCloudResource } from "./llm.mjs";
import { dataDir, settings } from "./config.mjs";
import { fail, withKind } from "./errors.mjs";

/** The models, pinned to one revision each, with their sizes and SHA-256. */
export const LOCAL_OCR_MODEL = {
  name: "PP-OCRv6_small",
  files: [
    {
      name: "det.onnx",
      repo: "PaddlePaddle/PP-OCRv6_small_det_onnx",
      revision: "28fe5895c24fd108c19eb3e8479f4ab385fbfc62",
      path: "inference.onnx",
      size: 9_880_512,
      sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
    },
    {
      name: "rec.onnx",
      repo: "PaddlePaddle/PP-OCRv6_small_rec_onnx",
      revision: "b8f84f0b80c529de40b4fbb3544b84fa7233a513",
      path: "inference.onnx",
      size: 21_159_378,
      sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
    },
    {
      name: "rec.yml",
      repo: "PaddlePaddle/PP-OCRv6_small_rec_onnx",
      revision: "b8f84f0b80c529de40b4fbb3544b84fa7233a513",
      path: "inference.yml",
      size: 150_579,
      sha256: "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1",
    },
  ],
};
/** Megabytes the first download takes. */
export const LOCAL_OCR_MB = Math.round(LOCAL_OCR_MODEL.files.reduce((sum, f) => sum + f.size, 0) / 1e6);

const HUGGING_FACE = "https://huggingface.co";
const IDLE_MS = 3 * 60_000;

/** Where the models are kept: GLOSS_OCR_MODEL_DIR, else data/models/ocr/<name>. */
export function localOcrDir() {
  return process.env.GLOSS_OCR_MODEL_DIR || path.join(dataDir, "models", "ocr", LOCAL_OCR_MODEL.name);
}

/** Whether every model file is in place (each was checked when it arrived). */
export function localOcrDownloaded(dir = localOcrDir(), files = LOCAL_OCR_MODEL.files) {
  return files.every((file) => {
    try {
      return statSync(path.join(dir, file.name)).size === file.size;
    } catch {
      return false;
    }
  });
}

/** The address of one model file, on Hugging Face or a mirror of it. */
export function modelUrl(file, mirror = "") {
  const base = (mirror || HUGGING_FACE).replace(/\/+$/, "");
  return `${base}/${file.repo}/resolve/${file.revision}/${file.path}`;
}

async function download(file, dir, mirror) {
  const target = path.join(dir, file.name);
  const partial = `${target}.part-${process.pid}`;
  try {
    const res = await fetchCloudResource(modelUrl(file, mirror), { redirect: "follow", signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const hash = createHash("sha256");
    const out = createWriteStream(partial);
    for await (const chunk of res.body) {
      hash.update(chunk);
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "close");
    if (hash.digest("hex") !== file.sha256) throw new Error("文件校验不一致。");
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

let downloading = null;
/**
 * Downloads the models unless they are already here. One download at a time;
 * callers that come meanwhile wait for it. `files` and `dir` are for tests.
 * @returns {Promise<boolean>} whether anything was downloaded
 */
export function ensureLocalOcrModel({ mirror = settings({ raw: true }).hfMirror, files = LOCAL_OCR_MODEL.files, dir = localOcrDir() } = {}) {
  if (localOcrDownloaded(dir, files)) return Promise.resolve(false);
  if (settings({ raw: true }).privacy)
    return Promise.reject(fail("config", "隐私模式下只能使用已缓存的本机文字识别模型。"));
  downloading ??= (async () => {
    mkdirSync(dir, { recursive: true });
    for (const file of files) {
      try {
        if (statSync(path.join(dir, file.name)).size === file.size) continue;
      } catch {
        /* not here yet */
      }
      try {
        await download(file, dir, mirror);
      } catch (error) {
        const reason = error?.name === "TimeoutError" ? "超时" : error instanceof Error ? error.message : String(error);
        throw fail("provider", `下载本机文字识别模型失败：${reason}`);
      }
    }
    return true;
  })().finally(() => {
    downloading = null;
  });
  return downloading;
}

// --- The worker -----------------------------------------------------------

let worker = null;
let seq = 0;
const pending = new Map();
let idle = null;

// In the desktop app the server sits in an archive another thread cannot load
// from; the worker and its packages are unpacked next to it (package.json).
function workerUrl() {
  const file = fileURLToPath(new URL("./ocr-local-worker.mjs", import.meta.url));
  const unpacked = file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return pathToFileURL(existsSync(unpacked) ? unpacked : file);
}

function failAll(error) {
  for (const job of pending.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  const threads = Math.max(1, Math.min(4, availableParallelism()));
  const current = new Worker(workerUrl(), { workerData: { modelDir: localOcrDir(), threads } });
  current.on("message", ({ id, error, ...reply }) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    clearTimeout(job.timer);
    if (error) job.reject(new Error(`文字识别失败：${error}`));
    else job.resolve(reply);
    if (!pending.size) restIdle();
  });
  current.on("error", (error) => failAll(new Error(`无法启动本机文字识别：${error.message}`)));
  current.on("exit", (code) => {
    if (worker === current) worker = null;
    failAll(new Error(`本机文字识别已退出（${code}）`));
  });
  // An idle engine never keeps Gloss running.
  current.unref();
  worker = current;
  return current;
}

// The models and their buffers hold several hundred megabytes: let them go
// when no document has been read for a while.
function restIdle() {
  clearTimeout(idle);
  idle = setTimeout(stopLocalOcr, IDLE_MS);
  idle.unref?.();
}

function call(message, timeoutMs, transfer = []) {
  clearTimeout(idle);
  const current = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(withKind(new Error("本机文字识别超时。"), "provider"));
      // A page stuck in the engine would hold every later request.
      stopLocalOcr();
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    current.postMessage({ id, ...message }, transfer);
  });
}

const copy = (buffer) => new Uint8Array(buffer).buffer;

/**
 * The text of a picture, top to bottom, read on this computer.
 * @param {Buffer | Uint8Array} buffer PNG, JPEG or WEBP
 * @returns {Promise<string>}
 */
export async function readImageLocally(buffer) {
  await ensureLocalOcrModel();
  const data = copy(buffer);
  const { text } = await call({ type: "image", data }, 120_000, [data]);
  return text;
}

/** Text and bounding boxes for choosing a region and recognizing changed slides. */
export async function readScreenLocally(buffer) {
  await ensureLocalOcrModel();
  const data = copy(buffer);
  const { width, height, lines } = await call({ type: "screen", data }, 120_000, [data]);
  return { width, height, lines };
}

/**
 * Text of PDF pages, drawn and read on this computer.
 * @param {Buffer | Uint8Array} buffer
 * @param {{ pages: number[] }} options 1-based page numbers
 * @returns {Promise<{ pageCount: number, pages: { page: number, text: string }[], failed: number[] }>}
 */
export async function readPdfPagesLocally(buffer, { pages }) {
  await ensureLocalOcrModel();
  const data = copy(buffer);
  return call({ type: "pdf", data, pages }, 60_000 + 60_000 * pages.length, [data]);
}

/** Stops the engine and frees its memory (idle, tests, shutdown). */
export function stopLocalOcr() {
  clearTimeout(idle);
  const current = worker;
  worker = null;
  failAll(new Error("本机文字识别已停止。"));
  void current?.terminate();
}
