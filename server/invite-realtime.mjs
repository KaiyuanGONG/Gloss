import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import express from "express";
import { MAINLAND_INVITE_BUDGET_MICROS, inviteError } from "./invite-store.mjs";
import { isCircuitFailure } from "./circuit-breaker.mjs";
import { speechRates } from "./invite-usage.mjs";
import { LANG_CODE, sanitizeKeywords, sanitizeTranscriptionLanguages } from "../src/lib/speech/transcription-hints.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_FRAME_BYTES = 2 * 1024 * 1024;
const TOKEN_RE = /^glrt_[a-f0-9]{48}$/;
const ALLOWED_REALTIME_MODELS = new Set(["gpt-live-transcribe", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function wsAcceptKey(clientKey) {
  return createHash("sha1").update(clientKey + WS_GUID).digest("base64");
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function positiveFloat(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeEpochMs(raw, fallbackMs) {
  if (!Number.isFinite(raw) || raw <= 0) return fallbackMs;
  return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
}

/**
 * Encode a single FIN=1 RFC 6455 WebSocket frame.
 * @param {number} opcode
 * @param {Buffer} payloadBuf
 * @param {{ mask?: boolean }} [options]
 * @returns {Buffer}
 */
export function encodeWsFrame(opcode, payloadBuf = Buffer.alloc(0), { mask = false } = {}) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  const maskBit = mask ? 0x80 : 0;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen = 4;
  else if (len > 65535) headerLen = 10;

  const maskLen = mask ? 4 : 0;
  const frame = Buffer.allocUnsafe(headerLen + maskLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len <= 65535) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }

  if (mask) {
    const maskKey = randomBytes(4);
    maskKey.copy(frame, headerLen);
    const outOffset = headerLen + 4;
    for (let i = 0; i < len; i++) {
      frame[outOffset + i] = payload[i] ^ maskKey[i & 3];
    }
  } else if (len > 0) {
    payload.copy(frame, headerLen);
  }
  return frame;
}

/**
 * Wrap a raw TCP/TLS socket with RFC 6455 framing.
 * @param {import("node:net").Socket} socket
 * @param {{ maskOutbound?: boolean, expectMasked?: boolean, head?: Buffer, maxFrameBytes?: number }} [options]
 */
export function createWsConnection(
  socket,
  { maskOutbound = false, expectMasked = true, head, maxFrameBytes = MAX_WS_FRAME_BYTES } = {},
) {
  let rx = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;
  let closeSent = false;
  let fragOpcode = null;
  let fragChunks = [];
  let fragBytes = 0;

  const messageHandlers = [];
  const closeHandlers = [];
  const errorHandlers = [];

  function emitMessage(data, isBinary) {
    for (const fn of messageHandlers) fn(data, isBinary);
  }

  function emitClose(code, reason) {
    if (closed) return;
    closed = true;
    for (const fn of closeHandlers) fn(code, reason);
  }

  function emitError(error) {
    for (const fn of errorHandlers) fn(error);
  }

  function writeFrame(opcode, payloadBuf) {
    if (closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(encodeWsFrame(opcode, payloadBuf, { mask: maskOutbound }));
      return true;
    } catch {
      return false;
    }
  }

  function close(code = 1000, reason = "") {
    if (closed) return;
    if (!closeSent) {
      closeSent = true;
      const reasonBuf = Buffer.from(String(reason ?? ""), "utf8").subarray(0, 123);
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      writeFrame(0x08, payload);
    }
    emitClose(code, reason);
    try {
      if (!socket.destroyed) socket.end();
    } catch {
      /* socket already closing */
    }
    const timer = setTimeout(() => {
      if (!socket.destroyed) socket.destroy();
    }, 500);
    timer.unref?.();
  }

  function destroy() {
    emitClose(1006, "");
    if (!socket.destroyed) socket.destroy();
  }

  function drain() {
    while (rx.length >= 2 && !closed) {
      const b0 = rx[0];
      const b1 = rx[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;

      if (rsv !== 0) {
        close(1002, "Reserved bits unsupported");
        return;
      }
      if (expectMasked && !masked) {
        close(1002, "Unmasked client frame");
        return;
      }
      if (!expectMasked && masked) {
        close(1002, "Masked server frame");
        return;
      }

      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (rx.length < 4) return;
        len = rx.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (rx.length < 10) return;
        const big = rx.readBigUInt64BE(2);
        if (big > BigInt(maxFrameBytes)) {
          close(1009, "Frame too large");
          return;
        }
        len = Number(big);
        offset = 10;
      }
      if (len > maxFrameBytes) {
        close(1009, "Frame too large");
        return;
      }

      const maskLen = masked ? 4 : 0;
      const total = offset + maskLen + len;
      if (rx.length < total) return;

      const payload = Buffer.allocUnsafe(len);
      if (masked) {
        const maskKey = rx.subarray(offset, offset + 4);
        const start = offset + 4;
        for (let i = 0; i < len; i++) {
          payload[i] = rx[start + i] ^ maskKey[i & 3];
        }
      } else if (len > 0) {
        rx.copy(payload, 0, offset, offset + len);
      }
      rx = rx.subarray(total);

      if (opcode >= 0x08) {
        if (!fin || len > 125) {
          close(1002, "Invalid control frame");
          return;
        }
        if (opcode === 0x08) {
          const peerCode = len >= 2 ? payload.readUInt16BE(0) : 1005;
          const peerReason = len > 2 ? payload.subarray(2).toString("utf8") : "";
          if (!closeSent) {
            closeSent = true;
            writeFrame(0x08, len >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0));
          }
          emitClose(peerCode, peerReason);
          try {
            if (!socket.destroyed) socket.end();
          } catch {
            /* ignore */
          }
          return;
        }
        if (opcode === 0x09) {
          writeFrame(0x0a, payload);
          continue;
        }
        if (opcode === 0x0a) {
          continue;
        }
        close(1002, "Unknown control opcode");
        return;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (fragOpcode !== null) {
          close(1002, "Unexpected data frame during fragmentation");
          return;
        }
        if (fin) {
          emitMessage(opcode === 0x01 ? payload.toString("utf8") : payload, opcode === 0x02);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
        }
      } else if (opcode === 0x00) {
        if (fragOpcode === null) {
          close(1002, "Unexpected continuation frame");
          return;
        }
        fragBytes += payload.length;
        if (fragBytes > maxFrameBytes) {
          close(1009, "Message too large");
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragBytes = 0;
          emitMessage(op === 0x01 ? full.toString("utf8") : full, op === 0x02);
        }
      } else {
        close(1002, "Unsupported opcode");
        return;
      }
    }
  }

  socket.on("data", (chunk) => {
    if (closed) return;
    rx = rx.length ? Buffer.concat([rx, chunk]) : Buffer.from(chunk);
    drain();
  });
  socket.on("end", () => emitClose(1000, ""));
  socket.on("close", () => emitClose(1006, ""));
  socket.on("error", (error) => {
    emitError(error);
    emitClose(1006, "");
  });

  if (rx.length) queueMicrotask(drain);

  return {
    sendText: (text) => writeFrame(0x01, Buffer.from(String(text), "utf8")),
    sendBinary: (buf) => writeFrame(0x02, Buffer.isBuffer(buf) ? buf : Buffer.from(buf)),
    close,
    destroy,
    isClosed: () => closed,
    onMessage: (fn) => {
      messageHandlers.push(fn);
    },
    onClose: (fn) => {
      closeHandlers.push(fn);
    },
    onError: (fn) => {
      errorHandlers.push(fn);
    },
  };
}

/**
 * Open a WebSocket client connection over ws:// or wss:// using Node built-ins.
 * @param {string} urlString
 * @param {{ headers?: Record<string, string>, timeoutMs?: number }} [options]
 */
export function connectWsClient(urlString, { headers = {}, timeoutMs = 10_000 } = {}) {
  const url = new URL(urlString);
  const secure = url.protocol === "wss:";
  if (!secure && url.protocol !== "ws:") {
    return Promise.reject(new Error(`Unsupported WebSocket protocol: ${url.protocol}`));
  }
  const key = randomBytes(16).toString("base64");
  const expectedAccept = wsAcceptKey(key);
  const transport = secure ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: url.pathname + url.search,
        method: "GET",
        headers: {
          ...headers,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": key,
          "Sec-WebSocket-Version": "13",
        },
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error("Upstream WebSocket handshake timed out."));
    }, timeoutMs);
    timer.unref?.();

    req.once("upgrade", (res, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      const accept = res.headers["sec-websocket-accept"];
      if (accept !== expectedAccept) {
        socket.destroy();
        fail(new Error("Invalid upstream WebSocket Sec-WebSocket-Accept header."));
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(createWsConnection(socket, { maskOutbound: true, expectMasked: false, head }));
    });

    req.once("response", (res) => {
      res.resume();
      fail(Object.assign(new Error(`Upstream WebSocket rejected upgrade (${res.statusCode}).`), { status: res.statusCode }));
    });
    req.once("error", fail);
    req.end();
  });
}

function rejectUpgrade(socket, status, message) {
  if (!socket.destroyed && socket.writable) {
    socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } else {
    socket.destroy();
  }
}

function extractUpgradeToken(req, parsedUrl) {
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(glrt_[a-f0-9]{48})$/i.exec(auth.trim());
    if (match) return { token: match[1], protocol: null };
  }
  const rawProto = req.headers["sec-websocket-protocol"];
  if (typeof rawProto === "string" && rawProto.trim()) {
    const protocols = rawProto.split(",").map((s) => s.trim()).filter(Boolean);
    let token = null;
    let selected = null;
    for (const proto of protocols) {
      const prefix = ["gloss-session.", "gloss-token.", "openai-insecure-api-key."].find((p) => proto.startsWith(p));
      if (prefix) {
        const candidate = proto.slice(prefix.length);
        if (TOKEN_RE.test(candidate)) token = candidate;
      } else if (!selected) {
        selected = proto;
      }
    }
    if (token) return { token, protocol: selected ?? protocols[0] };
  }
  const queryToken = parsedUrl?.searchParams.get("token");
  if (typeof queryToken === "string" && TOKEN_RE.test(queryToken)) {
    const protocols = typeof rawProto === "string"
      ? rawProto.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    return { token: queryToken, protocol: protocols[0] ?? null };
  }
  return { token: null, protocol: null };
}

function proxyWsUrl(req, publicAddress, publicWsUrl) {
  if (publicWsUrl) return publicWsUrl;
  if (publicAddress) {
    const target = new URL("/v1/realtime/proxy", publicAddress);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    return target.href;
  }
  const forwarded = req.get("x-forwarded-proto");
  const rawProto = (forwarded ? forwarded.split(",")[0] : req.protocol || "https").trim().toLowerCase();
  const proto = rawProto === "https" || rawProto === "wss" ? "wss" : "ws";
  const host = req.get("host") || "127.0.0.1";
  return `${proto}://${host}/v1/realtime/proxy`;
}

function readClientFrame(payload, isBinary) {
  if (isBinary) return { frameMs: Math.max(0, Math.round(payload.length / 32)) };
  try {
    const packet = JSON.parse(payload);
    if (packet?.type === "input_audio_buffer.append" && typeof packet.audio === "string" && packet.audio.length) {
      // PCM16 at 24 kHz. A client-supplied sample_rate cannot change the session clock.
      return { frameMs: Buffer.byteLength(packet.audio, "base64") / 48, packet };
    }
    return { frameMs: 0, packet };
  } catch {
    /* ignore malformed client JSON; upstream handles protocol validation */
  }
  return { frameMs: 0 };
}

/**
 * Attach POST /v1/realtime/session and wss://.../v1/realtime/proxy to the invite gateway app.
 * @param {import("express").Express} app
 * @param {{
 *   store: any,
 *   pool: Record<string, { key: string, baseUrl: string }>,
 *   upstreamFetch?: typeof fetch,
 *   authorize: import("express").RequestHandler,
 *   reserveQuota?: Function,
 *   speechCredit?: ReturnType<typeof import("./invite-speech-credit.mjs").createInviteSpeechCredit>,
 *   limitBodyReads?: import("express").RequestHandler,
 *   allowedWebOrigins?: Set<string>,
 *   publicAddress?: string,
 *   realtime?: {
 *     mode?: "ephemeral" | "proxy",
 *     model?: string,
 *     maxDurationSec?: number,
 *     maxCostUsd?: number,
 *     costPerMinuteUsd?: number,
 *     tokenTtlSec?: number,
 *     clientSecretsPath?: string,
 *     publicWsUrl?: string,
 *     upstreamWsUrl?: string,
 *     connectUpstream?: (session: any) => Promise<any>,
 *     onSessionEnd?: (summary: any) => void,
 *   },
 *   breaker?: any,
 *   now?: () => number,
 * }} options
 */
export function attachInviteRealtime(
  app,
  {
    store,
    pool,
    upstreamFetch = fetch,
    authorize,
    reserveQuota = store.reserve.bind(store),
    speechCredit,
    limitBodyReads = (_req, _res, next) => next(),
    allowedWebOrigins,
    publicAddress,
    realtime = {},
    breaker,
    now = realtime?.now ?? Date.now,
  },
) {
  const configuredMode = realtime.mode ?? process.env.GLOSS_INVITE_REALTIME_MODE;
  if (configuredMode && configuredMode !== "ephemeral" && configuredMode !== "proxy") {
    throw new Error(`Unsupported realtime credential mode: ${configuredMode}`);
  }
  const pinnedModel = realtime.model ?? process.env.GLOSS_INVITE_REALTIME_MODEL;
  const defaultModel = pinnedModel ?? "gpt-live-transcribe";
  const defaultMaxDurationSec = realtime.maxDurationSec ?? positiveInt(process.env.GLOSS_INVITE_REALTIME_MAX_DURATION_SEC, 1800);
  const defaultMaxCostUsd = realtime.maxCostUsd ?? positiveFloat(process.env.GLOSS_INVITE_REALTIME_MAX_COST_USD, 0.5);
  const defaultCostPerMinuteUsd = realtime.costPerMinuteUsd ?? speechRates.get(defaultModel) ?? 0.017;
  const tokenTtlSec = realtime.tokenTtlSec ?? 600;
  const clientSecretsPath = realtime.clientSecretsPath ?? "/realtime/client_secrets";

  const proxyTokens = new Map();
  const activeProxies = new Set();

  function discardTicket(hash) {
    const entry = proxyTokens.get(hash);
    if (!entry) return;
    clearTimeout(entry.timer);
    proxyTokens.delete(hash);
    entry.lease.release();
  }

  app.post("/v1/realtime/session", authorize, limitBodyReads, express.json({ limit: "4kb", inflate: false }), async (req, res) => {
    res.locals.releaseBodyRead?.();
    const grant = res.locals.invitation;
    const inviteToken = res.locals.inviteToken;
    const at = now();

    const remainingInviteSec = Math.floor((grant.expiresAt - at) / 1000);
    if (remainingInviteSec <= 0) {
      throw inviteError(403, "This invitation has expired or was revoked.");
    }

    const remaining = store.remaining(inviteToken);
    if (remaining.requests <= 0) {
      throw Object.assign(inviteError(402, "Invitation realtime quota exhausted."), { code: "INVITE_QUOTA_EXHAUSTED" });
    }
    if (remaining.speechMs !== undefined && remaining.speechMs < 1000) {
      throw Object.assign(inviteError(402, "Invitation speech quota exhausted."), { code: "INVITE_SPEECH_QUOTA_EXHAUSTED" });
    }

    const invite = store.getInvite(grant.id);
    const usage = invite?.usage ?? {};
    const usedMicros = Math.max(usage.reservedMicros ?? 0, (usage.reportedMicros ?? 0) + (usage.estimatedMicros ?? 0));

    let remainingBudgetMicros = null;
    if (grant.profile === "mainland") {
      const budgetMicros = invite?.budgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS;
      remainingBudgetMicros = budgetMicros - usedMicros;
      if (remainingBudgetMicros <= 0) {
        throw Object.assign(inviteError(402, "Invitation budget exhausted."), { code: "INVITE_QUOTA_EXHAUSTED" });
      }
    }

    let policyRemainingUsd;
    if (Number.isFinite(grant.policy?.maxCostUsd)) {
      policyRemainingUsd = grant.policy.maxCostUsd - usedMicros / 1_000_000;
      if (policyRemainingUsd <= 0) {
        throw Object.assign(inviteError(402, "Invitation budget exhausted."), { code: "INVITE_QUOTA_EXHAUSTED" });
      }
    }

    const requestedDurationSec =
      Number.isFinite(req.body?.maxDurationSec) && req.body.maxDurationSec > 0
        ? Math.floor(req.body.maxDurationSec)
        : Infinity;
    const requestedCostUsd =
      Number.isFinite(req.body?.maxCostUsd) && req.body.maxCostUsd > 0 ? req.body.maxCostUsd : Infinity;
    const remainingSpeechSec = remaining.speechMs !== undefined ? Math.floor(remaining.speechMs / 1000) : Infinity;
    const remainingBudgetUsd = Math.min(
      remainingBudgetMicros !== null ? remainingBudgetMicros / 1_000_000 : Infinity,
      policyRemainingUsd ?? Infinity,
    );
    const maxCostUsd =
      Math.round(Math.min(defaultMaxCostUsd, remainingBudgetUsd, requestedCostUsd) * 1_000_000) / 1_000_000;
    if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) {
      throw Object.assign(inviteError(402, "Invitation budget exhausted."), { code: "INVITE_QUOTA_EXHAUSTED" });
    }

    const requestedModel = typeof req.body?.model === "string" ? req.body.model.trim() : "";
    const sessionModel = !pinnedModel && ALLOWED_REALTIME_MODELS.has(requestedModel) ? requestedModel : defaultModel;
    const reportSession = (status, reason, retryAfterSec) => store.diagnostics?.record({
      route: "session", inviteId: grant.id, provider: "openai", model: sessionModel, status, reason, retryAfterSec,
    });
    const sessionCostPerMin = realtime.costPerMinuteUsd ?? speechRates.get(sessionModel) ?? defaultCostPerMinuteUsd;
    const costDurationSec = sessionCostPerMin > 0 ? Math.floor((maxCostUsd / sessionCostPerMin) * 60) : Infinity;
    const maxDurationSec = Math.min(
      defaultMaxDurationSec,
      requestedDurationSec,
      remainingSpeechSec,
      remainingInviteSec,
      costDurationSec,
    );
    if (!Number.isFinite(maxDurationSec) || maxDurationSec < 1) {
      throw Object.assign(inviteError(402, "Invitation realtime quota exhausted."), { code: "INVITE_QUOTA_EXHAUSTED" });
    }

    const languages = sanitizeTranscriptionLanguages(req.body?.languages);
    const language =
      !languages.length && typeof req.body?.language === "string" && LANG_CODE.test(req.body.language.trim().toLowerCase())
        ? req.body.language.trim().toLowerCase()
        : undefined;
    const keywords = sanitizeKeywords(req.body?.keywords, { max: 100 });
    const prompt = typeof req.body?.prompt === "string" && req.body.prompt ? req.body.prompt.slice(0, 800) : undefined;
    const ttlSeconds = Math.max(1, Math.min(tokenTtlSec, maxDurationSec));

    // Only the proxy can measure actual usage after a credential is issued.
    const capped = remaining.speechMs !== undefined || remainingBudgetMicros !== null || policyRemainingUsd !== undefined;
    const mode = capped ? "proxy" : configuredMode || "ephemeral";
    const reserveSession = () => reserveQuota(inviteToken, grant.profile === "mainland" ? 1 : 0, {
      purpose: "stt", leaseMs: (ttlSeconds + maxDurationSec + 10) * 1000,
    });
    const openai = pool?.openai;
    if (!openai?.key && (mode === "ephemeral" || (!realtime.connectUpstream && !realtime.upstreamWsUrl))) {
      reportSession(503, "model_unavailable");
      throw inviteError(503, "Realtime transcription is unavailable.");
    }
    const gate = breaker?.allow("openai");
    if (gate && !gate.allowed) {
      reportSession(503, "circuit_open", Math.ceil(gate.retryAfterMs / 1000));
      throw Object.assign(
        inviteError(503, "Realtime transcription is unavailable."),
        gate.retryAfterMs > 0 ? { retryAfter: String(Math.ceil(gate.retryAfterMs / 1000)) } : {},
      );
    }
    let lease;
    try {
      lease = reserveSession();
    } finally {
      // Upgrading the socket will recheck the breaker and own the actual probe.
      if (gate?.probe && (!lease || mode === "proxy")) breaker.releaseProbe("openai");
    }
    if (mode === "ephemeral") {
      let response;
      try {
        response = await upstreamFetch(openai.baseUrl + clientSecretsPath, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + openai.key,
          },
          body: JSON.stringify({
            expires_after: { anchor: "created_at", seconds: ttlSeconds },
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: 24000 },
                  turn_detection: null,
                  transcription: {
                    model: sessionModel,
                    ...(languages.length ? { languages } : language ? { language } : {}),
                    ...(keywords.length ? { keywords } : {}),
                    ...(prompt ? { prompt } : {}),
                  },
                },
              },
            },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        reportSession(0, error.name === "TimeoutError" ? "timeout" : "network_error");
        breaker?.recordFailure("openai");
        throw inviteError(502, "Realtime transcription is unavailable.");
      } finally {
        lease.release();
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const status = response.status;
        reportSession(status, undefined, response.headers?.get?.("retry-after"));
        if (status >= 500 || status === 429 || status === 402) {
          breaker?.recordFailure("openai");
        } else if (gate?.probe) {
          breaker?.releaseProbe("openai");
        }
        throw inviteError(status === 401 || status === 403 ? status : 502, "Realtime transcription is unavailable.");
      }

      const data = await response.json().catch(() => null);
      const secret = data?.value ?? data?.client_secret?.value;
      if (typeof secret !== "string" || !secret) {
        reportSession(200, "empty");
        breaker?.recordFailure("openai");
        throw inviteError(502, "Realtime transcription is unavailable.");
      }
      breaker?.recordSuccess("openai");
      const rawExp = data?.expires_at ?? data?.client_secret?.expires_at;
      const expiresAt = Math.min(
        grant.expiresAt,
        at + ttlSeconds * 1000,
        normalizeEpochMs(rawExp, at + ttlSeconds * 1000),
      );
      return res.json({
        mode: "ephemeral",
        token: secret,
        expiresAt,
        maxDurationSec,
        maxCostUsd,
      });
    }

    const proxyToken = "glrt_" + randomBytes(24).toString("hex");
    const expiresAt = Math.min(grant.expiresAt, at + ttlSeconds * 1000);
    const hash = sha256(proxyToken);
    const timer = setTimeout(() => discardTicket(hash), expiresAt - at);
    timer.unref?.();
    proxyTokens.set(hash, {
      lease,
      capped,
      timer,
      inviteId: grant.id,
      inviteToken,
      profile: grant.profile,
      createdAt: at,
      expiresAt, // Single-use ticket expiry only gates the WebSocket upgrade.
      inviteExpiresAt: grant.expiresAt,
      maxDurationSec,
      maxCostUsd,
      costPerMinuteUsd: sessionCostPerMin,
      model: sessionModel,
      ...(languages.length ? { languages } : {}),
      ...(keywords.length ? { keywords } : {}),
      language,
      prompt,
      used: false,
    });

    return res.json({
      mode: "proxy",
      token: proxyToken,
      expiresAt,
      url: proxyWsUrl(req, publicAddress, realtime.publicWsUrl),
      maxDurationSec,
      maxCostUsd,
    });
  });

  async function handleUpgrade(req, socket, head) {
    const parsed = URL.parse(req.url || "/", "http://localhost");
    if (parsed?.pathname !== "/v1/realtime/proxy") {
      return rejectUpgrade(socket, 404, "Not Found");
    }
    if (
      String(req.headers.upgrade ?? "").toLowerCase() !== "websocket" ||
      typeof req.headers["sec-websocket-key"] !== "string" ||
      !req.headers["sec-websocket-key"].trim() ||
      req.headers["sec-websocket-version"] !== "13"
    ) {
      return rejectUpgrade(socket, 400, "Bad Request");
    }
    if (allowedWebOrigins?.size && req.headers.origin && !allowedWebOrigins.has(req.headers.origin)) {
      return rejectUpgrade(socket, 403, "Forbidden");
    }

    const { token, protocol } = extractUpgradeToken(req, parsed);
    if (!token) {
      return rejectUpgrade(socket, 401, "Unauthorized");
    }
    const tokenHash = sha256(token);
    const session = proxyTokens.get(tokenHash);
    if (!session) {
      return rejectUpgrade(socket, 401, "Unauthorized");
    }
    if (session.used || session.expiresAt <= now()) {
      discardTicket(tokenHash);
      return rejectUpgrade(socket, 403, "Forbidden");
    }
    try {
      store.authorize(session.inviteToken);
    } catch {
      discardTicket(tokenHash);
      return rejectUpgrade(socket, 403, "Forbidden");
    }

    session.used = true;
    let reported = false;
    const reportSocket = (status, reason) => {
      if (reported) return;
      reported = true;
      store.diagnostics?.record({ route: "realtime", inviteId: session.inviteId, provider: "openai",
        model: session.model, status, reason });
    };
    clearTimeout(session.timer);
    proxyTokens.delete(tokenHash);
    const gate = breaker?.allow("openai");
    if (gate && !gate.allowed) {
      reportSocket(503, "circuit_open");
      session.lease.release();
      return rejectUpgrade(socket, 503, "Service Unavailable");
    }

    let upstream;
    try {
      if (realtime.connectUpstream) {
        upstream = await realtime.connectUpstream(session);
      } else {
        const openai = pool?.openai;
        const wsUrl =
          realtime.upstreamWsUrl ??
          `${openai.baseUrl.replace(/^http/i, "ws")}/realtime?intent=transcription`;
        upstream = await connectWsClient(wsUrl, {
          headers: {
            ...(openai?.key ? { Authorization: "Bearer " + openai.key } : {}),
          },
        });
      }
    } catch (error) {
      reportSocket(error.status ?? 0, error.status ? undefined : "network_error");
      session.lease.release();
      if (isCircuitFailure(error)) breaker?.recordFailure("openai");
      else if (gate?.probe) breaker.releaseProbe("openai");
      return rejectUpgrade(socket, 502, "Bad Gateway");
    }
    breaker?.recordSuccess("openai");
    if (socket.destroyed || !socket.writable) {
      session.lease.release();
      upstream.destroy?.();
      return;
    }

    const accept = wsAcceptKey(req.headers["sec-websocket-key"].trim());
    const responseHeaders = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
      "",
      "",
    ].join("\r\n");
    socket.write(responseHeaders);

    const client = createWsConnection(socket, { maskOutbound: false, expectMasked: true, head });
    const startedAt = now();
    let audioMs = 0;
    let framesForwarded = 0;
    let closed = false;

    const costCapMs =
      session.maxCostUsd && session.costPerMinuteUsd > 0
        ? Math.floor((session.maxCostUsd / session.costPerMinuteUsd) * 60_000)
        : Infinity;
    const hardLimitMs = Math.max(
      1,
      Math.min(
        session.maxDurationSec * 1000,
        costCapMs,
        session.inviteExpiresAt - startedAt,
      ),
    );

    let meteredMs = 0;
    const forwarded = session.capped && session.profile !== "mainland" ? speechCredit?.stream(session.inviteId) : null;
    const billable = () => Math.min(hardLimitMs, Math.round(Math.max(0, now() - startedAt, audioMs)));
    const micros = ms => Math.round(ms * session.costPerMinuteUsd * 1_000_000 / 60_000);
    function meter(force = false) {
      const ms = billable();
      if (ms === meteredMs || (!force && ms - meteredMs < 1000)) return true;
      if (!session.lease.meterSpeech(ms, micros(ms))) return false;
      meteredMs = ms;
      return true;
    }

    const isOverLimit = (sendingAudio = false) => {
      const elapsedMs = Math.max(0, now() - startedAt);
      const maxDurationMs = session.maxDurationSec * 1000;
      if (now() >= session.inviteExpiresAt || elapsedMs >= maxDurationMs) return true;
      // Another device may spend the last milliseconds between two live frames.
      return elapsedMs >= hardLimitMs || !meter(sendingAudio && session.capped);
    };

    const proxyEntry = {
      close: (code = 1001, reason = "Gateway shutting down") => teardown(code, reason, "shutdown"),
    };
    activeProxies.add(proxyEntry);

    const limitTimer = setTimeout(() => {
      teardown(4002, "Realtime session limit reached", "limit");
    }, hardLimitMs);
    limitTimer.unref?.();

    function teardown(code = 1000, reason = "", closeReason = "client") {
      if (closed) return;
      closed = true;
      clearTimeout(limitTimer);
      activeProxies.delete(proxyEntry);
      const wireCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015 ? code : 1000;
      try {
        client.close(wireCode, reason);
      } catch {
        /* ignore */
      }
      try {
        upstream.close?.(wireCode, reason);
      } catch {
        /* ignore */
      }

      const durationMs = Math.max(0, now() - startedAt);
      try {
        meter(true);
        if (meteredMs > 0) session.lease.recordCost("estimated", micros(meteredMs));
      } finally {
        session.lease.release();
      }
      const costUsd = micros(meteredMs) / 1_000_000;

      try {
        realtime.onSessionEnd?.({
          inviteId: session.inviteId,
          durationMs,
          audioMs,
          costUsd,
          framesForwarded,
          closeReason,
        });
      } catch {
        /* ignore observer errors */
      }
    }

    client.onMessage((payload, isBinary) => {
      if (closed) return;
      const { frameMs, packet } = readClientFrame(payload, isBinary);
      if (audioMs + frameMs > hardLimitMs) return teardown(4002, "Realtime session limit reached", "limit");
      audioMs += frameMs;
      if (isOverLimit(frameMs > 0)) {
        audioMs -= frameMs;
        teardown(4002, "Realtime session limit reached", "limit");
        return;
      }
      if (isBinary) upstream.sendBinary(payload);
      else upstream.sendText(payload);
      if (!closed) forwarded?.(packet, meteredMs);
      framesForwarded++;
    });

    upstream.onMessage((payload, isBinary) => {
      if (closed) return;
      if (!reported && !isBinary && payload.length < 65536 && /"(?:error|conversation\.item\.input_audio_transcription\.failed)"/.test(payload)) {
        try {
          const event = JSON.parse(payload);
          if (event.type === "error" || event.type === "conversation.item.input_audio_transcription.failed") {
            const reason = event.error?.code === "insufficient_quota" ? "billing"
              : event.error?.code === "rate_limit_exceeded" ? "upstream_limit" : "stream_error";
            reportSocket(0, reason);
          }
        } catch { /* Never retain or rewrite the message. */ }
      }
      if (isOverLimit()) {
        teardown(4002, "Realtime session limit reached", "limit");
        return;
      }
      if (isBinary) client.sendBinary(payload);
      else client.sendText(payload);
    });

    client.onClose((code, reason) => teardown(code, reason, "client"));
    upstream.onClose((code, reason) => {
      if (!closed && code !== 1000 && code !== 1001) reportSocket(code, "disconnected");
      teardown(code, reason, "upstream");
    });
    client.onError(() => teardown(1011, "Client transport error", "error"));
    upstream.onError(() => {
      if (!closed) reportSocket(1011, "network_error");
      teardown(1011, "Upstream transport error", "error");
    });
  }

  function closeAllActiveProxies() {
    for (const hash of proxyTokens.keys()) discardTicket(hash);
    for (const entry of [...activeProxies]) entry.close(1001, "Gateway closing");
  }

  app.attachRealtimeProxy = (server) => {
    server.on("upgrade", handleUpgrade);
    server.once("close", closeAllActiveProxies);
    return server;
  };

  const origListen = app.listen.bind(app);
  app.listen = (...args) => {
    const server = origListen(...args);
    app.attachRealtimeProxy(server);
    return server;
  };

  return {
    handleUpgrade,
    closeAllActiveProxies,
    proxyTokenCount: () => proxyTokens.size,
  };
}
