import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { listenSafe } from "./fixtures/loopback.mjs";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

const address = "reader@example.test";
const day = 86_400_000;

async function fixture(t, { file = ":memory:", language = "zh", activate = true, existing = false } = {}) {
  let time = Date.now();
  const store = openInviteStore(file, { now: () => time });
  const auth = openAdminAuth(":memory:");
  const server = await listenSafe(createServer());
  const origin = "http://127.0.0.1:" + server.address().port;
  const outbox = [];
  const events = {};
  const lookups = [];
  let respond;
  const send = async (url, options) => {
    if (options.method === "GET") {
      const id = url.split("/").at(-1);
      lookups.push(id);
      if (typeof events[id] === "function") return events[id]();
      return Response.json({ last_event: events[id] ?? "sent" });
    }
    const body = JSON.parse(options.body);
    const key = new Headers(options.headers).get("idempotency-key");
    outbox.push({ key, ...body });
    if (respond) return respond();
    return Response.json({ id: "fake-" + outbox.length });
  };
  server.on("request", createInviteGateway({
    store, upstreamKey: "test", admin: { auth, publicAddress: origin + "/v1" },
    applications: { publicAddress: "https://app.meetgloss.test", sender: "trial@meetgloss.test",
      signingKey: "1".repeat(64), resendKey: "mock", fetch: send },
  }));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    auth.close();
    store.close();
  });
  let cookie;
  const request = (path, body, { signed = true, from = origin } = {}) => fetch(origin + "/v1/admin/api/" + path, {
    method: body === undefined ? "GET" : "POST", headers: {
      "Content-Type": "application/json", Origin: from, ...(signed && cookie ? { Cookie: cookie } : {}),
    }, body: JSON.stringify(body),
  });
  const api = async (path, body, expected = 200) => {
    const response = await request(path, body);
    const result = await response.json();
    assert.equal(response.status, expected, path + " " + JSON.stringify(result).slice(0, 400));
    return result;
  };
  const login = await request("login", { password: auth.issueLogin().code });
  cookie = login.headers.get("set-cookie").split(";")[0];
  if (!existing) {
    const id = store.applyForTrial(address, "other", { language, note: "secret-note" });
    await api("applications/" + id + "/approve", { profile: "default" });
    if (activate) {
      const code = outbox[0].text.match(/#invite=(glinv_[a-f0-9]+)/)[1];
      assert.equal((await fetch(origin + "/v1/invites/redeem", { method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ code, token: "gls_" + "b".repeat(64) }) })).status, 200);
    }
  }
  const inviteId = store.listApplications()[0].inviteId;
  const path = "invitations/" + inviteId;
  const preview = (body, status) => api(path + "/adjust-preview", body, status);
  const adjust = (body, status) => api(path + "/adjust", body, status);
  const notify = async body => ({ ...body, requestId: randomUUID(), notify: true, previewToken: (await preview(body)).previewToken });
  return { api, request, store, path, inviteId, preview, adjust, notify, outbox, events, lookups,
    fail(fn) { respond = fn; }, move(ms) { time += ms; return time; } };
}

test("Mail template draft, preview, publish and rollback are private, versioned and never send", async t => {
  const app = await fixture(t);
  const { api, request, outbox } = app;
  assert.equal((await request("mail/templates", undefined, { signed: false })).status, 401);
  assert.equal((await request("mail/templates/publish", {}, { from: "https://elsewhere.test" })).status, 403);
  const { items } = await api("mail/templates");
  assert.equal(items.length, 20);
  for (const { kind, language, revision, fields } of items) {
    const message = await api("mail/templates/preview", { kind, language, revision, fields });
    assert.ok(message.subject && message.text && message.html);
    assert.doesNotMatch(JSON.stringify(message), /glinv_|reader@example|secret-note|{{/);
  }
  const base = items.find(row => row.language === "zh" && row.kind === "extend");
  const input = { kind: "extend", language: "zh", revision: 0, fields: { ...base.fields, intro: "好消息！" } };
  const draft = await api("mail/templates/draft", input);
  assert.equal(draft.draft.intro, "好消息！");
  assert.equal(draft.fields.intro, base.fields.intro);
  await api("mail/templates/publish", input, 409);
  const published = await api("mail/templates/publish", { ...input, revision: draft.revision });
  assert.equal(published.fields.intro, "好消息！");
  assert.equal(published.version, 1);
  assert.equal(published.draft, null);
  assert.equal(published.history[0].fields.intro, "好消息！");
  assert.match(published.history[0].operator, /^admin-/);
  const restored = await api("mail/templates/publish", { ...input, revision: published.revision, fields: published.defaults });
  assert.equal(restored.version, 2);
  assert.deepEqual(restored.fields, base.defaults);
  for (const [field, value] of [
    ["subject", "新增 ６０ 分钟"], ["body", "增加一百次 {{daysAdded}}"], ["button", "{{budget}}"],
    ["button", "https://example.test"], ["subject", "Hi\r\nBcc: victim@example.test"],
    ["body", "删除变量"], ["intro", "two hours"], ["intro", "<b>hello</b>"], ["footer", "contact example.org"],
    ["footer", "剩余余额"], ["footer", "%%"], ["subject", "GPT"], ["body", "增加 {{daysAdded}} 次"],
    ["intro", "增加廿次问答"], ["subject", "可用卅次"], ["footer", "加了俩小时"], ["button", "另送仨回答"],
    ["intro", "Your allowance has quadrupled."], ["button", "Open Claude"], ["footer", "DeepSeek"],
    ["subject", "Bonus: a score of answers"], ["body", "{{daysAdded}} 天，新增拾次。"], ["footer", "Ⅾ answers"],
  ]) {
    await api("mail/templates/publish", { ...input, revision: restored.revision,
      fields: { ...input.fields, [field]: value } }, 400);
  }
  assert.equal(outbox.length, 1);
});

const notices = "mail/announcements/";
const noticeFields = { subject: "Gloss v1.2 更新", intro: "", button: "", footer: "",
  body: "各位用户大家好，Gloss 现已升级至 v1.2 版本！\n\n修复了 v1.1 的 Bug，已延长 20 天。\n\nEnjoy!" };

async function reviewNotice(app, revision, inviteIds = [app.inviteId]) {
  const selection = { language: "zh", revision, inviteIds };
  const shown = await app.api(notices + "preview", selection);
  const { previewToken, expiresAt } = shown;
  return { shown, send: { ...selection, previewToken, expiresAt } };
}

test("A free-form draft sends only the confirmed text to the selected user, without adjusting access", async t => {
  const app = await fixture(t);
  const { api, request, store, path, outbox, inviteId } = app;
  const before = await api(path);
  const draft = await api("mail/templates/draft", { kind: "announcement", language: "zh", revision: 0, fields: noticeFields });
  assert.deepEqual(draft.draft, noticeFields);
  const { shown, send } = await reviewNotice(app, draft.revision);
  assert.equal(shown.text, noticeFields.body);
  assert.equal(shown.subject, noticeFields.subject);
  assert.deepEqual(shown.recipients.map(r => [r.email, r.duplicate]), [[address, false]]);
  assert.equal((await request(notices + "recipients", undefined, { signed: false })).status, 401);
  for (const action of ["preview", "send"]) {
    assert.equal((await request(notices + action, send, { signed: false })).status, 401);
    assert.equal((await request(notices + action, send, { from: "https://elsewhere.test" })).status, 403);
  }
  await api(notices + "send", { ...send, previewToken: undefined }, 409);
  await api(notices + "send", { ...send, expiresAt: send.expiresAt + 1 }, 409);
  await api(notices + "send", { ...send, inviteIds: [inviteId, inviteId] }, 400);
  assert.equal(outbox.length, 1);
  const sent = await api(notices + "send", send);
  assert.equal(sent.queued, 1);
  assert.equal(sent.item.draft, null);
  assert.deepEqual(sent.item.fields, noticeFields);
  const again = await reviewNotice(app, sent.item.revision);
  assert.equal(again.shown.recipients[0].duplicate, true);
  const replay = await api(notices + "send", again.send);
  assert.deepEqual([replay.queued, replay.skipped], [0, 1]);
  assert.equal(outbox.length, 2);
  const mail = outbox[1];
  assert.deepEqual(mail.to, [address]);
  assert.equal(mail.subject, shown.subject);
  assert.equal(mail.text, shown.text);
  assert.equal(mail.html, shown.html);
  assert.doesNotMatch(mail.text + mail.html, /glinv_|#invite|secret-note|reader@|80%/);
  const history = (await api("mail/deliveries?kind=announcement")).items;
  assert.equal(history.length, 1);
  assert.equal(history[0].status, "accepted");
  assert.equal(history[0].version, sent.item.version);
  assert.doesNotMatch(JSON.stringify(history), /reader@|secret-note|previewToken|fake-2/);
  assert.equal(store.listApplications()[0].mailId, "fake-1");
  assert.deepEqual(await api(path), before);
});

test("Announcement confirmation binds the exact audience, current draft and preview lifetime", async t => {
  const app = await fixture(t);
  const { api, store, inviteId, outbox, move, path } = app;
  const id = store.applyForTrial("next@example.test", "other");
  await api("applications/" + id + "/approve", { profile: "default" });
  const other = store.listApplications().find(row => row.id === id).inviteId;
  const first = await reviewNotice(app, 0);
  await api(notices + "send", { ...first.send, inviteIds: [other] }, 409);
  await api(notices + "send", { ...first.send, previewToken: "0".repeat(64) }, 409);
  await api(notices + "preview", { ...first.send, inviteIds: ["0".repeat(24)] }, 409);
  move(10 * 60_000 + 1);
  await api(notices + "send", first.send, 409);
  const second = await reviewNotice(app, 0);
  const draft = await api("mail/templates/draft", { kind: "announcement", language: "zh", revision: 0, fields: noticeFields });
  await api(notices + "send", second.send, 409);
  await api(notices + "send", { ...second.send, revision: draft.revision }, 409);
  const batch = await reviewNotice(app, draft.revision, [other, inviteId]);
  await api(path + "/revoke", {});
  await api(notices + "send", batch.send, 409);
  assert.deepEqual((await api(notices + "recipients")).items.map(r => r.inviteId), [other]);
  assert.equal((await api("mail/deliveries?kind=announcement")).items.length, 0);
  assert.equal(outbox.length, 2);
});

test("Removing a historical receipt cannot add a skipped user to an already reviewed announcement", async t => {
  const app = await fixture(t);
  const { api, store, outbox, inviteId } = app;
  const first = await reviewNotice(app, 0);
  await api(notices + "send", first.send);
  const id = store.applyForTrial("new@example.test", "other");
  await api("applications/" + id + "/approve", { profile: "default" });
  const other = store.listApplications().find(row => row.id === id).inviteId;
  const batch = await reviewNotice(app, 0, [inviteId, other]);
  assert.deepEqual(batch.shown.recipients.map(r => r.duplicate), [true, false]);
  store.mail.prune(store.mail.now() + 91 * day);
  await api(notices + "send", batch.send, 409);
  assert.equal(outbox.length, 3);
});

test("Only the latest issued invitation can receive an announcement and prior bounces still block it", async t => {
  const app = await fixture(t);
  const { store, move, api, events, outbox } = app;
  move(8 * day);
  const id = store.applyForTrial(address.toUpperCase(), "other");
  assert.ok(id);
  assert.equal((await api(notices + "recipients")).items.length, 1);
  await api("applications/" + id + "/approve", { profile: "default" });
  const other = store.listApplications().find(row => row.id === id).inviteId;
  const recipients = (await api(notices + "recipients")).items;
  assert.deepEqual(recipients.map(r => [r.inviteId, r.status]), [[other, "pending"]]);
  const { send } = await reviewNotice(app, 0, [other]);
  events["fake-1"] = "bounced";
  await api("mail/deliveries/sync", {});
  assert.deepEqual((await api(notices + "recipients")).items, []);
  await api(notices + "send", send, 409);
  assert.equal(outbox.length, 2);
});

test("Announcement retries keep the original version and never replay uncertain deliveries", async t => {
  const app = await fixture(t);
  const { api, outbox, fail } = app;
  const first = await reviewNotice(app, 0);
  fail(() => Response.json({}, { status: 422 }));
  await api(notices + "send", first.send);
  const [failed] = (await api("mail/deliveries?kind=announcement")).items;
  assert.equal(failed.status, "failed");
  assert.equal(failed.canRetry, true);
  const published = await api("mail/templates/publish", { kind: "announcement", language: "zh", revision: 0, fields: noticeFields });
  fail(null);
  const retry = "mail/deliveries/" + failed.id + "/retry";
  assert.equal((await api(retry, {})).mail.status, "accepted");
  assert.equal(outbox[2].text, first.shown.text);
  assert.notEqual(outbox[2].key, outbox[1].key);
  await api(retry, {}, 409);
  const next = await reviewNotice(app, published.revision);
  fail(() => Response.json({}, { status: 503 }));
  await api(notices + "send", next.send);
  const [unknown] = (await api("mail/deliveries?kind=announcement")).items;
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.canRetry, false);
  await api("mail/deliveries/" + unknown.id + "/retry", {}, 409);
  assert.equal((await api(notices + "send", next.send)).skipped, 1);
  assert.equal(outbox.length, 4);
});

test("Adjustments accept common greetings and help text and consistently inflect custom day placeholders", async t => {
  const { api, outbox } = await fixture(t);
  const { items } = await api("mail/templates");
  for (const language of ["zh", "en"]) {
    const base = items.find(row => row.language === language && row.kind === "extendBenefits");
    const fields = language === "zh" ? {
      ...base.fields, intro: "您好，很高兴告诉您这个好消息！感谢您对 Gloss 的支持。",
      body: base.fields.body + " 祝你使用愉快！欢迎打开 Gloss 试试实时字幕。",
      footer: "如果您在使用过程中遇到问题，欢迎随时回复这封邮件。\n\nGloss 团队",
    } : {
      ...base.fields, intro: "Hello! Thank you for trying Gloss.",
      body: "Enjoy {{daysAdded}} day of extra access and more {{benefits}}. Try live captions in your next meeting.",
      footer: "If you need help or have feedback, please reply to this email.\n\nBest wishes,\nThe Gloss Team",
    };
    const input = { kind: base.kind, language, revision: 0, fields };
    await api("mail/templates/publish", input);
    for (const daysAdded of [1, 3]) {
      const result = await api("mail/templates/preview", { ...input, daysAdded });
      if (language === "en") assert.match(result.text, daysAdded === 1 ? /1 day of/ : /3 days of/);
    }
  }
  assert.equal(outbox.length, 1);
});

test("Ambiguous mail responses cannot create a fresh adjustment delivery attempt", async t => {
  const { api, notify, adjust, outbox, fail } = await fixture(t);
  for (const status of [408, 409, 500, 502, 503, 504]) {
    const before = outbox.length;
    fail(() => Response.json({}, { status }));
    const op = await notify({ answers: 1 });
    const { mail } = await adjust(op);
    assert.equal(mail.status, "unknown");
    assert.equal(mail.canRetry, false);
    fail(null);
    assert.equal((await adjust(op)).mail.status, "unknown");
    await api("mail/deliveries/" + op.requestId + "/retry", {}, 409);
    assert.equal(outbox.length, before + 1);
  }
});

test("A recent invitation retry uses its original provider key and stops when the result is stale", async t => {
  const { api, outbox, fail, store, move } = await fixture(t);
  const path = "applications/" + store.listApplications()[0].id + "/resend";
  const requestId = randomUUID();
  fail(() => Response.json({}, { status: 503 }));
  await api(path, { requestId }, 502);
  assert.equal((await api("mail/deliveries?status=unknown")).items.length, 1);
  fail(null);
  await api(path, { requestId });
  assert.deepEqual(outbox[1], outbox[2]);
  const next = randomUUID();
  fail(() => Response.json({}, { status: 503 }));
  await api(path, { requestId: next }, 502);
  move(3_600_001);
  fail(null);
  await api(path, { requestId: next }, 409);
  assert.equal(outbox.length, 4);
});

test("Benefit-only mail cannot promise access after expiry or reuse stale activation instructions", async t => {
  const { api, notify, adjust, preview, outbox, move, fail, store, path } = await fixture(t, { activate: false });
  fail(() => Response.json({}, { status: 422 }));
  const pending = await notify({ answers: 3 });
  assert.equal((await adjust(pending)).mail.canRetry, true);
  const code = outbox[0].text.match(/#invite=(glinv_[a-f0-9]+)/)[1];
  store.redeem(code, "gls_" + "a".repeat(64));
  await api("mail/deliveries/" + pending.requestId + "/retry", {}, 409);
  const active = await notify({ answers: 3 });
  assert.equal((await adjust(active)).mail.canRetry, true);
  move(8 * day);
  await api("mail/deliveries/" + active.requestId + "/retry", {}, 409);
  await preview({ answers: 3 }, 409);
  const before = await api(path);
  await adjust({ answers: 3, requestId: randomUUID() });
  assert.equal((await api(path)).limits.answers, before.limits.answers + 3);
  assert.equal(outbox.length, 3);
});

test("Explicit mail sync checks late complaints in small, cached batches without downgrading receipts", async t => {
  const { api, notify, adjust, events, lookups, move, path, preview, store } = await fixture(t);
  for (let i = 0; i < 5; i++) await adjust(await notify({ answers: 1 }));
  for (let i = 1; i <= 6; i++) events["fake-" + i] = i === 1 ? "opened" : "delivered";
  await api("mail/deliveries/sync", {});
  assert.equal(lookups.length, 6);
  await api("mail/deliveries/sync", {});
  assert.equal(lookups.length, 6);
  move(6 * 3_600_000 + 1);
  events["fake-1"] = "complained";
  events["fake-2"] = "bounced";
  for (let i = 3; i <= 6; i++) events["fake-" + i] = "sent";
  await api("applications/mail-status", {});
  assert.equal(lookups.length, 6);
  await api("mail/deliveries/sync", {});
  assert.equal(lookups.length, 10);
  await api("mail/deliveries/sync", {});
  assert.equal(lookups.length, 12);
  assert.equal(store.listApplications()[0].mailStatus, "complained");
  assert.equal((await api("mail/deliveries?status=bounced")).items.length, 1);
  assert.equal((await api("mail/deliveries?status=delivered")).items.length, 4);
  assert.equal((await api(path)).mailRecipient.enabled, false);
  await preview({ answers: 2 }, 409);
  await api("mail/deliveries/sync", {});
  assert.equal(lookups.length, 12);
});

test("Late checks respect provider rate limits, retain receipts and leave older inboxes alone", async t => {
  const { api, events, lookups, move, store } = await fixture(t);
  events["fake-1"] = "clicked";
  await api("mail/deliveries/sync", {});
  move(7 * 3_600_000);
  events["fake-1"] = () => new Response("", { status: 429, headers: { "Retry-After": "30" } });
  assert.equal((await api("mail/deliveries/sync", {})).unavailable, true);
  assert.equal((await api("mail/deliveries/sync", {})).unavailable, true);
  assert.equal(store.listApplications()[0].mailStatus, "clicked");
  assert.equal(lookups.length, 2);
  move(31 * day);
  assert.deepEqual(store.mail.rechecks(), []);
});

test("A manual check still considers late complaints during application status refresh", async t => {
  const { api, events, lookups, move, adjust, notify, path } = await fixture(t);
  events["fake-1"] = "delivered";
  await api("applications/mail-status", {});
  move(7 * 3_600_000);
  await adjust(await notify({ answers: 1 }));
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  events["fake-1"] = "complained";
  events["fake-2"] = () => { started.resolve(); return response.promise; };
  const automatic = api("applications/mail-status", {});
  await started.promise;
  const manual = api("mail/deliveries/sync", {});
  response.resolve(Response.json({ last_event: "delivered" }));
  await Promise.all([automatic, manual]);
  assert.deepEqual(lookups, ["fake-1", "fake-2", "fake-1"]);
  assert.equal((await api(path)).mailRecipient.enabled, false);
});

test("Old adjustment templates are revalidated on preview and retry without replacing the saved version", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-old-template-"));
  const file = join(dir, "test.sqlite");
  try {
    await t.test("prior template", async child => {
      const { api, preview, notify, adjust, fail, outbox, path } = await fixture(child, { file });
      const selected = (await api("mail/templates")).items.find(row => row.kind === "extend" && row.language === "zh");
      const { kind, language, fields } = selected;
      await api("mail/templates/publish", { kind, language, revision: 0, fields });
      const op = await notify({ days: 2 });
      fail(() => Response.json({}, { status: 422 }));
      assert.equal((await adjust(op)).mail.canRetry, true);
      const before = await api(path);
      // Re-create wording accepted by the earlier, less restrictive validator.
      const db = new DatabaseSync(file);
      try {
        db.prepare("UPDATE invite_mail_versions SET fields=? WHERE kind=? AND language=? AND version=1")
          .run(JSON.stringify({ ...fields, footer: "增加廿次问答" }), kind, language);
      } finally { db.close(); }
      await preview({ days: 2 }, 400);
      await api("mail/templates/publish", { kind, language, revision: 1, fields });
      assert.equal((await preview({ days: 2 })).version, 2);
      const result = await api("mail/deliveries?issues=1");
      assert.equal(result.items[0].version, 1);
      assert.equal(result.items[0].canRetry, false);
      await api("mail/deliveries/" + op.requestId + "/retry", {}, 409);
      assert.equal((await api(path)).expiresAt, before.expiresAt);
      assert.equal(outbox.length, 2);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A user adjustment is preview-bound, minimal, idempotent and separate from the invitation receipt", async t => {
  const { api, path, inviteId, store, notify, adjust, outbox, events, preview } = await fixture(t);
  const before = await api(path);
  assert.deepEqual(before.mailRecipient, { enabled: true, language: "zh", maskedEmail: "r•••@example.test", reason: "" });
  const changes = { days: 7, speechMinutes: 81, deepAnswers: 92, requests: 799, label: "private-name" };
  const shown = await preview(changes);
  assert.match(shown.text, /延长 7 天/);
  assert.match(shown.text, /语音转写和深度回答/);
  assert.equal(shown.kind, "extendBenefits");
  const body = await notify(changes);
  await adjust({ ...body, deepAnswers: 93 }, 409);
  await adjust({ ...body, previewToken: "" }, 400);
  assert.equal(outbox.length, 1);
  const [a, b] = await Promise.all([adjust(body), adjust(body)]);
  assert.equal(a.mail.id, b.mail.id);
  assert.equal(outbox.length, 2);
  const mail = outbox[1];
  assert.deepEqual(mail.to, [address]);
  assert.equal(mail.text, shown.text);
  assert.equal(mail.html, shown.html);
  assert.equal(mail.subject, shown.subject);
  assert.doesNotMatch(mail.text + mail.subject + mail.html, /glinv_|#invite|private-name|secret-note|分钟|次数|预算|799|81|92|reader@/);
  assert.deepEqual(mail.text.match(/\d+/g), ["7"]);
  const after = await api(path);
  assert.equal(Date.parse(after.expiresAt) - Date.parse(before.expiresAt), 7 * day);
  assert.equal(after.limits.deepAnswers - before.limits.deepAnswers, 92);
  assert.equal(after.adjustments[0].changes.requests, 799);
  assert.doesNotMatch(JSON.stringify(after.adjustments), /private-name|previewToken/);
  assert.equal((await adjust(body)).mail.status, "accepted");
  await adjust({ requestId: body.requestId, ...changes }, 409);
  const report = await api("mail/deliveries?inviteId=" + inviteId);
  assert.equal(report.items.length, 2);
  assert.doesNotMatch(JSON.stringify(report), /glinv_|reader@|private-name|secret-note|previewToken|fake-[0-9]/);
  assert.equal(store.listApplications()[0].mailId, "fake-1");
  events["fake-2"] = "delivered";
  await api("applications/mail-status", {});
  assert.equal((await api("mail/deliveries?status=delivered")).items[0].id, body.requestId);
  assert.equal(store.listApplications()[0].mailStatus, "sent");
  const unchanged = { requestId: randomUUID(), answers: 6 };
  await adjust(unchanged);
  await adjust(unchanged);
  await preview({ requests: 50 }, 400);
  assert.equal(outbox.length, 2);
});

test("A failed notification can be retried independently with its original published wording", async t => {
  const { notify, fail, api, adjust, outbox, path, inviteId, store } = await fixture(t);
  const items = (await api("mail/templates")).items;
  const base = items.find(row => row.kind === "extend" && row.language === "zh");
  const stale = await notify({ days: 2 });
  const published = await api("mail/templates/publish", { kind: base.kind, language: base.language,
    revision: base.revision, fields: { ...base.fields, intro: "欢迎继续使用！" } });
  await adjust(stale, 409);
  const op = await notify({ days: 2 });
  fail(() => Response.json({ message: "provider-private-body" }, { status: 422 }));
  const before = await api(path);
  assert.equal((await adjust(op)).mail.status, "failed");
  assert.equal((await adjust(op)).mail.canRetry, true);
  assert.equal(outbox.length, 2);
  assert.equal((await api("mail/deliveries?issues=1")).issues, 1);
  assert.equal(store.diagnostics.list({ inviteId }).items[0].reason, "delivery_failed");
  await api("mail/templates/publish", { kind: base.kind, language: base.language,
    revision: published.revision, fields: base.defaults });
  fail(null);
  const retry = "mail/deliveries/" + op.requestId + "/retry";
  assert.equal((await api(retry, {})).mail.status, "accepted");
  await api(retry, {}, 409);
  assert.equal(outbox.length, 3);
  assert.equal(outbox[2].text, outbox[1].text);
  assert.match(outbox[2].text, /欢迎继续使用/);
  assert.equal(Date.parse((await api(path)).expiresAt) - Date.parse(before.expiresAt), 2 * day);
  fail(() => { throw new Error("transport timeout"); });
  const unknown = await adjust(await notify({ answers: 9 }));
  assert.equal(unknown.mail.status, "unknown");
  assert.equal(unknown.mail.canRetry, false);
  await api("mail/deliveries/" + unknown.mail.id + "/retry", {}, 409);
  assert.equal(outbox.length, 4);
});

test("Only a linked eligible address can be notified, with correct expiry and language rules", async t => {
  const { api, path, preview, move, notify, adjust, store, outbox, events } = await fixture(t, { language: "en" });
  const manual = store.issue("someone@example.test");
  assert.equal((await api("invitations/" + manual.id)).mailRecipient.enabled, false);
  await api("invitations/" + manual.id + "/adjust-preview", { answers: 1 }, 409);
  move(6 * day);
  assert.equal((await api("invitations?attention=expiring")).items.length, 1);
  assert.equal((await api("invitations?attention=low")).items.length, 0);
  const old = await notify({ days: 1 });
  const at = move(3 * day);
  await adjust(old, 409);
  const current = await notify({ days: 1, webSearches: 22 });
  const receipt = await adjust(current);
  assert.equal(receipt.mail.kind, "restoreBenefits");
  assert.equal(Date.parse((await api(path)).expiresAt), at + day);
  assert.match(outbox[1].text, /active again for 1 day\./);
  assert.doesNotMatch(outbox[1].text, /22|1 days/);
  const op = await notify({ answers: 1 });
  events["fake-2"] = "bounced";
  await api("mail/deliveries/sync", {});
  assert.equal((await api(path)).mailRecipient.enabled, false);
  await adjust(op, 409);
  await preview({ answers: 1 }, 409);
  await adjust({ requestId: randomUUID(), answers: 1 });
  assert.equal(outbox.length, 2);
});

test("Pending grants allow benefit-only notes and revocation suppresses retries", async t => {
  const { api, path, preview, notify, adjust, fail, outbox } = await fixture(t, { activate: false });
  await preview({ days: 3 }, 409);
  fail(() => Response.json({}, { status: 422 }));
  const op = await notify({ webSearches: 99 });
  assert.equal((await adjust(op)).mail.canRetry, true);
  assert.match(outbox[1].text, /原来的邀请即可激活/);
  assert.doesNotMatch(outbox[1].text, /\d|glinv_/);
  await api(path + "/revoke", {});
  await api("mail/deliveries/" + op.requestId + "/retry", {}, 409);
  await api(path + "/delete", {});
  assert.deepEqual((await api("mail/deliveries")).items, []);
  assert.equal(outbox.length, 2);
});

test("SQLite atomically rolls back a rejected outbox insert and does not resend unknown attempts on restart", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-mail-"));
  const file = join(dir, "test.sqlite");
  let op;
  try {
    await t.test("first process", async child => {
      const { api, path, notify, adjust, outbox, fail } = await fixture(child, { file });
      op = await notify({ days: 2 });
      const original = (await api(path)).expiresAt;
      const db = new DatabaseSync(file);
      try {
        db.exec("CREATE TRIGGER reject_mail BEFORE INSERT ON invite_mail_deliveries BEGIN SELECT raise(ABORT,'write failure'); END");
        await adjust(op, 502);
        assert.equal((await api(path)).expiresAt, original);
        assert.equal(outbox.length, 1);
        db.exec("DROP TRIGGER reject_mail");
        fail(() => { throw new Error("transport timeout"); });
        assert.equal((await adjust(op)).mail.status, "unknown");
        assert.equal(outbox.length, 2);
      } finally { db.close(); }
    });
    await t.test("restarted process", async child => {
      const { api, adjust, outbox } = await fixture(child, { file, existing: true });
      assert.equal((await adjust(op)).mail.status, "unknown");
      assert.equal((await api("mail/deliveries?issues=1")).items.length, 1);
      assert.equal(outbox.length, 0);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
