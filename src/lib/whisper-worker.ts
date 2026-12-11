/// <reference lib="webworker" />
// Speech recognition on this computer: Whisper (ONNX) through transformers.js,
// in a worker so the page stays responsive. WebGPU when the computer has it,
// WebAssembly otherwise. The model is downloaded once and cached by the browser.
import { env, pipeline } from "@huggingface/transformers";
import { isGpuInitError } from "./whisper-client";
// The runtime ships with Gloss (no CDN): Vite serves and bundles these files.
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

type Request =
  | { id: number; type: "load"; model: string; mirror: string; offline: boolean; wasmOnly: boolean }
  | { id: number; type: "transcribe"; audio: Float32Array; language?: string };

type Recognizer = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<{ text: string } | { text: string }[]>;

let recognizer: Recognizer | undefined;
let device: "wasm" | "webgpu" = "wasm";

async function hasWebGpu() {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const message = event.data;
  try {
    if (message.type === "load") {
      const wasm = env.backends.onnx?.wasm;
      if (wasm) {
        wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
        wasm.numThreads = self.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined"
          ? Math.min(4, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
          : 1;
      }
      env.remoteHost = message.mirror;
      // Transformers checks Cache Storage before env.fetch. local_files_only
      // alone rejects browser workers with allowLocalModels=false, even on a hit.
      if (message.offline) env.fetch = async () => {
        throw new Error("隐私模式只使用已缓存的语音模型。请先在关闭隐私模式时下载。 / Privacy mode needs a cached speech model. Download it before enabling privacy mode.");
      };
      device = !message.wasmOnly && (await hasWebGpu()) ? "webgpu" : "wasm";
      const asr = await pipeline("automatic-speech-recognition", message.model, {
        device,
        dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
        progress_callback: (p: { status?: string; file?: string; progress?: number }) =>
          self.postMessage({ id: message.id, type: "progress", file: p.file, progress: p.progress }),
      });
      recognizer = asr as unknown as Recognizer;
      self.postMessage({ id: message.id, type: "ready", device });
      return;
    }
    if (!recognizer) throw new Error("Local speech model is not loaded");
    const began = performance.now();
    const output = await recognizer(message.audio, {
      task: "transcribe",
      ...(message.language ? { language: message.language } : {}),
      chunk_length_s: 30,
    });
    const text = (Array.isArray(output) ? output.map((o) => o.text).join(" ") : output.text).trim();
    self.postMessage({
      id: message.id,
      type: "result",
      text,
      totalMs: Math.round(performance.now() - began),
      device,
    });
  } catch (error) {
    self.postMessage({
      id: message.id,
      type: "error",
      error: error instanceof Error ? error.message : String(error),
      retryInWasm: message.type === "load" && device === "webgpu" && isGpuInitError(error),
    });
  }
};
