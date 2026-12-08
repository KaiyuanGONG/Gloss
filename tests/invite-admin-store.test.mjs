import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { DEFAULT_MAINLAND_BUDGET_CENTS, DEFAULT_TRIAL_LIMITS, INVITE_MS, openInviteStore } from "../server/invite-store.mjs";

const iso = ms => new Date(ms).toISOString();
const hash = str => createHash("sha256").update(str).digest("hex");
const newCode = () => "glinv_" + randomBytes(16).toString("hex");
const newToken = () => "gls_" + randomBytes(32).toString("hex");

test("Legacy invitations retain their grants, budgets and timing through the dashboard upgrade", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-admin-migration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "store.sqlite");
  const legacy = new DatabaseSync(file);
  const start = Date.UTC(2026, 9, 24, 21, 17);
  let at = start;
  const code = newCode(), token = newToken();
  legacy.exec(`CREATE TABLE invitations (
    id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, token_hash TEXT UNIQUE,
    expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, minute INTEGER, minute_requests INTEGER NOT NULL DEFAULT 0
  )`);
  legacy.prepare("INSERT INTO invitations(id,code_hash,token_hash,expires_at,requests) VALUES(?,?,?,?,?)")
    .run("legacy", hash(code), hash(token), start + INVITE_MS, 18);
  legacy.close();
  const store = openInviteStore(file, { now: () => at, totalRequests: 18 });
  try {
    const active = { id: "legacy", label: "", status: "active", issuedAt: null, activatedAt: iso(start), expiresAt: iso(start + INVITE_MS) };
    assert.deepEqual(store.listInvites(), { items: [active], nextCursor: null });
    assert.equal(store.redeem(code, token), active.expiresAt);
    assert.throws(() => store.reserve(token), { status: 429 });
    at += INVITE_MS;
    assert.deepEqual(store.listInvites().items, [{ ...active, status: "expired" }]);
    store.revoke("legacy");
    assert.deepEqual(store.listInvites().items, [{ ...active, status: "revoked" }]);
    const { id } = store.issue("  小王  ");
    assert.deepEqual(store.listInvites().items[0], {
      id, label: "小王", status: "pending", issuedAt: iso(at), activatedAt: null, expiresAt: null,
    });
  } finally { store.close(); }
});

test("A retried creation remains the same invitation across handles, first activation, and revocation", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-admin-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "store.sqlite");
  let at = Date.UTC(2026, 10, 30, 18);
  const first = openInviteStore(file, { now: () => at });
  const second = openInviteStore(file, { now: () => at });
  try {
    const code = newCode(), token = newToken();
    const created = first.issueOnce("试用一组", code);
    at += 1000;
    assert.deepEqual(second.issueOnce("试用一组", code), created);
    assert.throws(() => second.issueOnce("其他组", code), { status: 409 });
    assert.equal(first.listInvites().items.length, 1);
    first.redeem(code, token);
    const active = second.listInvites().items[0];
    assert.equal(active.issuedAt, iso(at - 1000));
    assert.equal(active.activatedAt, iso(at));
    assert.equal(active.expiresAt, iso(at + INVITE_MS));
    second.revoke(created.id);
    assert.deepEqual(second.issueOnce("试用一组", code), created);
    assert.equal(first.listInvites().items[0].status, "revoked");
    assert.throws(() => first.redeem(code, token), { status: 403 });
  } finally { first.close(); second.close(); }
});

test("Invitation pages use exclusive stable cursors and only expose dashboard fields", () => {
  const store = openInviteStore(":memory:");
  try {
    const oldest = store.issue(), middle = store.issue(), newest = store.issue("🧑".repeat(80));
    const first = store.listInvites({ limit: "2" });
    assert.deepEqual(first.items.map(i => i.id), [newest.id, middle.id]);
    assert.equal(typeof first.nextCursor, "string");
    store.issue("issued between reads");
    const second = store.listInvites({ before: first.nextCursor, limit: 2 });
    assert.deepEqual(second.items.map(i => i.id), [oldest.id]);
    assert.equal(second.nextCursor, null);
    for (const opts of [{ before: 0 }, { before: "a" }, { limit: 101 }, { limit: [] }])
      assert.throws(() => store.listInvites(opts), { status: 400 });
    assert.throws(() => store.issue("人".repeat(81)), { status: 400 });
    assert.throws(() => store.issue(null), { status: 400 });
    assert.throws(() => store.issueOnce("", "bad"), { status: 400 });
  } finally { store.close(); }
});

test("Deleting revoked invitations rolls back the full selection and cleans up linked data on success", t => {
  let at = Date.UTC(2026, 11, 1);
  const store = openInviteStore(":memory:", { now: () => at });
  t.after(() => store.close());

  const expired = store.issue("Expired invitation");
  store.redeem(expired.code, newToken());
  at += INVITE_MS;
  const application = store.applyForTrial("bulk@example.test", "other");
  const code = newCode();
  store.approveApplication(application, { code, profile: "default", label: "Linked invitation" });
  const linked = store.listApplications()[0].inviteId;
  const token = newToken();
  store.redeem(code, token);
  store.reserve(token, 0, { purpose: "answer" }).release();
  store.revoke(linked);

  const busy = store.issue("Busy invitation");
  const busyToken = newToken();
  store.redeem(busy.code, busyToken);
  const lease = store.reserve(busyToken);
  store.revoke(busy.id);

  assert.throws(() => store.deleteRevokedInvites([linked, expired.id]), { status: 409, message: /只适用于已撤销/ });
  assert.throws(() => store.deleteRevokedInvites([linked, busy.id]), { status: 409, message: /Busy invitation.*仍有请求在处理/ });
  assert.deepEqual(store.listRevokedIds(), [busy.id, linked]);
  assert.equal(store.listApplications().length, 1);
  assert.equal(store.overview().usage.answers, 1);

  lease.release();
  const missing = "a".repeat(24);
  assert.equal(store.deleteRevokedInvites([linked, busy.id, linked, missing]), 2);
  assert.equal(store.deleteRevokedInvites([linked, busy.id, missing]), 0);
  assert.deepEqual(store.listInvites().items.map(({ id }) => id), [expired.id]);
  assert.deepEqual(store.listApplications(), []);
  assert.equal(store.overview().usage.answers, 0);
  assert.throws(() => store.issueOnce("Linked invitation", code), { status: 409, code: "INVITE_ISSUE_DELETED" });
});

test("Legacy databases auto-create invite_settings, persist per-profile default limits, and aggregate historical pricing", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-settings-migration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "store.sqlite");
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE invitations (
    id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, token_hash TEXT UNIQUE,
    expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, minute INTEGER, minute_requests INTEGER NOT NULL DEFAULT 0
  )`);
  legacy.close();
  const at = Date.UTC(2026, 11, 2);
  const store = openInviteStore(file, { now: () => at });
  try {
    assert.deepEqual(store.getAllDefaultLimits(), {
      default: { ...DEFAULT_TRIAL_LIMITS, requests: 6000 },
      direct: { ...DEFAULT_TRIAL_LIMITS, requests: 6000 },
      mainland: { ...DEFAULT_TRIAL_LIMITS, requests: 6000, budgetCents: DEFAULT_MAINLAND_BUDGET_CENTS },
    });
    const customMainland = { speechMinutes: 200, answers: 80, deepAnswers: 5, webSearches: 10, requests: 100_000, budgetCents: 1_000 };
    store.setDefaultLimits("mainland", customMainland);
    assert.throws(() => store.setDefaultLimits("mainland", { ...customMainland, budgetCents: 1_001 }), { status: 400 });
    assert.throws(() => store.setDefaultLimits("default", { ...DEFAULT_TRIAL_LIMITS, requests: 100_001 }), { status: 400 });
    assert.throws(() => store.setDefaultLimits("default", { ...DEFAULT_TRIAL_LIMITS, requests: 6000, budgetCents: 8 }), { status: 400 });
    assert.deepEqual(store.getDefaultLimits("mainland"), customMainland);
    store.close();
    const reopened = openInviteStore(file, { now: () => at });
    try {
      assert.deepEqual(reopened.getDefaultLimits("mainland"), customMainland);
      const invite = reopened.issue("priced", "direct");
      const token = newToken();
      reopened.redeem(invite.code, token, { directEnabled: true });
      const lease = reopened.reserve(token, 0, { purpose: "stt", speechMs: 30_000 });
      lease.recordCost("estimated", 4_500);
      lease.release();
      assert.deepEqual(reopened.historicalPricing(), {
        direct: { invites: 1, pricedRequests: 1, requests: 1, speechMs: 30_000, totalMicros: 4_500 },
      });
    } finally { reopened.close(); }
  } finally { try { store.close(); } catch { /* already closed */ } }
});
