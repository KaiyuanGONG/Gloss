import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { directDeepSettings } from "../server/invite-deep-answer.mjs";
import { observeInviteSpend } from "../server/invite-usage.mjs";
import { refreshInviteDeep } from "../src/lib/invite-models.mjs";
import { listenSafe } from "./fixtures/loopback.mjs";

const retiredDirectDeep = ["anthropic::claude-sonnet-5-5", "anthropic::claude-haiku-5-5"];
const sol = "gpt-6.2-sol";
const astra = "gpt-6.3-astra";
const directModels = {
  chat: "gemini::gemini-3.5-flash-lite", vision: "gemini::gemini-3.5-flash-lite",
  stt: "openai::gpt-transcribe", deep: "openai::" + sol,
};
const limits = { requests: 40, answers: 4, deepAnswers: 5, speechMinutes: 10, webSearches: 0 };

test("direct retirement rotates only authorized historic deep IDs, without mutating grants or billing minutes as deep answers", async t => {
  const store = openInviteStore(":memory:");
  const historic = { ...directModels, deep: retiredDirectDeep[0] + ",openrouter::anthropic/claude-sonnet-5.5" };
  const previous = { models: historic, deepChoices: [historic.deep, retiredDirectDeep[1], "openai::gpt-5.4-mini"], limits };
  const lease = policy => {
    const token = "gls_" + randomBytes(32).toString("hex");
    const invitation = store.issue("isolated", "direct", policy);
    store.redeem(invitation.code, token, { directEnabled: true });
    return { token, id: invitation.id };
  };
  const old = lease(previous);
  const current = lease({ models: directModels, deepChoices: ["openai::" + astra], limits });
  const calls = [];
  const server = await listenSafe(createInviteGateway({
    store, directModels, retiredDirectDeep, directDeepChoices: ["openai::" + astra],
    upstreamKey: "test-router", upstreams: { openai: "test-openai", gemini: "test-gemini" },
    upstreamFetch: async (url, init) => {
      calls.push({ url, ...JSON.parse(init.body) });
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
  const headers = grant => ({ "Content-Type": "application/json", Authorization: "Bearer " + grant.token });
  const status = async grant => (await fetch(baseUrl + "/invites/status", { headers: headers(grant) })).json();
  const send = async (grant, model, purpose, extra = {}) => {
    const response = await fetch(baseUrl + "/chat/completions", {
      method: "POST", headers: headers(grant), body: JSON.stringify({
        model, gloss_purpose: purpose, max_tokens: 4000, messages: [{ role: "user", content: "Test" }], ...extra,
      }),
    });
    await response.text();
    return response;
  };
  const before = await status(old);
  assert.equal(before.defaults.deep, sol);
  assert.equal(before.sources.deep, "OpenAI");
  assert.deepEqual(before.deepChoices.map(choice => choice.model), [sol, "gpt-5.4-mini", astra]);
  assert.equal(before.defaults.chat, "gemini-3.5-flash-lite");
  assert.equal(before.defaults.stt, "gpt-transcribe");
  const legacyMinutes = await send(old, "claude-sonnet-5-5", "minutes", { reasoning: { effort: "low" } });
  assert.equal(legacyMinutes.status, 200);
  assert.equal(legacyMinutes.headers.get("x-gloss-model"), sol);
  assert.equal(calls[0].max_completion_tokens, 5024);
  assert.equal(calls[0].reasoning_effort, "low");
  assert.equal((await status(old)).remaining.deepAnswers, limits.deepAnswers);
  assert.equal((await send(old, "claude-haiku-5-5", "deep", { gloss_effort: "none", gloss_output_tokens: 300 })).status, 200);
  assert.equal(calls[1].reasoning_effort, "low");
  assert.equal(calls[1].max_completion_tokens, 2348);
  assert.equal((await send(old, "claude-sonnet-5-5", undefined)).status, 200);
  assert.equal((await send(old, astra, "deep", { gloss_effort: "high", gloss_output_tokens: 4096 })).status, 200);
  assert.equal(calls[3].max_completion_tokens, 8192);
  assert.equal(calls[3].model, astra);
  assert.equal((await status(old)).remaining.deepAnswers, limits.deepAnswers - 3);
  assert.equal((await send(old, "claude-haiku-5-5", "minutes")).status, 400);
  assert.equal((await send(old, "claude-sonnet-5-5", "translate")).status, 400);
  assert.equal((await send(old, "other-claude", "deep")).status, 400);
  assert.equal((await send(current, "claude-sonnet-5-5", "deep")).status, 400);
  assert.equal((await send(current, sol, "minutes", { gloss_output_tokens: 4000, gloss_effort: "low" })).status, 200);
  assert.equal((await status(current)).remaining.deepAnswers, limits.deepAnswers);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.url === "https://api.openai.com/v1/chat/completions" &&
    call.stream_options.include_usage && !("temperature" in call || "max_tokens" in call)));
  assert.deepEqual(store.listInvites({ includeUsage: true }).items.find(i => i.id === old.id).policy, previous);

  // Exercise the real Node client's invite request builder against the gateway.
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-direct-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.GLOSS_DATA_DIR = dir;
  const provider = {
    id: "lease", kind: "openrouter", baseUrl, inviteExpiresAt: before.expiresAt,
    defaults: { ...before.defaults, deep: "claude-sonnet-5-5" },
    invite: { profile: "direct", sources: { deep: "Anthropic" }, deepChoices: [{ model: "claude-sonnet-5-5", source: "Anthropic" }] },
  };
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
    version: 2, providers: [provider], inviteService: "lease", inviteDeepModel: "claude-sonnet-5-5",
  }));
  writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ providers: { lease: old.token } }));
  const { settings, verifyInviteStatus } = await import("../server/config.mjs");
  await verifyInviteStatus(provider, old.token, true);
  assert.equal(settings().deepModel, "lease::" + sol);
  assert.equal(settings().minutesModel, "lease::" + sol);
  assert.equal(settings().inviteDeepModel, "");
  const { chatStream } = await import("../server/openrouter.mjs");
  await chatStream({ provider: { ...provider, key: old.token }, model: sol, system: "Test", user: "Test",
    purpose: "minutes", effort: "low", maxTokens: 4000 });
  assert.equal(calls.at(-1).max_completion_tokens, 5024);
  assert.equal((await status(old)).remaining.deepAnswers, limits.deepAnswers - 3);
});

test("legacy minutes headroom is added once and keeps the gateway ceiling", () => {
  for (const [sent, expected] of [[4000, 5024], [6048, 6048], [65000, 8192]]) {
    assert.equal(directDeepSettings({ max_tokens: sent, reasoning: { effort: "low" } }, "minutes").max_tokens, expected);
  }
});

test("a direct Sol outage falls back to the same model through OpenRouter without spending a second deep use", async t => {
  const store = openInviteStore(":memory:");
  const models = { ...directModels, deep: "openai::" + sol + ",openrouter::openai/" + sol };
  const token = "gls_" + randomBytes(32).toString("hex");
  store.redeem(store.issue("isolated", "direct", { models, deepChoices: [models.deep], limits }).code, token, { directEnabled: true });
  const calls = [];
  const server = await listenSafe(createInviteGateway({
    store, directModels: models, upstreamKey: "test-router", upstreams: { openai: "test-openai", gemini: "test-gemini" },
    upstreamFetch: async (url, init) => {
      calls.push({ url, ...JSON.parse(init.body) });
      if (url.startsWith("https://api.openai.com/")) return Response.json({ error: {} }, { status: 503 });
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/v1/chat/completions", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ model: sol, gloss_purpose: "deep", gloss_effort: "none", gloss_output_tokens: 300,
      max_tokens: 300, temperature: 0, messages: [{ role: "user", content: "Test" }] }),
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /OK/);
  assert.equal(response.headers.get("x-gloss-upstream"), "openrouter");
  assert.equal(response.headers.get("x-gloss-model"), "openai/" + sol);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].max_completion_tokens, 2348);
  assert.equal(calls[1].max_tokens, 2348);
  assert.deepEqual(calls[1].reasoning, { effort: "low", exclude: true });
  assert.ok(calls.every(call => !("temperature" in call)));
  assert.equal(store.remaining(token).deepAnswers, limits.deepAnswers - 1);
});

test("invalid or private status cannot replace the persisted direct model", () => {
  const provider = { inviteExpiresAt: "2099-01-01", defaults: { deep: "unchanged" }, invite: { profile: "direct" } };
  const grant = { profile: "direct", defaults: { deep: sol }, deepChoices: [{ model: sol, source: "OpenAI" }] };
  assert.equal(refreshInviteDeep({ privacy: true }, provider, grant), false);
  for (const patch of [{ profile: "mainland" }, { deepChoices: [] }, { deepChoices: [null] },
    { defaults: { deep: "bad model" } }, { deepChoices: [...grant.deepChoices, ...grant.deepChoices] }])
    assert.equal(refreshInviteDeep({}, provider, { ...grant, ...patch }), false);
  assert.equal(provider.defaults.deep, "unchanged");
});

test("Sol and Astra usage includes cached tokens in gateway estimates", () => {
  for (const [model, cost] of [[sol, 2050], [astra, 8200]]) {
    const entries = [];
    const observer = observeInviteSpend({ provider: "openai", model }, "openai-sse", 0, (...args) => entries.push(args));
    observer.push(new TextEncoder().encode('data: {"usage":{"prompt_tokens":1000,"prompt_tokens_details":{"cached_tokens":500},"completion_tokens":100}}\n\n'));
    observer.finish(true);
    assert.deepEqual(entries, [["estimated", cost]]);
  }
});
