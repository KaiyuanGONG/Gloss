// Gloss v1.2.0 — OpenAI Batch STT adapter (`openai:gpt-transcribe`).
// Pure JS (browser + server safe): zero `node:` imports, zero `Buffer` usage.

import {
  ChunkedEngine,
  classifySpeechError,
  resolveAuthHeader,
} from "../chunked-engine.mjs";
import { registerSpeechEngine } from "../registry.mjs";

/** @typedef {import("../contracts.ts").SpeechEngine} SpeechEngine */

export const OPENAI_BATCH_ENGINE_ID = "openai:gpt-transcribe";
export const OPENAI_BATCH_MODEL = "gpt-transcribe";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const MAX_OPENAI_KEYWORDS = 40;
export const MAX_OPENAI_LANGUAGES = 4;

const ISO_LANG = /^[a-z]{2,3}$/;

/**
 * Normalize and preserve caller's exact dominant-first language order.
 * Never sorts alphabetically: e.g. `["fr", "en"]` remains `["fr", "en"]`.
 * @param {readonly unknown[] | undefined} languages
 * @param {{ dominant?: string, max?: number }} [options]
 * @returns {string[]}
 */
export function normalizeOrderedLanguages(languages, { dominant, max = MAX_OPENAI_LANGUAGES } = {}) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    if (typeof raw !== "string" || out.length >= max) return;
    const code = raw.trim().toLowerCase();
    if (!ISO_LANG.test(code) || seen.has(code)) return;
    seen.add(code);
    out.push(code);
  };
  if (dominant) push(dominant);
  if (Array.isArray(languages)) {
    for (const item of languages) push(item);
  }
  return out;
}

function cleanSingleLineTerm(raw, maxLength) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

/**
 * Sanitize glossary keywords for `gpt-transcribe`:
 * - single-line (no CR/LF or control chars)
 * - strip `<` and `>`
 * - exclude user's personal names (`myNames`) by default unless `includeNames: true`
 * - deduplicate case-insensitively while preserving order, capped at `max`
 * @param {readonly unknown[] | undefined} keywords
 * @param {{
 *   myNames?: readonly string[],
 *   includeNames?: boolean,
 *   max?: number,
 *   maxTermLength?: number,
 * }} [options]
 * @returns {string[]}
 */
export function sanitizeKeywords(
  keywords,
  { myNames = [], includeNames = false, max = MAX_OPENAI_KEYWORDS, maxTermLength = 80 } = {},
) {
  const blockedNames = new Set();
  if (!includeNames && Array.isArray(myNames)) {
    for (const name of myNames) {
      const cleaned = cleanSingleLineTerm(name, maxTermLength).toLowerCase();
      if (cleaned) blockedNames.add(cleaned);
    }
  }
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    if (out.length >= max) return;
    const cleaned = cleanSingleLineTerm(raw, maxTermLength);
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (blockedNames.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  if (Array.isArray(keywords)) {
    for (const kw of keywords) push(kw);
  }
  if (includeNames && Array.isArray(myNames)) {
    for (const name of myNames) push(name);
  }
  return out;
}

/**
 * Sanitize one-line topic context for prompt field (max 400 chars, no `<>`, single-line).
 * @param {unknown} context
 * @param {number} [maxLength]
 * @returns {string}
 */
export function sanitizeContext(context, maxLength = 400) {
  return cleanSingleLineTerm(context, maxLength);
}

/**
 * Build OpenAI multipart/form-data request body for `/audio/transcriptions`.
 * @param {{
 *   bytes: Uint8Array,
 *   model?: string,
 *   languages?: readonly string[],
 *   keywords?: readonly string[],
 *   context?: string,
 *   myNames?: readonly string[],
 *   includeNames?: boolean,
 *   allowLanguages?: boolean,
 *   allowKeywords?: boolean,
 * }} input
 * @returns {FormData}
 */
export function buildOpenAIBatchFormData({
  bytes,
  model = OPENAI_BATCH_MODEL,
  languages = [],
  keywords = [],
  context = "",
  myNames = [],
  includeNames = false,
  allowLanguages = true,
  allowKeywords = true,
}) {
  const form = new FormData();
  const audioCopy = new Uint8Array(bytes.byteLength);
  audioCopy.set(bytes);
  form.append("file", new Blob([audioCopy.buffer], { type: "audio/wav" }), "audio.wav");
  form.append("model", model);
  form.append("temperature", "0");

  if (allowLanguages) {
    const ordered = normalizeOrderedLanguages(languages);
    if (/^gpt-transcribe(?:-|$)/.test(model)) {
      for (const code of ordered) form.append("languages[]", code);
    } else if (ordered.length === 1) {
      form.append("language", ordered[0]);
    }
  }

  if (allowKeywords) {
    const cleanTerms = sanitizeKeywords(keywords, { myNames, includeNames });
    for (const term of cleanTerms) form.append("keywords[]", term);
  }

  const prompt = sanitizeContext(context);
  if (prompt) form.append("prompt", prompt);

  return form;
}

function unsupportedParamName(status, body) {
  if (status !== 400) return "";
  const param = String(body?.error?.param ?? body?.param ?? "");
  const code = String(body?.error?.code ?? body?.code ?? "");
  const msg = String(body?.error?.message ?? body?.message ?? "");
  if (
    ["languages", "languages[]", "keywords", "keywords[]"].includes(param) &&
    ["unknown_parameter", "unsupported_parameter", "invalid_parameter", "unsupported_value"].includes(code)
  ) {
    return param;
  }
  if (/unknown_parameter|unsupported_parameter/i.test(code)) {
    if (/keywords/i.test(msg)) return "keywords[]";
    if (/languages/i.test(msg)) return "languages[]";
  }
  return "";
}

/**
 * Create a `ChunkedEngine` for `openai:gpt-transcribe`.
 * @param {{
 *   id?: string,
 *   model?: string,
 *   baseUrl?: string,
 *   apiKey?: string,
 *   myNames?: readonly string[],
 *   includeNames?: boolean,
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
export function createOpenAIBatchEngine(options = {}) {
  const id = options.id ?? OPENAI_BATCH_ENGINE_ID;
  const model = options.model ?? OPENAI_BATCH_MODEL;
  const baseUrl = (options.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "");
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const hasStreamingPeer = Boolean(options.hasStreamingPeer);

  return new ChunkedEngine({
    id,
    hasStreamingPeer,
    maxConcurrency: options.maxConcurrency ?? 3,
    previewThresholdMs: options.previewThresholdMs,
    maxRetries: options.maxRetries,
    baseRetryDelayMs: options.baseRetryDelayMs,
    maxRetryDelayMs: options.maxRetryDelayMs,
    sleep: options.sleep,
    costPerMinuteUsd: options.costPerMinuteUsd ?? 0.0045,
    governor: options.governor,
    caps: {
      kind: "chunked",
      partials: !hasStreamingPeer,
      wordTimes: false,
      diarization: false,
      languageHints: "ordered-list",
      keywords: MAX_OPENAI_KEYWORDS,
      billing: "audio-seconds-sent",
    },
    async transcribe({ bytes, durationMs, config, signal }) {
      const auth = resolveAuthHeader(config.credentials, { apiKey: options.apiKey, vendor: "openai" });
      if (!auth.ok) throw auth.error;

      let allowLanguages = true;
      let allowKeywords = true;

      for (let attempt = 0; attempt < 3; attempt++) {
        const form = buildOpenAIBatchFormData({
          bytes,
          model,
          languages: config.languages,
          keywords: config.keywords,
          context: config.context,
          myNames: options.myNames,
          includeNames: options.includeNames === true,
          allowLanguages,
          allowKeywords,
        });

        let response;
        try {
          response = await fetcher(`${baseUrl}/audio/transcriptions`, {
            method: "POST",
            headers: auth.headers,
            body: form,
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          });
        } catch (error) {
          throw classifySpeechError({ error, vendor: "openai" });
        }

        const data = await response.json().catch(() => ({}));
        const badParam = unsupportedParamName(response.status, data);
        if (badParam) {
          if (badParam.startsWith("keywords") && allowKeywords) {
            allowKeywords = false;
            continue;
          }
          if (badParam.startsWith("languages") && allowLanguages) {
            allowLanguages = false;
            continue;
          }
        }

        if (!response.ok) {
          throw classifySpeechError({
            status: response.status,
            body: data,
            headers: response.headers,
            vendor: "openai",
          });
        }
        if (data?.error) {
          throw classifySpeechError({
            status: typeof data.error.status === "number" ? data.error.status : 502,
            body: data,
            headers: response.headers,
            vendor: "openai",
          });
        }
        if (typeof data?.text !== "string") {
          throw classifySpeechError({
            error: { kind: "protocol", retryable: false, vendor: "openai", message: "Invalid transcription response format." },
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
      }

      throw classifySpeechError({
        error: { kind: "protocol", retryable: false, vendor: "openai", message: "Failed after parameter fallback." },
      });
    },
  });
}

export function registerOpenAIBatchEngine(options = {}) {
  registerSpeechEngine(OPENAI_BATCH_ENGINE_ID, () => createOpenAIBatchEngine(options));
}

registerOpenAIBatchEngine();
