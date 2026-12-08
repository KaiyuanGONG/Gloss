// Gloss v1.2.0 — Qwen3-ASR adapter (`or:qwen/qwen3-asr` series, mainland China adapted).
// Pure JS (browser + server safe): zero `node:` imports, zero `Buffer` usage.

import {
  ChunkedEngine,
  bytesToBase64,
  classifySpeechError,
  resolveAuthHeader,
} from "../chunked-engine.mjs";
import { registerSpeechEngine } from "../registry.mjs";

/** @typedef {import("../contracts.ts").SpeechEngine} SpeechEngine */

export const QWEN_ASR_ENGINE_ID = "or:qwen/qwen3-asr";
export const QWEN_ASR_06B_ENGINE_ID = "or:qwen/qwen3-asr-0.6b";
export const QWEN_ASR_17B_ENGINE_ID = "or:qwen/qwen3-asr-1.7b";
export const QWEN_ASR_DEFAULT_MODEL = "qwen/qwen3-asr-0.6b";
export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const ISO_LANG = /^[a-z]{2,3}$/;

function cleanSingleLanguage(languages) {
  if (!Array.isArray(languages)) return undefined;
  const valid = [];
  for (const raw of languages) {
    if (typeof raw !== "string") continue;
    const code = raw.trim().toLowerCase();
    if (ISO_LANG.test(code) && !valid.includes(code)) valid.push(code);
  }
  return valid.length === 1 ? valid[0] : undefined;
}

/**
 * Build OpenRouter JSON `/audio/transcriptions` payload for Qwen3-ASR.
 * @param {{
 *   bytes: Uint8Array,
 *   model?: string,
 *   languages?: readonly string[],
 *   sendLanguagesList?: boolean,
 *   providerRouting?: Record<string, unknown>,
 * }} input
 */
export function buildQwenAsrPayload({
  bytes,
  model = QWEN_ASR_DEFAULT_MODEL,
  languages = [],
  sendLanguagesList = false,
  providerRouting,
}) {
  const valid = Array.isArray(languages)
    ? [...new Set(languages.map((l) => String(l ?? "").trim().toLowerCase()).filter((l) => ISO_LANG.test(l)))]
    : [];
  const payload = {
    model,
    input_audio: { data: bytesToBase64(bytes), format: "wav" },
    temperature: 0,
  };
  if (sendLanguagesList && valid.length > 1) {
    payload.languages = valid.slice(0, 4);
  } else if (valid.length === 1) {
    payload.language = valid[0];
  }
  if (providerRouting && typeof providerRouting === "object") {
    payload.provider = providerRouting;
  }
  return payload;
}

function buildQwenMultipartBody({ bytes, model, languages, context }) {
  const form = new FormData();
  const audioCopy = new Uint8Array(bytes.byteLength);
  audioCopy.set(bytes);
  form.append("file", new Blob([audioCopy.buffer], { type: "audio/wav" }), "audio.wav");
  form.append("model", model);
  form.append("temperature", "0");
  const singleLang = cleanSingleLanguage(languages);
  if (singleLang) form.append("language", singleLang);
  if (typeof context === "string" && context.trim()) {
    form.append("prompt", context.replace(/[\r\n]+/g, " ").trim().slice(0, 400));
  }
  return form;
}

/**
 * Create a `ChunkedEngine` for the `or:qwen/qwen3-asr` family (mainland China adapted).
 * Supports OpenRouter JSON `input_audio` WAV base64 and direct OpenAI-compatible
 * `multipart` endpoints (e.g. mainland relays / DashScope / SiliconFlow).
 * Defaults to `maxConcurrency: 1` for OpenRouter Qwen stability (overridable up to 3).
 * @param {{
 *   id?: string,
 *   model?: string,
 *   baseUrl?: string,
 *   apiKey?: string,
 *   format?: "openrouter" | "multipart",
 *   vendor?: string,
 *   providerRouting?: Record<string, unknown>,
 *   sendLanguagesList?: boolean,
 *   fetch?: typeof fetch,
 *   hasStreamingPeer?: boolean,
 *   maxConcurrency?: number,
 *   previewThresholdMs?: number,
 *   maxRetries?: number,
 *   baseRetryDelayMs?: number,
 *   maxRetryDelayMs?: number,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   costPerMinuteUsd?: number,
 *   governor?: any,
 *   timeoutMs?: number,
 * }} [options]
 * @returns {SpeechEngine}
 */
export function createQwenAsrEngine(options = {}) {
  const id = options.id ?? QWEN_ASR_ENGINE_ID;
  const model = options.model ?? (id === QWEN_ASR_17B_ENGINE_ID ? "qwen/qwen3-asr-1.7b" : QWEN_ASR_DEFAULT_MODEL);
  const baseUrl = (options.baseUrl ?? DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, "");
  const format = options.format ?? "openrouter";
  const vendor = options.vendor ?? (format === "openrouter" ? "openrouter" : "qwen-asr");
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const hasStreamingPeer = Boolean(options.hasStreamingPeer);

  return new ChunkedEngine({
    id,
    hasStreamingPeer,
    maxConcurrency: options.maxConcurrency ?? 1,
    previewThresholdMs: options.previewThresholdMs,
    maxRetries: options.maxRetries,
    baseRetryDelayMs: options.baseRetryDelayMs,
    maxRetryDelayMs: options.maxRetryDelayMs,
    sleep: options.sleep,
    costPerMinuteUsd: options.costPerMinuteUsd,
    governor: options.governor,
    caps: {
      kind: "chunked",
      partials: !hasStreamingPeer,
      wordTimes: false,
      diarization: false,
      languageHints: "single",
      keywords: 0,
      billing: "audio-seconds-sent",
    },
    async transcribe({ bytes, durationMs, config, signal }) {
      const auth = resolveAuthHeader(config.credentials, { apiKey: options.apiKey, vendor });
      if (!auth.ok) throw auth.error;

      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      let response;
      try {
        if (format === "multipart") {
          const form = buildQwenMultipartBody({
            bytes,
            model,
            languages: config.languages,
            context: config.context,
          });
          response = await fetcher(`${baseUrl}/audio/transcriptions`, {
            method: "POST",
            headers: auth.headers,
            body: form,
            signal: requestSignal,
          });
        } else {
          const payload = buildQwenAsrPayload({
            bytes,
            model,
            languages: config.languages,
            sendLanguagesList: options.sendLanguagesList,
            providerRouting: options.providerRouting,
          });
          response = await fetcher(`${baseUrl}/audio/transcriptions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Title": "Gloss Local",
              ...auth.headers,
            },
            body: JSON.stringify(payload),
            signal: requestSignal,
          });
        }
      } catch (error) {
        throw classifySpeechError({ error, vendor });
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw classifySpeechError({
          status: response.status,
          body: data,
          headers: response.headers,
          vendor,
        });
      }
      if (data?.error) {
        throw classifySpeechError({
          status: typeof data.error.status === "number" ? data.error.status : 502,
          body: data,
          headers: response.headers,
          vendor,
        });
      }
      if (typeof data?.text !== "string") {
        throw classifySpeechError({
          error: { kind: "protocol", retryable: false, vendor, message: "Invalid transcription response format." },
        });
      }

      const seconds = typeof data.usage?.seconds === "number" && data.usage.seconds >= 0
        ? data.usage.seconds
        : typeof data.duration === "number" && data.duration >= 0
          ? data.duration
          : undefined;
      const costUsd = typeof data.usage?.cost === "number" && data.usage.cost >= 0 ? data.usage.cost : undefined;

      return {
        text: data.text.trim(),
        language: typeof data.language === "string" && data.language.trim() ? data.language.trim() : undefined,
        audioMsSent: seconds !== undefined ? seconds * 1000 : durationMs,
        costUsd,
      };
    },
  });
}

export function registerQwenAsrEngines(options = {}) {
  registerSpeechEngine(QWEN_ASR_ENGINE_ID, () =>
    createQwenAsrEngine({ ...options, id: QWEN_ASR_ENGINE_ID, model: options.model ?? QWEN_ASR_DEFAULT_MODEL }));
  registerSpeechEngine(QWEN_ASR_06B_ENGINE_ID, () =>
    createQwenAsrEngine({ ...options, id: QWEN_ASR_06B_ENGINE_ID, model: "qwen/qwen3-asr-0.6b" }));
  registerSpeechEngine(QWEN_ASR_17B_ENGINE_ID, () =>
    createQwenAsrEngine({ ...options, id: QWEN_ASR_17B_ENGINE_ID, model: "qwen/qwen3-asr-1.7b" }));
}

registerQwenAsrEngines();
