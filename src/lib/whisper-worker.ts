/// <reference lib="webworker" />
// Speech recognition on this computer: Whisper (ONNX) through transformers.js,
// in a worker so the page stays responsive. WebGPU when the computer has it,
// WebAssembly otherwise. The model is downloaded once and cached by the browser.
import { env, pipeline } from "@huggingface/transformers";
// The runtime ships with Gloss (no CDN): Vite serves and bundles these files.
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

type Request =
  | { id: number; type: "load"; model: string; mirror?: string }
  | { id: number; type: "transcribe"; model: string; mirror?: string; audio: Float32Array; language?: string };

type Recognizer = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<{ text: string } | { text: string }[]>;

let loading: Promise<Recognizer> | null = null;
let loaded = "";
let device = "wasm";

function runtimeFromGloss() {
  const wasm = env.backends.onnx?.wasm;
  if (wasm) wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
}

function applyMirror(mirror?: string) {
  const host = mirror?.trim();
  env.remoteHost = host ? (host.endsWith("/") ? host : `${host}/`) : "https://huggingface.co/";
}

async function hasWebGpu() {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

function load(model: string, mirror: string | undefined, id: number) {
  applyMirror(mirror);
  const key = `${model}@${env.remoteHost}`;
  if (loading && loaded === key) return loading;
  loaded = key;
  loading = (async () => {
    runtimeFromGloss();
    device = (await hasWebGpu()) ? "webgpu" : "wasm";
    const asr = await pipeline("automatic-speech-recognition", model, {
      device: device as "webgpu" | "wasm",
      // Full-precision encoder on the GPU; 8-bit weights on the CPU.
      dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
      progress_callback: (p: { status?: string; file?: string; loaded?: number; total?: number; progress?: number }) =>
        self.postMessage({ id, type: "progress", status: p.status, file: p.file, progress: p.progress }),
    });
    return asr as unknown as Recognizer;
  })();
  loading.catch(() => {
    loading = null;
    loaded = "";
  });
  return loading;
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const message = event.data;
  try {
    const recognizer = await load(message.model, message.mirror, message.id);
    if (message.type === "load") {
      self.postMessage({ id: message.id, type: "ready", device });
      return;
    }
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
    });
  }
};
