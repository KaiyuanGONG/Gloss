import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

const publicAddress = "https://try.meetgloss.test";
const publicOrigin = new URL(publicAddress).origin;
const sender = "trial@meetgloss.test";
const applicant = "friend@example.test";

async function fixture(t, { failOnce = false, applyOrigins, shareAddress = publicAddress } = {}) {
  const store = openInviteStore(":memory:");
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
  const resendFetch = async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    const body = JSON.parse(options.body), headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Bearer resend-fixture");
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
    applications: { publicAddress: shareAddress, sender, signingKey: "a".repeat(64), resendKey: "resend-fixture", fetch: resendFetch, applyOrigins },
  }));
  let cookie = "";
  const request = (path, body, { from = origin, signedIn = true } = {}) =>
    fetch(origin + path, { method: body === undefined ? "GET" : "POST", headers: {
      ...(signedIn && cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { Origin: from, "Content-Type": "application/json" }),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const api = "/v1/admin/api";
  return {
    origin, request, outbox, store,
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
  assert.equal(firstInvite.profile, "mainland");
  assert.equal(firstInvite.status, "pending");
  assert.equal((await app.applications())[0].status, "send_failed");
  assert.equal((await app.approve(pending.id, "default")).status, 409);
  assert.equal((await app.approve(pending.id)).status, 200);
  assert.equal((await app.approve(pending.id)).status, 200);
  assert.equal((await app.applications())[0].status, "sent");
  assert.deepEqual(app.store.listInvites().items.map(i => i.id), [firstInvite.id]);

  const deliveries = app.outbox.filter(email => email.to.includes(applicant));
  assert.equal(deliveries.length, 2);
  assert.deepEqual(deliveries[0], deliveries[1]);
  assert.ok(deliveries[0].key);
  assert.equal(deliveries[0].from, "Gloss <" + sender + ">");
  assert.equal(deliveries[0].reply_to, sender);
  const code = deliveries[0].text.match(/https:\/\/try\.meetgloss\.test\/#invite=(glinv_[a-f0-9]{32})/)?.[1];
  assert.ok(code);
  const response = await app.request("/v1/invites/redeem", { code, token: "gls_" + "d".repeat(64) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profile, "mainland");
  const invitation = app.store.listInvites().items[0];
  assert.equal(Date.parse(invitation.expiresAt) - Date.parse(invitation.activatedAt), 7 * 86400_000);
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
