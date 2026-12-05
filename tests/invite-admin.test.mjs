import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { openAdminAuth, ADMIN_SESSION_MS } from "../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

test("operator login codes are single use, expire after ten minutes, and create independently expiring sessions", () => {
  let time = Date.now();
  const auth = openAdminAuth(":memory:", { now: () => time });
  try {
    const old = auth.issueLogin();
    time += 600_000;
    assert.equal(auth.login(old.code), null);
    const fresh = auth.issueLogin();
    const first = auth.login(fresh.code);
    assert.equal(auth.authorized(first), true);
    assert.equal(auth.login(fresh.code), null);
    time += ADMIN_SESSION_MS - 1;
    assert.equal(auth.authorized(first), true);
    const second = auth.login(auth.issueLogin().code);
    time++;
    assert.equal(auth.authorized(first), false);
    assert.equal(auth.authorized(second), true);
    auth.logout(second);
    assert.equal(auth.authorized(second), false);
  } finally { auth.close(); }
});

test("the operator signs in, issues one invitation on retry, sees its activation and revokes it", async (t) => {
  const auth = openAdminAuth(":memory:"), store = openInviteStore(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await new Promise(r => server.close(r)); auth.close(); store.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  const options = { store, upstreamKey: "test", upstreams: { openai: "test-openai" },
    admin: { auth, publicAddress: origin + "/v1", linkAddress: "https://try.meetgloss.test" } };
  server.on("request", createInviteGateway(options));
  const api = origin + "/v1/admin/api";
  const post = (url, body, cookie = "", from = origin) => fetch(url, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: from, Cookie: cookie }, body: JSON.stringify(body) });
  const login = auth.issueLogin();
  assert.equal((await fetch(api + "/invitations")).status, 401);
  assert.equal((await post(api + "/login", { password: login.code }, "", "https://example.test")).status, 403);
  assert.equal((await post(api + "/login", { password: store.issue().code })).status, 401);
  const response = await post(api + "/login", { password: login.code });
  assert.equal(response.status, 200);
  const header = response.headers.get("set-cookie");
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Strict/i);
  const cookie = header.split(";")[0];
  const body = { label: "测试者", requestId: randomUUID() };
  const mainlandBody = { ...body, profile: "mainland" };
  assert.equal((await post(api + "/invitations", mainlandBody, cookie)).status, 503);
  assert.equal((await post(api + "/invitations", body, cookie, "")).status, 403);
  const issued = await (await post(api + "/invitations", body, cookie)).json();
  assert.equal(issued.invitation, "https://try.meetgloss.test/#invite=" + issued.code);
  assert.deepEqual(await (await post(api + "/invitations", body, cookie)).json(), issued);
  const list = async () => (await (await fetch(api + "/invitations", { headers: { Cookie: cookie } })).json()).items;
  const item = async () => (await list()).find(row => row.id === issued.id);
  assert.equal((await item()).status, "pending");
  assert.ok(!(JSON.stringify(await list()).includes(issued.code)));

  server.removeAllListeners("request");
  server.on("request", createInviteGateway({ ...options, directModels: { stt: "openai::gpt-transcribe" }, mainlandEnabled: true }));
  const adminPage = await (await fetch(origin + "/v1/admin")).text();
  assert.match(adminPage, /7 天试用 · 大陆/);
  assert.match(adminPage, /7 天试用 · 直连优先/);
  const continued = await post(api + "/invitations", body, cookie);
  assert.equal(continued.status, 201);
  assert.deepEqual(await continued.json(), issued);

  const limits = { speechMinutes: 45, answers: 30, deepAnswers: 3 };
  const newInvitation = await post(api + "/invitations", { ...body, requestId: randomUUID(), limits }, cookie);
  assert.equal(newInvitation.status, 201);
  const newInvite = await newInvitation.json();
  const redeem = (code, fill) => post(origin + "/v1/invites/redeem", { code, token: "gls_" + fill.repeat(64) });
  const oldModels = await (await redeem(issued.code, "a")).json();
  assert.equal(oldModels.defaults.stt, "qwen/qwen3-asr-0.6b");
  const newModels = await (await redeem(newInvite.code, "b")).json();
  assert.equal(newModels.defaults.stt, "gpt-transcribe");
  assert.equal(newModels.remaining.speechMs, 45 * 60_000);
  assert.equal(newModels.remaining.answers, 30);
  assert.equal(newModels.remaining.deepAnswers, 3);
  const mainlandIssued = await post(api + "/invitations", mainlandBody, cookie);
  assert.equal(mainlandIssued.status, 201);
  const mainland = await mainlandIssued.json();
  assert.notEqual(mainland.id, issued.id);
  assert.deepEqual(await (await post(api + "/invitations", mainlandBody, cookie)).json(), mainland);
  const mainlandModels = await (await redeem(mainland.code, "c")).json();
  assert.deepEqual(mainlandModels.defaults, {
    stt: "qwen/qwen3-asr-0.6b", chat: "qwen/qwen3.6-flash", vision: "qwen/qwen3.6-flash", deep: "qwen/qwen3.6-plus",
  });
  const activated = await item();
  assert.equal(activated.status, "active");
  assert.equal(Date.parse(activated.expiresAt) - Date.parse(activated.activatedAt), 168 * 3600000);
  assert.equal((await post(api + "/invitations/" + issued.id + "/revoke", {}, cookie)).status, 200);
  assert.equal((await item()).status, "revoked");
  assert.equal((await post(api + "/logout", {}, cookie)).status, 200);
  assert.equal((await fetch(api + "/invitations", { headers: { Cookie: cookie } })).status, 401);
});
