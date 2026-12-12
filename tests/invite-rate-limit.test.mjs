import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { listenSafe } from "./fixtures/loopback.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-rate-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
for (const provider of ["OPENROUTER", "ANTHROPIC", "OPENAI", "OPENAI_COMPAT", "GEMINI", "GLOSS_SEARCH"]) {
  for (const prefix of ["", "GLOSS_INVITE_"]) {
    process.env[prefix + provider + "_API_KEY"] = " ";
    process.env[prefix + provider + "_BASE_URL"] = " ";
  }
}
test.after(() => rmSync(dir, { recursive: true, force: true }));

const { createInviteGateway, defaultInviteModels } = await import("../server/invite-gateway.mjs");
const { openInviteStore } = await import("../server/invite-store.mjs");
const { toEnglish } = await import("../server/messages.mjs");
const { transcribe } = await import("../server/openrouter.mjs");
const { chat } = await import("../server/llm.mjs");
const { saveProviders, saveProviderKey } = await import("../server/config.mjs");
const { outbound } = await import("../src/web-runtime/provider-transport.ts");
const token = "gls_" + "a".repeat(64);
const other = "gls_" + "b".repeat(64);
const gatewayUrl = "https://gateway.example/v1";
const post = (key = token) => ({ method: "POST", headers: { Authorization: "Bearer " + key } });

test("gateway exposes the remaining minute to the allowed PWA origin only", async t => {
  const store = openInviteStore(":memory:", { now: () => Date.UTC(2026, 11, 12, 12, 0, 15), perMinute: 1 });
  store.redeem(store.issue().code, token);
  store.reserve(token).release();
  const allowed = "https://app.example";
  const server = await listenSafe(createInviteGateway({
    store, upstreamKey: "fixture", webOrigins: allowed,
    upstreamFetch: async () => { throw new Error("unexpected upstream call"); },
  }));
  t.after(() => { server.close(); store.close(); });
  for (const origin of [allowed, "https://elsewhere.example"]) {
    const result = await fetch("http://127.0.0.1:" + server.address().port + "/v1/chat/completions", {
      method: "POST", headers: { ...post().headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ model: defaultInviteModels.chat, max_tokens: 32, messages: [{ role: "user", content: "Hi" }] }),
    });
    assert.equal(result.status, 429);
    if (origin === allowed) assert.match(result.headers.get("Access-Control-Expose-Headers"), /\bRetry-After\b/i);
    else assert.equal(result.headers.get("Access-Control-Expose-Headers"), null);
    const { error } = await result.json();
    assert.equal(error.code, "INVITE_RATE_LIMITED");
    assert.equal(error.retryAfterSeconds, 45);
  }
});

test("the gateway keeps OpenAI billing failures distinct from temporary 429s in both clients", async t => {
  const store = openInviteStore(":memory:");
  store.redeem(store.issue().code, token);
  const logs = [];
  let upstreamCode = "insufficient_quota";
  const server = await listenSafe(createInviteGateway({
    store, upstreams: { openai: { key: "fixture" } },
    models: { chat: "openai::gpt-5.1", vision: "openai::gpt-5.1", stt: "openai::gpt-transcribe" },
    logUpstreamError: line => logs.push(JSON.parse(line)),
    upstreamFetch: async () => Response.json({ error: { code: upstreamCode, message: "private diagnostic" } },
      { status: 429, headers: { "Retry-After": "1" } }),
  }));
  t.after(() => { server.close(); store.close(); });
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
  const request = () => fetch(baseUrl + "/chat/completions", {
    method: "POST", headers: { ...post().headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-5.1", max_tokens: 32, messages: [{ role: "user", content: "Hi" }] }),
  });
  const result = await request();
  assert.equal(result.status, 402);
  assert.equal(result.headers.get("Retry-After"), null);
  assert.deepEqual(await result.clone().json(), {
    error: { code: "INVITE_UPSTREAM_BILLING", message: "The meeting model is unavailable." },
  });
  assert.equal(logs[0].status, 429);
  assert.equal(logs[0].code, "insufficient_quota");
  assert.equal(store.overview().paymentAlerts[0].provider, "openai");
  await assert.rejects(outbound(async () => result)(baseUrl + "/chat/completions", post(), "en"), {
    status: 402, code: "INVITE_UPSTREAM_BILLING", kind: "provider", message: /billing/i,
  });
  saveProviders([{ id: "trial", kind: "openrouter", baseUrl, inviteExpiresAt: "2099-12-31" }]);
  saveProviderKey("trial", token);
  await assert.rejects(chat({ model: "trial::gpt-5.1", system: "Test", user: "Hi" }), {
    status: 402, code: "INVITE_UPSTREAM_BILLING", kind: "provider", message: /计费/,
  });
  assert.equal(logs.length, 2);
  upstreamCode = "rate_limit_exceeded";
  const limited = await request();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "1");
  assert.equal((await limited.json()).error.code, undefined);
});

test("local chat never queues an automatic retry at the end of the invitation minute", async t => {
  let calls = 0;
  const server = await listenSafe(createServer((req, res) => {
    req.resume();
    calls++;
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
    res.end(JSON.stringify({ error: { code: "INVITE_RATE_LIMITED" } }));
  }));
  t.after(() => server.close());
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
  saveProviders([{ id: "trial", kind: "openrouter", baseUrl, inviteExpiresAt: "2099-12-31" }]);
  saveProviderKey("trial", other);
  await assert.rejects(chat({ model: "trial::fixture", system: "Test", user: "Hi" }), {
    status: 429, code: "INVITE_RATE_LIMITED", kind: "provider", retryAfterMs: 1000,
  });
  assert.equal(calls, 1);
});

test("PWA suppresses only the same gateway and invitation until the minute resets", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  let calls = 0;
  const send = outbound(async () => ++calls === 1
    ? Response.json({ error: { code: "INVITE_RATE_LIMITED", message: "private diagnostic" } }, { status: 429, headers: { "Retry-After": "45" } })
    : Response.json({}));
  await assert.rejects(send(gatewayUrl + "/audio/transcriptions", post(), "en"), {
    status: 429, kind: "provider", code: "INVITE_RATE_LIMITED", message: /minute.*45 seconds/,
  });
  t.mock.timers.tick(12_100);
  await assert.rejects(send(gatewayUrl + "/chat/completions", post(), "zh"), { message: /每分钟.*33 秒/ });
  assert.equal(calls, 1);
  await send(gatewayUrl + "/audio/transcriptions", post(other));
  await send("https://different.example/v1/audio/transcriptions", post());
  await send(gatewayUrl + "/invites/status", { headers: post().headers });
  assert.equal(calls, 4);
  t.mock.timers.tick(32_900);
  await send(gatewayUrl + "/audio/transcriptions", post());
  assert.equal(calls, 5);
});

test("PWA differentiates hard quota from generic 429 without inventing a minute cooldown", async () => {
  const batches = ["INVITE_SPEECH_QUOTA_EXHAUSTED", undefined, "INVITE_RATE_LIMITED"];
  const send = outbound(async () => Response.json({ error: { code: batches.shift(), retryAfterSeconds: 8 } }, { status: 429 }));
  const run = () => send(gatewayUrl + "/audio/transcriptions", post(), "en");
  await assert.rejects(run(), { kind: "config", message: /transcription quota/ });
  await assert.rejects(run(), { kind: "provider", message: /rate limit.*8 seconds/ });
  await assert.rejects(run(), { kind: "provider", message: /minute.*8 seconds/ });
  assert.equal(batches.length, 0);
});

test("local speech never retries explicit invitation quota or sends audio during the minute cooldown", async t => {
  let calls = 0;
  const server = await listenSafe(createServer((req, res) => {
    req.resume();
    const code = ++calls === 1 ? "INVITE_SPEECH_QUOTA_EXHAUSTED" : "INVITE_RATE_LIMITED";
    res.writeHead(429, { "Content-Type": "application/json", ...(calls === 1 ? {} : { "Retry-After": "45" }) });
    res.end(JSON.stringify({ error: { code } }));
  }));
  t.after(() => server.close());
  const provider = { id: "trial", key: token, inviteExpiresAt: "2099-12-31", baseUrl: "http://127.0.0.1:" + server.address().port + "/v1" };
  const run = () => transcribe(provider, "AA==", "fixture");
  await assert.rejects(run(), { kind: "config", code: "INVITE_SPEECH_QUOTA_EXHAUSTED" });
  for (let i = 0; i < 2; i++) await assert.rejects(run(), error => {
    assert.equal(error.kind, "provider");
    assert.equal(error.code, "INVITE_RATE_LIMITED");
    assert.match(toEnglish(error.message), /minute.*\d+ seconds/);
    return true;
  });
  assert.equal(calls, 2);
});
