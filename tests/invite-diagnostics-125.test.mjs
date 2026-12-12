import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInviteDiagnostics } from "../server/invite-diagnostics.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";
import { listenSafe } from "./fixtures/loopback.mjs";

test("diagnostics survive restart, allow only safe fields, paginate identical times and expire", t => {
  const folder = mkdtempSync(join(tmpdir(), "gloss-diagnostics-"));
  const file = join(folder, "events.sqlite");
  let time = Date.UTC(2026, 11, 12, 22);
  let db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  const a = createInviteDiagnostics(db, () => time);
  const inviteId = randomBytes(12).toString("hex");
  const event = { inviteId, requestId: randomUUID(), reason: "secret", model: "sk-secret", provider: "openai",
    kind: "upstream", route: "translate", status: 429, retryAfterSec: "20", body: "secret" };
  a.record(event);
  a.record(event);
  for (let i = 0; i < 69; i++) a.record({ ...event, requestId: undefined, outcome: "recovered" });
  a.record({ kind: "gate", inviteId, reason: "INVITE_SPEECH_QUOTA_EXHAUSTED", status: 402 });
  db.close();
  db = new DatabaseSync(file);
  const b = createInviteDiagnostics(db, () => time);
  const stats = b.summary();
  assert.equal(stats.available, true);
  assert.deepEqual({ ...stats.today }, { failed: 2, recovered: 69, affected: 1 });
  assert.equal(stats.recent[0].status, 402);
  const first = b.list({ inviteId, route: "TRAN", provider: "Open", reason: "limit" });
  assert.equal(first.items.length, 50);
  assert.equal(first.items[0].retryAfterSec, 20);
  assert.equal(first.items[0].model, null);
  const second = b.list({ inviteId, route: "translate", before: first.nextCursor });
  assert.equal(second.items.length, 20);
  assert.equal(second.nextCursor, null);
  assert.equal(second.items.at(-1).requestId, event.requestId);
  assert.equal(b.list({ inviteId: "' OR 1=1 --" }).items.length, 0);
  assert.ok(!JSON.stringify([stats, first, second]).includes("secret"));
  time += 8 * 86400000;
  assert.equal(b.list().items.length, 0);
  assert.equal(b.summary().days.reduce((n, d) => n + d.requests, 0), 71);
  time += 24 * 86400000;
  assert.deepEqual(b.summary().days, []);
});

test("a missing diagnostic database never stops service or reports healthy", () => {
  const db = new DatabaseSync(":memory:");
  const diagnostics = createInviteDiagnostics(db);
  db.close();
  assert.doesNotThrow(() => diagnostics.record({ kind: "gate" }));
  assert.equal(diagnostics.summary().available, false);
  assert.equal(diagnostics.list().available, false);
});

test("real gateway correlates one recovered fallback and one empty translation without meeting data", async t => {
  const store = openInviteStore(":memory:");
  const models = { chat: "openai::primary,openrouter::example/backup", vision: "openai::primary,openrouter::example/backup",
    stt: "openai::gpt-transcribe" };
  const token = "gls_" + randomBytes(32).toString("hex");
  const invite = store.issue("secret", "direct", { models, limits: { requests: 100, answers: 10, deepAnswers: 2, speechMinutes: 10, webSearches: 1 } });
  store.redeem(invite.code, token, { directEnabled: true });
  let empty = false;
  const gateway = await listenSafe(createInviteGateway({
    store, upstreamKey: "fixture", upstreams: { openai: { key: "fixture" } }, directModels: models, logUpstreamError: () => {},
    upstreamFetch: async (_url, init) => {
      if (empty) return new Response("data: [DONE]\n\n");
      if (JSON.parse(init.body).model === "primary")
        return Response.json({ error: { message: "secret" } }, { status: 429, headers: { "Retry-After": "9" } });
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n');
    },
  }));
  t.after(async () => { gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); store.close(); });
  const send = async () => {
    const r = await fetch("http://127.0.0.1:" + gateway.address().port + "/v1/chat/completions", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "primary", gloss_purpose: "translate", max_tokens: 120, messages: [{ role: "user", content: "secret" }] }),
    });
    assert.equal(r.status, 200);
    await r.text();
    return r.headers.get("X-Gloss-Request-Id");
  };
  const id = await send();
  empty = true;
  await send();
  await new Promise(resolve => setImmediate(resolve));
  const result = store.diagnostics.list({ inviteId: invite.id });
  assert.equal(result.items.length, 2);
  const [failed, success] = result.items;
  assert.equal(success.attempts, 2);
  assert.equal(success.requestId, id);
  assert.equal(success.outcome, "recovered");
  assert.equal(success.status, 429);
  assert.equal(success.retryAfterSec, 9);
  assert.equal(failed.reason, "empty");
  assert.equal(failed.route, "translate");
  assert.ok(!JSON.stringify(result).includes("secret"));
});
