// Gloss v1.2.0 — secondary streaming STT engine placeholders (Soniox / AssemblyAI).
// Pure JS (browser + server safe, zero node: imports). Keeps EngineCaps and factory
// registration contracts ready without shipping unverified vendor sockets yet.

import { registerSpeechEngine } from "../registry.mjs";

/** @typedef {import("../contracts.ts").EngineCaps} EngineCaps */
/** @typedef {import("../contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("../contracts.ts").EngineEvent} EngineEvent */
/** @typedef {import("../contracts.ts").GateEvent} GateEvent */
/** @typedef {import("../contracts.ts").PcmFrame} PcmFrame */
/** @typedef {import("../contracts.ts").SpeechEngine} SpeechEngine */

export const SONIOX_STREAMING_ENGINE_ID = "soniox:stt-rt-preview";
export const ASSEMBLYAI_STREAMING_ENGINE_ID = "assemblyai:universal-streaming";

/** @type {Readonly<EngineCaps>} */
export const SONIOX_STREAMING_CAPS = Object.freeze({
  kind: "streaming",
  partials: true,
  wordTimes: true,
  diarization: true,
  languageHints: "ordered-list",
  keywords: 500,
  billing: "audio-seconds-sent",
});

/** @type {Readonly<EngineCaps>} */
export const ASSEMBLYAI_STREAMING_CAPS = Object.freeze({
  kind: "streaming",
  partials: true,
  wordTimes: true,
  diarization: false,
  languageHints: "single",
  keywords: 100,
  billing: "session-duration",
});

/**
 * Placeholder streaming engine that declares `EngineCaps` and fails cleanly with a
 * non-retryable `engine-error` until vendor transport is wired.
 * @implements {SpeechEngine}
 */
export class StreamingPlaceholderEngine {
  /**
   * @param {string} id
   * @param {EngineCaps} caps
   * @param {{ vendor?: string }} [options]
   */
  constructor(id, caps, options = {}) {
    this.id = id;
    this.caps = caps;
    this.vendor = options.vendor ?? id.split(":")[0] ?? "streaming";
  }

  /**
   * @param {EngineConfig} _config
   * @param {(e: EngineEvent) => void} emit
   * @returns {Promise<void>}
   */
  async start(_config, emit) {
    const message = `${this.id} streaming adapter is a placeholder and not yet enabled.`;
    emit?.({
      type: "engine-error",
      error: {
        kind: "unsupported-param",
        retryable: false,
        vendor: this.vendor,
        message,
      },
    });
    throw new Error(message);
  }

  /** @param {PcmFrame} _frame */
  push(_frame) {}

  /** @param {GateEvent} _event */
  gate(_event) {}

  /** @param {"user" | "budget" | "error"} _reason */
  async stop(_reason) {}
}

/** @returns {StreamingPlaceholderEngine} */
export function createSonioxStreamingEngine() {
  return new StreamingPlaceholderEngine(SONIOX_STREAMING_ENGINE_ID, SONIOX_STREAMING_CAPS, {
    vendor: "soniox",
  });
}

/** @returns {StreamingPlaceholderEngine} */
export function createAssemblyAiStreamingEngine() {
  return new StreamingPlaceholderEngine(ASSEMBLYAI_STREAMING_ENGINE_ID, ASSEMBLYAI_STREAMING_CAPS, {
    vendor: "assemblyai",
  });
}

export const STREAMING_PLACEHOLDERS = Object.freeze({
  [SONIOX_STREAMING_ENGINE_ID]: {
    caps: SONIOX_STREAMING_CAPS,
    factory: createSonioxStreamingEngine,
  },
  [ASSEMBLYAI_STREAMING_ENGINE_ID]: {
    caps: ASSEMBLYAI_STREAMING_CAPS,
    factory: createAssemblyAiStreamingEngine,
  },
});

/**
 * Explicitly register secondary streaming placeholder engines in the shared registry.
 */
export function registerStreamingPlaceholders() {
  for (const [id, entry] of Object.entries(STREAMING_PLACEHOLDERS)) {
    registerSpeechEngine(id, entry.factory);
  }
}
