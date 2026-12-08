// Gloss v1.2.0 — OpenAI Realtime streaming STT engine (`openai:gpt-live-transcribe`).
// Pure JS (browser + server safe, zero node: imports). Outputs `source: "stream"` only.

import { registerSpeechEngine } from "../registry.mjs";
import { StreamingEngine, bytesToBase64 } from "../streaming-base.mjs";

/** @typedef {import("../contracts.ts").EngineCaps} EngineCaps */
/** @typedef {import("../contracts.ts").EngineConfig} EngineConfig */
/** @typedef {import("../contracts.ts").SpeechError} SpeechError */
/** @typedef {import("../contracts.ts").WallMs} WallMs */

export const OPENAI_LIVE_ENGINE_ID = "openai:gpt-live-transcribe";
export const OPENAI_LIVE_MODEL = "gpt-live-transcribe";
export const OPENAI_REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";
export const OPENAI_CLIENT_SECRETS_URL = "https://api.openai.com/v1/realtime/client_secrets";

/** @type {Readonly<EngineCaps>} */
export const OPENAI_LIVE_CAPS = Object.freeze({
  kind: "streaming",
  partials: true,
  wordTimes: false,
  diarization: false,
  languageHints: "ordered-list",
  keywords: 100,
  maxSessionMs: 30 * 60 * 1000,
  billing: "audio-seconds-sent",
});

const LANG_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function clampInt16(value) {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return value;
}

/**
 * Redact known secrets and bearer/API key prefixes from operator-visible messages.
 * @param {unknown} message
 * @param {readonly string[]} [secrets]
 * @returns {string}
 */
export function redactSecrets(message, secrets = []) {
  let out = typeof message === "string" ? message : String(message ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) {
      out = out.split(secret).join("***");
    }
  }
  return out
    .replace(/\b(Bearer)\s+[^\s"',;]+/gi, "$1 ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "***")
    .replace(/\bek_[A-Za-z0-9_-]{8,}/g, "***");
}

/**
 * Causal 2:3 linear upsampler from 16 kHz mono Int16 PCM to 24 kHz mono Int16 PCM.
 * Passing `prevSample` across consecutive frames keeps chunk boundaries click-free.
 * @param {Int16Array} samples
 * @param {number | null} [prevSample]
 * @returns {Int16Array}
 */
export function upsample16kTo24k(samples, prevSample = null) {
  if (!samples || samples.length === 0) return new Int16Array(0);
  const n = samples.length;
  const pairs = Math.floor(n / 2);
  const hasOddTail = n % 2 === 1;
  const out = new Int16Array(pairs * 3 + (hasOddTail ? 2 : 0));

  for (let k = 0; k < pairs; k++) {
    const p = k === 0 ? (prevSample === null ? samples[0] : prevSample) : samples[2 * k - 1];
    const x0 = samples[2 * k];
    const x1 = samples[2 * k + 1];
    const base = k * 3;
    out[base] = clampInt16(Math.round((p + 2 * x0) / 3));
    out[base + 1] = clampInt16(Math.round((2 * x0 + x1) / 3));
    out[base + 2] = x1;
  }

  if (hasOddTail) {
    const p = n >= 2 ? samples[n - 2] : (prevSample === null ? samples[0] : prevSample);
    const x0 = samples[n - 1];
    const base = pairs * 3;
    out[base] = clampInt16(Math.round((p + 2 * x0) / 3));
    out[base + 1] = x0;
  }

  return out;
}

/**
 * Encode `Int16Array` as little-endian byte view regardless of host endianness.
 * @param {Int16Array} int16
 * @returns {Uint8Array}
 */
function int16ToPcm16leBytes(int16) {
  if (IS_LITTLE_ENDIAN) {
    return new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  }
  const bytes = new Uint8Array(int16.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < int16.length; i++) {
    view.setInt16(i * 2, int16[i], true);
  }
  return bytes;
}

/**
 * Normalize and deduplicate language hints while strictly preserving caller order
 * (dominant language first). Drops meta values `"auto"` and `"en-fr"`.
 * @param {readonly string[] | undefined} languages
 * @returns {string[]}
 */
export function sanitizeTranscriptionLanguages(languages) {
  if (!Array.isArray(languages)) return [];
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const raw of languages) {
    if (typeof raw !== "string") continue;
    const code = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!code || code === "auto" || code === "en-fr" || !LANG_CODE.test(code)) continue;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

/**
 * Sanitize domain keywords for OpenAI Realtime transcription (single line, no `<`/`>`,
 * deduplicated, capped, and excluding participant names by default).
 * @param {readonly string[] | undefined} keywords
 * @param {{ excludeNames?: readonly string[], maxKeywords?: number }} [options]
 * @returns {string[]}
 */
export function sanitizeTranscriptionKeywords(
  keywords,
  { excludeNames = [], maxKeywords = OPENAI_LIVE_CAPS.keywords } = {},
) {
  if (!Array.isArray(keywords) || maxKeywords <= 0) return [];
  const excluded = new Set(
    (Array.isArray(excludeNames) ? excludeNames : [])
      .map((name) => (typeof name === "string" ? name.trim().toLowerCase() : ""))
      .filter(Boolean),
  );
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const raw of keywords) {
    if (typeof raw !== "string") continue;
    const cleaned = raw
      .replace(/[\r\n]+/g, " ")
      .replace(/[<>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (excluded.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(cleaned);
    if (out.length >= maxKeywords) break;
  }
  return out;
}

/**
 * Build the `session` configuration payload for OpenAI Realtime transcription.
 * @param {Pick<EngineConfig, "languages" | "keywords" | "context">} config
 * @param {{ model?: string, delay?: "minimal" | "low" | "medium", excludeNames?: readonly string[] }} [options]
 */
export function buildSessionConfig(config, options = {}) {
  const languages = sanitizeTranscriptionLanguages(config?.languages);
  const keywords = sanitizeTranscriptionKeywords(config?.keywords, {
    excludeNames: options.excludeNames,
  });
  const prompt = typeof config?.context === "string" ? config.context.trim().slice(0, 400) : "";

  return {
    type: "transcription",
    audio: {
      input: {
        format: {
          type: "audio/pcm",
          rate: 24000,
        },
        transcription: {
          model: options.model || OPENAI_LIVE_MODEL,
          ...(languages.length ? { languages } : {}),
          ...(keywords.length ? { keywords } : {}),
          ...(prompt ? { prompt } : {}),
          delay: options.delay || "low",
        },
        turn_detection: null,
      },
    },
  };
}

/**
 * Build the `session.update` client event for OpenAI Realtime transcription.
 * @param {Pick<EngineConfig, "languages" | "keywords" | "context">} config
 * @param {{ model?: string, delay?: "minimal" | "low" | "medium", excludeNames?: readonly string[] }} [options]
 */
export function buildSessionUpdate(config, options = {}) {
  return {
    type: "session.update",
    session: buildSessionConfig(config, options),
  };
}

/** @param {number} raw @returns {WallMs} */
function normalizeExpiresAtMs(raw) {
  return raw < 1e12 ? raw * 1000 : raw;
}

/**
 * Map HTTP failures from client-secret or trial-session endpoints to `SpeechError`.
 * @param {number} status
 * @param {string} message
 * @param {readonly string[]} secrets
 * @returns {Error & { status: number, speechError: SpeechError }}
 */
function makeHttpSpeechError(status, message, secrets = []) {
  const safe = redactSecrets(message || `HTTP ${status}`, secrets);
  /** @type {SpeechError["kind"]} */
  let kind = "server";
  let retryable = status >= 500;
  if (status === 401 || status === 403) {
    kind = "auth";
    retryable = false;
  } else if (status === 402) {
    kind = "quota";
    retryable = false;
  } else if (status === 429) {
    kind = "rate";
    retryable = true;
  } else if (status === 400 || status === 422) {
    kind = "unsupported-param";
    retryable = false;
  }
  return Object.assign(new Error(safe), {
    status,
    speechError: { kind, retryable, status, vendor: "openai", message: safe },
  });
}

/**
 * Mint a short-lived OpenAI Realtime client secret (`ek_...`) directly from browser BYOK credentials.
 * @param {{
 *   apiKey: string,
 *   sessionConfig: ReturnType<typeof buildSessionConfig>,
 *   endpoint?: string,
 *   fetch?: typeof globalThis.fetch,
 * }} params
 * @returns {Promise<{ value: string, expiresAt: WallMs }>}
 */
export async function mintOpenAiClientSecret({
  apiKey,
  sessionConfig,
  endpoint = OPENAI_CLIENT_SECRETS_URL,
  fetch: fetcher = globalThis.fetch,
}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) {
    throw makeHttpSpeechError(401, "OpenAI API key is required for byok-browser mode.");
  }
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ session: sessionConfig }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw makeHttpSpeechError(
      response.status,
      data?.error?.message ?? data?.message ?? `Client secret request failed (${response.status}).`,
      [key],
    );
  }
  const value = data?.value ?? data?.client_secret?.value;
  const rawExp = data?.expires_at ?? data?.client_secret?.expires_at;
  if (typeof value !== "string" || !value.trim()) {
    throw Object.assign(new Error("Invalid client_secrets response: missing token value."), {
      speechError: /** @type {SpeechError} */ ({
        kind: "protocol",
        retryable: false,
        vendor: "openai",
        message: "Invalid client_secrets response: missing token value.",
      }),
    });
  }
  const expiresAt = Number.isFinite(Number(rawExp))
    ? normalizeExpiresAtMs(Number(rawExp))
    : Date.now() + 60_000;
  return { value: value.trim(), expiresAt };
}

/**
 * Request an ephemeral or proxy realtime session from the Gloss invite gateway
 * (`POST /v1/realtime/session`) per Track 2 / Track 6 contract.
 * @param {{
 *   gatewayUrl?: string,
 *   sessionEndpoint?: string,
 *   inviteToken?: string,
 *   engine?: string,
 *   model?: string,
 *   languages?: readonly string[],
 *   keywords?: readonly string[],
 *   meetingId?: string,
 *   fetch?: typeof globalThis.fetch,
 * }} params
 * @returns {Promise<{
 *   mode: "ephemeral" | "proxy",
 *   token: string,
 *   expiresAt: WallMs,
 *   url?: string,
 *   maxDurationSec: number,
 *   maxCostUsd?: number,
 * }>}
 */
export async function requestTrialRealtimeSession({
  gatewayUrl,
  sessionEndpoint,
  inviteToken,
  engine = OPENAI_LIVE_ENGINE_ID,
  model = OPENAI_LIVE_MODEL,
  languages = [],
  keywords = [],
  meetingId,
  fetch: fetcher = globalThis.fetch,
}) {
  let endpoint = sessionEndpoint;
  if (!endpoint) {
    const base = String(gatewayUrl || "").trim().replace(/\/+$/, "");
    if (!base) {
      throw new Error("Gateway URL or sessionEndpoint is required for trial realtime session.");
    }
    endpoint = base.endsWith("/v1") ? `${base}/realtime/session` : `${base}/v1/realtime/session`;
  }
  const token = typeof inviteToken === "string" ? inviteToken.trim() : "";
  const cleanKeywords = sanitizeTranscriptionKeywords(keywords);
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      engine,
      model,
      languages: sanitizeTranscriptionLanguages(languages),
      ...(cleanKeywords.length ? { keywords: cleanKeywords } : {}),
      ...(meetingId ? { meetingId } : {}),
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw makeHttpSpeechError(
      response.status,
      data?.error?.message ?? data?.error ?? data?.message ?? `Trial realtime session failed (${response.status}).`,
      [token],
    );
  }

  const mode = data?.mode;
  const sessionToken = typeof data?.token === "string" ? data.token.trim() : "";
  const rawExpires = Number(data?.expiresAt);
  const maxDurationSec = Number(data?.maxDurationSec);
  const url = typeof data?.url === "string" ? data.url.trim() : undefined;
  const hasMaxCost = data?.maxCostUsd !== undefined && data?.maxCostUsd !== null;
  const maxCostUsd = hasMaxCost ? Number(data.maxCostUsd) : undefined;

  const invalid =
    (mode !== "ephemeral" && mode !== "proxy") ||
    !sessionToken ||
    !Number.isFinite(rawExpires) ||
    rawExpires <= 0 ||
    !Number.isFinite(maxDurationSec) ||
    maxDurationSec <= 0 ||
    (mode === "proxy" && !url) ||
    (url !== undefined && !/^wss?:\/\//i.test(url)) ||
    (hasMaxCost && (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0));

  if (invalid) {
    throw Object.assign(new Error("Invalid gateway /v1/realtime/session response payload."), {
      speechError: /** @type {SpeechError} */ ({
        kind: "protocol",
        retryable: false,
        vendor: "openai",
        message: "Invalid gateway /v1/realtime/session response payload.",
      }),
    });
  }

  return {
    mode,
    token: sessionToken,
    expiresAt: normalizeExpiresAtMs(rawExpires),
    ...(url ? { url } : {}),
    maxDurationSec,
    ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
  };
}

/**
 * Default local WS proxy URL when running in `server-proxy` mode without explicit override.
 * @returns {string}
 */
function defaultServerProxyUrl() {
  const loc = globalThis.location;
  if (loc && typeof loc.host === "string" && loc.host && /^https?:$/i.test(loc.protocol)) {
    const proto = loc.protocol.toLowerCase() === "https:" ? "wss:" : "ws:";
    return `${proto}//${loc.host}/api/speech/realtime?provider=openai`;
  }
  return "ws://127.0.0.1:3210/api/speech/realtime?provider=openai";
}

/**
 * OpenAI Realtime streaming STT engine (`openai:gpt-live-transcribe`).
 * Always emits `source: "stream"` — intended for low-latency live drafts and stable
 * prefix closing only, never impersonating `"refine"`.
 */
export class OpenAiLiveEngine extends StreamingEngine {
  /**
   * @param {{
   *   proxyUrl?: string,
   *   realtimeUrl?: string,
   *   clientSecretsUrl?: string,
   *   gatewayUrl?: string,
   *   sessionEndpoint?: string,
   *   fetch?: typeof globalThis.fetch,
   *   delay?: "minimal" | "low" | "medium",
   *   excludeNames?: readonly string[],
   *   model?: string,
   *   ringBufferMs?: number,
   *   preRollMs?: number,
   *   postRollMs?: number,
   *   maxReconnectsPer10Min?: number,
   *   reconnectWindowMs?: number,
   *   baseReconnectDelayMs?: number,
   *   maxReconnectDelayMs?: number,
   *   backpressureHighWaterBytes?: number,
   *   backpressureLowWaterBytes?: number,
   *   drainTimeoutMs?: number,
   *   now?: () => number,
   *   wallNow?: () => WallMs,
   *   setTimeout?: typeof globalThis.setTimeout,
   *   clearTimeout?: typeof globalThis.clearTimeout,
   *   createWebSocket?: (url: string, conn: any) => any,
   *   onStateChange?: (next: any, prev: any) => void,
   * }} [options]
   */
  constructor(options = {}) {
    super(OPENAI_LIVE_ENGINE_ID, OPENAI_LIVE_CAPS, {
      ...options,
      vendor: "openai",
    });
    this._proxyUrl = options.proxyUrl;
    this._realtimeUrl = options.realtimeUrl || OPENAI_REALTIME_URL;
    this._clientSecretsUrl = options.clientSecretsUrl || OPENAI_CLIENT_SECRETS_URL;
    this._gatewayUrl = options.gatewayUrl;
    this._sessionEndpoint = options.sessionEndpoint;
    this._fetch = options.fetch ?? globalThis.fetch;
    this._openaiOpts = {
      model: options.model || OPENAI_LIVE_MODEL,
      delay: options.delay || "low",
      excludeNames: options.excludeNames,
    };

    /** @type {{ value: string, expiresAt: WallMs } | null} */
    this._cachedByokSecret = null;
    /** @type {Awaited<ReturnType<typeof requestTrialRealtimeSession>> | null} */
    this._cachedTrialSession = null;
    this._sessionLimits = null;
    this._sessionDurationTimer = null;
    this._sessionId = null;
  }

  /** @returns {{ maxDurationSec: number, maxCostUsd?: number, expiresAt: WallMs } | null} */
  get sessionLimits() {
    return this._sessionLimits;
  }

  /** @param {EngineConfig} config */
  async resolveConnection(config) {
    const creds = config.credentials;
    if (!creds || typeof creds !== "object") {
      throw makeHttpSpeechError(401, "Missing OpenAI realtime credentials.");
    }

    if (creds.mode === "server-proxy") {
      return { url: this._proxyUrl || defaultServerProxyUrl() };
    }

    if (creds.mode === "byok-browser") {
      const apiKey = typeof creds.key === "string" ? creds.key.trim() : "";
      if (!apiKey) {
        throw makeHttpSpeechError(401, "OpenAI API key is required for byok-browser mode.");
      }
      if (!this._cachedByokSecret || this._wallNow() >= this._cachedByokSecret.expiresAt - 10_000) {
        this._cachedByokSecret = await mintOpenAiClientSecret({
          apiKey,
          sessionConfig: buildSessionConfig(config, this._openaiOpts),
          endpoint: this._clientSecretsUrl,
          fetch: this._fetch,
        });
      }
      return {
        url: this._realtimeUrl,
        protocols: ["realtime", `openai-insecure-api-key.${this._cachedByokSecret.value}`],
      };
    }

    if (creds.mode === "ephemeral") {
      if (this._gatewayUrl || this._sessionEndpoint) {
        if (!this._cachedTrialSession || this._wallNow() >= this._cachedTrialSession.expiresAt - 10_000) {
          this._cachedTrialSession = await requestTrialRealtimeSession({
            gatewayUrl: this._gatewayUrl,
            sessionEndpoint: this._sessionEndpoint,
            inviteToken: creds.token,
            engine: this.id,
            model: this._openaiOpts.model,
            languages: config.languages,
            keywords: sanitizeTranscriptionKeywords(config.keywords, {
              excludeNames: this._openaiOpts.excludeNames,
            }),
            meetingId: config.meetingId,
            fetch: this._fetch,
          });
          this._armSessionDurationLimit(this._cachedTrialSession);
        }
        const session = this._cachedTrialSession;
        if (session.mode === "proxy") {
          return {
            url: session.url,
            protocols: ["realtime", `gloss-session.${session.token}`],
          };
        }
        return {
          url: session.url || this._realtimeUrl,
          protocols: ["realtime", `openai-insecure-api-key.${session.token}`],
        };
      }

      const token = typeof creds.token === "string" ? creds.token.trim() : "";
      if (!token) {
        throw makeHttpSpeechError(401, "Ephemeral session token is missing.");
      }
      const expiresAt = normalizeExpiresAtMs(Number(creds.expiresAt));
      if (!Number.isFinite(expiresAt) || expiresAt <= this._wallNow()) {
        throw makeHttpSpeechError(401, "Ephemeral session token has expired.", [token]);
      }
      return {
        url: this._realtimeUrl,
        protocols: ["realtime", `openai-insecure-api-key.${token}`],
      };
    }

    throw makeHttpSpeechError(400, `Unsupported credential mode: ${String(creds.mode)}`);
  }

  /** @param {{ maxDurationSec: number, maxCostUsd?: number, expiresAt: WallMs }} session */
  _armSessionDurationLimit(session) {
    this._clearSessionDurationTimer();
    this._sessionLimits = {
      maxDurationSec: session.maxDurationSec,
      ...(session.maxCostUsd !== undefined ? { maxCostUsd: session.maxCostUsd } : {}),
      expiresAt: session.expiresAt,
    };
    const ms = Math.max(1, Math.round(session.maxDurationSec * 1000));
    this._sessionDurationTimer = this._setTimeout(() => {
      this._sessionDurationTimer = null;
      if (this.state !== "closed") {
        this.abortNonRetryable({
          kind: "quota",
          retryable: false,
          status: 402,
          vendor: "openai",
          message: `Trial realtime session reached maxDurationSec (${session.maxDurationSec}s).`,
        });
      }
    }, ms);
  }

  _clearSessionDurationTimer() {
    if (this._sessionDurationTimer !== null) {
      this._clearTimeout(this._sessionDurationTimer);
      this._sessionDurationTimer = null;
    }
  }

  /** @param {"user" | "budget" | "error"} reason */
  async stop(reason) {
    this._clearSessionDurationTimer();
    this._cachedByokSecret = null;
    this._cachedTrialSession = null;
    return super.stop(reason);
  }

  /**
   * @param {any} ws
   * @param {EngineConfig} config
   */
  onTransportOpen(ws, config) {
    ws.send(JSON.stringify(buildSessionUpdate(config, this._openaiOpts)));
  }

  /**
   * @param {any} ws
   * @param {import("../streaming-base.mjs").RingEntry} entry
   * @param {import("../streaming-base.mjs").SegmentRecord} segment
   */
  sendAudioFrame(ws, entry, segment) {
    const upsampled = upsample16kTo24k(entry.samples, segment.lastInputSample);
    if (entry.samples.length > 0) {
      segment.lastInputSample = entry.samples[entry.samples.length - 1];
    }
    const audio = bytesToBase64(int16ToPcm16leBytes(upsampled));
    ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
  }

  /**
   * @param {any} ws
   * @param {import("../streaming-base.mjs").SegmentRecord} segment
   */
  sendSegmentCommit(ws, segment) {
    if (segment.audioMsSentOnEpoch <= 0) return;
    ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  }

  /** @param {unknown} rawData */
  onTransportMessage(rawData) {
    let msg;
    try {
      const text = typeof rawData === "string"
        ? rawData
        : rawData instanceof Uint8Array
          ? new TextDecoder().decode(rawData)
          : String(rawData ?? "");
      msg = JSON.parse(text);
    } catch {
      this._emitEvent({
        type: "engine-error",
        error: {
          kind: "protocol",
          retryable: false,
          vendor: "openai",
          message: "Received invalid JSON frame from OpenAI Realtime.",
        },
      });
      return;
    }

    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "session.created":
      case "session.updated": {
        if (typeof msg.session?.id === "string") {
          this._sessionId = msg.session.id;
        }
        break;
      }
      case "input_audio_buffer.committed": {
        this.bindItemId(msg.item_id, { fromCommit: true });
        break;
      }
      case "conversation.item.input_audio_transcription.delta": {
        this.handleTranscriptionDelta(msg.item_id, msg.delta);
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const usageSec = Number(msg.usage?.seconds);
        this.handleTranscriptionCompleted(msg.item_id, msg.transcript, {
          ...(typeof msg.language === "string" && msg.language ? { language: msg.language } : {}),
          ...(Number.isFinite(usageSec) && usageSec > 0 ? { audioMsSent: usageSec * 1000 } : {}),
        });
        break;
      }
      case "conversation.item.input_audio_transcription.failed": {
        const speechError = this._classifyServerError(msg.error);
        this.handleTranscriptionFailed(msg.item_id, speechError);
        break;
      }
      case "error": {
        const speechError = this._classifyServerError(msg.error);
        if (!speechError.retryable) {
          this.abortNonRetryable(speechError);
        } else {
          this._emitEvent({ type: "engine-error", error: speechError });
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * @param {any} err
   * @returns {SpeechError}
   */
  _classifyServerError(err) {
    const code = String(err?.code ?? "");
    const type = String(err?.type ?? "");
    const msg = redactSecrets(err?.message || "OpenAI Realtime transcription error.", [
      this._config?.credentials?.mode === "byok-browser" ? this._config.credentials.key : "",
      this._config?.credentials?.mode === "ephemeral" ? this._config.credentials.token : "",
    ]);

    if (
      type === "privacy_mode" ||
      code === "privacy_mode"
    ) {
      return { kind: "auth", retryable: false, status: 403, vendor: "openai", message: msg };
    }
    if (
      type === "authentication_error" ||
      code === "invalid_api_key" ||
      code === "missing_api_key" ||
      code === "expired_token"
    ) {
      return { kind: "auth", retryable: false, status: 401, vendor: "openai", message: msg };
    }
    if (
      code === "insufficient_quota" ||
      code === "billing_hard_limit_reached" ||
      type === "insufficient_quota"
    ) {
      return { kind: "quota", retryable: false, status: 402, vendor: "openai", message: msg };
    }
    if (code === "rate_limit_exceeded" || type === "rate_limit_error") {
      return { kind: "rate", retryable: true, status: 429, vendor: "openai", message: msg };
    }
    if (type === "invalid_request_error" || code === "unknown_parameter" || code === "invalid_value" || err?.param) {
      return { kind: "unsupported-param", retryable: false, status: 400, vendor: "openai", message: msg };
    }
    if (type === "server_error" || code === "server_error") {
      return { kind: "server", retryable: true, status: 500, vendor: "openai", message: msg };
    }
    return { kind: "protocol", retryable: false, vendor: "openai", message: msg };
  }
}

/**
 * Instantiate an `OpenAiLiveEngine`.
 * @param {ConstructorParameters<typeof OpenAiLiveEngine>[0]} [options]
 * @returns {OpenAiLiveEngine}
 */
export function createOpenAiLiveEngine(options = {}) {
  return new OpenAiLiveEngine(options);
}

/**
 * Register `openai:gpt-live-transcribe` in the shared speech engine registry.
 * @param {ConstructorParameters<typeof OpenAiLiveEngine>[0]} [options]
 */
export function registerOpenAiLiveEngine(options = {}) {
  registerSpeechEngine(OPENAI_LIVE_ENGINE_ID, () => createOpenAiLiveEngine(options));
}

registerOpenAiLiveEngine();
