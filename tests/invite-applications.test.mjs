import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { listenSafe } from "./fixtures/loopback.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

const publicAddress = "https://try.meetgloss.test";
const publicOrigin = new URL(publicAddress).origin;
const sender = "trial@meetgloss.test";
const applicant = "friend@example.test";
const signingKey = "a".repeat(64);

async function fixture(t, { failOnce = false, failAllMail = false, applyOrigins, shareAddress = publicAddress, file = ":memory:", now, statusFor, beforeMail, douyinUrl, xiaohongshuUrl, upstreamFetch, search } = {}) {
  const store = openInviteStore(file, { now });
  const auth = openAdminAuth(":memory:");
  const server = await listenSafe(createServer());
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    auth.close();
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const outbox = [];
  const statusLookups = [];
  const resendFetch = async (url, options) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Bearer resend-fixture");
    if (options.method === "GET") {
      assert.match(url, /^https:\/\/api\.resend\.com\/emails\/message-\d+$/);
      const mailId = url.split("/").at(-1);
      statusLookups.push(mailId);
      return statusFor?.(mailId) ?? Response.json({ last_event: "sent" });
    }
    assert.equal(url, "https://api.resend.com/emails");
    const body = JSON.parse(options.body);
    outbox.push({ key: headers.get("idempotency-key"), ...body });
    await beforeMail?.(outbox.at(-1));
    if (failAllMail || (failOnce && body.to.includes(applicant))) {
      failOnce = false;
      return Response.json({ message: "fixture temporarily unavailable" }, { status: 503 });
    }
    return Response.json({ id: "message-" + outbox.length });
  };
  server.on("request", createInviteGateway({
    store, upstreamKey: "fixture-model", mainlandEnabled: true, upstreamFetch, search,
    admin: { auth, publicAddress: origin + "/v1" },
    applications: { publicAddress: shareAddress, sender, signingKey, resendKey: "resend-fixture", fetch: resendFetch, applyOrigins, douyinUrl, xiaohongshuUrl },
  }));
  let cookie = "";
  const request = (path, body, { from = origin, signedIn = true } = {}) =>
    fetch(origin + path, { method: body === undefined ? "GET" : "POST", headers: {
      ...(signedIn && cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { Origin: from, "Content-Type": "application/json" }),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const api = "/v1/admin/api";
  return {
    origin, request, outbox, statusLookups, store,
    apply: (email = applicant, region = "mainland", note) => request("/v1/invites/apply", { email, region, ...(note !== undefined ? { note } : {}) }, { from: publicOrigin }),
    async login() {
      const response = await request(api + "/login", { password: auth.issueLogin().code });
      assert.equal(response.status, 200);
      cookie = response.headers.get("set-cookie").split(";", 1)[0];
    },
    async applications() {
      const response = await request(api + "/applications");
      assert.equal(response.status, 200);
      return (await response.json()).items;
    },
    approve: (id, profile = "mainland", options) => request(api + "/applications/" + id + "/approve", { profile }, options),
    action: (id, action, body = {}, options) => request(`${api}/applications/${id}/${action}`, body, options),
    sync: () => request(api + "/applications/mail-status", {}),
  };
}

test("mainland applications require an explicit region check before changing service", async t => {
  const app = await fixture(t);
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [pending] = await app.applications();
  const before = app.outbox.length;
  for (const regionOverride of [undefined, "true", false]) {
    const result = await app.action(pending.id, "approve", { profile: "default", regionOverride });
    assert.equal(result.status, 409);
  }
  assert.equal(app.outbox.length, before);
  assert.equal((await app.applications())[0].status, "pending");
  assert.equal((await app.action(pending.id, "approve", { profile: "default", regionOverride: true })).status, 200);
  assert.equal(app.outbox.length, before + 1);
});

test("An email application waits for review and sends one notification to the forwarding address", async t => {
  const app = await fixture(t);
  assert.match(await (await app.request("/")).text(), /id="apply-trial"/);
  assert.match(await (await app.request("/v1/admin")).text(), /试用申请/);
  assert.equal((await app.request("/v1/admin/api/applications")).status, 401);
  assert.equal((await app.request("/v1/invites/apply", { email: applicant, region: "other" }, { from: "https://elsewhere.test" })).status, 403);
  assert.equal((await app.apply("invalid\r\n@example.test")).status, 400);
  assert.equal((await app.apply(applicant, "invalid-region")).status, 400);
  assert.equal((await app.apply()).status, 202);
  assert.equal((await app.apply("FRIEND@EXAMPLE.TEST")).status, 202);
  assert.deepEqual(app.store.listInvites().items, []);
  assert.equal(app.outbox.length, 1);
  assert.deepEqual(app.outbox[0].to, [sender]);
  assert.match(app.outbox[0].text, /friend@example\.test/);
  await app.login();
  const applications = await app.applications();
  assert.equal(applications.length, 1);
  assert.deepEqual({ email: applications[0].email, region: applications[0].region, status: applications[0].status },
    { email: applicant, region: "mainland", status: "pending" });
});

test("A source shares an intake allowance across origins, with room for other applicants", async t => {
  let time = Date.now();
  const app = await fixture(t, {
    now: () => time,
    douyinUrl: "https://www.douyin.com/user/demo",
    xiaohongshuUrl: "https://xhslink.cn/o/demo",
  });
  const apply = (source, email) => fetch(app.origin + "/v1/invites/apply", {
    method: "POST", headers: { Origin: publicOrigin, "Content-Type": "application/json", "X-Forwarded-For": source },
    body: JSON.stringify({ email, region: "other", language: "en" }),
  });
  const uri = (await (await app.request("/")).text());
  assert.match(uri, /id="apply-privacy"[^>]+href="https:\/\/meetgloss\.com\/privacy"/);
  for (let i = 0; i < 5; i++) assert.equal((await apply("192.0.2.1", `one-${i}@example.test`)).status, 202);
  assert.equal((await apply("192.0.2.1", "one-0@example.test")).status, 202);
  assert.equal((await apply("192.0.2.1", "another@example.test")).status, 429);
  assert.equal((await apply("192.0.2.2", "another@example.test")).status, 202);
  await app.login();
  const { id } = (await app.applications()).find(item => item.email === "another@example.test");
  assert.equal((await app.approve(id)).status, 200);
  assert.match(app.outbox.at(-1).subject, /7-day Gloss trial/);
  assert.match(app.outbox.at(-1).text, /first activation/);
  assert.match(app.outbox.at(-1).text, /https:\/\/www\.douyin\.com\/user\/demo/);
  assert.match(app.outbox.at(-1).html, /href="https:\/\/xhslink\.cn\/o\/demo"/);
  assert.equal((await app.action(id, "reject")).status, 409);
  time += 86_400_001;
  assert.equal((await apply("192.0.2.1", "later@example.test")).status, 202);
});

test("Application pagination counts the entire queue and pending rejection removes only the chosen record", async t => {
  let time = Date.now();
  const app = await fixture(t, {
    now: () => time,
    douyinUrl: "https://www.douyin.com/user/demo",
    xiaohongshuUrl: "https://xhslink.cn/o/demo",
  });
  for (let i = 0; i < 57; i++) {
    if (i === 35) time += 86_400_001;
    app.store.applyForTrial(`reader-${i}@example.test`, "other");
  }
  await app.login();
  const route = "/v1/admin/api/applications";
  const first = await (await app.request(route)).json();
  const next = await (await app.request(route + "?before=" + first.nextCursor)).json();
  assert.deepEqual([first.total, first.waiting, first.items.length, next.total, next.items.length, next.nextCursor], [57, 57, 50, 57, 7, null]);
  assert.equal(new Set([...first.items, ...next.items].map(i => i.id)).size, 57);
  const { id } = next.items[0];
  assert.equal((await app.action(id, "reject", {}, { signedIn: false })).status, 401);
  assert.equal((await app.action(id, "reject")).status, 200);
  assert.equal((await app.action(id, "reject")).status, 200);
  assert.equal((await app.approve(id)).status, 404);
  assert.equal((await (await app.request(route)).json()).waiting, 56);
});

test("A receipt for mail still in flight reports an invitation deleted by a second administrator", async t => {
  const started = Promise.withResolvers(), complete = Promise.withResolvers();
  const app = await fixture(t, { beforeMail: async mail => {
    if (mail.key.startsWith("invite-resend/")) { started.resolve(); await complete.promise; }
  } });
  await app.apply();
  await app.login();
  const [{ id }] = await app.applications();
  await app.approve(id);
  const [{ inviteId }] = await app.applications();
  const resend = app.action(id, "resend", { requestId: randomUUID() });
  try {
    await started.promise;
    const route = "/v1/admin/api/invitations/" + inviteId;
    assert.equal((await app.request(route + "/revoke", {})).status, 200);
    assert.equal((await app.request(route + "/delete", {})).status, 200);
  } finally { complete.resolve(); }
  const receipt = await resend;
  assert.equal(receipt.status, 409);
  assert.match((await receipt.json()).error.message, /收件人链接已失效/);
  assert.deepEqual(await app.applications(), []);
});

test("Resend delivery refresh waits for Retry-After before its next probe", async t => {
  let lookups = 0;
  const app = await fixture(t, { statusFor: () => ++lookups === 1
    ? new Response("", { status: 429, headers: { "Retry-After": "30" } })
    : Response.json({ last_event: "delivered" }) });
  await app.apply();
  await app.login();
  const [{ id }] = await app.applications();
  await app.approve(id);
  assert.equal((await (await app.sync()).json()).unavailable, true);
  assert.equal((await (await app.sync()).json()).unavailable, true);
  assert.equal(lookups, 1);
  const later = Date.now() + 31_000;
  t.mock.method(Date, "now", () => later);
  assert.equal((await (await app.sync()).json()).items[0].mailStatus, "delivered");
  assert.equal(lookups, 2);
});

test("Retrying approval sends the original branded seven-day invite and keeps the selected route", async t => {
  const app = await fixture(t, { failOnce: true });
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [pending] = await app.applications();
  assert.equal((await app.approve(pending.id, "mainland", { signedIn: false })).status, 401);
  assert.equal((await app.approve(pending.id, "mainland", { from: publicOrigin })).status, 403);
  assert.equal((await app.approve(pending.id)).status, 502);
  const [firstInvite] = app.store.listInvites().items;
  assert.equal(firstInvite.label, applicant);
  assert.equal(firstInvite.profile, "mainland");
  assert.equal(firstInvite.status, "pending");
  assert.equal((await app.applications())[0].status, "send_failed");
  assert.equal((await app.approve(pending.id, "default")).status, 409);
  assert.equal((await app.approve(pending.id)).status, 200);
  assert.equal((await app.approve(pending.id)).status, 200);
  const [sent] = await app.applications();
  assert.equal(sent.status, "sent");
  assert.equal(sent.inviteId, firstInvite.id);
  assert.equal(sent.inviteLabel, applicant);
  assert.equal(sent.inviteStatus, "pending");
  assert.equal(sent.mailId, "message-3");
  assert.deepEqual(app.store.listInvites().items.map(i => i.id), [firstInvite.id]);

  const deliveries = app.outbox.filter(email => email.to.includes(applicant));
  assert.equal(deliveries.length, 2);
  assert.deepEqual(deliveries[0], deliveries[1]);
  assert.ok(deliveries[0].key);
  assert.equal(deliveries[0].from, "Gloss <" + sender + ">");
  assert.equal(deliveries[0].reply_to, sender);
  assert.match(deliveries[0].subject, /申请的 7 天免费体验/);
  assert.match(deliveries[0].html, /<a href="https:\/\/try\.meetgloss\.test\/#invite=glinv_[a-f0-9]{32}"[^>]*>打开 Gloss 开始体验<\/a>/);
  assert.match(deliveries[0].html, /<span[^>]*>https:\/\/try\.meetgloss\.test\/#invite=glinv_[a-f0-9]{32}<\/span>/);
  assert.doesNotMatch(deliveries[0].html, /<img\b|<script\b/i);
  for (const part of [deliveries[0].text, deliveries[0].html]) {
    assert.match(part, /meetgloss\.com/);
    assert.match(part, /首次激活起计 7 天.*Windows 桌面版/);
    assert.match(part, /如非本人申请.*直接回复本邮件/);
  }
  const code = deliveries[0].text.match(/https:\/\/try\.meetgloss\.test\/#invite=(glinv_[a-f0-9]{32})/)?.[1];
  assert.ok(code);
  const response = await app.request("/v1/invites/redeem", { code, token: "gls_" + "d".repeat(64) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profile, "mainland");
  const invitation = app.store.listInvites().items[0];
  assert.equal(Date.parse(invitation.expiresAt) - Date.parse(invitation.activatedAt), 7 * 86400_000);
  assert.equal((await app.applications())[0].inviteStatus, "active");
});

test("Approval still sends a redeemable link when the legacy /v1 share address is configured", async t => {
  const app = await fixture(t, { shareAddress: publicAddress + "/v1" });
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [pending] = await app.applications();
  assert.equal((await app.approve(pending.id)).status, 200);
  const delivery = app.outbox.find(email => email.to.includes(applicant));
  const code = delivery?.text.match(/https:\/\/try\.meetgloss\.test\/v1#invite=(glinv_[a-f0-9]{32})/)?.[1];
  assert.ok(code);
  assert.equal((await app.request("/v1/invites/redeem", { code, token: "gls_" + "e".repeat(64) })).status, 200);
});

test("First approval customizes the recorded invitation and retries preserve its grant", async t => {
  const app = await fixture(t);
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [{ id }] = await app.applications();
  const limits = { speechMinutes: 45, answers: 25, deepAnswers: 0, webSearches: 3, requests: 90, budgetCents: 21 };
  for (const body of [
    { profile: "mainland", label: "a".repeat(81) },
    { profile: "mainland", limits: { budgetCents: 1001 } },
    { profile: "default", limits: { budgetCents: 8 } },
    { profile: "mainland", limits: { requests: 0 } },
    { profile: "mainland", limits: { requests: 100_001 } },
  ]) assert.equal((await app.action(id, "approve", body)).status, 400);
  assert.equal((await app.action(id, "link")).status, 409);
  assert.equal((await app.action(id, "resend", { requestId: randomUUID() })).status, 409);
  assert.equal((await app.action(id, "approve", { profile: "mainland", label: "  新客户  ", limits })).status, 200);
  assert.equal((await app.action(id, "approve", { profile: "mainland", label: "第二次备注", limits: { answers: 10 } })).status, 200);
  const [item] = await app.applications();
  const response = await app.request("/v1/admin/api/invitations/" + item.inviteId);
  assert.equal(response.status, 200);
  const invite = await response.json();
  const { budgetCents, ...quotas } = limits;
  assert.equal(item.inviteLabel, "新客户");
  assert.equal(invite.label, item.inviteLabel);
  assert.equal(invite.budgetMicros, budgetCents * 10_000);
  assert.deepEqual(invite.limits, quotas);
  assert.equal(app.outbox.filter(email => email.to.includes(applicant)).length, 1);
});

test("Copy and resend keep the original link and superseded resend retries keep the latest mail", async t => {
  let time = Date.now();
  const app = await fixture(t, { now: () => time, failOnce: true });
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [{ id }] = await app.applications();
  assert.equal((await app.approve(id)).status, 502);
  assert.equal((await app.action(id, "link", {}, { signedIn: false })).status, 401);
  assert.equal((await app.action(id, "resend", { requestId: randomUUID() }, { from: publicOrigin })).status, 403);
  const { invitation } = await (await app.action(id, "link")).json();
  const [failed] = await app.applications();
  assert.equal(failed.status, "send_failed");
  assert.equal(failed.mailId, null);
  const oldResend = randomUUID();
  assert.equal((await app.action(id, "resend", { requestId: oldResend })).status, 200);
  const [firstSent] = await app.applications();
  assert.equal(firstSent.status, "sent");
  assert.equal(firstSent.sentAt, new Date(time).toISOString());
  assert.equal(firstSent.mailId, "message-3");
  time += 60_000;
  const latestResend = randomUUID();
  assert.equal((await app.action(id, "resend", { requestId: latestResend })).status, 200);
  assert.equal((await app.action(id, "resend", { requestId: oldResend })).status, 200);
  const [latest] = await app.applications();
  assert.equal(latest.mailId, "message-4");
  assert.equal(latest.sentAt, new Date(time).toISOString());
  assert.equal(latest.inviteId, failed.inviteId);
  const deliveries = app.outbox.filter(email => email.to.includes(applicant));
  assert.deepEqual(deliveries.map(email => email.key), [
    `invite-approval/${id}`, `invite-resend/${id}/${oldResend}`, `invite-resend/${id}/${latestResend}`,
  ]);
  for (const delivery of deliveries) assert.ok(delivery.text.includes(invitation));
  assert.equal((await app.request(`/v1/admin/api/invitations/${latest.inviteId}/revoke`, {})).status, 200);
  const [closed] = await app.applications();
  assert.equal(closed.inviteStatus, "revoked");
  assert.equal((await app.action(id, "link")).status, 409);
  assert.equal((await app.action(id, "resend", { requestId: randomUUID() })).status, 409);
  assert.equal((await app.request(`/v1/admin/api/invitations/${latest.inviteId}/delete`, {})).status, 200);
  assert.deepEqual(await app.applications(), []);
  assert.equal((await app.action(id, "link")).status, 404);
  assert.equal((await app.apply()).status, 202);
  assert.notEqual((await app.applications())[0].id, id);
});

test("Delivery refresh caches final Resend events and degrades quietly for a sending-only key", async t => {
  const app = await fixture(t, { statusFor: (id) => id === "message-6"
    ? Response.json({ message: "fixture private message" }, { status: 403 })
    : Response.json({ last_event: id === "message-2" ? "delivered" : "bounced" }) });
  await app.login();
  async function sendApplication(email) {
    assert.equal((await app.apply(email)).status, 202);
    const { id } = (await app.applications()).find(row => row.email === email);
    assert.equal((await app.approve(id)).status, 200);
  }
  const states = (items) => Object.fromEntries(items.map(({ mailId, mailStatus }) => [mailId, mailStatus]));
  await sendApplication(applicant);
  await sendApplication("bounce@example.test");
  assert.deepEqual(states(await app.applications()), { "message-2": "sent", "message-4": "sent" });
  const synced = await (await app.sync()).json();
  assert.equal(synced.sendingOnly, false);
  assert.equal(synced.unavailable, false);
  assert.deepEqual(states(synced.items), { "message-2": "delivered", "message-4": "bounced" });
  assert.deepEqual(states(await app.applications()), states(synced.items));
  await sendApplication("limited@example.test");
  const limitedResponse = await app.sync();
  assert.equal(limitedResponse.status, 200);
  const payload = await limitedResponse.text();
  assert.doesNotMatch(payload, /fixture private message|resend-fixture/);
  const limited = JSON.parse(payload);
  assert.equal(limited.sendingOnly, true);
  assert.equal(limited.unavailable, false);
  assert.deepEqual(states(limited.items), { ...states(synced.items), "message-6": "sent" });
  assert.equal((await (await app.sync()).json()).sendingOnly, true);
  assert.deepEqual([...app.statusLookups].sort(), ["message-2", "message-4", "message-6"]);
});

test("An in-flight delivery lookup cannot overwrite the status of a newly resent email", { timeout: 10_000 }, async t => {
  const started = Promise.withResolvers();
  const oldDelivery = Promise.withResolvers();
  const app = await fixture(t, { statusFor: () => { started.resolve(); return oldDelivery.promise; } });
  assert.equal((await app.apply()).status, 202);
  await app.login();
  const [{ id }] = await app.applications();
  assert.equal((await app.approve(id)).status, 200);
  const sync = app.sync();
  try {
    await started.promise;
    assert.equal((await app.action(id, "resend", { requestId: randomUUID() })).status, 200);
  } finally { oldDelivery.resolve(Response.json({ last_event: "bounced" })); }
  const { items: [item] } = await (await sync).json();
  assert.equal(item.mailId, "message-3");
  assert.equal(item.mailStatus, "sent");
});

test("Migration keeps an existing application, its original link and sent date readable", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-applications-migration-"));
  const file = path.join(dir, "access.sqlite");
  const id = "1".repeat(24), inviteId = "2".repeat(24), time = Date.now();
  const code = "glinv_" + createHmac("sha256", Buffer.from(signingKey, "hex"))
    .update("gloss-trial-application:" + id).digest("hex").slice(0, 32);
  try {
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec(`CREATE TABLE invitations (
        id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, token_hash TEXT UNIQUE,
        expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0, minute INTEGER, minute_requests INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL DEFAULT '', issued_at INTEGER
      ); CREATE TABLE invite_applications (
        id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, region TEXT NOT NULL, requested_at INTEGER NOT NULL,
        invite_id TEXT UNIQUE REFERENCES invitations(id), sent_at INTEGER
      )`);
      legacy.prepare("INSERT INTO invitations (id,code_hash,label,issued_at) VALUES (?,?,?,?)")
        .run(inviteId, createHash("sha256").update(code).digest("hex"), "旧备注", time);
      legacy.prepare("INSERT INTO invite_applications VALUES (?,?,?,?,?,?)").run(id, applicant, "other", time, inviteId, time);
    } finally { legacy.close(); }
    // Close the upgraded store before removing its directory.
    try {
      await t.test("upgraded admin routes", async child => {
        const app = await fixture(child, { file });
        await app.login();
        const [item] = await app.applications();
        assert.deepEqual([item.id, item.inviteId, item.inviteLabel, item.status, item.inviteStatus, item.mailId, item.mailStatus, item.sentAt, item.note],
          [id, inviteId, "旧备注", "sent", "pending", null, null, new Date(time).toISOString(), ""]);
        assert.deepEqual(await (await app.action(id, "link")).json(), { invitation: `${publicAddress}/#invite=${code}` });
        assert.equal((await app.action(id, "resend", { requestId: randomUUID() })).status, 200);
        assert.equal((await app.applications())[0].mailId, "message-1");
      });
    } finally {
      const reopened = openInviteStore(file);
      try { assert.equal(reopened.listApplications()[0].mailId, "message-1"); } finally { reopened.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("The product site posts applications across origins; other sites still cannot", async t => {
  const site = "https://meetgloss.test";
  const app = await fixture(t, { applyOrigins: [site + "/"] });
  const ask = (from) => fetch(app.origin + "/v1/invites/apply", { method: "OPTIONS", headers: {
    Origin: from, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type",
  } });
  const preflight = await ask(site);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), site);
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/i);
  assert.equal(preflight.headers.get("access-control-allow-methods"), "POST");
  const elsewhere = await ask("https://elsewhere.test");
  assert.equal(elsewhere.status, 403);
  assert.equal(elsewhere.headers.get("access-control-allow-origin"), null);

  const accepted = await app.request("/v1/invites/apply", { email: applicant, region: "other" }, { from: site });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.headers.get("access-control-allow-origin"), site);
  const refused = await app.request("/v1/invites/apply", { email: "not-an-address", region: "other" }, { from: site });
  assert.equal(refused.status, 400);
  assert.equal(refused.headers.get("access-control-allow-origin"), site, "the site can read why it was refused");
  // The trial page posts from its own origin and gets no CORS headers.
  const own = await app.apply("second@example.test");
  assert.equal(own.status, 202);
  assert.equal(own.headers.get("access-control-allow-origin"), null);
  assert.equal(app.outbox.length, 2);
  await own.body?.cancel();

  for (const bad of ["https://meetgloss.test/apply", "http://meetgloss.test", "meetgloss.test"]) {
    const store = openInviteStore(":memory:"), auth = openAdminAuth(":memory:");
    try {
      assert.throws(() => createInviteGateway({
        store, upstreamKey: "fixture-model", admin: { auth, publicAddress: "http://127.0.0.1:9/v1" },
        applications: { publicAddress, sender, signingKey: "a".repeat(64), resendKey: "resend-fixture", applyOrigins: [bad] },
      }), /GLOSS_INVITE_APPLY_ORIGINS/, bad);
    } finally { auth.close(); store.close(); }
  }
});

test("Applications accept optional UTF-8 notes up to 500 chars, escape HTML in notifications, and approve up to 100,000 requests / $10", async t => {
  const app = await fixture(t);
  assert.equal((await app.apply("too-long@example.test", "other", "测".repeat(501))).status, 400);
  assert.equal((await app.apply("bad-type@example.test", "other", 123)).status, 400);
  const longNote = "测".repeat(500);
  assert.equal((await app.apply("full-cjk@example.test", "mainland", `  ${longNote}  `)).status, 202);
  const htmlNote = '用于面试 <script>alert("xss")</script> & 汇报';
  assert.equal((await app.apply("html-note@example.test", "mainland", htmlNote)).status, 202);

  assert.equal(app.outbox.length, 2);
  assert.match(app.outbox[1].text, /用于面试 <script>alert\("xss"\)<\/script> & 汇报/);
  assert.doesNotMatch(app.outbox[1].html, /<script>/i);
  assert.match(app.outbox[1].html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt; &amp; 汇报/);

  await app.login();
  const list = await app.applications();
  const longApp = list.find(item => item.email === "full-cjk@example.test");
  const htmlApp = list.find(item => item.email === "html-note@example.test");
  assert.equal(longApp.note, longNote);
  assert.equal(htmlApp.note, htmlNote);

  const highLimits = { speechMinutes: 1000, answers: 500, deepAnswers: 50, webSearches: 100, requests: 100_000, budgetCents: 1_000 };
  assert.equal((await app.action(longApp.id, "approve", { profile: "mainland", limits: highLimits })).status, 200);
  const [approved] = (await app.applications()).filter(item => item.id === longApp.id);
  const invite = await (await app.request("/v1/admin/api/invitations/" + approved.inviteId)).json();
  assert.equal(invite.limits.requests, 100_000);
  assert.equal(invite.budgetMicros, 10_000_000);
});

function silentWavBase64(seconds = 6, sampleRate = 8000) {
  const dataBytes = sampleRate * 2 * seconds;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf.toString("base64");
}

test("80% quota alert mails trial sender once per invite metric without applicant PII or quota edits, survives restarts, and cascades on delete", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-quota-alert-"));
  const file = path.join(dir, "access.sqlite");
  try {
    const fakeUpstream = async (url) => {
      const href = String(url);
      if (href.endsWith("/models")) {
        return Response.json({
          data: [
            { id: "qwen/qwen3.6-flash", pricing: { prompt: "0.000001", completion: "0.000001" } },
            { id: "qwen/qwen3.6-plus", pricing: { prompt: "0.000002", completion: "0.000002" } },
            { id: "qwen/qwen3-asr-0.6b", pricing: { prompt: "0.000001", completion: "0.000001" } },
          ],
        });
      }
      if (href.includes("/audio/transcriptions")) return Response.json({ text: "ok" });
      if (href.includes("/chat/completions")) {
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({ results: [{ title: "Result", url: "https://example.test", content: "snippet" }] });
    };

    const secretEmail = "private-person@secret.test";
    const secretNote = "机密申请人备注-张小明";
    let inviteId = "";
    let chatModel = "";
    const token = "gls_" + "9".repeat(64);

    await t.test("triggers once per metric without PII and ignores quota top-ups", async st => {
      const app = await fixture(st, { file, upstreamFetch: fakeUpstream, search: { kind: "searxng", baseUrl: "http://127.0.0.1:9" } });
      assert.equal((await app.apply(secretEmail, "other", secretNote)).status, 202);
      await app.login();
      const [pendingApp] = await app.applications();
      const initialLimits = { speechMinutes: 1, answers: 5, deepAnswers: 5, webSearches: 5, requests: 100 };
      assert.equal((await app.action(pendingApp.id, "approve", { profile: "default", label: "张小明 / " + secretEmail, limits: initialLimits })).status, 200);
      const [approvedApp] = await app.applications();
      inviteId = approvedApp.inviteId;
      const { invitation: appLink } = await (await app.action(approvedApp.id, "link")).json();
      const code = new URL(appLink).hash.replace(/^#invite=/, "");
      const redeemed = await (await app.request("/v1/invites/redeem", { code, token }, { signedIn: false })).json();
      chatModel = redeemed.defaults.chat;
      const sttModel = redeemed.defaults.stt;

      const waitAlerts = async (expectedCount) => {
        for (let i = 0; i < 40; i++) {
          if (app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/")).length >= expectedCount) return;
          await new Promise(r => setTimeout(r, 25));
        }
      };
      const chat = async (extra = {}) => {
        const res = await fetch(app.origin + "/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ model: chatModel, messages: [{ role: "user", content: "hi" }], max_tokens: 16, ...extra }),
        });
        await res.text();
        return res;
      };

      // 3/5 answers = 60% -> no quota alert yet
      for (let i = 0; i < 3; i++) assert.equal((await chat()).status, 200);
      await new Promise(r => setTimeout(r, 60));
      assert.equal(app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/")).length, 0);

      // 4/5 answers = 80% -> sends exactly one alert to sender without any PII
      assert.equal((await chat()).status, 200);
      await waitAlerts(1);
      const firstAlerts = app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/"));
      assert.equal(firstAlerts.length, 1);
      assert.deepEqual(firstAlerts[0].to, [sender]);
      assert.equal(firstAlerts[0].key, `invite-quota-alert/${inviteId}/answers`);
      const mailBlob = JSON.stringify(firstAlerts[0]);
      assert.match(firstAlerts[0].subject, new RegExp(inviteId.slice(-8)));
      assert.match(firstAlerts[0].text, /普通问答：4 \/ 5 次（80%）/);
      assert.ok(!mailBlob.includes(secretEmail), "alert must not include applicant email");
      assert.ok(!mailBlob.includes("张小明"), "alert must not include invite label or applicant name");
      assert.ok(!mailBlob.includes(secretNote), "alert must not include applicant note");

      // Limits unchanged after alert
      const afterAlert = await (await app.request("/v1/admin/api/invitations/" + inviteId)).json();
      assert.equal(afterAlert.limits.answers, 5);

      // 5/5 answers = 100% -> must NOT alert again for answers
      assert.equal((await chat()).status, 200);
      await new Promise(r => setTimeout(r, 60));
      assert.equal(app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/")).length, 1);

      // Adjust answers up (+5 => 10) and reach 8/10 again -> still must NOT re-alert for answers
      assert.equal((await app.request(`/v1/admin/api/invitations/${inviteId}/adjust`, {
        requestId: randomUUID(), answers: 5,
      })).status, 200);
      for (let i = 0; i < 3; i++) assert.equal((await chat()).status, 200);
      await new Promise(r => setTimeout(r, 60));
      assert.equal(app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/")).length, 1);

      // Speech metric (5 * 10s = 50s / 60s = 83%) -> alerts once for speechMinutes
      const wav = silentWavBase64(10, 8000);
      for (let i = 0; i < 5; i++) {
        const res = await fetch(app.origin + "/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ model: sttModel, input_audio: { data: wav, format: "wav" } }),
        });
        await res.text();
        assert.equal(res.status, 200);
      }
      await waitAlerts(2);
      const allAlerts = app.outbox.filter(m => m.key?.startsWith("invite-quota-alert/"));
      assert.equal(allAlerts.length, 2);
      assert.equal(allAlerts[1].key, `invite-quota-alert/${inviteId}/speechMinutes`);
      assert.match(allAlerts[1].text, /听写：0\.8 \/ 1 分钟（83%）/);
    });

    await t.test("stays deduplicated across restart, tolerates mail outage, and cascades on delete", async st => {
      const app2 = await fixture(st, { file, failAllMail: true, upstreamFetch: fakeUpstream });
      const chatAfterRestart = await fetch(app2.origin + "/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ model: chatModel, messages: [{ role: "user", content: "hi again" }], max_tokens: 16 }),
      });
      await chatAfterRestart.text();
      assert.equal(chatAfterRestart.status, 200);
      await new Promise(r => setTimeout(r, 60));
      assert.equal(app2.outbox.filter(m => m.key?.startsWith("invite-quota-alert/")).length, 0);

      await app2.login();
      assert.equal((await app2.request(`/v1/admin/api/invitations/${inviteId}/revoke`, {})).status, 200);
      assert.equal((await app2.request(`/v1/admin/api/invitations/${inviteId}/delete`, {})).status, 200);
    });

    const db = new DatabaseSync(file);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM invite_quota_alerts WHERE invite_id=?").get(inviteId).n, 0);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Invitations list recovers links for signed admin-issued and application invites without storing plaintext codes", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-invite-links-"));
  const file = path.join(dir, "access.sqlite");
  try {
    await t.test("recovers links via admin API without leaking code in list", async st => {
      const app = await fixture(st, { file });
      const legacy = app.store.issue("旧随机邀请", "default");
      assert.equal((await app.apply("applicant-link@example.test", "other")).status, 202);
      await app.login();

      // 1. Application-linked invite is recoverable from /invitations/:id/link too
      const [pending] = await app.applications();
      assert.equal((await app.action(pending.id, "approve", { profile: "default" })).status, 200);
      const [approved] = await app.applications();
      const { invitation: fromAppRoute } = await (await app.action(approved.id, "link")).json();

      // 2. Newly admin-issued invite (idempotent on retry) is recoverable from /invitations/:id/link
      const reqId = randomUUID();
      const issuedRes = await app.request("/v1/admin/api/invitations", { label: "手动签发", requestId: reqId });
      assert.equal(issuedRes.status, 201);
      const issued = await issuedRes.json();
      assert.deepEqual(await (await app.request("/v1/admin/api/invitations", { label: "手动签发", requestId: reqId })).json(), issued);

      // 3. List exposes canCopyLink boolean only, never raw code or codeHash
      const listRes = await app.request("/v1/admin/api/invitations");
      assert.equal(listRes.status, 200);
      const listText = await listRes.text();
      assert.ok(!listText.includes(issued.code), "list must never include raw invite code");
      assert.ok(!listText.includes("codeHash"), "list must never include codeHash");
      const { items } = JSON.parse(listText);
      const byId = Object.fromEntries(items.map(item => [item.id, item]));
      assert.equal(byId[issued.id].canCopyLink, true);
      assert.equal(byId[approved.inviteId].canCopyLink, true);
      assert.equal(byId[legacy.id].canCopyLink, false);

      // 4. Link endpoint matches original links and rejects legacy or revoked invites
      const fromInviteRoute = await (await app.request(`/v1/admin/api/invitations/${issued.id}/link`, {})).json();
      assert.equal(fromInviteRoute.invitation, issued.invitation);
      const appFromInviteRoute = await (await app.request(`/v1/admin/api/invitations/${approved.inviteId}/link`, {})).json();
      assert.equal(appFromInviteRoute.invitation, fromAppRoute);
      assert.equal((await app.request(`/v1/admin/api/invitations/${legacy.id}/link`, {})).status, 409);

      assert.equal((await app.request(`/v1/admin/api/invitations/${issued.id}/revoke`, {})).status, 200);
      assert.equal((await app.request(`/v1/admin/api/invitations/${issued.id}/link`, {})).status, 409);
      const refreshedIssued = await (await app.request(`/v1/admin/api/invitations/${issued.id}`)).json();
      assert.equal(refreshedIssued.canCopyLink, false);
    });

    // 5. SQLite stores zero plaintext glinv_ codes
    const db = new DatabaseSync(file);
    try {
      const rawDump = JSON.stringify(db.prepare("SELECT * FROM invitations").all()) + JSON.stringify(db.prepare("SELECT * FROM invite_applications").all());
      assert.ok(!rawDump.includes("glinv_"), "SQLite must never store plaintext invitation codes");
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
