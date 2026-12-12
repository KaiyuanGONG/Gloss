import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { listenSafe } from "./fixtures/loopback.mjs";
import { encodeWav } from "../src/lib/audio-segmenter.mjs";
import { continuationSources } from "../server/answer-continuation.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-ai-122-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "";
const { createApp } = await import("../server/app.mjs");
const { saveProviders, saveProviderKey, patchSettings, settings, publicConfig } = await import("../server/config.mjs");
const { inviteUsage } = await import("../server/redeem-invite.mjs");
const { rememberInviteStatus } = await import("../server/invite-status.mjs");
const { retrieve } = await import("../server/knowledge.mjs");
const { chat, captureChatRoute } = await import("../server/llm.mjs");
const nativeFetch = globalThis.fetch;
const server = await listenSafe(createApp());
const base = "http://127.0.0.1:" + server.address().port;
const invite = {
  id: "gloss-invite", name: "Gloss Invite", kind: "openrouter", baseUrl: "https://gateway.invalid/v1",
  defaults: { chat: "text", stt: "speech" }, caps: { text: true, vision: true, stt: true, embed: false },
  invite: { profile: "direct", sources: { chat: "gemini" }, deepChoices: [] },
  inviteExpiresAt: new Date(Date.now() + 600000).toISOString(),
};

test.beforeEach(() => {
  saveProviders([invite], { inviteService: invite.id, privacy: false });
  saveProviderKey(invite.id, "gls_" + "a".repeat(64));
});
test.after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

test("Local keyword retrieval and source validation preserve exact original evidence", async () => {
  const docs = [
    { id: "a", name: "North", text: " solarflare ".repeat(1000) },
    { id: "b", name: "South", text: " moonbeams ".repeat(1000) },
  ];
  const { hits, mode } = await retrieve(docs, "solarflare");
  assert.ok(hits.length && hits.every(hit => hit.docId === "a"));
  assert.deepEqual((await retrieve(docs, "irrelevantterm")).hits, []);
  const previous = { sources: hits, retrievalMode: mode };
  const restored = continuationSources(previous, docs);
  assert.deepEqual(restored.hits, hits.map(({ score, ...source }) => source));
  assert.equal(continuationSources(previous, docs.slice(1)), null);
  assert.equal(continuationSources(previous, [{ ...docs[0], text: "changed" }]), null);
  assert.deepEqual(continuationSources({ text: "older client" }, docs).hits, []);
});

test("Local requests compare credentials before sending even if the invitation id and model are reused", async t => {
  const outgoing = t.mock.method(globalThis, "fetch", async () => { throw Error("Unexpected request"); });
  const cfg = settings();
  assert.ok(cfg.qaModel);
  const checkRoute = captureChatRoute(cfg.qaModel, cfg);
  saveProviderKey(invite.id, "gls_" + "b".repeat(64));
  await assert.rejects(chat({ model: cfg.qaModel, checkRoute, user: "private meeting" }), { kind: "config" });
  assert.equal(outgoing.mock.callCount(), 0);
});

test("Local usage confirms extended leases, invalidates a revoked one, and respects privacy on refresh", async t => {
  const expiry = new Date(Date.now() + 3600000).toISOString();
  let revoked = false;
  const outgoing = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, invite.baseUrl + "/invites/status");
    return revoked ? Response.json({}, { status: 401 }) :
      Response.json({ expiresAt: expiry, remaining: { requests: 2, webSearches: 1 }, webSearch: true });
  });
  await inviteUsage(invite.id);
  assert.equal(publicConfig().providers[0].inviteExpiresAt, expiry);
  revoked = true;
  await inviteUsage(invite.id);
  assert.equal(publicConfig().available, false);
  assert.equal(publicConfig().providers[0].usable, false);
  assert.equal(publicConfig().search.usable, false);
  patchSettings({ privacy: true });
  await inviteUsage(invite.id);
  assert.equal(outgoing.mock.callCount(), 2);
  patchSettings({ privacy: false });
  revoked = false;
  await inviteUsage(invite.id);
  assert.equal(publicConfig().available, true);
});

test("A late local status result cannot replace a fresher redemption's search grant", async t => {
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", () => pending.promise);
  const checking = inviteUsage(invite.id);
  const renewed = { ...invite, inviteExpiresAt: new Date(Date.now() + 3600000).toISOString() };
  saveProviders([renewed], { inviteService: invite.id });
  rememberInviteStatus(renewed, "gls_" + "a".repeat(64), {
    webSearch: true, webSearchProvider: "tavily", remaining: { requests: 9, webSearches: 3 },
  });
  pending.resolve(Response.json({}, { status: 403 }));
  await checking;
  assert.equal(publicConfig().providers[0].inviteExpiresAt, renewed.inviteExpiresAt);
  assert.equal(publicConfig().search.usable, true);
});

test("Local speech HTTP preserves permanent quota vs temporary rate-limit signals and strips upstream details", async t => {
  let code = "INVITE_SPEECH_QUOTA_EXHAUSTED";
  const outgoing = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, invite.baseUrl + "/audio/transcriptions");
    const headers = code === "INVITE_RATE_LIMITED" ? { "Retry-After": "9" } : {};
    return Response.json({ error: { code, message: "private-provider-details" } }, { status: 429, headers });
  });
  const audioBase64 = Buffer.from(encodeWav(new Float32Array(24000), 16000)).toString("base64");
  const post = () => nativeFetch(base + "/api/transcribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audioBase64 }),
  });
  const quota = await post();
  const quotaBody = await quota.json();
  assert.equal(quota.status, 429, JSON.stringify(quotaBody));
  assert.equal(quotaBody.code, code);
  assert.equal(quotaBody.kind, "config");
  code = "INVITE_RATE_LIMITED";
  const limited = await post();
  const body = await limited.json();
  assert.equal(limited.status, 429, JSON.stringify(body));
  assert.equal(body.code, code);
  assert.equal(body.retryAfterMs, 9000);
  assert.equal(limited.headers.get("Retry-After"), "9");
  assert.doesNotMatch(JSON.stringify([quotaBody, body]), /private-provider-details/);
  assert.equal(outgoing.mock.callCount(), 2);
});
