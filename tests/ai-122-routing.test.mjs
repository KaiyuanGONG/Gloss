import test from "node:test";
import assert from "node:assert/strict";
import { createProviders } from "../src/web-runtime/providers.ts";
import { createMemoryStorage } from "../src/web-runtime/storage.ts";
import { createAiRoutes } from "../src/web-runtime/ai-routes.ts";

const gateway = "https://gateway.invalid/v1";
const grant = expires => ({
  expiresAt: new Date(expires).toISOString(),
  defaults: { chat: "trial-text", vision: "trial-vision", stt: "trial-speech", deep: "trial-deep" },
  remaining: { requests: 12, webSearches: 5 }, webSearch: true, webSearchProvider: "tavily",
});
const request = (path, method, data) => new Request("https://app.invalid" + path, {
  method, headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" }, body: JSON.stringify(data),
});

async function setup(fetch) {
  const db = createMemoryStorage();
  const providers = createProviders(db, { gateway, fetch });
  const send = async (path, method = "GET", data) =>
    (await providers.route(request(path, method, data), path.split("?")[0])).json();
  await send("/api/providers", "POST", {
    kind: "openai", name: "Personal", key: "synthetic-fake",
    baseUrl: "https://personal.invalid/v1", defaults: { chat: "own-model", stt: "own-stt" },
  });
  await send("/api/search", "PUT", { kind: "brave", key: "first-fake-abcd" });
  const { created: id } = await send("/api/invites/redeem", "POST", { invitation: "glinv_" + "a".repeat(32) });
  assert.equal((await providers.config()).inviteService, id);
  return {
    providers, db, send, id,
    configure: data => send("/api/config", "PUT", data),
    usage: () => send("/api/invites/usage?service=" + id),
  };
}

test("An account switch during query generation sends neither the query nor the answer to the new account", async () => {
  const calls = [];
  const { providers, db, configure } = await setup(async url => {
    if (url.endsWith("/redeem")) return Response.json(grant(Date.now() + 600000));
    calls.push(url);
    if (calls.length === 1) await configure({ inviteService: null });
    const packet = { choices: [{ delta: { content: "abstract query" }, finish_reason: "stop" }] };
    return new Response("data: " + JSON.stringify(packet) + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  const ai = createAiRoutes({ providers, db, documents: { sourceHits: async () => [] } });
  const response = await ai.route(request("/api/ask", "POST", {
    memory: [{ at: 1000, text: "Alpha topic", kind: "speech" }], question: "What are the rates?", web: true,
  }), "/api/ask");
  const stream = await response.text();
  assert.equal((await providers.config()).search.kind, "brave");
  assert.deepEqual(calls, [gateway + "/chat/completions"]);
  assert.match(stream, /search service changed/i);
  assert.match(stream, /AI service changed/i);
});

test("Even matching masked account keys do not authorize a queued search to change accounts", async () => {
  const calls = [];
  const { providers, send, configure } = await setup(async url => {
    if (url.endsWith("/redeem")) return Response.json(grant(Date.now() + 600000));
    calls.push(url);
    return Response.json({ results: [] });
  });
  await configure({ inviteService: null });
  const expected = await providers.config();
  await send("/api/search", "PUT", { kind: "brave", key: "second-fake-abcd" });
  assert.equal(expected.search.key, (await providers.config()).search.key);
  await assert.rejects(providers.search("question", {}, expected), { kind: "config" });
  assert.deepEqual(calls, []);
});

test("First-token stall cannot retry the meeting on the newly selected account", async () => {
  const calls = [];
  const { providers, configure } = await setup(async (url, init) => {
    if (url.endsWith("/redeem")) return Response.json(grant(Date.now() + 600000));
    calls.push(url);
    const stalled = new Promise((_, reject) =>
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    await configure({ inviteService: null });
    return stalled;
  });
  const chat = providers.chat("answer", [{ role: "user", content: "private meeting" }], { firstTokenMs: 100 });
  await assert.rejects(Array.fromAsync(chat), { kind: "config" });
  assert.deepEqual(calls, [gateway + "/chat/completions"]);
});

test("Invitation usage persists extension, handles revocation, and can revalidate an expired lease outside privacy mode", async () => {
  const start = Date.now();
  let expiry = start + 3600000;
  let revoked = false;
  let statusCalls = 0;
  const { providers, id, usage, configure, send } = await setup(async url => {
    if (url.endsWith("/redeem")) return Response.json(grant(start + 60000));
    assert.equal(url, gateway + "/invites/status");
    statusCalls++;
    return revoked ? Response.json({ error: { message: "revoked" } }, { status: 403 }) : Response.json(grant(expiry));
  });
  const lease = async () => (await providers.config()).providers.find(p => p.id === id);
  await usage();
  assert.equal(Date.parse((await lease()).inviteExpiresAt), expiry);
  revoked = true;
  await usage();
  assert.equal((await lease()).usable, false);
  assert.equal((await providers.config()).available, false);
  assert.equal((await send("/api/preflight")).ok, false);
  assert.equal((await providers.config()).search.usable, false);
  const disabledAt = (await lease()).inviteExpiresAt;
  assert.ok(Date.parse(disabledAt) >= start && Date.parse(disabledAt) <= Date.now());
  await usage();
  assert.equal((await lease()).inviteExpiresAt, disabledAt);
  revoked = false;
  expiry += 3600000;
  await configure({ privacy: true });
  await usage();
  assert.equal(statusCalls, 3);
  await configure({ privacy: false });
  await usage();
  assert.equal(statusCalls, 4);
  assert.equal(Date.parse((await lease()).inviteExpiresAt), expiry);
  assert.equal((await lease()).usable, true);
  assert.equal((await providers.config()).resolved.answer.model, "trial-text");
});

test("A late status response cannot expire the same invitation after it is redeemed again", async () => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let expires = Date.now() + 600000;
  const { providers, usage, send, id } = await setup(async url => {
    if (url.endsWith("/redeem")) return Response.json(grant(expires));
    started.resolve();
    return reply.promise;
  });
  const checking = usage();
  await started.promise;
  expires += 600000;
  await send("/api/invites/redeem", "POST", { invitation: "glinv_" + "a".repeat(32) });
  reply.resolve(Response.json({}, { status: 403 }));
  await checking;
  const current = await providers.config();
  assert.equal(Date.parse(current.providers.find(p => p.id === id).inviteExpiresAt), expires);
  assert.equal(current.available, true);
  assert.equal(current.search.usable, true);
});
