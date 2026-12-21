// Desktop speaker embedding extractor backed by sherpa-onnx-node and
// 3D-Speaker CAM++ (on-demand download to user data dir, privacy-mode aware).

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { settings } from "./config.mjs";
import { l2Normalize } from "../src/lib/speech/speaker-cluster.mjs";
import { to16k } from "../src/lib/voiceprint.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

export const EMBEDDING_SAMPLE_RATE = 16_000;
export const MIN_EMBEDDING_SECONDS = 1.0;

export const CAMPPLUS_MODEL = Object.freeze({
  id: "3dspeaker-campplus-en-voxceleb",
  name: "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
  // Upstream replaced this asset in place on 2026-11-19 (GitHub asset 766772763).
  // Existing offline caches and mirrors may still hold the previous verified file.
  size: 29_596_979,
  sha256: "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5",
  previous: Object.freeze([Object.freeze({
    size: 29_596_978,
    sha256: "357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b",
  })]),
});

/**
 * Directory under user data dir where speaker models are cached.
 * Never inside the git repository unless GLOSS_DATA_DIR points there.
 */
export function speakerModelsDirectory() {
  if (process.env.GLOSS_SPEAKER_MODEL_DIR) {
    return path.resolve(process.env.GLOSS_SPEAKER_MODEL_DIR);
  }
  const stateDir = process.env.GLOSS_DATA_DIR || path.join(root, "data");
  return path.resolve(path.join(stateDir, "models", "speakers"));
}

/** Check whether the platform-native sherpa-onnx addon binary is installed. */
export function isSherpaNativeAvailable() {
  const platform = process.platform === "win32" ? "win" : process.platform;
  try {
    require.resolve(`sherpa-onnx-${platform}-${process.arch}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert Int16Array / Float32Array / numeric array PCM into 16 kHz mono Float32Array in [-1, 1].
 * @param {Float32Array | Int16Array | ArrayLike<number> | null | undefined} samples
 * @param {number} [sampleRate]
 * @returns {Float32Array}
 */
export function toFloat32Pcm16k(samples, sampleRate = EMBEDDING_SAMPLE_RATE) {
  if (!samples || typeof samples.length !== "number" || samples.length === 0) {
    return new Float32Array(0);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return new Float32Array(0);
  }
  let f32;
  if (samples instanceof Float32Array) {
    f32 = samples;
  } else if (samples instanceof Int16Array) {
    f32 = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) f32[i] = samples[i] / 32768;
  } else {
    f32 = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const v = Number(samples[i]);
      f32[i] = Number.isFinite(v) ? v : 0;
    }
  }
  return sampleRate === EMBEDDING_SAMPLE_RATE ? f32 : to16k(f32, sampleRate);
}

function downloadUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Speaker model source must use HTTPS.");
  }
  return url.href;
}

/**
 * Verified, atomic on-demand model file cache with privacy-mode network guard.
 * @param {{
 *   dir?: string,
 *   model?: { id?: string, name: string, url: string, size: number, sha256: string, previous?: ReadonlyArray<{size: number, sha256: string}> },
 *   url?: string,
 *   bundled?: string | null,
 *   sourceFile?: string | null,
 *   fetcher?: typeof fetch,
 *   privacy?: boolean | (() => boolean),
 * }} [options]
 */
export function createModelFileCache({
  dir = speakerModelsDirectory(),
  model = CAMPPLUS_MODEL,
  url = process.env.GLOSS_CAMPPLUS_MODEL_URL || model.url,
  bundled = null,
  sourceFile = null,
  fetcher = fetch,
  privacy = () => Boolean(settings({ raw: true }).privacy),
} = {}) {
  const destination = path.join(dir, model.name);
  const revisions = [model, ...(model.previous ?? [])];
  const maxBytes = Math.max(...revisions.map(item => item.size));
  const accepted = (size, sha256) => revisions.some(item => item.size === size && item.sha256 === sha256);
  let state = { phase: "idle", received: 0, total: model.size };
  let pending = null;
  let verified = null;
  let checked = "";

  let verifiedSize = 0;

  async function good(file) {
    if (!file) return false;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || !revisions.some(item => item.size === info.size)) return false;
    const stamp = [file, info.size, info.mtimeMs, info.ctimeMs].join("|");
    if (verified === file && checked === stamp) return true;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(file)) hash.update(bytes);
    if (!accepted(info.size, hash.digest("hex"))) return false;
    verified = file;
    verifiedSize = info.size;
    checked = stamp;
    return true;
  }

  async function isReady() {
    return (await good(bundled)) || (await good(destination));
  }

  async function materialize() {
    state = { phase: "checking", received: 0, total: model.size };
    if (await good(bundled)) return bundled;
    if (await good(destination)) return destination;

    const isPrivate = typeof privacy === "function" ? Boolean(privacy()) : Boolean(privacy);
    if (isPrivate && !sourceFile) {
      state = { phase: "blocked-privacy", received: 0, total: model.size };
      return null;
    }

    await mkdir(dir, { recursive: true });
    const part = path.join(dir, `${model.name}.${randomUUID()}.part`);
    try {
      state.phase = "downloading";
      let input;
      if (sourceFile) {
        input = createReadStream(sourceFile);
      } else {
        const response = await fetcher(downloadUrl(url), { signal: AbortSignal.timeout(240_000) });
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw new Error("Speaker model source unavailable.");
        }
        input = response.body;
      }
      const digest = createHash("sha256");
      const verify = new Transform({
        transform(bytes, _encoding, done) {
          state.received += bytes.length;
          if (state.received > maxBytes) {
            return done(new Error("Speaker model exceeds the expected size."));
          }
          digest.update(bytes);
          done(null, bytes);
        },
      });
      await pipeline(input, verify, createWriteStream(part, { flags: "wx", mode: 0o600 }));
      if (!accepted(state.received, digest.digest("hex"))) {
        throw new Error("Speaker model checksum mismatch.");
      }
      if (!(await good(destination))) {
        try {
          await rename(part, destination);
        } catch (error) {
          if (!(await good(destination))) throw error;
        }
        if (!(await good(destination))) throw new Error("Speaker model checksum mismatch.");
      }
      return destination;
    } finally {
      await rm(part, { force: true });
    }
  }

  return {
    path: destination,
    status: () => ({ ...state, ready: state.phase === "ready", path: verified ?? destination }),
    isReady,
    ensure() {
      pending ??= materialize()
        .then(
          (file) => {
            if (!file) return null;
            state = { phase: "ready", received: verifiedSize, total: verifiedSize };
            return file;
          },
          (error) => {
            state.phase = "error";
            throw error;
          },
        )
        .finally(() => {
          pending = null;
        });
      return pending;
    },
  };
}

/**
 * Create a lazy, privacy-safe 3D-Speaker CAM++ embedding extractor.
 * Extracts embeddings only for VAD segments >= 1.0 s.
 */
export function createSpeakerEmbedder({
  dir = speakerModelsDirectory(),
  model = CAMPPLUS_MODEL,
  url = process.env.GLOSS_CAMPPLUS_MODEL_URL || model.url,
  bundled = null,
  sourceFile = null,
  fetcher = fetch,
  privacy = () => Boolean(settings({ raw: true }).privacy),
  minDurationSec = MIN_EMBEDDING_SECONDS,
  numThreads = Math.min(2, availableParallelism()),
  createExtractor = null,
  nativeAvailable = null,
} = {}) {
  const cache = createModelFileCache({ dir, model, url, bundled, sourceFile, fetcher, privacy });
  let extractor = null;
  let loading = null;
  let reason = "";

  async function ensureReady() {
    if (extractor) return true;
    loading ??= (async () => {
      if (!createExtractor && !(nativeAvailable ?? isSherpaNativeAvailable())) {
        reason = "native-unavailable";
        return false;
      }
      let modelPath;
      try {
        modelPath = await cache.ensure();
      } catch {
        reason = "download-failed";
        return false;
      }
      if (!modelPath) {
        reason = cache.status().phase === "blocked-privacy" ? "privacy-model-missing" : "model-unavailable";
        return false;
      }
      try {
        if (typeof createExtractor === "function") {
          extractor = await createExtractor(modelPath, { numThreads, model });
        } else {
          const mod = await import("sherpa-onnx-node");
          const sherpa = mod.default ?? mod;
          extractor = new sherpa.SpeakerEmbeddingExtractor({
            model: modelPath,
            numThreads,
            debug: false,
            provider: "cpu",
          });
        }
        if (!extractor) {
          reason = "load-failed";
          return false;
        }
        reason = "";
        return true;
      } catch {
        extractor = null;
        reason = "load-failed";
        return false;
      }
    })().finally(() => {
      loading = null;
    });
    return loading;
  }

  /**
   * Extract an L2-normalized embedding from a speech segment >= minDurationSec.
   * Returns null gracefully when too short, blocked by privacy mode, or unavailable.
   * @param {Float32Array | Int16Array | ArrayLike<number>} samples
   * @param {{ sampleRate?: number }} [options]
   * @returns {Promise<{ embedding: Float32Array, dim: number, durationSec: number, model: string } | null>}
   */
  async function extract(samples, { sampleRate = EMBEDDING_SAMPLE_RATE } = {}) {
    const pcm16k = toFloat32Pcm16k(samples, sampleRate);
    const durationSec = pcm16k.length / EMBEDDING_SAMPLE_RATE;
    if (!pcm16k.length || durationSec < minDurationSec) {
      return null;
    }
    if (!(await ensureReady())) {
      return null;
    }
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples: pcm16k, sampleRate: EMBEDDING_SAMPLE_RATE });
    stream.inputFinished();
    if (typeof extractor.isReady === "function" && !extractor.isReady(stream)) {
      return null;
    }
    const raw = extractor.compute(stream, false);
    const embedding = l2Normalize(raw);
    if (!embedding) return null;
    return {
      embedding,
      dim: embedding.length,
      durationSec,
      model: model.id,
    };
  }

  return {
    cache,
    ensureReady,
    extract,
    status: () => ({
      loaded: Boolean(extractor),
      reason,
      minDurationSec,
      cache: cache.status(),
    }),
    dispose() {
      extractor = null;
    },
  };
}
