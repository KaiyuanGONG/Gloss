import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { createInviteGateway, defaultInviteModels } from "../server/invite-gateway.mjs";
import { INVITE_MS, openInviteStore } from "../server/invite-store.mjs";
import { observeInviteSpend } from "../server/invite-usage.mjs";

test("Admins can issue a batch, measure invite usage, and extend the same grant once", async t => {
  const day = INVITE_MS / 7;
  let now = Date.parse("2026-12-01T10:00:00Z"), keyChecks = 0, rejectPayment = false;
  const store = openInviteStore(":memory:", { now: () => now });
  const auth = openAdminAuth(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    auth.close(); store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  server.on("request", createInviteGateway({
    store, upstreamKey: "fixture", admin: { auth, publicAddress: origin + "/v1" },
    async upstreamFetch(url) {
      if (url.endsWith("/key")) {
        keyChecks++;
        return Response.json({ data: { limit: 1, limit_remaining: 0.03 } });
      }
      if (rejectPayment) return Response.json({ error: { message: "fixture requires payment" } }, { status: 402 });
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"usage":{"co'));
        controller.enqueue(encoder.encode('st":0.000123}}\n\ndata: [DONE]\n\n'));
        controller.close();
      } }), { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  const request = (path, body, headers = {}) => fetch(origin + "/v1/" + path, {
    method: body === undefined ? "GET" : "POST", headers: { ...headers,
      ...(body === undefined ? {} : { Origin: origin, "Content-Type": "application/json" }),
    }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = await request("admin/api/login", { password: auth.issueLogin().code });
  const admin = { Cookie: login.headers.get("set-cookie").split(";", 1)[0] };
  const api = (path, body) => request("admin/api/" + path, body, admin);
  assert.equal((await request("admin/api/overview")).status, 401);
  const batch = { requestId: "00000000-0000-4000-8000-000000000001", label: "Demo cohort", count: 3 };
  assert.equal((await api("invitations", { ...batch, count: 21 })).status, 400);
  const created = await api("invitations", batch);
  assert.equal(created.status, 201);
  const { items } = await created.json();
  assert.equal(new Set(items.map(item => item.code)).size, 3);
  assert.deepEqual((await (await api("invitations", batch)).json()).items, items);
  const [first] = items;
  const token = "gls_" + "d".repeat(64), headers = { Authorization: "Bearer " + token };
  const redeemed = await request("invites/redeem", { code: first.code, token });
  assert.equal(Date.parse((await redeemed.json()).expiresAt), now + INVITE_MS);
  const chat = await request("chat/completions", { model: defaultInviteModels.chat, max_tokens: 32,
    messages: [{ role: "user", content: "synthetic" }], gloss_purpose: "answer" }, headers);
  assert.match(await chat.text(), /hello/);
  const results = await (await api("invitations?q=demo&status=active&profile=default")).json();
  assert.equal(results.items.length, 1);
  assert.equal(results.items[0].id, first.id);
  assert.equal(results.items[0].models.chat, defaultInviteModels.chat);
  assert.equal(results.items[0].usage.answers, 1);
  assert.equal(results.items[0].usage.reportedMicros, 123);
  assert.equal((await (await api("invitations?q=missing")).json()).items.length, 0);
  const overview = await (await api("overview")).json();
  assert.equal(overview.active, 1);
  assert.equal(overview.usage.reportedMicros, 123);
  assert.equal(overview.openrouter.remaining, 0.03);
  await api("overview");
  assert.equal(keyChecks, 1);

  const activated = now;
  now += INVITE_MS + day;
  assert.equal((await request("invites/status", undefined, headers)).status, 403);
  const path = "invitations/" + first.id + "/adjust";
  const addition = { requestId: "00000000-0000-4000-8000-000000000002", days: 2, answers: 5, speechMinutes: 10 };
  assert.equal((await api(path, addition)).status, 200);
  assert.equal((await api(path, addition)).status, 200);
  assert.equal((await api(path, { ...addition, answers: 6 })).status, 409);
  const status = await (await request("invites/status", undefined, headers)).json();
  assert.equal(Date.parse(status.expiresAt), now + 2 * day);
  assert.equal(status.remaining.answers, 64);
  assert.equal(status.remaining.speechMs, 130 * 60_000);
  const record = (await (await api("invitations?q=" + first.id)).json()).items[0];
  assert.equal(Date.parse(record.activatedAt), activated);
  assert.equal((await api("invitations/" + items[1].id + "/adjust", { ...addition, requestId: "00000000-0000-4000-8000-000000000003" })).status, 409);
  rejectPayment = true;
  assert.equal((await request("chat/completions", { model: defaultInviteModels.chat, max_tokens: 32,
    messages: [{ role: "user", content: "synthetic" }], gloss_purpose: "answer" }, headers)).status, 402);
  assert.equal((await (await api("overview")).json()).paymentAlerts[0].provider, "openrouter");
  await api("invitations/" + first.id + "/revoke", {});
  assert.equal((await api(path, { ...addition, requestId: "00000000-0000-4000-8000-000000000003" })).status, 409);
});

test("Direct model spend uses audio duration and usage metadata, while missing metadata stays unknown", () => {
  const entries = [];
  const record = (kind, micros) => entries.push({ kind, micros });
  const audio = observeInviteSpend({ provider: "openai", model: "gpt-transcribe" }, "json", 6000, record);
  audio.finish(true);
  const gemini = observeInviteSpend({ provider: "gemini", model: "gemini-3.5-flash-lite" }, "openai-sse", 0, record);
  gemini.push(new TextEncoder().encode('data: {"usage":{"prompt_tokens":100,"completion_tokens":8,"prompt_tokens_details":{"cached_tokens":20}}}\r\n\r\n'));
  gemini.finish(true);
  const claude = observeInviteSpend({ provider: "anthropic", model: "claude-sonnet-5-5" }, "anthropic-sse", 0, record);
  claude.anthropic({ type: "message_start", message: { usage: { input_tokens: 100, cache_read_input_tokens: 10, output_tokens: 1 } } });
  claude.anthropic({ type: "message_delta", usage: { output_tokens: 10 } });
  claude.finish(true);
  observeInviteSpend({ provider: "openrouter", model: "unknown" }, "json", 1000, record).finish(true);
  assert.deepEqual(entries, [450, 45, 301].map(micros => ({ kind: "estimated", micros })));
});
