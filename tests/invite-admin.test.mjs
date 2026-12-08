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
  const adjust = (id, fields) => post(`${api}/invitations/${id}/adjust`, { requestId: randomUUID(), ...fields }, cookie);
  const unchanged = await adjust(issued.id, { label: "  测试者  ", days: 0 });
  assert.equal(unchanged.status, 400);
  assert.equal((await unchanged.json()).error.message, "至少修改备注，或填写一项追加额度或延期天数");
  assert.equal((await adjust(issued.id, { label: "太".repeat(81) })).status, 400);
  const rename = { requestId: randomUUID(), label: "  更新备注  " };
  assert.equal((await adjust(issued.id, rename)).status, 200);
  assert.equal((await adjust(issued.id, rename)).status, 200);
  assert.equal((await adjust(issued.id, { ...rename, label: "不同修改" })).status, 409);
  assert.equal((await item()).label, "更新备注");
  assert.equal((await item()).status, "pending");
  assert.deepEqual(await (await post(api + "/invitations", body, cookie)).json(), issued);
  const remove = (id, session = cookie) => post(`${api}/invitations/${id}/delete`, {}, session);
  assert.equal((await remove(issued.id, "")).status, 401);
  const stillPending = await remove(issued.id);
  assert.equal(stillPending.status, 409);
  assert.match((await stillPending.json()).error.message, /只能永久删除已到期或已撤销/);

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
  const addQuota = { requestId: randomUUID(), label: "大陆试用", answers: 6, budgetCents: 2 };
  assert.equal((await adjust(mainland.id, addQuota)).status, 200);
  assert.equal((await adjust(mainland.id, addQuota)).status, 200);
  assert.equal((await adjust(mainland.id, { days: 1 })).status, 409);
  const pendingMainland = await (await fetch(`${api}/invitations/${mainland.id}`, { headers: { Cookie: cookie } })).json();
  assert.equal(pendingMainland.status, "pending");
  assert.equal(pendingMainland.label, "大陆试用");
  assert.equal(pendingMainland.limits.answers, 66);
  assert.equal(pendingMainland.budgetMicros, 100_000);
  const mainlandModels = await (await redeem(mainland.code, "c")).json();
  assert.deepEqual(mainlandModels.defaults, {
    stt: "qwen/qwen3-asr-0.6b", chat: "qwen/qwen3.6-flash", vision: "qwen/qwen3.6-flash", deep: "qwen/qwen3.6-plus",
  });
  const activated = await item();
  assert.equal(activated.status, "active");
  assert.equal(Date.parse(activated.expiresAt) - Date.parse(activated.activatedAt), 168 * 3600000);
  assert.equal((await remove(issued.id)).status, 409);
  assert.equal((await item()).status, "active");
  assert.equal((await post(api + "/invitations/" + issued.id + "/revoke", {}, cookie)).status, 200);
  assert.equal((await item()).status, "revoked");
  assert.equal((await remove(issued.id)).status, 200);
  assert.equal((await remove(issued.id)).status, 200);
  assert.equal(await item(), undefined);
  assert.equal((await post(api + "/invitations", body, cookie)).status, 409);
  assert.equal((await redeem(issued.code, "a")).status, 404);
  assert.equal((await post(api + "/logout", {}, cookie)).status, 200);
  assert.equal((await fetch(api + "/invitations", { headers: { Cookie: cookie } })).status, 401);
});

test("Bulk deletion is session-protected and uses explicit revoked IDs across all matching pages", async (t) => {
  const auth = openAdminAuth(":memory:"), store = openInviteStore(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await new Promise(r => server.close(r)); auth.close(); store.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  server.on("request", createInviteGateway({ store, upstreamKey: "test", admin: { auth, publicAddress: origin + "/v1" } }));
  const api = origin + "/v1/admin/api";
  const post = (url, body, cookie = "", from = origin) => fetch(api + url, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: from, Cookie: cookie }, body: JSON.stringify(body) });
  const ids = Array.from({ length: 81 }, () => {
    const { id } = store.issue("SESSION clean-up");
    store.revoke(id);
    return id;
  });
  const otherProfile = store.issue("Session clean-up", "mainland");
  store.revoke(otherProfile.id);
  const otherLabel = store.issue("Other selection");
  store.revoke(otherLabel.id);
  const pending = store.issue("Session clean-up");

  const selectPath = "/invitations/revoked-ids?q=%20session%20&profile=default";
  const removePath = "/invitations/delete-revoked";
  assert.equal((await fetch(api + selectPath)).status, 401);
  assert.equal((await post(removePath, { ids })).status, 401);
  const login = await post("/login", { password: auth.issueLogin().code });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const get = path => fetch(api + path, { headers: { Cookie: cookie } });
  assert.equal((await post(removePath, { ids }, cookie, "https://example.test")).status, 403);
  assert.equal((await get("/invitations/revoked-ids?profile=unknown")).status, 400);
  assert.deepEqual(await (await get(selectPath)).json(), { ids: ids.toReversed() });
  assert.deepEqual(await (await get(`/invitations/revoked-ids?q=${otherLabel.id}`)).json(), { ids: [otherLabel.id] });
  for (const invalidIds of [[], [ids[0], "invalid"], [ids[0], 24], ids[0]])
    assert.equal((await post(removePath, { ids: invalidIds }, cookie)).status, 400);
  assert.equal((await post(removePath, { ids: [ids[0], pending.id] }, cookie)).status, 409);
  assert.equal((await post("/invitations", { ids }, cookie)).status, 413);
  assert.deepEqual(await (await post(removePath, { ids }, cookie)).json(), { deleted: 81 });
  assert.deepEqual(await (await post(removePath, { ids }, cookie)).json(), { deleted: 0 });
  assert.deepEqual(store.listInvites().items.map(({ id }) => id), [pending.id, otherLabel.id, otherProfile.id]);
});

test("Admins can save per-profile default limits, issue up to 100,000 requests and $10 mainland budgets, and inspect list pricing", async (t) => {
  const auth = openAdminAuth(":memory:"), store = openInviteStore(":memory:");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); auth.close(); store.close(); });
  const origin = "http://127.0.0.1:" + server.address().port;
  server.on("request", createInviteGateway({
    store, upstreamKey: "test", mainlandEnabled: true,
    admin: { auth, publicAddress: origin + "/v1" },
  }));
  const api = origin + "/v1/admin/api";
  const post = (url, body, cookie = "", from = origin) => fetch(api + url, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: from, Cookie: cookie }, body: JSON.stringify(body) });
  assert.equal((await post("/default-limits", { profile: "default", limits: {} })).status, 401);
  const login = await post("/login", { password: auth.issueLogin().code });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await post("/default-limits", { profile: "default", limits: {} }, cookie, "https://elsewhere.test")).status, 403);

  const overview = await (await fetch(api + "/overview", { headers: { Cookie: cookie } })).json();
  assert.equal(overview.defaultLimits.default.requests, 6000);
  assert.equal(overview.defaultLimits.mainland.budgetCents, 8);
  assert.ok(overview.pricing.profiles.default.translatePerMinUsd > 0);
  assert.ok(overview.pricing.profiles.mainland.answerPerCallUsd > 0);

  const nextDefaults = { speechMinutes: 180, answers: 90, deepAnswers: 15, webSearches: 30, requests: 20_000, budgetCents: 25 };
  assert.equal((await post("/default-limits", { profile: "unknown", limits: nextDefaults }, cookie)).status, 400);
  assert.equal((await post("/default-limits", { profile: "mainland", limits: { ...nextDefaults, budgetCents: 1001 } }, cookie)).status, 400);
  const saved = await post("/default-limits", { profile: "mainland", limits: nextDefaults }, cookie);
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).defaultLimits.mainland, nextDefaults);

  const issuedDefaultMainland = await (await post("/invitations", {
    label: "默认大陆", profile: "mainland", requestId: randomUUID(),
  }, cookie)).json();
  const storedDefault = store.getInvite(issuedDefaultMainland.id);
  assert.equal(storedDefault.limits.speechMinutes, 180);
  assert.equal(storedDefault.limits.requests, 20_000);
  assert.equal(storedDefault.budgetMicros, 250_000);

  const maxLimits = { speechMinutes: 10_000, answers: 10_000, deepAnswers: 10_000, webSearches: 10_000, requests: 100_000, budgetCents: 1_000 };
  assert.equal((await post("/invitations", { label: "超上限", profile: "mainland", limits: { requests: 100_001 }, requestId: randomUUID() }, cookie)).status, 400);
  assert.equal((await post("/invitations", { label: "超预算", profile: "mainland", limits: { budgetCents: 1_001 }, requestId: randomUUID() }, cookie)).status, 400);
  const maxIssued = await post("/invitations", { label: "最高上限", profile: "mainland", limits: maxLimits, requestId: randomUUID() }, cookie);
  assert.equal(maxIssued.status, 201);
  const maxInvite = await maxIssued.json();
  assert.equal(store.getInvite(maxInvite.id).limits.requests, 100_000);
  assert.equal(store.getInvite(maxInvite.id).budgetMicros, 10_000_000);

  assert.equal((await post(`/invitations/${maxInvite.id}/adjust`, { requestId: randomUUID(), requests: 100_001 }, cookie)).status, 400);
  assert.equal((await post(`/invitations/${maxInvite.id}/adjust`, { requestId: randomUUID(), budgetCents: 1_001 }, cookie)).status, 400);
  assert.equal((await post(`/invitations/${maxInvite.id}/adjust`, { requestId: randomUUID(), requests: 100_000, budgetCents: 1_000 }, cookie)).status, 200);
  assert.equal(store.getInvite(maxInvite.id).limits.requests, 200_000);
  assert.equal(store.getInvite(maxInvite.id).budgetMicros, 20_000_000);
});
