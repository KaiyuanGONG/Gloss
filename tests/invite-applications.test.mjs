import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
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

async function fixture(t, { failOnce = false, applyOrigins, shareAddress = publicAddress, file = ":memory:", now, statusFor } = {}) {
  const store = openInviteStore(file, { now });
  const auth = openAdminAuth(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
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
    if (failOnce && body.to.includes(applicant)) {
      failOnce = false;
      return Response.json({ message: "fixture temporarily unavailable" }, { status: 503 });
    }
    return Response.json({ id: "message-" + outbox.length });
  };
  server.on("request", createInviteGateway({
    store, upstreamKey: "fixture-model", mainlandEnabled: true,
    admin: { auth, publicAddress: origin + "/v1" },
    applications: { publicAddress: shareAddress, sender, signingKey, resendKey: "resend-fixture", fetch: resendFetch, applyOrigins },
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
    apply: (email = applicant, region = "mainland") => request("/v1/invites/apply", { email, region }, { from: publicOrigin }),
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
    { profile: "mainland", limits: { budgetCents: 101 } },
    { profile: "default", limits: { budgetCents: 8 } },
    { profile: "mainland", limits: { requests: 0 } },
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
        assert.deepEqual([item.id, item.inviteId, item.inviteLabel, item.status, item.inviteStatus, item.mailId, item.mailStatus, item.sentAt],
          [id, inviteId, "旧备注", "sent", "pending", null, null, new Date(time).toISOString()]);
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
