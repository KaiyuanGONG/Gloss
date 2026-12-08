// Gloss v1.2.0 — Microsoft MAI Transcribe 2.5 adapter (OpenRouter + reserved Azure direct).
// Pure JS (browser + server safe): zero `node:` imports, zero `Buffer` usage.

import {
  ChunkedEngine,
  bytesToBase64,
  classifySpeechError,
  resolveAuthHeader,
} from "../chunked-engine.mjs";
import { registerSpeechEngine } from "../registry.mjs";

/** @typedef {import("../contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("../contracts.ts").EngineCredentials} EngineCredentials */
/** @typedef {import("../contracts.ts").SpeechEngine} SpeechEngine */

export const MAI_OPENROUTER_ENGINE_ID = "or:microsoft/mai-transcribe-2.5";
export const MAI_OPENROUTER_MODEL = "microsoft/mai-transcribe-2.5";
export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_AZURE_API_VERSION = "2025-10-15";

const LANG_CODE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?$/;

function cleanLanguages(languages) {
  if (!Array.isArray(languages)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of languages) {
    if (typeof raw !== "string") continue;
    const code = raw.trim();
    if (!code || code === "auto" || code === "en-fr" || !LANG_CODE.test(code)) continue;
    const lower = code.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
  }
  return out;
}

/**
 * Normalize reserved Azure direct configuration for MAI Transcribe.
 * Supports `{ endpoint, region, apiKey, deployment, apiVersion }`.
 * @param {{
 *   endpoint?: string,
 *   region?: string,
 *   apiKey?: string,
 *   deployment?: string,
 *   apiVersion?: string,
 * } | null | undefined} azure
 */
export function resolveAzureDirectConfig(azure = {}) {
  const region = typeof azure?.region === "string" ? azure.region.trim() : "";
  const rawEndpoint = typeof azure?.endpoint === "string" ? azure.endpoint.trim().replace(/\/+$/, "") : "";
  const endpoint = rawEndpoint || (region ? `https://${region}.api.cognitive.microsoft.com` : "");
  const deployment = typeof azure?.deployment === "string" && azure.deployment.trim()
    ? azure.deployment.trim()
    : "mai-transcribe-2.5";
  const apiVersion = typeof azure?.apiVersion === "string" && azure.apiVersion.trim()
    ? azure.apiVersion.trim()
    : DEFAULT_AZURE_API_VERSION;
  const apiKey = typeof azure?.apiKey === "string" ? azure.apiKey.trim() : "";
  return {
    configured: Boolean(endpoint),
    endpoint,
    region,
    deployment,
    apiVersion,
    apiKey,
  };
}

/**
 * Build OpenRouter JSON `/audio/transcriptions` payload using `input_audio` WAV base64.
 * @param {{
 *   bytes: Uint8Array,
 *   model?: string,
 *   languages?: string[],
 *   sendLanguagesList?: boolean,
 *   providerRouting?: Record<string, unknown>,
 * }} input
 */
export function buildMaiOpenRouterPayload({
  bytes,
  model = MAI_OPENROUTER_MODEL,
  languages = [],
  sendLanguagesList = false,
  providerRouting,
}) {
  const validLangs = cleanLanguages(languages).map((c) => c.split("-")[0]).filter((c) => /^[a-z]{2,3}$/.test(c));
  const payload = {
    model,
    input_audio: { data: bytesToBase64(bytes), format: "wav" },
    temperature: 0,
  };
  if (sendLanguagesList && validLangs.length > 1) {
    payload.languages = validLangs.slice(0, 4);
  } else if (validLangs.length === 1) {
    payload.language = validLangs[0];
  }
  if (providerRouting && typeof providerRouting === "object") {
    payload.provider = providerRouting;
  }
  return payload;
}

/**
 * Build reserved Azure Speech Fast Transcription request for direct MAI Transcribe calls.
 * @param {ReturnType<typeof resolveAzureDirectConfig>} azureConfig
 * @param {{ bytes: Uint8Array, languages?: string[], credentials?: EngineCredentials }} input
 */
export function buildMaiAzureDirectRequest(azureConfig, { bytes, languages = [], credentials }) {
  if (!azureConfig.endpoint) {
    throw classifySpeechError({
      error: {
        kind: "auth",
        retryable: false,
        vendor: "azure",
        message: "Azure direct transport requires an endpoint or region.",
      },
    });
  }
  const locales = cleanLanguages(languages).map((c) => {
    if (c.includes("-")) {
      const [lang, reg] = c.split("-");
      return `${lang.toLowerCase()}-${reg.toUpperCase()}`;
    }
    if (c === "en") return "en-US";
    if (c === "fr") return "fr-FR";
    if (c === "zh") return "zh-CN";
    if (c === "ja") return "ja-JP";
    if (c === "ko") return "ko-KR";
    return `${c}-${c.toUpperCase()}`;
  });
  const definition = {
    ...(locales.length ? { locales } : {}),
    ...(azureConfig.deployment ? { model: azureConfig.deployment } : {}),
  };
  const form = new FormData();
  const audioCopy = new Uint8Array(bytes.byteLength);
  audioCopy.set(bytes);
  form.append("audio", new Blob([audioCopy.buffer], { type: "audio/wav" }), "audio.wav");
  form.append("definition", JSON.stringify(definition));

  const auth = azureConfig.apiKey
    ? { ok: true, headers: { "Ocp-Apim-Subscription-Key": azureConfig.apiKey } }
    : resolveAuthHeader(credentials, { vendor: "azure" });
  if (!auth.ok) throw auth.error;

  const url = `${azureConfig.endpoint}/speechtotext/transcriptions:transcribe?api-version=${encodeURIComponent(azureConfig.apiVersion)}`;
  return {
    url,
    init: {
      method: "POST",
      headers: auth.headers,
      body: form,
    },
  };
}

function parseOpenRouterResponse(data, durationMs) {
  if (typeof data?.text !== "string") {
    throw classifySpeechError({
      error: { kind: "protocol", retryable: false, vendor: "openrouter", message: "Invalid transcription response format." },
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
    words: Array.isArray(data.words) ? data.words : undefined,
    audioMsSent: seconds !== undefined ? seconds * 1000 : durationMs,
    costUsd,
  };
}

function parseAzureResponse(data, durationMs) {
  const combined = Array.isArray(data?.combinedPhrases)
    ? data.combinedPhrases.map((p) => p?.text).filter(Boolean).join(" ").trim()
    : "";
  const text = combined || (typeof data?.text === "string" ? data.text.trim() : "");
  const locale = data?.phrases?.[0]?.locale ?? data?.combinedPhrases?.[0]?.locale;
  const language = typeof locale === "string" && locale.trim() ? locale.trim().split("-")[0].toLowerCase() : undefined;
  const ms = typeof data?.durationMilliseconds === "number" && data.durationMilliseconds >= 0
    ? data.durationMilliseconds
    : durationMs;
  return { text, language, audioMsSent: ms };
}

/**
 * Create a `ChunkedEngine` for `or:microsoft/mai-transcribe-2.5`.
 * @param {{
 *   id?: string,
 *   model?: string,
 *   baseUrl?: string,
 *   apiKey?: string,
 *   transport?: "openrouter" | "azure",
 *   azure?: { endpoint?: string, region?: string, apiKey?: string, deployment?: string, apiVersion?: string },
 *   fetch?: typeof fetch,
 *   hasStreamingPeer?: boolean,
 *   maxConcurrency?: number,
 *   previewThresholdMs?: number,
 *   maxRetries?: number,
 *   baseRetryDelayMs?: number,
 *   maxRetryDelayMs?: number,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   sendLanguagesList?: boolean,
 *   providerRouting?: Record<string, unknown>,
 *   costPerMinuteUsd?: number,
 *   governor?: any,
 *   timeoutMs?: number,
 * }} [options]
 * @returns {SpeechEngine}
 */
export function createMaiOpenRouterEngine(options = {}) {
  const id = options.id ?? MAI_OPENROUTER_ENGINE_ID;
  const model = options.model ?? MAI_OPENROUTER_MODEL;
  const baseUrl = (options.baseUrl ?? DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, "");
  const transport = options.transport ?? "openrouter";
  const azureConfig = resolveAzureDirectConfig(options.azure);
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
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);

      if (transport === "azure") {
        const req = buildMaiAzureDirectRequest(azureConfig, {
          bytes,
          languages: config.languages,
          credentials: config.credentials,
        });
        let response;
        try {
          response = await fetcher(req.url, { ...req.init, signal: requestSignal });
        } catch (error) {
          throw classifySpeechError({ error, vendor: "azure" });
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw classifySpeechError({ status: response.status, body: data, headers: response.headers, vendor: "azure" });
        }
        return parseAzureResponse(data, durationMs);
      }

      const auth = resolveAuthHeader(config.credentials, { apiKey: options.apiKey, vendor: "openrouter" });
      if (!auth.ok) throw auth.error;

      const payload = buildMaiOpenRouterPayload({
        bytes,
        model,
        languages: config.languages,
        sendLanguagesList: options.sendLanguagesList,
        providerRouting: options.providerRouting,
      });

      let response;
      try {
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
      } catch (error) {
        throw classifySpeechError({ error, vendor: "openrouter" });
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw classifySpeechError({
          status: response.status,
          body: data,
          headers: response.headers,
          vendor: "openrouter",
        });
      }
      if (data?.error) {
        throw classifySpeechError({
          status: typeof data.error.status === "number" ? data.error.status : 502,
          body: data,
          headers: response.headers,
          vendor: "openrouter",
        });
      }
      return parseOpenRouterResponse(data, durationMs);
    },
  });
}

export function registerMaiOpenRouterEngine(options = {}) {
  registerSpeechEngine(MAI_OPENROUTER_ENGINE_ID, () => createMaiOpenRouterEngine(options));
}

registerMaiOpenRouterEngine();
