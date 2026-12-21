import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { ServerResponse } from "node:http";
import { request, Server } from "node:https";
import { connect } from "node:net";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createCompanionService, listLanInterfaces, projectCompanionSnapshot } from "../server/companion.mjs";
import { qrMatrix, qrSvg } from "../src/lib/qr-svg.mjs";

const api = "/api/companion/";
const host = listLanInterfaces()[0]?.address;
const epoch = "meeting-1";
const pairCode = (info) => new URLSearchParams(new URL(info.pairUrl).hash.slice(1)).get("pair");
const auth = (token) => ({ Authorization: "Bearer " + token });

test("QR v5-M byte-mode matrices match independent Python qrcode vectors", () => {
  for (const [url, digest] of [
    // Fixed reference masks 6 and 4 respectively, row-major dark modules as 0/1 bytes.
    ["https://10.0.0.1:443/#pair=abc", "23f1d9bfb6e085b81011d82ba69edfbb655d948ea76caf9027a3626af4f18030"],
    ["https://192.168.255.255:65535/#pair=" + "A".repeat(43), "3fecc34877ab5b966070e2b7500d4fa1b681866b1b88dbb5038c721a0355d701"],
  ]) {
    const svg = qrSvg(url);
    assert.ok(!svg.includes(url));
    assert.match(svg, /viewBox="0 0 45 45"/);
    const decoded = Array.from({ length: 37 }, () => Array(37).fill(false));
    for (const [, x, y, width, end] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1H(\d+)z/g)) {
      assert.equal(end, x);
      decoded[y - 4].fill(true, x - 4, x - 4 + Number(width));
    }
    assert.deepEqual(decoded, qrMatrix(url));
    assert.equal(createHash("sha256").update(Uint8Array.from(decoded.flat())).digest("hex"), digest);
  }
  assert.throws(() => qrSvg("字".repeat(29)), RangeError);
});

test("enumeration excludes public, CGNAT, link-local, IPv6 and internal addresses and sorts virtual adapters last", async () => {
  const virtual = ["WSL", "vEthernet", "Docker", "VMware", "VirtualBox", "Tailscale", "ZeroTier", "utun3", "tun0", "tap-1"];
  const list = listLanInterfaces({
    ...Object.fromEntries(virtual.map((name, i) => [name, [{ address: "10.1.0." + (i + 1) }]])),
    WLAN: ["172.15.255.255", "172.16.0.1", "172.31.255.254", "172.32.0.1", "192.168.0.2",
      "100.64.0.1", "8.8.8.8", "169.254.0.1", "0.0.0.0", "127.0.0.1", "::1", "::ffff:10.0.0.2"].map((address) => ({ address })),
    ignored: [{ address: "10.0.0.3", internal: true }],
  });
  assert.deepEqual(list.slice(0, 3).map((i) => i.address), ["172.16.0.1", "172.31.255.254", "192.168.0.2"]);
  assert.deepEqual(list.filter((i) => i.virtual).map((i) => i.name), virtual);
  assert.equal(list.length, 3 + virtual.length);
  const service = createCompanionService();
  for (const selectedIpv4 of ["127.0.0.1", "0.0.0.0", "::", "example.org", "100.64.0.3", undefined]) {
    await assert.rejects(service.start({ selectedIpv4 }), TypeError);
  }
});

test("projection constructs fresh bounded public objects at every level", () => {
  const privateFields = { apiKey: "secret", providers: ["secret"], filePath: "secret", documents: ["secret"], meetings: ["secret"] };
  const raw = {
    ...privateFields, sessionEpoch: epoch, revision: 23, uiLang: "en", screenTitle: "demo",
    captions: Array.from({ length: 45 }, (_, i) => ({ en: "line " + i, zh: "字幕", speaker: "A", ...privateFields })),
    answer: { id: "a1", reply: "ok", detail: "let x = 1", followups: ["why?", privateFields], status: "done", ...privateFields },
    currentCue: { title: "Plan", text: "Next", index: 2, total: 3, ...privateFields },
  };
  const out = projectCompanionSnapshot(raw);
  raw.captions[5].en = "secret";
  assert.equal(out.captions.length, 40);
  assert.deepEqual(out.captions[0], { speaker: "A", en: "line 5", zh: "字幕" });
  assert.deepEqual(out.answer, { id: "a1", reply: "ok", detail: "let x = 1", followups: ["why?"], status: "done" });
  assert.deepEqual(out.currentCue, { title: "Plan", text: "Next", index: 2, total: 3 });
  assert.ok(!JSON.stringify(out).includes("secret"));
  assert.deepEqual(projectCompanionSnapshot(null), {
    sessionEpoch: null, revision: 0, uiLang: "zh", captions: [], answer: null, currentCue: null,
  });
  const malicious = projectCompanionSnapshot({
    sessionEpoch: privateFields, uiLang: privateFields, revision: privateFields, screenTitle: "C:\\Users\\secret\\x.txt",
    answer: { reply: "sk-secret-test-1234", detail: "/home/secret/project", status: privateFields, id: privateFields },
    captions: [null, { en: privateFields, zh: "file:///secret" }], currentCue: { index: privateFields },
  });
  assert.ok(!JSON.stringify(malicious).includes("secret"));
});

// Windows cannot route a loopback source to a LAN listener. Redirect only
// bind() in the negative test; the HTTPS server sees the actual TCP peer.
// In loopback-only CI, also simulate an adapter for positive tests.
function network(t, loopback = false) {
  const selectedIpv4 = host ?? "192.168.11.23";
  if (!host) t.mock.method(os, "networkInterfaces", () => ({ WLAN: [{ address: selectedIpv4 }] }));
  if (!host || loopback) {
    const listen = Server.prototype.listen;
    t.mock.method(Server.prototype, "listen", function (port, ip, callback) {
      assert.equal(ip, selectedIpv4);
      if (!loopback) {
        const asLanPeer = (socket) => Object.defineProperty(socket, "remoteAddress", { value: selectedIpv4 });
        this.prependListener("connection", asLanPeer);
        this.prependListener("secureConnection", asLanPeer);
      }
      return listen.call(this, port, "127.0.0.1", callback);
    });
  }
  return selectedIpv4;
}

function send(info, path, { method = "GET", headers, body, stream = false, address = host ?? "127.0.0.1" } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: address, port: info.port, path, method, agent: false, rejectUnauthorized: false,
      headers: { Host: new URL(info.pairUrl).host, "Content-Type": "application/json", ...headers },
    }, (res) => {
      if (res.socket.getPeerX509Certificate().fingerprint256 !== info.fingerprint) return reject(new Error("Wrong certificate"));
      if (res.headers["set-cookie"]) return reject(new Error("Unexpected cookie"));
      if (stream && res.statusCode === 200) return resolve(res);
      res.setEncoding("utf8");
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({ code: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.setTimeout(4000, () => req.destroy(new Error("HTTPS timeout")));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const post = (info, path, body, headers) => send(info, api + path, { method: "POST", headers, body });
async function setup(t, options = {}) {
  const selectedIpv4 = network(t);
  const requests = [], actions = [];
  const service = createCompanionService({
    onPairRequest: (item) => requests.push(item),
    onAction: (item) => { actions.push(item); },
    ...options,
  });
  t.after(() => service.stop());
  const info = await service.start({ selectedIpv4 });
  return { service, info, requests, actions };
}

async function apply(info) {
  const result = await post(info, "pair", { pairCode: pairCode(info), deviceName: "Phone" });
  assert.equal(result.code, 202);
  const { status, requestId, pollToken, sessionToken } = JSON.parse(result.text);
  assert.equal(status, "pending_approval");
  assert.equal(sessionToken, undefined);
  assert.ok(requestId && pollToken);
  return { requestId, pollToken };
}

async function grant(service, info, pending = null) {
  const receipt = pending ?? await apply(info);
  assert.equal(service.approvePairing(receipt.requestId, true), true);
  const response = await post(info, "poll", receipt);
  assert.equal(response.code, 200);
  const { sessionToken } = JSON.parse(response.text);
  assert.equal(Buffer.from(sessionToken, "base64url").length, 32);
  assert.equal((await post(info, "poll", receipt)).code, 403);
  return sessionToken;
}

test("actual loopback TCP source cannot enter the LAN service, even with forwarded headers", async (t) => {
  const selectedIpv4 = network(t, true);
  const service = createCompanionService();
  t.after(() => service.stop());
  const info = await service.start({ selectedIpv4 });
  await assert.rejects(send(info, "/", { address: "127.0.0.1", headers: { "X-Forwarded-For": selectedIpv4 } }),
    { code: "ECONNRESET" });
});

test("isolated HTTPS UI, no GET redemption, desktop approval and single-use phone receipt", async (t) => {
  const { service, info, requests } = await setup(t);
  assert.equal(info.pairUrl, "https://" + info.selectedIpv4 + ":" + info.port + "/#pair=" + pairCode(info));
  assert.equal(info.qrSvg, qrSvg(info.pairUrl));
  const page = await send(info, "/");
  assert.equal(page.code, 200);
  assert.match(page.headers["content-security-policy"], /^default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:/);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.doesNotMatch(page.text, /<style|style=|<script(?![^>]* src=)|\son\w+=/i);
  assert.ok(!page.text.includes(pairCode(info)));
  const js = await send(info, "/companion-ui/app.mjs");
  assert.equal(js.code, 200);
  assert.doesNotMatch(js.text, /localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML/);
  assert.equal((await send(info, "/companion-ui/styles.css")).code, 200);
  for (const path of ["/api/settings", "/api/meetings", "/api/companion/approve", api + "pair", api + "pair?pairCode=" + pairCode(info)]) {
    assert.equal((await send(info, path)).code, 404);
  }
  assert.deepEqual(requests, []);
  assert.equal((await send(info, "/", { headers: { Host: "other.example" } })).code, 403);
  const payload = { pairCode: pairCode(info), deviceName: "Phone" };
  assert.equal((await post(info, "pair", payload, { Origin: "https://other.example" })).code, 403);
  assert.equal((await post(info, "pair", payload, { "Content-Type": "text/plain" })).code, 415);
  assert.equal((await post(info, "pair", { ...payload, deviceName: "x".repeat(9000) })).code, 413);
  const pending = await apply(info);
  assert.deepEqual(requests, [{ requestId: pending.requestId, deviceName: "Phone", remoteIp: info.selectedIpv4 }]);
  assert.equal((await post(info, "pair", payload)).code, 403);
  assert.equal(service.approvePairing("other", true), false);
  const waiting = await post(info, "poll", pending);
  assert.equal(waiting.code, 202);
  assert.deepEqual(JSON.parse(waiting.text), { status: "pending_approval" });
  assert.equal((await post(info, "poll", { ...pending, pollToken: "wrong" })).code, 403);
  assert.equal((await send(info, api + "stream", { headers: auth(pending.pollToken) })).code, 401);
  const token = await grant(service, info, pending);
  assert.equal((await post(info, "action", {}, auth(token))).code, 400);
});

test("expired codes, expired pending requests, rejection, replacement and manual revocation", async (t) => {
  const { service, info } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  now = info.expiresAt;
  assert.equal((await post(info, "pair", { pairCode: pairCode(info), deviceName: "Phone" })).code, 403);
  const expired = await apply({ ...info, ...service.renewPairing() });
  now += 90_001;
  assert.equal(service.approvePairing(expired.requestId, true), false);
  const rejected = await apply({ ...info, ...service.renewPairing() });
  assert.equal(service.approvePairing(rejected.requestId, false), true);
  assert.equal((await post(info, "poll", rejected)).code, 403);
  const token = await grant(service, { ...info, ...service.renewPairing() });
  const stream = await send(info, api + "stream", { stream: true, headers: auth(token) });
  const closed = new Promise((resolve) => stream.once("close", resolve));
  const next = await apply({ ...info, ...service.renewPairing() });
  assert.equal(stream.destroyed, false);
  const token2 = await grant(service, info, next);
  await closed;
  assert.notEqual(token, token2);
  assert.equal((await send(info, api + "stream", { headers: auth(token) })).code, 401);
  service.disconnect();
  assert.equal((await send(info, api + "stream", { headers: auth(token2) })).code, 401);
});

test("action schema, live epoch, answer scope, idempotency, rate and cancellation", async (t) => {
  const calls = [];
  const { service, info } = await setup(t, { onAction: (item, { signal }) => { calls.push({ item, signal }); } });
  const token = await grant(service, info);
  const headers = auth(token);
  service.publishSnapshot({ sessionEpoch: epoch, revision: 1, answer: { id: "a1" } });
  const ask = { type: "ask", question: "Why?", mode: "reply" };
  const submit = (body, actionId = "id") => post(info, "action", { actionId, sessionEpoch: epoch, ...body }, headers);
  assert.equal((await post(info, "action", ask)).code, 401);
  assert.equal((await submit({ ...ask, sessionEpoch: "old" })).code, 409);
  assert.equal((await submit({ ...ask, answerId: "old" })).code, 409);
  for (const body of [
    { ...ask, web: true }, { ...ask, model: "other" }, { ...ask, documentId: "other" },
    { ...ask, filePath: "file" }, { ...ask, mode: "search" }, { ...ask, question: " " },
    { ...ask, question: "字".repeat(1001) }, { ...ask, actionId: "" }, { type: "update_settings" },
    { type: "slide_step", delta: 99 }, { type: "slide_step", delta: "1" },
    { type: "stop_answer" }, { type: "snap_solve", filePath: "file" }, { type: "ask", question: "why?" },
  ]) assert.equal((await submit(body)).code, 400, JSON.stringify(body));
  assert.equal(calls.length, 0);
  const commands = [
    { ...ask, answerId: "a1" }, { type: "snap_solve" },
    { type: "slide_step", delta: -1 }, { type: "stop_answer", answerId: "a1" },
  ];
  const responses = await Promise.all([submit(commands[0], "0"), submit(commands[0], "0")]);
  assert.deepEqual(responses.map((r) => r.code), [200, 200]);
  assert.equal(responses.filter((r) => JSON.parse(r.text).duplicate).length, 1);
  for (let i = 1; i < commands.length; i++) assert.equal((await submit(commands[i], String(i))).code, 200);
  assert.deepEqual(calls.map(({ item }) => item), commands.map((cmd, i) => ({ ...cmd, sessionEpoch: epoch, actionId: String(i) })));
  assert.equal((await submit(ask, "new")).code, 429);
  service.publishSnapshot({ sessionEpoch: "new", revision: 0 });
  assert.ok(calls.every(({ signal }) => signal.aborted));
  assert.equal((await submit(commands[1], "1")).code, 409);
  assert.equal(service.publishSnapshot({ sessionEpoch: epoch, revision: 99 }), false);
  assert.equal((await submit(commands[1], "1")).code, 409);
});

test("a slow approval dialog does not block the receipt, and retries share a failed action result", { timeout: 8000 }, async (t) => {
  const dialog = Promise.withResolvers();
  let calls = 0;
  const { service, info } = await setup(t, {
    onPairRequest: () => dialog.promise,
    onAction: async () => {
      calls++;
      await delay(80);
      throw new Error("private diagnostic");
    },
  });
  const pending = await apply(info);
  assert.equal((await post(info, "poll", pending)).code, 202);
  dialog.resolve();
  const token = await grant(service, info, pending);
  service.publishSnapshot({ sessionEpoch: 0, revision: 0 });
  const submit = () => post(info, "action", { actionId: "once", type: "snap_solve", sessionEpoch: 0 }, auth(token));
  const results = await Promise.all([submit(), submit()]);
  results.push(await submit());
  assert.equal(calls, 1);
  for (const result of results) {
    assert.equal(result.code, 500);
    assert.ok(!result.text.includes("private diagnostic"));
  }
});

test("a blocked SSE writer drops intermediates and resumes with just the newest revision", { timeout: 8000 }, async (t) => {
  const { service, info } = await setup(t);
  const token = await grant(service, info);
  let heartbeat, response;
  const interval = globalThis.setInterval;
  t.mock.method(globalThis, "setInterval", (callback, ms, ...args) => {
    if (ms === 20_000) heartbeat = callback;
    return interval(callback, ms, ...args);
  });
  const write = ServerResponse.prototype.write;
  t.mock.method(ServerResponse.prototype, "write", function (...args) {
    response = this;
    return write.apply(this, args);
  });
  const stream = await send(info, api + "stream", { stream: true, headers: auth(token) });
  await once(stream, "data");
  let blocked = true;
  Object.defineProperty(response, "writableNeedDrain", { get: () => blocked });
  let text = "";
  stream.on("data", (chunk) => { text += chunk; });
  service.publishSnapshot({ sessionEpoch: epoch, revision: 1 });
  await delay(180);
  heartbeat();
  service.publishSnapshot({ sessionEpoch: epoch, revision: 2 });
  await delay(180);
  assert.equal(text, "");
  blocked = false;
  const arrived = once(stream, "data");
  response.emit("drain");
  await arrived;
  assert.equal(JSON.parse(text.slice(6)).revision, 2);
  const tick = once(stream, "data");
  heartbeat();
  assert.equal((await tick)[0].toString(), ": heartbeat\n\n");
  stream.destroy();
});

test("authenticated SSE starts with the latest projection and coalesces a burst into one frame", { timeout: 8000 }, async (t) => {
  const { service, info } = await setup(t);
  const token = await grant(service, info);
  const headers = auth(token);
  service.publishSnapshot({ sessionEpoch: epoch, revision: 1, apiKey: "secret" });
  const stream = await send(info, api + "stream", { stream: true, headers });
  assert.match(stream.headers["content-type"], /^text\/event-stream/);
  const frames = [];
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const complete = buffer.split("\n\n");
    buffer = complete.pop();
    frames.push(...complete);
  });
  const waitFor = async (count) => {
    while (frames.length < count) await delay(10);
    return JSON.parse(frames[count - 1].slice(6));
  };
  assert.equal((await waitFor(1)).revision, 1);
  const start = performance.now();
  for (let i = 2; i <= 80; i++) service.publishSnapshot({ sessionEpoch: epoch, revision: i, answer: { reply: "line " + i, provider: "secret" } });
  assert.equal(service.publishSnapshot({ sessionEpoch: epoch, revision: 5 }), false);
  assert.equal((await waitFor(2)).answer.reply, "line 80");
  assert.ok(performance.now() - start >= 130);
  await delay(170);
  assert.equal(frames.length, 2);
  assert.ok(!frames.join("").includes("secret"));
  stream.destroy();
  const resumed = await send(info, api + "stream", { stream: true, headers });
  const [first] = await once(resumed, "data");
  assert.equal(JSON.parse(first.toString().slice(6)).revision, 80);
  resumed.destroy();
});

test("privacy immediately kills TLS, idle TCP and SSE, pending approvals, snapshots and queued work", { timeout: 10_000 }, async (t) => {
  let signal;
  const { service, info } = await setup(t, { onAction: (_, context) => { signal = context.signal; } });
  await service.enforcePrivacy(true, true);
  const token = await grant(service, info);
  const headers = auth(token);
  service.publishSnapshot({ sessionEpoch: epoch, revision: 1 });
  const stream = await send(info, api + "stream", { stream: true, headers });
  await once(stream, "data");
  const pending = await apply({ ...info, ...service.renewPairing() });
  const cmd = { sessionEpoch: epoch, type: "snap_solve", actionId: "one" };
  assert.equal((await post(info, "action", cmd, headers)).code, 200);
  const idle = connect(info.port, host ?? "127.0.0.1");
  idle.on("error", () => {});
  await once(idle, "connect");
  const closed = [stream, idle].map((socket) => new Promise((resolve) => socket.once("close", resolve)));
  service.publishSnapshot({ sessionEpoch: epoch, revision: 2, screenTitle: "old" });
  const stopped = service.enforcePrivacy(true, false);
  assert.equal(signal.aborted, true);
  assert.equal(service.approvePairing(pending.requestId, true), false);
  assert.equal(service.publishSnapshot({ sessionEpoch: epoch }), false);
  await Promise.all([...closed, stopped]);
  await assert.rejects(send(info, "/"), { code: "ECONNREFUSED" });
  await assert.rejects(service.start(info));
  await service.enforcePrivacy(false, false);
  const reopened = await service.start({ selectedIpv4: info.selectedIpv4 });
  assert.notEqual(reopened.fingerprint, info.fingerprint);
  assert.equal((await post(reopened, "poll", pending)).code, 403);
  assert.equal((await post(reopened, "action", cmd, headers)).code, 401);
  assert.equal((await send(reopened, api + "stream", { headers })).code, 401);
  const current = await grant(service, reopened);
  const clean = await send(reopened, api + "stream", { stream: true, headers: auth(current) });
  const [frame] = await once(clean, "data");
  assert.deepEqual(JSON.parse(frame.toString().slice(6)), projectCompanionSnapshot(null));
  clean.destroy();
});

test("privacy blocks startup including a key generation already in progress", async (t) => {
  const selectedIpv4 = network(t);
  const service = createCompanionService({ privacy: true });
  t.after(() => service.stop());
  await assert.rejects(service.start({ selectedIpv4 }));
  await service.enforcePrivacy(false, false);
  const starting = service.start({ selectedIpv4 });
  const stopped = service.enforcePrivacy(true, false);
  await assert.rejects(starting);
  await stopped;
  assert.throws(() => service.renewPairing());
});

test("privacy cancels deferred host actions before execution", { timeout: 8000 }, async (t) => {
  const started = Promise.withResolvers(), finished = Promise.withResolvers();
  let executed = false;
  const { service, info } = await setup(t, {
    async onAction(_, { signal }) {
      started.resolve();
      await Promise.race([once(signal, "abort"), delay(400)]);
      if (!signal.aborted) executed = true;
      finished.resolve();
    },
  });
  const token = await grant(service, info);
  service.publishSnapshot({ sessionEpoch: epoch, revision: 1 });
  const pending = post(info, "action", { actionId: "deferred", sessionEpoch: epoch, type: "snap_solve" }, auth(token));
  await started.promise;
  const dropped = assert.rejects(pending, { code: "ECONNRESET" });
  await service.enforcePrivacy(true, false);
  await Promise.all([dropped, finished.promise]);
  assert.equal(executed, false);
});
