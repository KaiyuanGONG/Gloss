import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createInviteGateway } from "../server/invite-gateway.mjs";
import { openInviteStore } from "../server/invite-store.mjs";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 8, 1);
const newCode = () => "glinv_" + randomBytes(16).toString("hex");
const newToken = () => "gls_" + randomBytes(32).toString("hex");

function openFixture(t, now) {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-retention-"));
  const file = path.join(dir, "store.sqlite");
  const store = openInviteStore(file, { now });
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, db };
}

function approve(store, applicationId) {
  const code = newCode();
  store.approveApplication(applicationId, { code, profile: "default", policy: { limits: { answers: 12 } } });
  store.markApplicationSent(applicationId);
  return code;
}

test("A trial expires from storage at 90 days with its application, clients, adjustments and usage", t => {
  let at = START;
  const { store, db } = openFixture(t, () => at);
  const oldApplication = store.applyForTrial("old@example.test", "other");
  const oldCode = approve(store, oldApplication);
  const oldToken = newToken();
  const expiry = Date.parse(store.redeem(oldCode, oldToken));
  store.redeem(oldCode, newToken());
  const oldInvite = store.authorize(oldToken).id;
  const oldLease = store.reserve(oldToken, 0, { purpose: "answer" });
  store.adjust(oldInvite, "old-adjustment", { answers: 1 });
  const currentApplication = store.applyForTrial("current@example.test", "other");
  const currentCode = approve(store, currentApplication);

  at = expiry + 89 * DAY;
  const currentToken = newToken();
  store.redeem(currentCode, currentToken);
  const currentInvite = store.authorize(currentToken).id;
  store.reserve(currentToken, 0, { purpose: "answer" }).release();
  store.adjust(currentInvite, "current-adjustment", { answers: 1 });

  const countsFor = invite => [
    db.prepare("SELECT count(*) AS n FROM invite_applications WHERE invite_id=?").get(invite).n,
    db.prepare("SELECT count(*) AS n FROM invite_clients WHERE invite_id=?").get(invite).n,
    db.prepare("SELECT count(*) AS n FROM invite_adjustments WHERE invite_id=?").get(invite).n,
  ];
  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  store.pruneExpired(at);
  assert.deepEqual(countsFor(oldInvite), [1, 2, 1]);
  assert.equal(store.overview().usage.answers, 2);

  store.pruneExpired(expiry + 90 * DAY - 1);
  assert.deepEqual(countsFor(oldInvite), [1, 2, 1]);

  at = expiry + 90 * DAY;
  const currentLease = store.reserve(currentToken);
  store.pruneExpired();
  store.pruneExpired();
  assert.deepEqual(store.listInvites().items.map(i => i.id), [currentInvite]);
  assert.deepEqual(store.listApplications().map(a => a.id), [currentApplication]);
  assert.deepEqual(countsFor(oldInvite), [0, 0, 0]);
  assert.deepEqual(countsFor(currentInvite), [1, 1, 1]);
  assert.equal(store.overview().usage.answers, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM active_requests").get().n, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  oldLease.release();
  currentLease.release();
  assert.equal(store.authorize(currentToken).id, currentInvite);
});

test("Revoked invitations age from their first revocation, including retries", () => {
  let at = START;
  const store = openInviteStore(":memory:", { now: () => at });
  try {
    const active = store.issue();
    store.redeem(active.code, newToken());
    const unactivated = store.issue();
    const revokedAt = START + DAY;
    at = revokedAt;
    store.revoke(active.id);
    store.revoke(unactivated.id);

    at = revokedAt + 89 * DAY;
    store.revoke(active.id);
    store.revoke(unactivated.id);
    store.pruneExpired();
    assert.deepEqual(store.listInvites().items.map(i => i.id), [unactivated.id, active.id]);

    at = revokedAt + 90 * DAY;
    store.pruneExpired();
    assert.deepEqual(store.listInvites().items, []);
  } finally { store.close(); }
});

test("Pending applications and invites age from request or issue, and late approval keeps the application linked", t => {
  let at = START;
  const { db, store } = openFixture(t, () => at);
  store.applyForTrial("stale@example.test", "other");
  const newlyApproved = store.applyForTrial("newly-approved@example.test", "other");
  const staleApproved = store.applyForTrial("stale-approved@example.test", "other");
  approve(store, staleApproved);
  store.issue("Old unlinked invitation");
  // An older database may contain child rows with missing parents.
  db.prepare("INSERT INTO invite_clients (token_hash, invite_id) VALUES (?, ?)").run("orphaned-token", "missing-id");
  db.exec("PRAGMA foreign_keys=OFF");
  db.prepare("INSERT INTO invite_applications(id,email,region,requested_at,invite_id) VALUES(?,?,?,?,?)")
    .run("orphaned-app", "orphan@example.test", "other", at, "missing-id");
  db.prepare("INSERT INTO invite_adjustments(request_id,invite_id,changes) VALUES(?,?,?)")
    .run("orphaned-adjustment", "missing-id", "{}");
  db.exec("PRAGMA foreign_keys=ON");

  at = START + DAY;
  const recentApplication = store.applyForTrial("recent@example.test", "other");
  store.issue("Recent unused invitation");

  at = START + 90 * DAY;
  const newCode = approve(store, newlyApproved);
  store.pruneExpired();
  assert.deepEqual(store.listApplications().map(a => a.id), [recentApplication, newlyApproved]);
  assert.deepEqual(store.listInvites().items.map(i => i.label), ["试用申请 · " + newlyApproved.slice(-8), "Recent unused invitation"]);
  store.authorizeDownload(newCode);
  assert.equal(db.prepare("SELECT count(*) AS n FROM invite_clients").get().n, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("Legacy revoked invitations without dates get a retention period from their first migration", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gloss-retention-legacy-"));
  const file = path.join(dir, "store.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE invitations (
    id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, token_hash TEXT UNIQUE,
    expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, minute INTEGER, minute_requests INTEGER NOT NULL DEFAULT 0
  )`);
  legacy.exec("INSERT INTO invitations (id, code_hash, revoked) VALUES ('old-revoked', 'hash', 1)");
  legacy.close();

  let at = START;
  const first = openInviteStore(file, { now: () => at });
  first.close();
  at += 89 * DAY;
  const store = openInviteStore(file, { now: () => at });
  try {
    store.pruneExpired();
    assert.deepEqual(store.listInvites().items.map(i => i.id), ["old-revoked"]);
    at += DAY;
    store.pruneExpired();
    assert.deepEqual(store.listInvites().items, []);
  } finally { store.close(); }
});

test("The gateway prunes on startup and again every 24 hours", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let at = START;
  const store = openInviteStore(":memory:", { now: () => at });
  try {
    store.applyForTrial("first@example.test", "other");
    at += DAY;
    const second = store.applyForTrial("second@example.test", "other");

    at = START + 90 * DAY;
    createInviteGateway({ store, upstreamKey: "fixture" });
    assert.deepEqual(store.listApplications().map(a => a.id), [second]);

    at += DAY - 1;
    t.mock.timers.tick(DAY - 1);
    assert.deepEqual(store.listApplications().map(a => a.id), [second]);

    at += 1;
    t.mock.timers.tick(1);
    assert.deepEqual(store.listApplications(), []);
  } finally { store.close(); }
});
