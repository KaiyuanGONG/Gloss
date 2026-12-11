import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { listenSafe } from "./fixtures/loopback.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-speech-ops-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");

const { createApp } = await import("../server/app.mjs");
const {
  createCircuitBreaker,
  isCircuitFailure,
  isOpenRouterInFlightError,
  retryOpenRouterInFlight,
} = await import("../server/circuit-breaker.mjs");
const { createInviteGateway } = await import("../server/invite-gateway.mjs");
const { connectWsClient, createWsConnection } = await import("../server/invite-realtime.mjs");
const { MAINLAND_INVITE_BUDGET_MICROS, openInviteStore } = await import("../server/invite-store.mjs");
const { createSessionStore, DEFAULT_DEBOUNCE_MS, replaySessionFiles, writeAtomicAsync } = await import(
  "../server/session-journal.mjs"
);
const {
  createPrivacyModeReader,
  createPrivacyRequestHandler,
  evaluatePrivacyRequest,
  installPrivacyRequestGuard,
  isAllowedInPrivacyMode,
} = await import("../electron/privacy-guard.mjs");

test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const clientToken = () => "gls_" + randomBytes(32).toString("hex");

test("writeAtomicAsync retries transient EPERM/EBUSY and fails after 1s total backoff", async () => {
  const workDir = path.join(dir, "atomic-async");
  mkdirSync(workDir, { recursive: true });
  const target = path.join(workDir, "session.json");

  const sleeps = [];
  let attempts = 0;
  const ok = await writeAtomicAsync(target, '{"ok":true}', {
    retryTotalMs: 1000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    rename: async (tmp, dest) => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("locked"), { code: "EPERM" });
      if (attempts === 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await import("node:fs/promises").then((fs) => fs.rename(tmp, dest));
    },
  });
  assert.equal(ok.attempts, 3);
  assert.deepEqual(sleeps, [25, 50]);
  assert.equal(readFileSync(target, "utf8"), '{"ok":true}');
  assert.deepEqual(readdirSync(workDir).filter((f) => f.endsWith(".tmp")), []);

  const persistentSleeps = [];
  await assert.rejects(
    () =>
      writeAtomicAsync(target, '{"ok":false}', {
        retryTotalMs: 1000,
        sleep: async (ms) => {
          persistentSleeps.push(ms);
        },
        rename: async () => {
          throw Object.assign(new Error("locked"), { code: "EPERM" });
        },
      }),
    { code: "EPERM" },
  );
  assert.equal(
    persistentSleeps.reduce((sum, ms) => sum + ms, 0),
    1000,
  );
  assert.deepEqual(readdirSync(workDir).filter((f) => f.endsWith(".tmp")), []);
});

test("session journal recovers EPERM rename failures across restarts with zero loss and cleans up after next snapshot", async () => {
  const workDir = path.join(dir, "journal-recovery");
  mkdirSync(workDir, { recursive: true });
  let failRename = true;
  const fsPromises = await import("node:fs/promises");

  const store1 = createSessionStore({
    dir: workDir,
    debounceMs: 2000,
    renameRetryTotalMs: 1000,
    fsOps: {
      sleep: async () => {},
      rename: async (tmp, dest) => {
        if (failRename) throw Object.assign(new Error("Access denied"), { code: "EPERM" });
        await fsPromises.rename(tmp, dest);
      },
    },
  });
  assert.equal(store1.stats().debounceMs >= 2000, true);
  assert.equal(DEFAULT_DEBOUNCE_MS >= 2000, true);

  const s1 = { meetingId: "mtg_rec_1", utterances: [{ id: "u1", at: 100, en: "First line" }], answers: [] };
  const s2 = {
    meetingId: "mtg_rec_1",
    utterances: [
      { id: "u1", at: 100, en: "First line" },
      { id: "u2", at: 200, en: "Second line after EPERM" },
    ],
    answers: [{ id: "a1", at: 250, question: "Budget?", raw: "$100k", status: "ready" }],
  };

  const r1 = await store1.flush(s1);
  assert.equal(r1.target, "journal");
  const r2 = await store1.flush(s2);
  assert.equal(r2.target, "journal");

  const journalPath = path.join(workDir, "session.journal.jsonl");
  const snapshotPath = path.join(workDir, "session.json");
  assert.equal(existsSync(journalPath), true);
  assert.equal(existsSync(snapshotPath), false);

  // Simulate a torn trailing JSONL line from a sudden process termination.
  await fsPromises.appendFile(journalPath, '{"v":1,"ts":999,"session":{"broken":', "utf8");

  // Simulate server restart: fresh store replays journal into latest state.
  failRename = false;
  const store2 = createSessionStore({
    dir: workDir,
    debounceMs: 2000,
    fsOps: { sleep: async () => {} },
  });
  assert.deepEqual(store2.read(), s2);
  assert.equal(store2.stats().replayedCount, 2);

  // Next successful snapshot persists session.json and removes session.journal.jsonl.
  const s3 = {
    ...s2,
    utterances: [...s2.utterances, { id: "u3", at: 300, en: "Third line recovered" }],
  };
  const r3 = await store2.flush(s3);
  assert.equal(r3.target, "snapshot");
  assert.equal(existsSync(snapshotPath), true);
  assert.equal(existsSync(journalPath), false);
  assert.deepEqual(JSON.parse(readFileSync(snapshotPath, "utf8")), s3);

  // Stale journal protection: an un-unlinked older journal entry must not roll back a newer snapshot.
  const staleLine = JSON.stringify({ v: 1, ts: 1, seq: 1, kind: "snapshot", baseHash: "old_hash", session: s1 });
  writeFileSync(journalPath, staleLine + "\n", "utf8");
  const replayed = replaySessionFiles(snapshotPath, journalPath);
  assert.deepEqual(replayed.session, s3);
  assert.equal(replayed.replayedCount, 0);
  store1.dispose();
  store2.dispose();
});

test("session store debounces writes, enforces single-flight concurrency, and wires PUT/flush on app", async (t) => {
  const workDir = path.join(dir, "debounce-singleflight");
  mkdirSync(workDir, { recursive: true });
  let inFlight = 0;
  let maxInFlight = 0;
  let writes = 0;
  const releaseWrite = Promise.withResolvers();
  const fsPromises = await import("node:fs/promises");

  const store = createSessionStore({
    dir: workDir,
    debounceMs: 40,
    maxWaitMs: 200,
    fsOps: {
      rename: async (tmp, dest) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        writes++;
        if (writes === 1) await releaseWrite.promise;
        await fsPromises.rename(tmp, dest);
        inFlight--;
      },
    },
  });
  t.after(() => store.dispose());

  // Concurrent flushes serialize strictly single-flight (max concurrency === 1).
  const p1 = store.flush({ meetingId: "mtg_sf", utterances: [{ id: "1", at: 1, en: "one" }], answers: [] });
  const p2 = store.flush({ meetingId: "mtg_sf", utterances: [{ id: "1", at: 1, en: "two" }], answers: [] });
  releaseWrite.resolve();
  await Promise.all([p1, p2]);
  assert.equal(maxInFlight, 1);
  assert.equal(JSON.parse(readFileSync(path.join(workDir, "session.json"), "utf8")).utterances[0].en, "two");

  // Rapid schedule() calls coalesce into a single disk write.
  const beforeWrites = writes;
  store.schedule({ meetingId: "mtg_sf", utterances: [{ id: "1", at: 1, en: "burst-1" }], answers: [] });
  store.schedule({ meetingId: "mtg_sf", utterances: [{ id: "1", at: 1, en: "burst-2" }], answers: [] });
  store.schedule({ meetingId: "mtg_sf", utterances: [{ id: "1", at: 1, en: "burst-3" }], answers: [] });
  assert.equal(writes, beforeWrites);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(writes, beforeWrites + 1);
  assert.equal(JSON.parse(readFileSync(path.join(workDir, "session.json"), "utf8")).utterances[0].en, "burst-3");

  // HTTP wiring on server/app.mjs: PUT /api/session debounces; POST /api/session/flush persists immediately.
  const app = createApp();
  const server = await listenSafe(app);
  t.after(async () => {
    app.locals.sessionStore.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const putRes = await fetch(base + "/api/session", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      meetingId: "mtg_http_1",
      utterances: [{ id: "h1", at: 10, en: "debounced line" }],
      answers: [],
    }),
  });
  assert.equal(putRes.status, 200);
  const readLive = await (await fetch(base + "/api/session")).json();
  assert.equal(readLive.utterances[0].en, "debounced line");
  assert.equal(existsSync(path.join(dir, "session.json")), false, "PUT /api/session must debounce disk snapshot >= 2s");

  const flushRes = await fetch(base + "/api/session/flush", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(flushRes.status, 200);
  const disk = JSON.parse(readFileSync(path.join(dir, "session.json"), "utf8"));
  assert.equal(disk.meetingId, "mtg_http_1");
  assert.equal(disk.utterances[0].en, "debounced line");
});

test("circuit breaker transitions closed -> open -> half-open -> closed and OpenRouter 402 retries once", async (t) => {
  let clock = 1000;
  const breaker = createCircuitBreaker({ failureThreshold: 3, cooldownMs: 5000, now: () => clock });
  assert.equal(breaker.state("gemini"), "closed");
  assert.equal(breaker.allow("google").allowed, true);

  // Non-circuit client errors never trip.
  assert.equal(isCircuitFailure(Object.assign(new Error("bad request"), { status: 400 })), false);
  assert.equal(isCircuitFailure(Object.assign(new Error("aborted"), { name: "AbortError" })), false);
  assert.equal(isCircuitFailure(Object.assign(new Error("rate"), { status: 429 })), true);
  assert.equal(isCircuitFailure(Object.assign(new Error("billing"), { status: 402 })), true);
  assert.equal(isCircuitFailure(Object.assign(new Error("down"), { status: 503 })), true);
  assert.equal(isCircuitFailure(new Error("ECONNRESET")), true);

  // 3 failures on "gemini" alias trip "google" circuit open.
  breaker.recordFailure("gemini");
  breaker.recordFailure("gemini");
  assert.equal(breaker.state("google"), "closed");
  breaker.recordFailure("google");
  assert.equal(breaker.state("google"), "open");
  assert.equal(breaker.state("openai"), "closed");

  const blocked = breaker.allow("gemini");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.state, "open");
  assert.equal(blocked.retryAfterMs, 5000);

  // Cooldown elapses -> half-open allows 1 probe, blocks concurrent 2nd probe.
  clock += 5000;
  assert.equal(breaker.state("gemini"), "half-open");
  const probe1 = breaker.allow("gemini");
  assert.deepEqual(probe1, { allowed: true, state: "half-open", probe: true, retryAfterMs: 0 });
  const probe2 = breaker.allow("gemini");
  assert.equal(probe2.allowed, false);
  assert.equal(probe2.state, "half-open");

  // Probe fails -> back to open.
  breaker.recordFailure("gemini");
  assert.equal(breaker.state("gemini"), "open");
  assert.equal(breaker.allow("gemini").allowed, false);

  // Cooldown elapses again -> probe succeeds -> closed.
  clock += 5000;
  assert.equal(breaker.allow("google").probe, true);
  breaker.recordSuccess("google");
  assert.equal(breaker.state("google"), "closed");
  assert.equal(breaker.allow("gemini").allowed, true);

  // retryOpenRouterInFlight unit checks.
  const raceErr = Object.assign(new Error("in-flight"), {
    status: 402,
    metadata: { limit_source: "openrouter_in_flight_budget" },
  });
  assert.equal(isOpenRouterInFlightError(raceErr), true);
  let tries = 0;
  const slept = [];
  const recovered = await retryOpenRouterInFlight(
    async () => {
      if (++tries === 1) throw raceErr;
      return "ok";
    },
    {
      defaultBackoffMs: 120,
      sleep: async (ms) => slept.push(ms),
    },
  );
  assert.equal(recovered, "ok");
  assert.equal(tries, 2);
  assert.deepEqual(slept, [120]);

  // Gateway integration: circuit breaker trips OpenAI to OpenRouter fallback, recovers after cooldown,
  // and OpenRouter 402 in-flight without Retry-After retries once.
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const models = {
    chat: "openai::gpt-primary,openrouter::google/gemini-3.5-flash-lite",
    vision: "openai::gpt-primary,openrouter::google/gemini-3.5-flash-lite",
    stt: "openai::gpt-transcribe",
  };
  store.redeem(store.issue("cb", "direct", { models }).code, token, { directEnabled: true });

  let gwClock = 10_000;
  const gwBreaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 5_000, now: () => gwClock });
  let openAiMode = "503";
  let openRouterRaceCount = 0;
  let openAiCalls = 0;
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-or-test",
    upstreams: { openai: { key: "sk-oa-test" } },
    directModels: models,
    circuitBreaker: gwBreaker,
    logUpstreamError: () => {},
    upstreamFetch: async (url) => {
      if (String(url).includes("api.openai.com")) {
        openAiCalls++;
        if (openAiMode === "503") return new Response("unavailable", { status: 503 });
        return new Response('data: {"choices":[{"delta":{"content":"openai-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (openRouterRaceCount > 0) {
        openRouterRaceCount--;
        return Response.json(
          { error: { message: "budget", metadata: { limit_source: "openrouter_in_flight_budget" } } },
          { status: 402 },
        );
      }
      return new Response('data: {"choices":[{"delta":{"content":"openrouter-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  }));
  t.after(async () => {
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    store.close();
  });

  const base = `http://127.0.0.1:${gateway.address().port}/v1`;
  const sendChat = () =>
    fetch(base + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-primary", max_tokens: 64, messages: [{ role: "user", content: "Hi" }] }),
    });

  // 2 consecutive OpenAI 503s fall back to OpenRouter and trip OpenAI open.
  assert.match(await (await sendChat()).text(), /openrouter-ok/);
  assert.match(await (await sendChat()).text(), /openrouter-ok/);
  assert.equal(openAiCalls, 2);
  assert.equal(gwBreaker.state("openai"), "open");

  // 3rd request skips OpenAI completely while open, and recovers OpenRouter 402 in-flight retry without Retry-After.
  openAiMode = "200";
  openRouterRaceCount = 1;
  const skippedRes = await sendChat();
  assert.equal(skippedRes.status, 200);
  assert.match(await skippedRes.text(), /openrouter-ok/);
  assert.equal(openAiCalls, 2, "open circuit skips upstream call");
  assert.equal(openRouterRaceCount, 0, "OpenRouter 402 in-flight retried once");

  // Advance clock past cooldown -> half-open probe succeeds and restores OpenAI.
  gwClock += 5_000;
  const recoveredRes = await sendChat();
  assert.equal(recoveredRes.status, 200);
  assert.equal(recoveredRes.headers.get("X-Gloss-Upstream"), "openai");
  assert.match(await recoveredRes.text(), /openai-ok/);
  assert.equal(openAiCalls, 3);
  assert.equal(gwBreaker.state("openai"), "closed");
});

test("POST /v1/realtime/session issues ephemeral secret and rejects expired or over-quota invites", async (t) => {
  let at = 1_700_000_000_000;
  const store = openInviteStore(":memory:", { now: () => at });
  const token = clientToken();
  const issued = store.issue("realtime-ephemeral", "direct", {
    limits: { requests: 5, answers: 5 },
  });
  store.redeem(issued.code, token, { directEnabled: true });

  const openAiSecretCalls = [];
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-or-test",
    upstreams: { openai: { key: "sk-oa-realtime" } },
    directModels: { chat: "openai::gpt-5.4-mini", vision: "openai::gpt-5.4-mini", stt: "openai::gpt-4o-transcribe" },
    mainlandEnabled: true,
    realtime: {
      mode: "ephemeral",
      model: "gpt-4o-transcribe",
      maxDurationSec: 1800,
      maxCostUsd: 0.5,
      now: () => at,
    },
    upstreamFetch: async (url, init) => {
      openAiSecretCalls.push({ url: String(url), body: JSON.parse(init.body) });
      return Response.json({
        value: "ek_test_secret_123",
        expires_at: Math.floor((at + 600_000) / 1000),
      });
    },
  }));
  t.after(async () => {
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    store.close();
  });

  const base = `http://127.0.0.1:${gateway.address().port}/v1`;
  const reqSession = (bearer, body = {}) =>
    fetch(base + "/realtime/session", {
      method: "POST",
      headers: {
        ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

  // Unauthenticated -> 401.
  assert.equal((await reqSession(null)).status, 401);

  // A capped invitation must remain metered even when the operator prefers direct credentials.
  const capped = clientToken();
  store.redeem(store.issue("limited", "direct", { limits: { requests: 5, speechMinutes: 2 } }).code,
    capped, { directEnabled: true });
  const proxied = await reqSession(capped, { language: "en", maxDurationSec: 900 });
  assert.equal(proxied.status, 200);
  const ticket = await proxied.json();
  assert.equal(ticket.mode, "proxy");
  assert.equal(ticket.maxDurationSec, 120);
  assert.equal(ticket.expiresAt, at + 120_000);
  assert.equal(store.remaining(capped).requests, 4);
  assert.equal(openAiSecretCalls.length, 0);

  const ok = await reqSession(token, { language: "en", maxDurationSec: 120 });
  assert.equal(store.remaining(token).requests, 4);
  assert.equal(ok.status, 200);
  const payload = await ok.json();
  assert.equal(payload.mode, "ephemeral");
  assert.equal(payload.token, "ek_test_secret_123");
  assert.equal(payload.maxDurationSec, 120);
  assert.equal(payload.maxCostUsd, 0.5);
  assert.equal(payload.expiresAt, at + 120_000);
  assert.equal(openAiSecretCalls.length, 1);
  assert.match(openAiSecretCalls[0].url, /\/realtime\/client_secrets$/);
  assert.equal(openAiSecretCalls[0].body.session.audio.input.transcription.model, "gpt-4o-transcribe");

  // Speech quota exhausted -> 402 without hitting OpenAI.
  const speechExhausted = clientToken();
  store.redeem(
    store.issue("no-speech", "direct", { limits: { requests: 10, speechMinutes: 1, answers: 5 } }).code,
    speechExhausted,
    { directEnabled: true },
  );
  store.reserve(speechExhausted, 0, { purpose: "stt", speechMs: 60_000 }).release();
  const deniedSpeech = await reqSession(speechExhausted);
  assert.equal(deniedSpeech.status, 402);
  assert.equal((await deniedSpeech.json()).error.code, "INVITE_SPEECH_QUOTA_EXHAUSTED");

  // Mainland budget exhausted -> 402 without hitting OpenAI.
  const mainlandToken = clientToken();
  store.redeem(store.issue("mainland-empty", "mainland").code, mainlandToken, { mainlandEnabled: true });
  store.reserve(mainlandToken, MAINLAND_INVITE_BUDGET_MICROS).release();
  const deniedBudget = await reqSession(mainlandToken);
  assert.equal(deniedBudget.status, 402);
  assert.equal((await deniedBudget.json()).error.code, "INVITE_QUOTA_EXHAUSTED");

  // Revoked / expired invite -> 403 without hitting OpenAI.
  store.revoke(issued.id);
  const deniedRevoked = await reqSession(token);
  assert.equal(deniedRevoked.status, 403);
  assert.equal(openAiSecretCalls.length, 1);
});

test("wss /v1/realtime/proxy forwards frames, enforces single-use token, and disconnects at limit", async (t) => {
  const store = openInviteStore(":memory:");
  const token = clientToken();
  const issued = store.issue("realtime-proxy", "default", { limits: { requests: 10, speechMinutes: 10 } });
  store.redeem(issued.code, token);

  // Spin up a local RFC 6455 upstream WebSocket server using createWsConnection.
  const upstreamMessages = [];
  let upstreamConn = null;
  const upstreamServer = createServer();
  upstreamServer.on("upgrade", (req, socket, head) => {
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    upstreamConn = createWsConnection(socket, { maskOutbound: false, expectMasked: true, head });
    upstreamConn.onMessage((msg, isBinary) => {
      upstreamMessages.push({ msg, isBinary });
      upstreamConn.sendText(JSON.stringify({ type: "transcript.delta", text: "echo:" + (isBinary ? msg.length : msg) }));
    });
  });
  await listenSafe(upstreamServer);
  const upstreamWsUrl = `ws://127.0.0.1:${upstreamServer.address().port}/v1/realtime?intent=transcription`;

  const endedSummaries = [];
  const gateway = await listenSafe(createInviteGateway({
    store,
    upstreamKey: "sk-or-test",
    upstreams: { openai: { key: "sk-oa-proxy" } },
    realtime: {
      mode: "proxy",
      maxDurationSec: 1,
      maxCostUsd: 0.25,
      upstreamWsUrl,
      onSessionEnd: (summary) => endedSummaries.push(summary),
    },
  }));

  t.after(async () => {
    gateway.closeAllConnections();
    upstreamServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => gateway.close(resolve)),
      new Promise((resolve) => upstreamServer.close(resolve)),
    ]);
    store.close();
  });

  const base = `http://127.0.0.1:${gateway.address().port}/v1`;
  const sessionRes = await fetch(base + "/realtime/session", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ maxDurationSec: 1 }),
  });
  assert.equal(sessionRes.status, 200);
  const session = await sessionRes.json();
  assert.equal(session.mode, "proxy");
  assert.match(session.token, /^glrt_/);
  assert.match(session.url, /\/v1\/realtime\/proxy$/);
  assert.equal(session.maxDurationSec, 1);

  // Invalid token must be rejected.
  await assert.rejects(() => connectWsClient(session.url + "?token=glrt_" + "0".repeat(48)));

  // Connect via Node's standard WebSocket with subprotocol bearer token.
  const ws = new WebSocket(session.url, ["realtime", "gloss-token." + session.token]);
  const received = [];
  const closed = Promise.withResolvers();
  ws.addEventListener("message", (ev) => received.push(ev.data));
  ws.addEventListener("close", (ev) => closed.resolve({ code: ev.code, reason: ev.reason }));
  await once(ws, "open");

  // Single-use token replay must fail.
  await assert.rejects(() => connectWsClient(session.url + "?token=" + session.token));

  ws.send(JSON.stringify({ type: "session.update", session: { language: "en" } }));
  // Send 1200ms of 16 kHz mono PCM16 binary audio (32 bytes/ms * 1200 = 38400 bytes) -> exceeds maxDurationSec=1.
  // First send a smaller 100ms frame to verify forwarding, then send 1200ms frame to trigger hard limit cutoff.
  ws.send(new Uint8Array(3200));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(upstreamMessages.length, 2);
  assert.equal(received.length, 2);
  assert.match(received[0], /echo:/);
  assert.match(received[1], /echo:3200/);

  ws.send(new Uint8Array(38_400));
  const closeEvent = await closed.promise;
  assert.equal(closeEvent.code, 4002);
  assert.equal(upstreamMessages.length, 2, "over-limit frame must not reach upstream");
  assert.equal(endedSummaries.length, 1);
  assert.equal(endedSummaries[0].closeReason, "limit");
  assert.equal(store.remaining(token).requests, 9, "closing a socket does not consume a second request");
  const usage = store.getInvite(issued.id).usage;
  assert.ok(usage.speechMs >= 100 && usage.speechMs < 1000, "reject oversized frames before charging");
  assert.equal(usage.pricedRequests, 1);
});

test("live speech metering is monotone, charges a shared quota once and signals 80% without another request", t => {
  for (const parts of [[48000], [24000, 48000], [1, 2000, 33000, 47999, 48000]]) {
    let now = Date.now();
    const store = openInviteStore(":memory:", { now: () => now, maxActive: 2 });
    t.after(() => store.close());
    const token = clientToken();
    const issued = store.issue("meter", "default", { limits: { requests: 10, speechMinutes: 1 } });
    store.redeem(issued.code, token);
    const alerts = [];
    const lease = store.reserve(token, 0, { purpose: "stt", leaseMs: 180000, onQuotaAlerts: a => alerts.push(...a) });
    now += 121000;
    const second = store.reserve(token, 0, { purpose: "stt" });
    assert.throws(() => store.reserve(token), { gateReason: "concurrent_limit" });
    for (const ms of parts) {
      assert.equal(lease.meterSpeech(ms, ms), true);
      assert.equal(lease.meterSpeech(ms, ms), true);
    }
    assert.deepEqual(alerts.map(a => a.metric), ["speechMinutes"]);
    assert.equal(lease.meterSpeech(1, 1), false);
    assert.equal(second.meterSpeech(12001, 0), false);
    assert.equal(second.meterSpeech(12000, 0), true);
    lease.release();
    second.release();
    assert.equal(store.remaining(token).speechMs, 0);
    assert.equal(store.remaining(token).requests, 8);
  }
});

test("realtime breaker rejects before charging and a final exact-length PCM frame still reaches the upstream", { timeout: 8000 }, async t => {
  let now = Date.now();
  const store = openInviteStore(":memory:", { now: () => now, maxActive: 1 });
  const token = clientToken();
  const issued = store.issue("caps", "default", { limits: { requests: 10, speechMinutes: 1 } });
  store.redeem(issued.code, token);
  const breaker = createCircuitBreaker({ failureThreshold: 1, cooldownMs: 2000, now: () => now });
  breaker.recordFailure("openai");
  const frames = [];
  const ended = Promise.withResolvers();
  const server = await listenSafe(createInviteGateway({
    store, upstreamKey: "test", circuitBreaker: breaker,
    realtime: {
      now: () => now, maxDurationSec: 1, onSessionEnd: ended.resolve,
      connectUpstream() {
        return {
          onMessage() {}, onError() {}, onClose() {}, close() {},
          sendText(raw) { frames.push(JSON.parse(raw)); },
        };
      },
    },
  }));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const mint = () => fetch("http://127.0.0.1:" + server.address().port + "/v1/realtime/session", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{}",
  });
  const blocked = await mint();
  assert.equal(blocked.status, 503);
  assert.equal(blocked.headers.get("retry-after"), "2");
  assert.equal(store.remaining(token).requests, 10);
  now += 2100;
  const session = await (await mint()).json();
  assert.equal(session.mode, "proxy");
  const ws = new WebSocket(session.url, ["realtime", "gloss-session." + session.token]);
  await once(ws, "open");
  assert.equal(breaker.state("openai"), "closed");
  assert.equal((await mint()).status, 429);
  const frame = bytes => JSON.stringify({ type: "input_audio_buffer.append", sample_rate: 96000, audio: Buffer.alloc(bytes).toString("base64") });
  ws.send(frame(48000));
  ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  ws.send(frame(4800));
  const result = await ended.promise;
  assert.equal(result.closeReason, "limit");
  assert.equal(result.audioMs, 1000);
  assert.deepEqual(frames.map(f => f.type), ["input_audio_buffer.append", "input_audio_buffer.commit"]);
  assert.equal(store.remaining(token).speechMs, 59000);
  assert.equal(store.remaining(token).requests, 9);
  store.reserve(token).release();
});

test("Electron privacy guard blocks all public URLs and permits only loopback/local schemes", () => {
  const allowed = [
    "http://127.0.0.1:3210/api/config",
    "https://127.0.0.1:3210/",
    "ws://127.0.0.1:3210/ws",
    "http://localhost:5173/index.html",
    "wss://localhost:3210/realtime",
    "http://[::1]:3210/api/health",
    "file:///C:/Program%20Files/Gloss/index.html",
    "devtools://devtools/bundled/inspector.html",
    "data:image/png;base64,iVBORw0KGgo=",
    "blob:http://127.0.0.1:3210/550e8400-e29b-41d4-a716-446655440000",
  ];
  const blocked = [
    "https://api.openai.com/v1/chat/completions",
    "https://openrouter.ai/api/v1/chat/completions",
    "wss://api.openai.com/v1/realtime",
    "http://example.com/",
    "https://127.0.0.1.nip.io/v1",
    "https://localhost.evil.com/",
    "http://127.0.0.1@evil.com/steal",
    "http://192.168.1.25:11434/v1",
    "http://0.0.0.0:3210/",
    "http://127.0.0.2:3210/",
    "ftp://127.0.0.1/file",
    "not-a-valid-url",
    "",
  ];

  for (const url of allowed) {
    assert.equal(isAllowedInPrivacyMode(url), true, url);
    assert.deepEqual(evaluatePrivacyRequest(url, true), { cancel: false }, url);
  }
  for (const url of blocked) {
    assert.equal(isAllowedInPrivacyMode(url), false, url);
    assert.deepEqual(evaluatePrivacyRequest(url, true), { cancel: true }, url);
    assert.deepEqual(evaluatePrivacyRequest(url, false), { cancel: false }, url);
  }

  // Dynamic settings.json reader + Electron webRequest.onBeforeRequest mock.
  const settingsFile = path.join(dir, "electron-privacy-settings.json");
  writeFileSync(settingsFile, JSON.stringify({ privacy: false }), "utf8");
  let registered = null;
  const mockWebRequest = {
    onBeforeRequest(listener) {
      registered = listener;
    },
  };
  const intercepted = [];
  const uninstall = installPrivacyRequestGuard(
    mockWebRequest,
    createPrivacyModeReader({ settingsFile }),
    (url) => intercepted.push(url),
  );

  const check = (url) => {
    let result;
    registered({ url }, (decision) => {
      result = decision;
    });
    return result;
  };

  assert.deepEqual(check("https://openrouter.ai/api/v1"), { cancel: false });
  writeFileSync(settingsFile, JSON.stringify({ privacy: true, note: "enabled" }), "utf8");
  assert.deepEqual(check("https://openrouter.ai/api/v1"), { cancel: true });
  assert.deepEqual(check("https://api.openai.com/v1/realtime"), { cancel: true });
  assert.deepEqual(check("http://127.0.0.1:3210/api/ask"), { cancel: false });
  assert.deepEqual(intercepted, ["https://openrouter.ai/api/v1", "https://api.openai.com/v1/realtime"]);

  writeFileSync(settingsFile, JSON.stringify({ privacy: false }), "utf8");
  assert.deepEqual(check("https://openrouter.ai/api/v1"), { cancel: false });

  // Direct handler sanity check.
  const direct = createPrivacyRequestHandler(true);
  let directOut;
  direct({ url: "https://meetgloss.com" }, (d) => {
    directOut = d;
  });
  assert.deepEqual(directOut, { cancel: true });

  uninstall();
  assert.equal(registered, null);
});
