// Gloss v1.2.0 — local Node WebSocket proxy for OpenAI Realtime transcription (`server-proxy`).
// Keeps API keys strictly on this machine, enforces same-origin localhost upgrades, and honors privacy mode.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { envKey, providerKey, settings } from "./config.mjs";
import { redact } from "./errors.mjs";
import { registerCloudAbort } from "./llm.mjs";
import { isLocalUrl } from "../src/lib/providers.mjs";
import { safeCloseCode } from "../src/lib/speech/streaming-base.mjs";

export const SPEECH_REALTIME_PROXY_PATH = "/api/speech/realtime";
export const DEFAULT_OPENAI_REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_CLIENT_MESSAGES = 64;

const attachedServers = new WeakSet();

function sameOrigin(origin, host) {
  try {
    const url = new URL(origin);
    return /^https?:$/.test(url.protocol) && url.host === host;
  } catch {
    return false;
  }
}

/**
 * Enforce the same localhost + same-origin boundary as `onlyThisComputer` in `server/app.mjs`.
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
export function isAllowedLocalUpgrade(req) {
  const host = String(req?.headers?.host ?? "").toLowerCase();
  const site = req?.headers?.["sec-fetch-site"];
  const origin = req?.headers?.origin;
  return (
    LOCAL_HOSTS.has(host.replace(/:\d+$/, "")) &&
    (site === undefined || site === "same-origin" || site === "none") &&
    (origin === undefined || sameOrigin(origin, host))
  );
}

/**
 * Convert an HTTP(S) base URL into a WebSocket URL and append `/realtime?intent=transcription` if needed.
 * @param {string} baseUrl
 * @returns {string}
 */
function toRealtimeUrl(baseUrl) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return DEFAULT_OPENAI_REALTIME_URL;
  const wsBase = clean.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  if (/\/realtime(?:\?|$)/i.test(wsBase)) {
    return wsBase.includes("?") ? wsBase : `${wsBase}?intent=transcription`;
  }
  return `${wsBase}/realtime?intent=transcription`;
}

/**
 * Determine whether a `ws://` or `wss://` URL points to localhost or a private LAN address.
 * @param {string} wsUrl
 * @returns {boolean}
 */
function isLocalWsUrl(wsUrl) {
  const httpUrl = String(wsUrl || "").replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
  return isLocalUrl(httpUrl);
}

/**
 * Resolve upstream URL, OpenAI API key, and privacy state from local settings & env.
 * @param {{
 *   req?: import("node:http").IncomingMessage,
 *   getSettings?: () => any,
 *   getProviderKey?: (id: string, provider: any) => string,
 *   getEnvKey?: (id: string, provider?: any) => string,
 *   upstreamUrl?: string,
 * }} [options]
 */
export function resolveOpenAiRealtimeUpstream({
  req,
  getSettings,
  getProviderKey,
  getEnvKey,
  upstreamUrl,
} = {}) {
  const raw = (getSettings ?? (() => settings({ raw: true })))();
  const providers = Array.isArray(raw?.providers) ? raw.providers : [];
  const reqUrl = new URL(req?.url || SPEECH_REALTIME_PROXY_PATH, "http://127.0.0.1");
  const requestedId = reqUrl.searchParams.get("provider");

  const sttRoleId = typeof raw?.roles?.stt === "string" && raw.roles.stt.includes("::")
    ? raw.roles.stt.slice(0, raw.roles.stt.indexOf("::"))
    : null;

  const provider =
    (requestedId ? providers.find((p) => p.id === requestedId && !p.inviteExpiresAt) : null) ??
    (sttRoleId
      ? providers.find((p) => p.id === sttRoleId && p.kind === "openai" && !p.inviteExpiresAt)
      : null) ??
    providers.find((p) => p.id === "openai" && !p.inviteExpiresAt) ??
    providers.find((p) => p.kind === "openai" && /api\.openai\.com/i.test(p.baseUrl || "") && !p.inviteExpiresAt) ??
    null;

  const keyLookup = getProviderKey ?? providerKey;
  const envLookup = getEnvKey ?? envKey;
  const apiKey = String((provider ? keyLookup(provider.id, provider) : "") || envLookup("openai") || "").trim();

  const url = upstreamUrl || (provider?.baseUrl ? toRealtimeUrl(provider.baseUrl) : DEFAULT_OPENAI_REALTIME_URL);
  const isLocal = isLocalWsUrl(url);
  return {
    url,
    apiKey,
    privacy: Boolean(raw?.privacy),
    isLocal,
    provider,
  };
}

/**
 * Encode a server-to-client RFC 6455 WebSocket frame (unmasked).
 * @param {number} opcode
 * @param {Buffer} payload
 * @returns {Buffer}
 */
function encodeServerFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len ? Buffer.concat([header, payload]) : header;
}

/**
 * Minimal RFC 6455 server WebSocket acceptor using Node stdlib only (no `ws` dependency).
 * Supports fragmented messages, 7/16/64-bit lengths, masking, ping/pong, and clean close codes.
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:stream").Duplex} socket
 * @param {Buffer} head
 * @param {{ selectProtocol?: (offered: string[]) => string | null, maxPayloadBytes?: number }} [options]
 */
export function acceptWebSocket(req, socket, head, options = {}) {
  const wsKey = req.headers["sec-websocket-key"];
  const wsVersion = req.headers["sec-websocket-version"];
  if (typeof wsKey !== "string" || !wsKey.trim() || (wsVersion && wsVersion !== "13")) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return null;
  }

  const accept = createHash("sha1").update(wsKey.trim() + WS_GUID).digest("base64");
  const offeredHeader = req.headers["sec-websocket-protocol"];
  const offered = typeof offeredHeader === "string"
    ? offeredHeader.split(",").map((p) => p.trim()).filter(Boolean)
    : [];
  const chosenProtocol = options.selectProtocol ? options.selectProtocol(offered) : null;

  const responseLines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    ...(chosenProtocol ? [`Sec-WebSocket-Protocol: ${chosenProtocol}`] : []),
    "",
    "",
  ];
  socket.write(responseLines.join("\r\n"));
  if (typeof (/** @type {any} */ (socket)).setNoDelay === "function") {
    /** @type {any} */ (socket).setNoDelay(true);
  }

  const emitter = new EventEmitter();
  const maxPayload = options.maxPayloadBytes ?? MAX_PAYLOAD_BYTES;

  let readyState = 1; // 1 = OPEN, 2 = CLOSING, 3 = CLOSED
  let closeSent = false;
  let closeEmitted = false;
  let buffer = Buffer.alloc(0);
  let fragOpcode = null;
  /** @type {Buffer[]} */
  let fragChunks = [];
  let fragBytes = 0;

  const emitClose = (code, reason) => {
    if (closeEmitted) return;
    closeEmitted = true;
    readyState = 3;
    emitter.emit("close", code, reason);
  };

  const failProtocol = (code, reason) => {
    if (readyState !== 3) {
      close(code, reason);
    }
    socket.destroy();
    emitClose(code, reason);
  };

  function send(data) {
    if (readyState !== 1) return false;
    let frame;
    if (typeof data === "string") {
      frame = encodeServerFrame(0x1, Buffer.from(data, "utf8"));
    } else if (Buffer.isBuffer(data)) {
      frame = encodeServerFrame(0x2, data);
    } else if (ArrayBuffer.isView(data)) {
      frame = encodeServerFrame(0x2, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } else if (data instanceof ArrayBuffer) {
      frame = encodeServerFrame(0x2, Buffer.from(data));
    } else {
      frame = encodeServerFrame(0x1, Buffer.from(String(data ?? ""), "utf8"));
    }
    return socket.write(frame);
  }

  function close(code = 1000, reason = "") {
    if (readyState === 3 || closeSent) return;
    closeSent = true;
    readyState = 2;
    const clamped = safeCloseCode(code);
    const reasonBuf = reason ? Buffer.from(String(reason).slice(0, 120), "utf8") : Buffer.alloc(0);
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(clamped, 0);
    if (reasonBuf.length) reasonBuf.copy(payload, 2);
    try {
      socket.write(encodeServerFrame(0x8, payload));
      socket.end();
    } catch {
      socket.destroy();
    }
  }

  function ping(data = "") {
    if (readyState !== 1) return false;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    return socket.write(encodeServerFrame(0x9, payload.subarray(0, 125)));
  }

  function terminate() {
    readyState = 3;
    socket.destroy();
    emitClose(1006, "");
  }

  function pump(chunk) {
    if (readyState === 3 || !chunk || !chunk.length) return;
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);

    while (buffer.length >= 2 && readyState !== 3) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        failProtocol(1002, "Invalid WebSocket frame header");
        return;
      }

      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(maxPayload)) {
          failProtocol(1009, "Message too big");
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      if (length > maxPayload) {
        failProtocol(1009, "Message too big");
        return;
      }

      const totalNeeded = offset + 4 + length;
      if (buffer.length < totalNeeded) return;

      const mask = buffer.subarray(offset, offset + 4);
      const maskedPayload = buffer.subarray(offset + 4, totalNeeded);
      const payload = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i++) {
        payload[i] = maskedPayload[i] ^ mask[i & 3];
      }
      buffer = buffer.subarray(totalNeeded);

      if (opcode >= 0x8) {
        if (!fin || length > 125) {
          failProtocol(1002, "Invalid control frame");
          return;
        }
        if (opcode === 0x8) {
          const code = length >= 2 ? payload.readUInt16BE(0) : 1005;
          const reason = length > 2 ? payload.subarray(2).toString("utf8") : "";
          if (!closeSent) close(code, reason);
          socket.end();
          emitClose(code, reason);
          return;
        }
        if (opcode === 0x9) {
          if (readyState === 1) socket.write(encodeServerFrame(0xa, payload));
        } else if (opcode === 0xa) {
          emitter.emit("pong", payload);
        }
        continue;
      }

      if (opcode === 0x0) {
        if (fragOpcode === null) {
          failProtocol(1002, "Unexpected continuation frame");
          return;
        }
        fragBytes += payload.length;
        if (fragBytes > maxPayload) {
          failProtocol(1009, "Message too big");
          return;
        }
        fragChunks.push(payload);
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fragOpcode !== null) {
          failProtocol(1002, "Expected continuation frame");
          return;
        }
        fragOpcode = opcode;
        fragChunks = [payload];
        fragBytes = payload.length;
      } else {
        failProtocol(1003, "Unsupported opcode");
        return;
      }

      if (fin) {
        const messageOpcode = fragOpcode;
        const assembled = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
        fragOpcode = null;
        fragChunks = [];
        fragBytes = 0;
        emitter.emit("message", messageOpcode === 0x1 ? assembled.toString("utf8") : assembled, {
          binary: messageOpcode === 0x2,
        });
      }
    }
  }

  socket.on("data", pump);
  socket.on("error", (err) => {
    emitter.emit("error", err);
    emitClose(1006, err?.message || "");
  });
  socket.on("close", () => emitClose(1006, ""));

  if (head && head.length) {
    queueMicrotask(() => pump(head));
  }

  return {
    protocol: chosenProtocol || "",
    get readyState() {
      return readyState;
    },
    get bufferedAmount() {
      return socket.writableLength ?? 0;
    },
    send,
    close,
    ping,
    terminate,
    on: (event, fn) => emitter.on(event, fn),
    once: (event, fn) => emitter.once(event, fn),
    off: (event, fn) => emitter.off(event, fn),
  };
}

/**
 * Normalize upstream WebSocket message payloads to `string | Buffer`.
 * @param {unknown} data
 * @returns {Promise<string | Buffer>}
 */
async function normalizeUpstreamData(data) {
  if (typeof data === "string" || Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  return String(data ?? "");
}

/**
 * Attach a bidirectional local WebSocket proxy on `server` for `server-proxy` mode.
 * @param {import("node:http").Server} server
 * @param {{
 *   path?: string,
 *   getSettings?: () => any,
 *   getProviderKey?: (id: string, provider: any) => string,
 *   getEnvKey?: (id: string, provider?: any) => string,
 *   upstreamUrl?: string,
 *   createUpstreamWebSocket?: (url: string, options: { headers?: Record<string, string> }) => any,
 * }} [options]
 */
export function attachSpeechRealtimeProxy(server, options = {}) {
  if (!server || typeof server.on !== "function") return server;
  if (attachedServers.has(server)) return server;
  attachedServers.add(server);

  const proxyPath = options.path ?? SPEECH_REALTIME_PROXY_PATH;
  const activeSessions = new Set();

  const onUpgrade = (req, socket, head) => {
    let pathname = "/";
    try {
      pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    } catch {
      return;
    }
    if (pathname !== proxyPath) return;

    if (!isAllowedLocalUpgrade(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const clientWs = acceptWebSocket(req, socket, head, {
      selectProtocol:
        options.selectProtocol ??
        ((offered) => (offered.includes("realtime") ? "realtime" : null)),
    });
    if (!clientWs) return;

    const resolved = resolveOpenAiRealtimeUpstream({
      req,
      getSettings: options.getSettings,
      getProviderKey: options.getProviderKey,
      getEnvKey: options.getEnvKey,
      upstreamUrl: options.upstreamUrl,
    });

    if (resolved.privacy && !resolved.isLocal) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          error: {
            type: "privacy_mode",
            code: "privacy_mode",
            message: "本机隐私模式不会连接云端语音服务。 / Privacy mode blocks cloud speech connections.",
          },
        }),
      );
      clientWs.close(4403, "Privacy mode active");
      return;
    }

    if (!resolved.apiKey && !resolved.isLocal) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          error: {
            type: "authentication_error",
            code: "missing_api_key",
            message: "未配置 OpenAI API Key。 / OpenAI API key is not configured.",
          },
        }),
      );
      clientWs.close(4401, "Missing OpenAI API key");
      return;
    }

    const hideKey = (text) => {
      let out = redact(String(text ?? ""));
      if (resolved.apiKey) out = out.split(resolved.apiKey).join("***");
      return out;
    };

    const cloudAbort = resolved.isLocal ? null : registerCloudAbort();
    const createUpstream =
      options.createUpstreamWebSocket ??
      ((url, opts) => {
        // @ts-ignore Node 22+ built-in WebSocket supports headers init options.
        return new WebSocket(url, opts);
      });

    let upstreamWs = null;
    try {
      upstreamWs = createUpstream(resolved.url, {
        headers: resolved.apiKey ? { Authorization: `Bearer ${resolved.apiKey}` } : {},
      });
    } catch (error) {
      cloudAbort?.release();
      clientWs.send(
        JSON.stringify({
          type: "error",
          error: {
            type: "network_error",
            code: "upstream_connect_failed",
            message: hideKey(error?.message || "Failed to connect to OpenAI Realtime."),
          },
        }),
      );
      clientWs.close(1011, "Upstream connect failed");
      return;
    }

    let closed = false;
    /** @type {(string | Buffer)[]} */
    const pendingFromClient = [];

    const closeBoth = (code = 1000, reason = "") => {
      if (closed) return;
      closed = true;
      activeSessions.delete(sessionHandle);
      cloudAbort?.signal.removeEventListener("abort", onCloudAbort);
      cloudAbort?.release();

      const safeCode = safeCloseCode(code);
      const safeReason = hideKey(reason).slice(0, 120);
      try {
        if (clientWs.readyState === 1) clientWs.close(safeCode, safeReason);
      } catch {
        /* ignore */
      }
      try {
        if (upstreamWs && (upstreamWs.readyState === 0 || upstreamWs.readyState === 1)) {
          upstreamWs.close(safeCode, safeReason);
        }
      } catch {
        /* ignore */
      }
    };

    const sessionHandle = { close: closeBoth };
    activeSessions.add(sessionHandle);

    const onCloudAbort = () => {
      if (closed) return;
      clientWs.send(
        JSON.stringify({
          type: "error",
          error: {
            type: "privacy_mode",
            code: "privacy_mode",
            message: "已开启本机隐私模式，断开云端语音连接。 / Privacy mode enabled.",
          },
        }),
      );
      closeBoth(4403, "Privacy mode enabled");
    };
    cloudAbort?.signal.addEventListener("abort", onCloudAbort, { once: true });

    clientWs.on("message", (data) => {
      if (closed || !upstreamWs) return;
      if (upstreamWs.readyState === 1) {
        upstreamWs.send(data);
        return;
      }
      if (upstreamWs.readyState === 0) {
        if (pendingFromClient.length >= MAX_PENDING_CLIENT_MESSAGES) {
          closeBoth(1013, "Upstream handshake queue full");
          return;
        }
        pendingFromClient.push(data);
      }
    });

    clientWs.on("close", (code, reason) => closeBoth(code, reason));
    clientWs.on("error", (err) => closeBoth(1006, err?.message || ""));

    const onUpstreamOpen = () => {
      if (closed || !upstreamWs) return;
      while (pendingFromClient.length && upstreamWs.readyState === 1) {
        const msg = pendingFromClient.shift();
        if (msg !== undefined) upstreamWs.send(msg);
      }
    };

    const onUpstreamMessage = async (data) => {
      if (closed) return;
      let normalized = await normalizeUpstreamData(data);
      if (
        typeof normalized === "string" &&
        ((resolved.apiKey && normalized.includes(resolved.apiKey)) || /"type"\s*:\s*"error"/.test(normalized))
      ) {
        normalized = hideKey(normalized);
      }
      if (!closed && clientWs.readyState === 1) {
        clientWs.send(normalized);
      }
    };

    const onUpstreamClose = (code, reason) => {
      closeBoth(code, reason);
    };

    const onUpstreamError = (err) => {
      if (closed) return;
      const safeMessage = hideKey(err?.message || "OpenAI Realtime upstream error.");
      if (clientWs.readyState === 1) {
        clientWs.send(
          JSON.stringify({
            type: "error",
            error: {
              type: "server_error",
              code: "upstream_error",
              message: safeMessage,
            },
          }),
        );
      }
      closeBoth(1011, safeMessage);
    };

    if (typeof upstreamWs.addEventListener === "function") {
      upstreamWs.addEventListener("open", onUpstreamOpen);
      upstreamWs.addEventListener("message", (ev) => {
        void onUpstreamMessage(ev?.data);
      });
      upstreamWs.addEventListener("close", (ev) => onUpstreamClose(Number(ev?.code ?? 1006), String(ev?.reason ?? "")));
      upstreamWs.addEventListener("error", (ev) => onUpstreamError(ev?.error ?? ev));
    } else if (typeof upstreamWs.on === "function") {
      upstreamWs.on("open", onUpstreamOpen);
      upstreamWs.on("message", (data) => {
        void onUpstreamMessage(data);
      });
      upstreamWs.on("close", (code, reason) => onUpstreamClose(Number(code ?? 1006), String(reason ?? "")));
      upstreamWs.on("error", onUpstreamError);
    }
  };

  server.on("upgrade", onUpgrade);
  server.on("close", () => {
    for (const session of [...activeSessions]) {
      session.close(1000, "Server shutting down");
    }
    activeSessions.clear();
  });

  return server;
}
