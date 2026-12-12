// Gloss v1.2.0 — Silero VAD v5 ONNX runner + adaptive energy fallback (browser + Node safe, zero node: deps).

import { speechBus } from "./bus.mjs";
import { DEFAULT_GATE_POLICY } from "./defaults.mjs";
import { createSpeechGate } from "./gate-policy.mjs";

/** @typedef {import("./contracts.ts").ChannelId} ChannelId */
/** @typedef {import("./contracts.ts").GateEvent} GateEvent */
/** @typedef {import("./contracts.ts").GatePolicy} GatePolicy */
/** @typedef {import("./contracts.ts").MonoMs} MonoMs */
/** @typedef {import("./contracts.ts").PcmFrame} PcmFrame */

export const SILERO_SAMPLE_RATE = 16_000;
export const SILERO_WINDOW_SAMPLES = 512; // 32 ms @ 16 kHz
export const SILERO_CONTEXT_SAMPLES = 64; // 4 ms trailing context prepended in v5
export const SILERO_INPUT_SAMPLES = SILERO_WINDOW_SAMPLES + SILERO_CONTEXT_SAMPLES; // 576
export const SILERO_STATE_SHAPE = Object.freeze([2, 1, 128]);
export const SILERO_STATE_SIZE = 2 * 1 * 128;
export const SILERO_WINDOW_MS = (SILERO_WINDOW_SAMPLES / SILERO_SAMPLE_RATE) * 1000; // 32 ms
// Ten missed windows still leave room for the capture worker's 500 ms flush.
const INFERENCE_TIMEOUT_MS = 10 * SILERO_WINDOW_MS;

export const SILERO_VAD_V5 = Object.freeze({
  id: "silero-vad-v5.1.2",
  name: "silero_vad_v5.onnx",
  url: "/vad/silero-v5.1.2.onnx",
  size: 2_327_524,
  sha256: "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f",
  maxBytes: 4 * 1024 * 1024,
});

const ENERGY_BASE_THRESHOLD = 0.006;
const ENERGY_MULTIPLIER = 3;
const ENERGY_FLOOR_MIN = 0.0003;
const ENERGY_FLOOR_MAX = 0.012;
const ENERGY_WARMUP_S = 0.3;
const ENERGY_FLOOR_RISE_S = 1.5;
const ENERGY_FLOOR_FALL_S = 0.3;
const ENERGY_STEADY_S = 2.5;
const ENERGY_STEADY_RISE_S = 2.0;
const ENERGY_ONSET_WINDOWS = 12; // 384 ms of background before a possible syllable
const ENERGY_ONSET_HOLD_MS = 750;
const ENERGY_FAINT_RMS = 0.0005;
const ENERGY_PITCH_GAP_MS = 7 * SILERO_WINDOW_MS;
const ENERGY_FAINT_HOLD_MS = 850;

const CACHE_NAME = "gloss-vad-models-v1";
const IDB_NAME = "gloss-vad-models";
const IDB_STORE = "models";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** @type {WeakMap<object, Map<string, Promise<Uint8Array>>>} */
const inflightByCache = new WeakMap();
const defaultInflightKey = {};

/**
 * Compute lowercase SHA-256 hex digest using Web Crypto.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto subtle.digest is unavailable.");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Validate a model download URL (HTTPS, or HTTP/HTTPS on loopback for local dev/tests).
 * @param {string} value
 * @returns {string}
 */
export function validateDownloadUrl(value) {
  const parsed = new URL(value, globalThis.location?.href || "https://gloss.local");
  if (parsed.username || parsed.password) {
    throw new Error("VAD model URL must not include credentials.");
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  const isSameOrigin = Boolean(globalThis.location?.origin && parsed.origin === globalThis.location.origin);
  if (parsed.protocol !== "https:" && !isLoopback && !isSameOrigin) {
    throw new Error("VAD model URL must use HTTPS.");
  }
  return parsed.href;
}

/** @param {Float32Array} samples */
export function rmsOfFloat(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

/** @param {Int16Array | Float32Array} samples */
export function toFloat32Pcm(samples) {
  if (samples instanceof Float32Array) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    out[i] = v < 0 ? v / 32768 : v / 32767;
  }
  return out;
}

/**
 * Browser model cache backed by Cache Storage with IndexedDB fallback.
 * @param {string} [cacheName]
 */
export function createBrowserModelCache(cacheName = CACHE_NAME) {
  const cacheUrl = (key) => {
    const origin = globalThis.location?.origin;
    const base = origin && origin !== "null" ? origin : "https://gloss.local";
    return `${base}/__gloss-vad-cache/${encodeURIComponent(key)}`;
  };

  function openIdb() {
    const idb = globalThis.indexedDB;
    if (!idb) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = idb.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbGet(key) {
    const db = await openIdb();
    if (!db) return null;
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => {
          const val = req.result;
          resolve(val instanceof ArrayBuffer ? new Uint8Array(val) : val instanceof Uint8Array ? val : null);
        };
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    } finally {
      db.close();
    }
  }

  async function idbSet(key, bytes) {
    const db = await openIdb();
    if (!db) return;
    try {
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        tx.objectStore(IDB_STORE).put(copy.buffer, key);
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => resolve(undefined);
        tx.onabort = () => resolve(undefined);
      });
    } finally {
      db.close();
    }
  }

  async function idbDelete(key) {
    const db = await openIdb();
    if (!db) return;
    try {
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => resolve(undefined);
      });
    } finally {
      db.close();
    }
  }

  return {
    /** @param {string} key @returns {Promise<Uint8Array | null>} */
    async get(key) {
      try {
        if (typeof globalThis.caches !== "undefined") {
          const store = await globalThis.caches.open(cacheName);
          const match = await store.match(cacheUrl(key));
          if (match) return new Uint8Array(await match.arrayBuffer());
        }
      } catch {
        /* Fall back to IndexedDB. */
      }
      return idbGet(key);
    },

    /** @param {string} key @param {Uint8Array} bytes */
    async set(key, bytes) {
      try {
        if (typeof globalThis.caches !== "undefined") {
          const store = await globalThis.caches.open(cacheName);
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          await store.put(
            cacheUrl(key),
            new Response(copy.buffer, { headers: { "Content-Type": "application/octet-stream" } }),
          );
          return;
        }
      } catch {
        /* Fall back to IndexedDB. */
      }
      await idbSet(key, bytes);
    },

    /** @param {string} key */
    async delete(key) {
      try {
        if (typeof globalThis.caches !== "undefined") {
          const store = await globalThis.caches.open(cacheName);
          await store.delete(cacheUrl(key));
        }
      } catch {
        /* Ignore cache delete errors. */
      }
      await idbDelete(key);
    },
  };
}

/**
 * Verify model payload size and SHA-256 checksum when expected values are given.
 * @param {Uint8Array} bytes
 * @param {{ size?: number | null, sha?: string | null, limit?: number | null }} expected
 */
async function verifyModelBytes(bytes, expected) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return false;
  if (expected.limit && bytes.byteLength > expected.limit) return false;
  if (typeof expected.size === "number" && expected.size > 0 && bytes.byteLength !== expected.size) {
    return false;
  }
  if (expected.sha) {
    try {
      const actual = await sha256Hex(bytes);
      if (actual !== expected.sha.toLowerCase()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Read a fetch Response body while bounding memory against `maxBytes`.
 * @param {Response} response
 * @param {number} maxBytes
 */
async function readBoundedResponse(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (maxBytes && buf.byteLength > maxBytes) {
      throw new Error("Silero VAD model download exceeds max allowed size.");
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (maxBytes && total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Silero VAD model download exceeds max allowed size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Load Silero VAD v5 model bytes from cache or on-demand download (blocked when `privacy` is true).
 * @param {{
 *   model?: typeof SILERO_VAD_V5,
 *   modelUrl?: string,
 *   modelBytes?: Uint8Array | ArrayBuffer,
 *   privacy?: boolean,
 *   cache?: { get: (k: string) => Promise<Uint8Array | null>, set: (k: string, b: Uint8Array) => Promise<void>, delete?: (k: string) => Promise<void> },
 *   fetcher?: typeof fetch,
 *   expectedSize?: number | null,
 *   expectedSha256?: string | null,
 *   maxBytes?: number | null,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 * }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function loadSileroModelBytes(options = {}) {
  const model = options.model ?? SILERO_VAD_V5;
  const url = options.modelUrl || model.url;
  const usingDefault = !options.modelUrl || options.modelUrl === model.url;
  const expectedSize = options.expectedSize !== undefined ? options.expectedSize : (usingDefault ? model.size : null);
  const expectedSha = options.expectedSha256 !== undefined ? options.expectedSha256 : (usingDefault ? model.sha256 : null);
  const limit = options.maxBytes ?? model.maxBytes;

  if (options.modelBytes) {
    const bytes = options.modelBytes instanceof Uint8Array
      ? options.modelBytes
      : new Uint8Array(options.modelBytes);
    const valid = await verifyModelBytes(bytes, { size: options.expectedSize ?? null, sha: options.expectedSha256 ?? null, limit });
    if (!valid) throw new Error("Provided Silero VAD model bytes failed validation.");
    return bytes;
  }

  const cache = options.cache ?? createBrowserModelCache();
  const cacheKey = usingDefault ? model.id : url;

  const cached = await cache.get(cacheKey).catch(() => null);
  if (cached) {
    if (await verifyModelBytes(cached, { size: expectedSize, sha: expectedSha, limit })) {
      return cached;
    }
    await cache.delete?.(cacheKey).catch(() => {});
  }

  if (options.privacy) {
    throw new Error("Silero VAD model is not cached locally and network download is disabled in privacy mode.");
  }

  const fetcher = options.fetcher ?? globalThis.fetch;
  if (typeof fetcher !== "function") {
    throw new Error("Fetch API is unavailable for downloading Silero VAD.");
  }

  const dedupeBucketKey = options.cache || defaultInflightKey;
  let bucket = inflightByCache.get(dedupeBucketKey);
  if (!bucket) {
    bucket = new Map();
    inflightByCache.set(dedupeBucketKey, bucket);
  }
  const jobKey = `${cacheKey}|${url}`;
  // A gate may cancel its own download without cancelling other consumers.
  const share = !options.fetcher && !options.signal;
  const existing = share ? bucket.get(jobKey) : undefined;
  if (existing) return existing;

  const downloadPromise = (async () => {
    const safeUrl = validateDownloadUrl(url);
    const timeoutMs = options.timeoutMs ?? 60_000;
    options.signal?.throwIfAborted();
    const timeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    const signal = options.signal && timeout ? AbortSignal.any([options.signal, timeout]) : options.signal ?? timeout;
    const response = await fetcher(safeUrl, signal ? { signal } : undefined);
    if (!response || !response.ok) {
      await response?.body?.cancel?.().catch(() => {});
      throw new Error(`Failed to download Silero VAD model (${response?.status ?? "network error"}).`);
    }
    const bytes = await readBoundedResponse(response, limit);
    const valid = await verifyModelBytes(bytes, { size: expectedSize, sha: expectedSha, limit });
    if (!valid) {
      throw new Error("Silero VAD model checksum or size verification failed.");
    }
    await cache.set(cacheKey, bytes).catch(() => {});
    return bytes;
  })();

  if (share) {
    bucket.set(jobKey, downloadPromise);
    downloadPromise.finally(() => {
      if (bucket.get(jobKey) === downloadPromise) bucket.delete(jobKey);
    }).catch(() => {});
  }

  return downloadPromise;
}

const clampFloor = (v) => Math.min(ENERGY_FLOOR_MAX, Math.max(ENERGY_FLOOR_MIN, v));
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);

/**
 * Adaptive noise-floor RMS energy detector used as fallback when Silero ONNX is unavailable.
 */
export function createEnergyVad() {
  let floor = ENERGY_FLOOR_MIN;
  let heardSec = 0;
  let onsetBaseline = 0;
  let holdMs = 0;
  let pitchGapMs = 0;
  let pitchedRms = 0;
  let faintHoldMs = 0;
  /** @type {number[]} */
  let recent = [];
  const steadyWindows = Math.round(ENERGY_STEADY_S / (SILERO_WINDOW_MS / 1000));

  /** @param {Float32Array} samples @param {number} rms */
  function hasVoicePeriod(samples, rms) {
    if (samples.length !== SILERO_WINDOW_SAMPLES) return false;
    // Reject low hum, nearly pure tones and sharp impulses before the lag search.
    let change = 0, peak = 0;
    for (let i = 1; i < samples.length; i++) {
      change += (samples[i] - samples[i - 1]) ** 2;
      peak = Math.max(peak, Math.abs(samples[i]));
    }
    if (peak < 1.95 * rms || peak > 8 * rms || change < samples.length * rms * rms * 0.11 ** 2) return false;

    // Correlate four-sample differences to suppress steady low-frequency fan
    // noise. Reject short-period ringing before it can match at a multiple of
    // its period. 46–200 samples at 16 kHz corresponds to about 80–350 Hz.
    for (let lag = 14; lag <= 200; lag++) {
      let cross = 0, power = 0;
      for (let i = lag + 4; i < samples.length; i += 2) {
        const a = samples[i] - samples[i - 4];
        const b = samples[i - lag] - samples[i - lag - 4];
        cross += a * b;
        power += a * a + b * b;
      }
      if (power > 0 && 2 * cross >= 0.4 * power) return lag >= 46;
    }
    return false;
  }

  /**
   * Score one PCM window and return `{ prob, level }` where `prob` maps threshold to 0.50.
   * @param {Float32Array} samples
   * @param {number} [frameMs]
   */
  function score(samples, frameMs = SILERO_WINDOW_MS) {
    const rms = rmsOfFloat(samples);
    const dt = frameMs / 1000;
    if (heardSec < ENERGY_WARMUP_S) {
      floor = heardSec === 0 ? clampFloor(rms) : Math.min(floor, clampFloor(rms));
    }
    const threshold = Math.max(ENERGY_BASE_THRESHOLD, floor * ENERGY_MULTIPLIER);
    const active = rms > threshold;
    const quietThreshold = Math.max(ENERGY_BASE_THRESHOLD, threshold / 2);
    if (heardSec >= ENERGY_WARMUP_S) {
      // When the floor has adapted to a loud room, a quieter voice can stay
      // below 3x the floor. Require two elevated windows after a distinct rise
      // before easing the relative threshold. Keep the absolute floor and the
      // original noise estimator, so an isolated click cannot latch the gate.
      if (recent.length >= ENERGY_ONSET_WINDOWS && rms >= quietThreshold && rms < threshold) {
        if (onsetBaseline && rms >= 1.5 * onsetBaseline) holdMs = ENERGY_ONSET_HOLD_MS;
        let baseline = 0;
        for (let i = recent.length - ENERGY_ONSET_WINDOWS; i < recent.length; i++) baseline += recent[i];
        baseline /= ENERGY_ONSET_WINDOWS;
        onsetBaseline = rms >= 1.8 * baseline ? baseline : 0;
      } else {
        onsetBaseline = 0;
      }
      if (!active) {
        const level = clampFloor(rms);
        floor += (level - floor) * ease(dt, level < floor ? ENERGY_FLOOR_FALL_S : ENERGY_FLOOR_RISE_S);
      }
      recent.push(rms);
      if (recent.length > steadyWindows) recent.shift();
      if (recent.length === steadyWindows) {
        const low = Math.min(...recent);
        if (low > threshold) floor += (clampFloor(low) - floor) * ease(dt, ENERGY_STEADY_RISE_S);
      }
    }
    heardSec += dt;
    // Quiet lectures can sit entirely below the ordinary energy threshold.
    // Require two periodic windows with a syllable-like change in loudness
    // (~2 dB) within 224 ms. The brief hold bridges unvoiced consonants.
    pitchGapMs = Math.max(0, pitchGapMs - frameMs);
    faintHoldMs = Math.max(0, faintHoldMs - frameMs);
    if (floor < ENERGY_BASE_THRESHOLD / 2 && rms >= ENERGY_FAINT_RMS &&
        rms < ENERGY_BASE_THRESHOLD && hasVoicePeriod(samples, rms)) {
      if (pitchGapMs > 0 && Math.max(rms, pitchedRms) > 1.28 * Math.min(rms, pitchedRms)) {
        faintHoldMs = ENERGY_FAINT_HOLD_MS;
      }
      pitchedRms = rms;
      pitchGapMs = ENERGY_PITCH_GAP_MS;
    }
    const regularThreshold = holdMs > 0 ? quietThreshold : threshold;
    const ratio = rms / (faintHoldMs > 0 ? Math.max(ENERGY_FAINT_RMS, floor * 0.65) : regularThreshold);
    holdMs = Math.max(0, holdMs - frameMs);
    const prob = ratio / (ratio + 1);
    return { prob, level: rms };
  }

  function reset() {
    floor = ENERGY_FLOOR_MIN;
    heardSec = 0;
    onsetBaseline = 0;
    holdMs = 0;
    pitchGapMs = 0;
    pitchedRms = 0;
    faintHoldMs = 0;
    recent = [];
  }

  return { score, reset };
}

/**
 * Create a stateful Silero VAD v5 ONNX Runtime session (512 window + 64 context, state [2, 1, 128]).
 * @param {{
 *   ort?: any,
 *   modelBytes: Uint8Array,
 *   wasmPaths?: string | { mjs?: string, wasm?: string },
 *   numThreads?: number,
 * }} options
 */
export async function createSileroSession(options) {
  const runtime = options?.ort ?? (await import("onnxruntime-web/wasm"));
  if (!runtime?.InferenceSession || !runtime?.Tensor) {
    throw new Error("Invalid onnxruntime-web module.");
  }
  if (runtime.env?.wasm) {
    if (options.wasmPaths) runtime.env.wasm.wasmPaths = options.wasmPaths;
    runtime.env.wasm.numThreads = options.numThreads ?? 1;
  }
  if (runtime.env) {
    try {
      runtime.env.logLevel = "error";
    } catch {
      /* Read-only env in mock runtimes. */
    }
  }

  const session = await runtime.InferenceSession.create(options.modelBytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });

  const context = new Float32Array(SILERO_CONTEXT_SAMPLES);
  const stateData = new Float32Array(SILERO_STATE_SIZE);
  const inputBuf = new Float32Array(SILERO_INPUT_SAMPLES);
  const srTensor = new runtime.Tensor("int64", BigInt64Array.from([BigInt(SILERO_SAMPLE_RATE)]), [1]);
  let disposed = false;

  /**
   * Run one 512-sample 16 kHz Float32 window through Silero VAD v5.
   * @param {Float32Array} windowFloat512
   * @returns {Promise<number>}
   */
  async function infer(windowFloat512) {
    if (disposed) throw new Error("Silero VAD session has been disposed.");
    if (windowFloat512.length !== SILERO_WINDOW_SAMPLES) {
      throw new Error(`Expected ${SILERO_WINDOW_SAMPLES} samples for Silero VAD v5, got ${windowFloat512.length}.`);
    }
    inputBuf.set(context, 0);
    inputBuf.set(windowFloat512, SILERO_CONTEXT_SAMPLES);

    const inputTensor = new runtime.Tensor("float32", inputBuf, [1, SILERO_INPUT_SAMPLES]);
    const stateTensor = new runtime.Tensor("float32", stateData, SILERO_STATE_SHAPE);
    let outputs;
    try {
      outputs = await session.run({ input: inputTensor, state: stateTensor, sr: srTensor });
      const prob = Number(outputs?.output?.data?.[0]);
      const nextState = outputs?.stateN?.data;
      if (!Number.isFinite(prob) || !nextState || nextState.length !== SILERO_STATE_SIZE) {
        throw new Error("Unexpected Silero VAD output tensor shape.");
      }
      stateData.set(nextState);
      context.set(windowFloat512.subarray(SILERO_WINDOW_SAMPLES - SILERO_CONTEXT_SAMPLES));
      return Math.max(0, Math.min(1, prob));
    } finally {
      inputTensor.dispose?.();
      stateTensor.dispose?.();
      outputs?.output?.dispose?.();
      outputs?.stateN?.dispose?.();
    }
  }

  function reset() {
    context.fill(0);
    stateData.fill(0);
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    srTensor?.dispose?.();
    await session?.release?.();
  }

  return { infer, reset, dispose };
}

/**
 * Create a single-channel VAD + speech gate controller with automatic energy fallback.
 * @param {{
 *   channel?: ChannelId,
 *   policy?: Partial<GatePolicy>,
 *   privacy?: boolean,
 *   model?: typeof SILERO_VAD_V5,
 *   modelUrl?: string,
 *   modelBytes?: Uint8Array | ArrayBuffer,
 *   cache?: { get: (k: string) => Promise<Uint8Array | null>, set: (k: string, b: Uint8Array) => Promise<void>, delete?: (k: string) => Promise<void> },
 *   fetcher?: typeof fetch,
 *   ort?: any,
 *   wasmPaths?: string | { mjs?: string, wasm?: string },
 *   bus?: { emit: (topic: "gate", event: GateEvent) => void } | null,
 *   onEvent?: (event: GateEvent) => void,
 *   healthIntervalMs?: number,
 * }} [options]
 */
export function createVadGate(options = {}) {
  /** @type {ChannelId} */
  const channel = options.channel ?? "system";
  const bus = options.bus === undefined ? speechBus : options.bus;
  const onEvent = options.onEvent;
  const healthIntervalMs = options.healthIntervalMs ?? 2_000;
  const gate = createSpeechGate(options.policy ?? DEFAULT_GATE_POLICY);
  const energyVad = createEnergyVad();

  /** @type {Awaited<ReturnType<typeof createSileroSession>> | null} */
  let session = null;
  /** @type {"silero" | "energy"} */
  let activeVad = "energy";
  /** @type {string | null} */
  let fallbackReason = null;
  let initialized = false;
  /** @type {Promise<{ vad: "silero" | "energy", fallbackReason: string | null }> | null} */
  let initPromise = null;
  const download = new AbortController();
  let disposed = false;
  /** @type {(() => void) | undefined} */
  let cancelInference;

  let pending = new Float32Array(0);
  /** @type {MonoMs | null} */
  let pendingStartAt = null;
  let lastHealthAt = -Infinity;
  let lastBoundary = 0;
  let faintStart = -Infinity;
  let lastFaint = -Infinity;
  let queue = Promise.resolve();

  /**
   * @param {GateEvent} event
   * @param {GateEvent[]} [bucket]
   */
  function publish(event, bucket) {
    if (disposed) return;
    if (event.type === "speech-end") lastBoundary = event.at;
    bus?.emit("gate", event);
    onEvent?.(event);
    bucket?.push(event);
  }

  function enqueue(fn) {
    const next = queue.then(fn);
    queue = next.then(() => {}, () => {});
    return next;
  }

  async function init() {
    if (initialized || disposed) return { vad: activeVad, fallbackReason };
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const modelBytes = await loadSileroModelBytes({
          model: options.model,
          modelUrl: options.modelUrl,
          modelBytes: options.modelBytes,
          privacy: Boolean(options.privacy),
          cache: options.cache,
          fetcher: options.fetcher,
          signal: download.signal,
        });
        if (disposed) return { vad: activeVad, fallbackReason };
        session = await createSileroSession({
          ort: options.ort,
          modelBytes,
          wasmPaths: options.wasmPaths,
          numThreads: 1,
        });
        if (disposed) {
          void session.dispose().catch(() => {});
          session = null;
          return { vad: activeVad, fallbackReason };
        }
        activeVad = "silero";
        fallbackReason = null;
      } catch (error) {
        activeVad = "energy";
        fallbackReason = error instanceof Error ? error.message : String(error);
        if (session) {
          void session.dispose().catch(() => {});
          session = null;
        }
      }
      initialized = true;
      publish({ type: "gate-health", channel, vad: activeVad, level: 0 });
      return { vad: activeVad, fallbackReason };
    })();
    return initPromise;
  }

  /**
   * Feed one incoming 16 kHz `PcmFrame` (20 ms = 320 samples) and emit `GateEvent`s.
   * @param {Pick<PcmFrame, "at" | "samples"> & { channel?: ChannelId }} frame
   * @returns {Promise<GateEvent[]>}
   */
  function pushFrame(frame) {
    return enqueue(async () => {
      if (disposed) return [];
      // Worker init runs independently. Gate audio immediately with energy until
      // the session becomes ready; never queue live PCM behind a model download.
      if (!initPromise) {
        // A standalone caller may push without init(). Give a warm cache a
        // bounded head start for its first window, then use the same fallback.
        let timer;
        try {
          await Promise.race([init(), new Promise(resolve => { timer = setTimeout(resolve, 100); })]);
        } finally {
          clearTimeout(timer);
        }
      }
      if (disposed) return [];
      const floatSamples = toFloat32Pcm(frame.samples);
      if (!floatSamples.length) return [];

      if (pendingStartAt === null) {
        pendingStartAt = frame.at;
      } else {
        const expectedAt = pendingStartAt + (pending.length / SILERO_SAMPLE_RATE) * 1000;
        if (Math.abs(frame.at - expectedAt) > 100) {
          // Clock gap or restart: drop stale sub-window carry and re-anchor.
          pending = new Float32Array(0);
          pendingStartAt = frame.at;
        }
      }

      if (pending.length === 0) {
        pending = new Float32Array(floatSamples);
      } else {
        const merged = new Float32Array(pending.length + floatSamples.length);
        merged.set(pending, 0);
        merged.set(floatSamples, pending.length);
        pending = merged;
      }

      /** @type {GateEvent[]} */
      const emitted = [];
      let offset = 0;

      while (offset + SILERO_WINDOW_SAMPLES <= pending.length) {
        const window = pending.subarray(offset, offset + SILERO_WINDOW_SAMPLES);
        const windowAt = pendingStartAt ?? frame.at;
        offset += SILERO_WINDOW_SAMPLES;
        pendingStartAt = windowAt + SILERO_WINDOW_MS;

        const energy = energyVad.score(window, SILERO_WINDOW_MS);
        let prob = energy.prob;
        const level = energy.level;
        // A quiet onset can precede a confident decision by several syllables.
        // Remember only timestamps. Continuous room noise has no recent onset.
        if (level >= ENERGY_FAINT_RMS) {
          if (windowAt - lastFaint > 240) faintStart = windowAt;
          lastFaint = windowAt;
        }

        if (activeVad === "silero" && session) {
          const inference = session.infer(window);
          let timer;
          try {
            prob = await Promise.race([
              inference,
              new Promise((_, reject) => {
                cancelInference = () => reject(new Error("Silero VAD inference cancelled."));
                timer = setTimeout(() => reject(new Error("Silero VAD inference timed out.")), INFERENCE_TIMEOUT_MS);
              }),
            ]);
          } catch (error) {
            const dead = session;
            session = null;
            // ORT may still own the tensors. Retire this session immediately,
            // then release it once run() settles without blocking the PCM queue.
            void inference.finally(() => dead.dispose()).catch(() => {});
            if (disposed) return [];
            activeVad = "energy";
            fallbackReason = error instanceof Error ? error.message : String(error);
            publish({ type: "gate-health", channel, vad: "energy", level }, emitted);
            lastHealthAt = windowAt;
            prob = energy.prob;
          } finally {
            clearTimeout(timer);
            cancelInference = undefined;
          }
          if (disposed) return [];
        }

        const gateEvents = gate.push(channel, windowAt, prob, SILERO_WINDOW_MS);
        for (const ev of gateEvents) {
          if (ev.type === "speech-start" && options.policy?.preRollMs === undefined &&
              level < ENERGY_BASE_THRESHOLD && windowAt - faintStart <= 1280 &&
              windowAt - lastFaint <= 64 && faintStart < ev.at) {
            // Pull in the measured onset from the pipeline's bounded PCM tail.
            // Never reopen the previous turn or create an extra upload.
            ev.at = Math.max(lastBoundary, faintStart - 64);
          }
          publish(ev, emitted);
        }

        if (windowAt - lastHealthAt >= healthIntervalMs) {
          publish({ type: "gate-health", channel, vad: activeVad, level }, emitted);
          lastHealthAt = windowAt;
        }
      }

      pending = offset < pending.length ? pending.slice(offset) : new Float32Array(0);
      if (pending.length === 0) pendingStartAt = null;
      return emitted;
    });
  }

  /**
   * Flush active speech and clear buffered sub-window samples.
   * @param {MonoMs} [at]
   * @returns {Promise<GateEvent[]>}
   */
  function flush(at) {
    return enqueue(async () => {
      if (disposed) return [];
      const fallbackAt = pendingStartAt !== null
        ? pendingStartAt + (pending.length / SILERO_SAMPLE_RATE) * 1000
        : undefined;
      const flushAt = Number.isFinite(at) ? at : fallbackAt;
      faintStart = lastFaint = -Infinity;
      /** @type {GateEvent[]} */
      const emitted = [];
      for (const ev of gate.flush(flushAt, channel)) {
        publish(ev, emitted);
      }
      pending = new Float32Array(0);
      pendingStartAt = null;
      session?.reset();
      energyVad.reset();
      return emitted;
    });
  }

  function reset() {
    return enqueue(async () => {
      gate.reset(channel);
      lastBoundary = 0;
      faintStart = lastFaint = -Infinity;
      pending = new Float32Array(0);
      pendingStartAt = null;
      session?.reset();
      energyVad.reset();
      lastHealthAt = -Infinity;
    });
  }

  async function dispose() {
    disposed = true;
    download.abort();
    cancelInference?.();
    await enqueue(async () => {
      gate.reset(channel);
      pending = new Float32Array(0);
      pendingStartAt = null;
      if (session) {
        const s = session;
        session = null;
        void s.dispose().catch(() => {});
      }
    });
  }

  function status() {
    return {
      channel,
      vad: activeVad,
      fallbackReason,
      speaking: gate.isSpeaking(channel),
    };
  }

  return { init, pushFrame, flush, reset, dispose, status };
}
