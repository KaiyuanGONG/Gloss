import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { isIPv4 } from "node:net";
import os from "node:os";
import { qrSvg } from "../src/lib/qr-svg.mjs";
import { generateCompanionTls } from "./companion-tls.mjs";
import { renderCompanionPage } from "./companion-ui/page.mjs";

const PAIR_MS = 90_000;
const MAX_BODY = 8192;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const assets = new Map([
  ["/", ["text/html", renderCompanionPage()]],
  ["/companion-ui/app.mjs", ["text/javascript", readFileSync(new URL("./companion-ui/app.mjs", import.meta.url))]],
  ["/companion-ui/styles.css", ["text/css", readFileSync(new URL("./companion-ui/styles.css", import.meta.url))]],
]);

function isLan(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const virtualName = /wsl|vethernet|docker|vmware|virtualbox|tailscale|zerotier|utun|(?:^|[^a-z])(?:tun|tap)(?![a-z])/i;

export function listLanInterfaces(interfaces = os.networkInterfaces()) {
  const result = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const { address, internal } of entries ?? []) {
      if (!internal && isLan(address)) result.push({ name, address, virtual: virtualName.test(name) });
    }
  }
  return result.sort((a, b) => Number(a.virtual) - Number(b.virtual));
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value) => typeof value === "string" && /^(?!sk-|AIza)[a-zA-Z0-9_:-]{1,128}$/.test(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const epoch = (value) => id(value) || count(value);
const array = (value) => Array.isArray(value) ? value : [];

// Only display text belongs in these slots. Never stringify a source object or
// forward an error object, tool result, document, attachment or configuration.
function display(value, max) {
  if (typeof value !== "string") return "";
  return value.slice(0, max)
    .replace(/(?:file:\/\/|\b[a-z]:[\\/]|\\\\|(?:^|[\s"'(])(?:~?\/[^/\s]+\/|~\/))[^\r\n]*/gi, "…")
    .replace(/\b(?:api[_ -]?key|authorization|access[_ -]?token)\b["']?\s*[:=][^\r\n]*/gi, "…")
    .replace(/\b(?:Bearer\s+|sk-|AIza)[\w./+=-]{8,}/gi, "…");
}

/** Public wire format. The host supplies only current-meeting display text. */
export function projectCompanionSnapshot(rawInput) {
  const raw = record(rawInput) ? rawInput : {};
  const { answer, currentCue: cue } = raw;
  const out = {
    sessionEpoch: epoch(raw.sessionEpoch) ? raw.sessionEpoch : null,
    revision: count(raw.revision) ? raw.revision : 0,
    uiLang: raw.uiLang === "en" ? "en" : "zh",
    captions: array(raw.captions).slice(-40).filter(record).map((line) => ({
      speaker: display(line.speaker, 80),
      en: display(line.en, 2000),
      zh: display(line.zh, 2000),
    })),
    answer: record(answer) ? {
      id: id(answer.id) ? answer.id : "",
      reply: display(answer.reply, 8000),
      detail: display(answer.detail, 32_000),
      followups: array(answer.followups).slice(0, 8).map((q) => display(q, 1000)).filter(Boolean),
      status: ["pending", "thinking", "generating", "streaming", "done", "stopped", "error"].includes(answer.status)
        ? answer.status : "idle",
    } : null,
    currentCue: record(cue) ? {
      title: display(cue.title, 240),
      text: display(cue.text, 4000),
      index: count(cue.index) ? cue.index : 0,
      total: count(cue.total) ? cue.total : 0,
    } : null,
  };
  if (typeof raw.screenTitle === "string") out.screenTitle = display(raw.screenTitle, 240);
  return out;
}

const secret = () => randomBytes(32).toString("base64url");
function matches(value, expected) {
  return typeof value === "string" && typeof expected === "string" &&
    Buffer.byteLength(value) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function only(body, keys) {
  return Object.keys(body).every((key) => keys.includes(key));
}

function validAction(body) {
  const base = ["actionId", "sessionEpoch", "type"];
  if (!id(body.actionId) || !epoch(body.sessionEpoch)) return false;
  switch (body.type) {
    case "snap_solve":
      return only(body, base);
    case "slide_step":
      return only(body, [...base, "delta"]) && (body.delta === 1 || body.delta === -1);
    case "stop_answer":
      return only(body, [...base, "answerId"]) && id(body.answerId);
    case "ask":
      return only(body, [...base, "question", "mode", "answerId"]) &&
        typeof body.question === "string" && !!body.question.trim() && [...body.question].length <= 1000 &&
        (body.mode === "reply" || body.mode === "explain") &&
        (body.answerId === undefined || id(body.answerId));
    default:
      return false;
  }
}

function json(res, code, payload = {}) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readBody(req, res) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
    json(res, 415);
    return;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.shouldKeepAlive = false;
      json(res, 413);
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (record(data)) return data;
  } catch {
    // All malformed bodies get the same response, without echoing input.
  }
  json(res, 400);
}

// At most one outstanding write and one coalesced update. The pending
// snapshot lives in the service's single latest slot, never a per-token FIFO.
function openStream(res, latest) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
  let timer, pending = false;
  function flush() {
    if (!pending || res.destroyed || res.writableNeedDrain) return;
    pending = false;
    res.write("data: " + JSON.stringify(latest()) + "\n\n");
  }
  function schedule() {
    if (timer || pending) return;
    timer = setTimeout(() => {
      timer = null;
      pending = true;
      flush();
    }, 150);
  }
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableNeedDrain) res.write(": heartbeat\n\n");
  }, 20_000);
  function close() {
    clearInterval(heartbeat);
    clearTimeout(timer);
    res.off("drain", flush);
    res.destroy();
  }
  res.on("drain", flush);
  res.once("close", close);
  pending = true;
  flush();
  return { schedule, close };
}

// One isolated pairing state machine per listener. No approval or management
// endpoints exist on the LAN. Those operations are desktop-only method calls.
function createListener({ onPairRequest, onAction }) {
  let origin, code, expiresAt, pending, expiry, active, stream;
  let latest = projectCompanionSnapshot(null);
  const retired = new Set();

  function cancelPairing() {
    clearTimeout(expiry);
    code = pending = null;
  }

  function renewPairing() {
    cancelPairing();
    code = secret();
    const pairUrl = origin + "/#pair=" + code;
    expiresAt = Date.now() + PAIR_MS;
    expiry = setTimeout(cancelPairing, PAIR_MS);
    return { pairUrl, qrSvg: qrSvg(pairUrl), expiresAt };
  }

  function revoke() {
    stream?.close();
    stream = null;
    const old = active;
    active = null;
    old?.controller.abort();
  }

  function disconnect() {
    cancelPairing();
    revoke();
  }

  function approvePairing(requestId, allowed) {
    if (!pending || pending.requestId !== requestId || pending.approved || Date.now() >= pending.until) return false;
    if (allowed !== true) {
      cancelPairing();
      return true;
    }
    pending.approved = true;
    revoke();
    return true;
  }

  function pair(body, remoteIp, res) {
    if (!only(body, ["pairCode", "deviceName"]) || typeof body.deviceName !== "string" ||
        !body.deviceName.trim() || body.deviceName.length > 32 ||
        /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(body.deviceName)) return json(res, 400);
    if (Date.now() >= expiresAt || !matches(body.pairCode, code)) return json(res, 403);
    cancelPairing();
    const requestId = randomUUID(), pollToken = secret();
    pending = { requestId, pollToken, remoteIp, approved: false, until: Date.now() + PAIR_MS };
    expiry = setTimeout(cancelPairing, PAIR_MS);
    // A desktop confirmation dialog may remain open longer than the HTTP
    // request. Return the receipt now, independently of the user's decision.
    json(res, 202, { status: "pending_approval", requestId, pollToken });
    const notify = async () => onPairRequest?.({ requestId, deviceName: body.deviceName.trim(), remoteIp });
    notify().catch(() => {
      if (requestId === pending?.requestId) cancelPairing();
    });
  }

  function poll(body, remoteIp, res) {
    if (!only(body, ["requestId", "pollToken"]) || !pending || Date.now() >= pending.until ||
        pending.remoteIp !== remoteIp || pending.requestId !== body.requestId ||
        !matches(body.pollToken, pending.pollToken)) return json(res, 403);
    if (!pending.approved) return json(res, 202, { status: "pending_approval" });
    cancelPairing();
    active = { token: secret(), remoteIp, controller: new AbortController(), seen: new Map(), recent: [] };
    json(res, 200, { status: "approved", sessionToken: active.token });
  }

  async function dispatch(body, signal) {
    try {
      await onAction(Object.freeze(body), { signal });
      return signal.aborted ? 409 : 200;
    } catch {
      return 500;
    }
  }

  async function action(body, res) {
    if (!validAction(body)) return json(res, 400);
    if (body.sessionEpoch !== latest.sessionEpoch) return json(res, 409);
    const { seen, controller } = active;
    if (seen.has(body.actionId)) {
      const status = await seen.get(body.actionId);
      if (!res.destroyed) json(res, status, { duplicate: true });
      return;
    }
    if (body.answerId !== undefined && body.answerId !== latest.answer?.id) return json(res, 409);
    if (!onAction) return json(res, 403);

    const now = performance.now();
    active.recent = active.recent.filter((at) => now - at < 1000);
    // Keep deduplication exact for this session, even during long meetings.
    if (active.recent.length >= 4 || seen.size >= 65_536) return json(res, 429);
    active.recent.push(now);
    // Concurrent retries share the result, including a failed callback.
    const result = dispatch(body, controller.signal);
    seen.set(body.actionId, result);
    const status = await result;
    seen.set(body.actionId, status);
    if (!res.destroyed) json(res, status);
  }

  function publishSnapshot(raw) {
    const next = projectCompanionSnapshot(raw);
    if (retired.has(next.sessionEpoch)) return false;
    let previous;
    if (latest.sessionEpoch !== next.sessionEpoch) {
      if (latest.sessionEpoch !== null) retired.add(latest.sessionEpoch);
      if (active) {
        previous = active.controller;
        active.controller = new AbortController();
        active.seen = new Map();
      }
    } else if (count(raw?.revision) && next.revision <= latest.revision) {
      return false;
    } else if (!count(raw?.revision)) {
      next.revision = latest.revision + 1;
    }
    latest = next;
    stream?.schedule();
    previous?.abort();
    return true;
  }

  async function handle(req, res) {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const remoteIp = req.socket.remoteAddress;
    if (!origin || !isLan(remoteIp) || "https://" + req.headers.host !== origin ||
        (req.headers.origin !== undefined && req.headers.origin !== origin)) return json(res, 403);

    const route = req.url;
    if (req.method === "GET" && assets.has(route)) {
      const [type, data] = assets.get(route);
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      return res.end(data);
    }
    const authorized = () => active && active.remoteIp === remoteIp &&
      matches(req.headers.authorization, "Bearer " + active.token);
    if (req.method === "GET" && route === "/api/companion/stream") {
      if (!authorized()) return json(res, 401);
      stream?.close();
      const connection = openStream(res, () => latest);
      stream = connection;
      res.once("close", () => {
        if (stream === connection) stream = null;
      });
      return;
    }
    if (req.method !== "POST" || !["/api/companion/pair", "/api/companion/poll", "/api/companion/action"].includes(route)) {
      return json(res, 404);
    }
    if (route === "/api/companion/action" && !authorized()) return json(res, 401);
    const body = await readBody(req, res);
    if (!body || res.destroyed || !origin) return;
    if (route === "/api/companion/pair") return pair(body, remoteIp, res);
    if (route === "/api/companion/poll") return poll(body, remoteIp, res);
    // Pairing, privacy or the meeting may have changed during the upload.
    if (!authorized()) return json(res, 401);
    return action(body, res);
  }

  return {
    handle, renewPairing, approvePairing, disconnect, publishSnapshot,
    ready(url) { origin = url; },
    clear() {
      origin = null;
      latest = null;
      retired.clear();
      disconnect();
    },
  };
}

/**
 * start({ selectedIpv4, port? }) returns desktop-only pairing data. Call
 * onPairRequest({requestId, deviceName, remoteIp}) -> approvePairing(id, true)
 * from trusted desktop UI. onAction(action, {signal}) must respect cancellation
 * and dispatch against the same live epoch, never against a historical meeting.
 */
export function createCompanionService(options = {}) {
  let run;
  const error = (zh, en) => new Error(options.uiLang === "en" ? en : zh);
  let blocked = options.privacy === true && options.privacyAllowCompanion !== true;

  function stop() {
    const current = run;
    if (!current) return Promise.resolve();
    run = null;
    current.listener.clear();
    for (const socket of current.sockets) socket.destroy();
    if (current.server?.listening) return new Promise((resolve) => current.server.close(resolve));
    // start() checks ownership both after key generation and after listen().
    return current.starting?.catch(() => {});
  }

  async function listen(current, selectedIpv4, port) {
    const { key, cert, fingerprint } = await generateCompanionTls(selectedIpv4);
    const cancelled = () => error("副屏已关闭", "Companion stopped");
    if (run !== current) throw cancelled();
    const server = createServer({
      key, cert, minVersion: "TLSv1.2", handshakeTimeout: 10_000, requestTimeout: 10_000, headersTimeout: 10_000,
    }, (req, res) => {
      current.listener.handle(req, res).catch(() => {
        if (res.headersSent || res.destroyed) res.destroy();
        else json(res, 500);
      });
    });
    current.server = server;
    server.maxConnections = 32;
    server.on("connection", (socket) => {
      if (run !== current || !isLan(socket.remoteAddress)) return socket.destroy();
      current.sockets.add(socket);
      socket.once("close", () => current.sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, selectedIpv4, () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (run !== current) {
      server.close();
      throw cancelled();
    }
    const actualPort = server.address().port;
    const origin = "https://" + selectedIpv4 + (actualPort === 443 ? "" : ":" + actualPort);
    current.listener.ready(origin);
    return { selectedIpv4, port: actualPort, fingerprint, ...current.listener.renewPairing() };
  }

  async function start({ selectedIpv4, port = 0 } = {}) {
    if (blocked || run) throw error("副屏暂不可用", "Companion unavailable");
    if (!listLanInterfaces().some(({ address }) => address === selectedIpv4)) {
      throw new TypeError("Select a private LAN IPv4 address / 请选择局域网 IPv4 地址");
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("Invalid port / 端口无效");
    const current = { sockets: new Set(), listener: createListener(options) };
    run = current;
    try {
      current.starting = listen(current, selectedIpv4, port);
      const result = await current.starting;
      current.starting = null;
      return result;
    } catch (error) {
      if (run === current) await stop();
      throw error;
    }
  }

  return {
    start, stop,
    renewPairing() {
      if (!run?.server?.listening) throw error("副屏未启动", "Companion offline");
      return run.listener.renewPairing();
    },
    approvePairing: (requestId, allowed) => run?.listener.approvePairing(requestId, allowed) ?? false,
    disconnect: () => run?.listener.disconnect(),
    publishSnapshot: (raw) => run?.listener.publishSnapshot(raw) ?? false,
    enforcePrivacy(privacy, privacyAllowCompanion) {
      blocked = privacy === true && privacyAllowCompanion !== true;
      if (blocked) return stop();
      return Promise.resolve();
    },
  };
}
