// Operator-side only. Both the CLI and the gateway use the same SQLite file.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createInviteDiagnostics } from "./invite-diagnostics.mjs";
import { openMailStore } from "./invite-mail-store.mjs";

export const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAINLAND_INVITE_BUDGET_MICROS = 80_000;
export const DEFAULT_MAINLAND_BUDGET_CENTS = 8;
export const DEFAULT_TRIAL_LIMITS = { speechMinutes: 120, answers: 60, deepAnswers: 10, webSearches: 20 };
export const MAX_TRIAL_LIMITS = {
  speechMinutes: 10_000, answers: 10_000, deepAnswers: 10_000, webSearches: 10_000, requests: 100_000, budgetCents: 1_000,
};
export const MAX_APPLICATION_NOTE_LENGTH = 500;
export const QUOTA_ALERT_THRESHOLD = 0.8;
export const inviteError = (status, message) => Object.assign(new Error(message), { status });

const VALID_PROFILES = new Set(["default", "direct", "mainland"]);
const QUOTA_MIN = { speechMinutes: 1, answers: 1, deepAnswers: 0, webSearches: 0, requests: 1 };

export function validateTrialLimits(profile, input, { maxRequests = MAX_TRIAL_LIMITS.requests, allowPartial = true } = {}) {
  if (!VALID_PROFILES.has(profile)) throw inviteError(400, "Unknown invitation profile.");
  if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input)))
    throw inviteError(400, "请填写有效的初始额度。");
  const quotaMax = {
    speechMinutes: MAX_TRIAL_LIMITS.speechMinutes,
    answers: MAX_TRIAL_LIMITS.answers,
    deepAnswers: MAX_TRIAL_LIMITS.deepAnswers,
    webSearches: MAX_TRIAL_LIMITS.webSearches,
    requests: Math.max(MAX_TRIAL_LIMITS.requests, maxRequests),
  };
  const out = {};
  for (const [key, max] of Object.entries(quotaMax)) {
    const value = input?.[key];
    if (value === undefined) {
      if (!allowPartial) throw inviteError(400, "请填写有效的初始额度。");
      continue;
    }
    if (!Number.isSafeInteger(value) || value < QUOTA_MIN[key] || value > max)
      throw inviteError(400, "请填写有效的初始额度。");
    out[key] = value;
  }
  const budgetCents = input?.budgetCents;
  if (profile !== "mainland" && budgetCents !== undefined)
    throw inviteError(400, "大陆预算仅适用于大陆档位。");
  if (profile === "mainland" && (budgetCents !== undefined || !allowPartial)) {
    if (!Number.isSafeInteger(budgetCents) || budgetCents < 1 || budgetCents > MAX_TRIAL_LIMITS.budgetCents)
      throw inviteError(400, `大陆预算须在 1 到 ${MAX_TRIAL_LIMITS.budgetCents} 美分之间。`);
    out.budgetCents = budgetCents;
  }
  return out;
}
const digest = (value) => createHash("sha256").update(value).digest("hex");
const inactive = () => inviteError(403, "This invitation has expired or was revoked.");
const quotaError = (code = "INVITE_QUOTA_EXHAUSTED") => Object.assign(inviteError(429, "Invitation request limit reached."), { code });
const DAY_MS = INVITE_MS / 7;
const RETENTION_MS = 90 * DAY_MS;

function invitationStatus(row, at) {
  if (row.revoked) return "revoked";
  if (row.expires_at === null) return "pending";
  return row.expires_at <= at ? "expired" : "active";
}

function inviteLabel(value) {
  if (typeof value !== "string" || Array.from(value.trim()).length > 80)
    throw inviteError(400, "Invitation label must be at most 80 characters.");
  return value.trim();
}

function usageFor(row) {
  return {
    speechMs: row.speech_ms, answers: row.answers, deepAnswers: row.deep_answers, webSearches: row.web_searches ?? 0, requests: row.requests,
    reportedMicros: row.reported_micros, estimatedMicros: row.estimated_micros,
    pricedRequests: row.priced_requests, reservedMicros: row.reserved_micros,
  };
}

function positiveInteger(value, name) {
  const parsed = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw inviteError(400, "Invalid " + name + ".");
  return parsed;
}

function invitationFilters(q, profile, status = "") {
  if (typeof q !== "string" || q.length > 80 || !["", "default", "direct", "mainland"].includes(profile) ||
      !["", "pending", "active", "expired", "revoked"].includes(status)) throw inviteError(400, "Invalid invitation filters.");
  return { $search: q.trim(), $profile: profile };
}

export function openInviteStore(file, { now = Date.now, perMinute = 600, totalRequests = 6000, maxActive = 12 } = {}) {
  if (![perMinute, totalRequests, maxActive].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error("Invitation request limits must be positive integers.");
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, token_hash TEXT UNIQUE,
      expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0,
      requests INTEGER NOT NULL DEFAULT 0, minute INTEGER, minute_requests INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS active_requests (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, until_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS active_token ON active_requests(token_hash);
    CREATE INDEX IF NOT EXISTS active_expiry ON active_requests(until_ms);
    CREATE TABLE IF NOT EXISTS invite_clients (token_hash TEXT PRIMARY KEY, invite_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS clients_by_invite ON invite_clients(invite_id);
    CREATE TABLE IF NOT EXISTS invite_applications (
      id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, region TEXT NOT NULL,
      requested_at INTEGER NOT NULL, invite_id TEXT UNIQUE REFERENCES invitations(id), sent_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS applications_by_email ON invite_applications(email);
    CREATE INDEX IF NOT EXISTS applications_by_time ON invite_applications(requested_at);
    CREATE TABLE IF NOT EXISTS invite_adjustments (
      request_id TEXT PRIMARY KEY, invite_id TEXT NOT NULL REFERENCES invitations(id), changes TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS adjustments_by_invite ON invite_adjustments(invite_id);
    CREATE TABLE IF NOT EXISTS invite_payment_alerts (provider TEXT PRIMARY KEY, last_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invite_quota_alerts (
      invite_id TEXT NOT NULL REFERENCES invitations(id),
      metric TEXT NOT NULL,
      alerted_at INTEGER NOT NULL,
      PRIMARY KEY (invite_id, metric)
    );
    CREATE TABLE IF NOT EXISTS invite_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TEMP TABLE prunable_invitations (id TEXT PRIMARY KEY);
  `);
  // Both the operator CLI and the serving process may open an older file.
  // Inspect and upgrade it under the same writer lock. Legacy creation times
  // are unknown; a null date preserves that distinction in the dashboard.
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(invitations)").all().map(row => row.name);
    if (!columns.includes("label")) db.exec("ALTER TABLE invitations ADD COLUMN label TEXT NOT NULL DEFAULT ''");
    if (!columns.includes("original_label")) db.exec("ALTER TABLE invitations ADD COLUMN original_label TEXT");
    if (!columns.includes("issued_at")) db.exec("ALTER TABLE invitations ADD COLUMN issued_at INTEGER");
    if (!columns.includes("profile")) db.exec("ALTER TABLE invitations ADD COLUMN profile TEXT NOT NULL DEFAULT 'default'");
    if (!columns.includes("reserved_micros")) db.exec("ALTER TABLE invitations ADD COLUMN reserved_micros INTEGER NOT NULL DEFAULT 0");
    if (!columns.includes("policy")) db.exec("ALTER TABLE invitations ADD COLUMN policy TEXT");
    if (!columns.includes("activated_at")) db.exec("ALTER TABLE invitations ADD COLUMN activated_at INTEGER");
    if (!columns.includes("revoked_at")) {
      db.exec("ALTER TABLE invitations ADD COLUMN revoked_at INTEGER");
      // Older records lack the revocation date. Start their revocation clock at migration.
      db.prepare("UPDATE invitations SET revoked_at=? WHERE revoked=1").run(now());
    }
    db.prepare("UPDATE invitations SET activated_at=expires_at-? WHERE activated_at IS NULL AND expires_at IS NOT NULL").run(INVITE_MS);
    for (const column of ["speech_ms", "answers", "deep_answers", "web_searches", "reported_micros", "estimated_micros", "priced_requests"])
      if (!columns.includes(column)) db.exec(`ALTER TABLE invitations ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    const adjustmentColumns = db.prepare("PRAGMA table_info(invite_adjustments)").all().map(row => row.name);
    if (!adjustmentColumns.includes("created_at")) db.exec("ALTER TABLE invite_adjustments ADD COLUMN created_at INTEGER");
    const applicationColumns = db.prepare("PRAGMA table_info(invite_applications)").all().map(row => row.name);
    if (!applicationColumns.includes("mail_id")) db.exec("ALTER TABLE invite_applications ADD COLUMN mail_id TEXT");
    if (!applicationColumns.includes("mail_status")) db.exec("ALTER TABLE invite_applications ADD COLUMN mail_status TEXT");
    if (!applicationColumns.includes("mail_status_checked_at"))
      db.exec("ALTER TABLE invite_applications ADD COLUMN mail_status_checked_at INTEGER");
    if (!applicationColumns.includes("language"))
      db.exec("ALTER TABLE invite_applications ADD COLUMN language TEXT NOT NULL DEFAULT 'zh'");
    if (!applicationColumns.includes("note"))
      db.exec("ALTER TABLE invite_applications ADD COLUMN note TEXT NOT NULL DEFAULT ''");
    db.exec(`CREATE TABLE IF NOT EXISTS invite_application_intake (
      source_hash TEXT NOT NULL, requested_at INTEGER NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS invite_application_resends (
      application_id TEXT NOT NULL REFERENCES invite_applications(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      PRIMARY KEY (application_id,request_id)
    );
    CREATE TABLE IF NOT EXISTS invite_deleted_codes (
      code_hash TEXT PRIMARY KEY NOT NULL, deleted_at INTEGER NOT NULL
    )`);
    db.exec("INSERT OR IGNORE INTO invite_clients(token_hash,invite_id) SELECT token_hash,id FROM invitations WHERE token_hash IS NOT NULL");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  const mail = openMailStore(db, now);
  const diagnostics = createInviteDiagnostics(db, now);
  const insert = db.prepare(`INSERT INTO invitations(id,code_hash,label,issued_at,profile,policy)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM invite_deleted_codes WHERE code_hash=?)
    ON CONFLICT DO NOTHING`);
  const inviteFields = `i.id, i.label, i.issued_at, i.activated_at, i.expires_at, i.revoked, i.profile, i.policy,
    i.speech_ms, i.answers, i.deep_answers, i.web_searches, i.requests, i.reported_micros, i.estimated_micros, i.priced_requests, i.reserved_micros,
    i.code_hash, a.id AS application_id`;
  const detail = db.prepare(`SELECT ${inviteFields} FROM invitations i LEFT JOIN invite_applications a ON a.invite_id=i.id WHERE i.id=?`);
  const searchInvitations = `($search='' OR instr(lower(i.label), lower($search))>0 OR instr(i.id, lower($search))>0)
    AND ($profile='' OR i.profile=$profile)`;
  const lowLimit = [
    ["speechMinutes", "i.speech_ms", 60_000], ["answers", "i.answers"], ["deepAnswers", "i.deep_answers"],
    ["webSearches", "i.web_searches"], ["requests", "i.requests"],
  ].map(([key, amount, unit = 1]) => {
    const value = `json_extract(i.policy,'$.limits.${key}')`;
    const limit = key === "requests" ? `coalesce(${value},${totalRequests})` : value;
    return `(${limit}>0 AND ${amount}*5 >= ${limit}*4*${unit})`;
  }).join(" OR ");
  const page = db.prepare(`SELECT i.rowid AS cursor, ${inviteFields} FROM invitations i LEFT JOIN invite_applications a ON a.invite_id=i.id
    WHERE i.rowid <= coalesce($before, 9223372036854775807)
      AND ${searchInvitations}
      AND ($status='' OR $status=CASE WHEN i.revoked=1 THEN 'revoked' WHEN i.expires_at IS NULL THEN 'pending'
        WHEN i.expires_at<=$at THEN 'expired' ELSE 'active' END)
      AND ($attention='' OR (i.revoked=0 AND (i.expires_at IS NULL OR i.expires_at>$at) AND (
        ($attention='expiring' AND i.expires_at <= $at+${DAY_MS}) OR
        ($attention='low' AND (${lowLimit} OR (i.profile='mainland' AND
          i.reserved_micros*5 >= coalesce(json_extract(i.policy,'$.mainlandBudgetMicros'),${MAINLAND_INVITE_BUDGET_MICROS})*4)))
      )))
    ORDER BY i.rowid DESC LIMIT $size`);
  const revokedIds = db.prepare(`SELECT i.id FROM invitations i WHERE i.revoked=1 AND ${searchInvitations} ORDER BY i.rowid DESC`);
  const totals = db.prepare(`SELECT
    coalesce(sum(revoked=0 AND expires_at>?),0) AS active, count(*) AS total,
    coalesce(sum(speech_ms),0) AS speech_ms, coalesce(sum(answers),0) AS answers,
    coalesce(sum(deep_answers),0) AS deep_answers, coalesce(sum(web_searches),0) AS web_searches, coalesce(sum(requests),0) AS requests,
    coalesce(sum(reported_micros),0) AS reported_micros, coalesce(sum(estimated_micros),0) AS estimated_micros,
    coalesce(sum(priced_requests),0) AS priced_requests, coalesce(sum(reserved_micros),0) AS reserved_micros FROM invitations`);
  const recordSpend = db.prepare(`UPDATE invitations SET reported_micros=reported_micros+?,
    estimated_micros=estimated_micros+?, priced_requests=priced_requests+1 WHERE id=?`);
  const recordPaymentAlert = db.prepare(`INSERT INTO invite_payment_alerts(provider,last_at) VALUES(?,?)
    ON CONFLICT(provider) DO UPDATE SET last_at=excluded.last_at`);
  const recordQuotaAlert = db.prepare(`INSERT OR IGNORE INTO invite_quota_alerts(invite_id,metric,alerted_at) VALUES(?,?,?)`);
  const recentPaymentAlerts = db.prepare("SELECT provider,last_at FROM invite_payment_alerts WHERE last_at>? ORDER BY last_at DESC");
  const getSettingRow = db.prepare("SELECT value FROM invite_settings WHERE key=?");
  const setSettingRow = db.prepare(`INSERT INTO invite_settings(key,value,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
  const historicalPricingRows = db.prepare(`SELECT profile,
    count(*) AS invites,
    coalesce(sum(priced_requests),0) AS priced_requests,
    coalesce(sum(requests),0) AS requests,
    coalesce(sum(speech_ms),0) AS speech_ms,
    coalesce(sum(reported_micros + estimated_micros),0) AS total_micros
    FROM invitations WHERE priced_requests>0 GROUP BY profile`);
  const adjustmentById = db.prepare("SELECT invite_id,changes FROM invite_adjustments WHERE request_id=?");
  const saveAdjustment = db.prepare("INSERT INTO invite_adjustments(request_id,invite_id,changes,created_at) VALUES(?,?,?,?)");
  const adjustmentHistory = db.prepare("SELECT created_at,changes FROM invite_adjustments WHERE invite_id=? ORDER BY rowid DESC LIMIT 50");
  const adjustmentTarget = db.prepare("SELECT label,expires_at,revoked,profile,policy FROM invitations WHERE id=?");
  const updateGrant = db.prepare("UPDATE invitations SET label=?,original_label=coalesce(original_label,?),expires_at=?,policy=? WHERE id=?");
  const claim = db.prepare(`
    UPDATE invitations SET token_hash=?, activated_at=?, expires_at=?
    WHERE id=? AND expires_at IS NULL AND revoked=0
  `);
  const byCode = db.prepare("SELECT id, coalesce(original_label,label) AS issued_label, expires_at, revoked, profile FROM invitations WHERE code_hash=?");
  const byToken = db.prepare(`SELECT i.* FROM invitations i JOIN invite_clients c ON i.id=c.invite_id WHERE c.token_hash=?`);
  const byId = db.prepare("SELECT expires_at FROM invitations WHERE id=?");
  const addClient = db.prepare("INSERT INTO invite_clients(token_hash,invite_id) VALUES(?,?) ON CONFLICT(token_hash) DO NOTHING");
  const revoke = db.prepare("UPDATE invitations SET revoked=1,revoked_at=coalesce(revoked_at,?) WHERE id=?");
  const clearExpired = db.prepare("DELETE FROM active_requests WHERE until_ms<=?");
  const countActive = db.prepare(`SELECT COUNT(*) AS n FROM active_requests a JOIN invite_clients c ON a.token_hash=c.token_hash WHERE c.invite_id=?`);
  const hasLiveRequest = db.prepare(`SELECT 1 FROM active_requests a JOIN invite_clients c ON a.token_hash=c.token_hash
    WHERE c.invite_id=? AND a.until_ms>? LIMIT 1`);
  const openRequest = db.prepare("INSERT INTO active_requests(id,token_hash,until_ms) VALUES(?,?,?)");
  const finishRequest = db.prepare("DELETE FROM active_requests WHERE id=?");
  // A live session reserves one request. Accrue only the additional audio
  // under the same lease, even when another device is using the invitation.
  const accrueSpeech = db.prepare(`
    UPDATE invitations SET speech_ms=speech_ms+?, reserved_micros=reserved_micros+?
    WHERE id=? AND revoked=0 AND speech_ms+?<=? AND reserved_micros+?<=?
      AND EXISTS (SELECT 1 FROM active_requests WHERE id=?)
    RETURNING speech_ms, reserved_micros
  `);
  const charge = db.prepare(`
    UPDATE invitations SET requests=requests+1,
      minute_requests=CASE WHEN minute=? THEN minute_requests+1 ELSE 1 END, minute=?, reserved_micros=reserved_micros+?,
      speech_ms=speech_ms+?, answers=answers+?, deep_answers=deep_answers+?, web_searches=web_searches+?
    WHERE id=? AND revoked=0 AND expires_at>? AND requests<?
      AND (minute IS NULL OR minute<>? OR minute_requests<?)
  `);
  const findApplication = db.prepare(`
    SELECT a.id FROM invite_applications a LEFT JOIN invitations i ON i.id=a.invite_id
    WHERE a.email=? AND (a.invite_id IS NULL OR (i.revoked=0 AND (i.expires_at IS NULL OR i.expires_at>?))) LIMIT 1
  `);
  const countRecentApplications = db.prepare("SELECT COUNT(*) AS n FROM invite_applications WHERE requested_at>?");
  const forgetIntake = db.prepare("DELETE FROM invite_application_intake WHERE requested_at<=?");
  const intakeCounts = db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE source_hash=?) AS source FROM invite_application_intake");
  const recordIntake = db.prepare("INSERT INTO invite_application_intake VALUES(?,?)");
  const insertApplication = db.prepare("INSERT INTO invite_applications(id,email,region,requested_at,language,note) VALUES(?,?,?,?,?,?)");
  const pendingMailOrApproval = "(a.sent_at IS NULL AND (i.revoked IS NULL OR i.revoked=0) AND (i.expires_at IS NULL OR i.expires_at>$at))";
  const applicationJoin = "FROM invite_applications a LEFT JOIN invitations i ON i.id=a.invite_id";
  const applicationRows = db.prepare(`
    SELECT * FROM (SELECT a.*, a.rowid AS cursor, ${pendingMailOrApproval} AS priority,
      i.id AS linked_invite, i.label, i.profile, i.revoked, i.expires_at ${applicationJoin})
    WHERE $priority IS NULL OR priority<$priority OR (priority=$priority AND cursor<$cursor)
    ORDER BY priority DESC, cursor DESC LIMIT 51`);
  const applicationTotals = db.prepare(`SELECT count(*) AS total,
    count(*) FILTER (WHERE a.invite_id IS NULL) AS waiting,
    count(*) FILTER (WHERE a.invite_id IS NOT NULL AND ${pendingMailOrApproval}) AS failed ${applicationJoin}`);
  const removePendingApplication = db.prepare("DELETE FROM invite_applications WHERE id=? AND invite_id IS NULL");
  const applicationById = db.prepare(`
    SELECT a.*, i.profile, i.revoked, i.expires_at, i.code_hash FROM invite_applications a
    LEFT JOIN invitations i ON i.id=a.invite_id WHERE a.id=?
  `);
  const linkApplication = db.prepare("UPDATE invite_applications SET invite_id=? WHERE id=?");
  const markApprovalSent = db.prepare(`UPDATE invite_applications SET sent_at=?,mail_id=?,mail_status=?
    WHERE id=? AND sent_at IS NULL`);
  const completedResend = db.prepare("SELECT 1 FROM invite_application_resends WHERE application_id=? AND request_id=?");
  const saveResend = db.prepare(`INSERT INTO invite_application_resends(application_id,request_id)
    SELECT id,? FROM invite_applications WHERE id=?
    ON CONFLICT(application_id,request_id) DO NOTHING`);
  const markResendSent = db.prepare(`UPDATE invite_applications
    SET sent_at=?,mail_id=?,mail_status='sent',mail_status_checked_at=NULL WHERE id=?`);
  const pendingMail = db.prepare(`
    SELECT id, mail_id AS mailId FROM invite_applications
    WHERE mail_id IS NOT NULL AND sent_at>=?
      AND coalesce(mail_status,'') NOT IN ('delivered','bounced','complained','failed','suppressed','opened','clicked')
    ORDER BY mail_status_checked_at, sent_at DESC, rowid DESC LIMIT 12
  `);
  const saveMailStatus = db.prepare(`UPDATE invite_applications
    SET mail_status=coalesce(?,mail_status),mail_status_checked_at=? WHERE id=? AND mail_id=?`);
  const selectPrunableInvitations = db.prepare(`
    INSERT INTO prunable_invitations(id)
    SELECT i.id FROM invitations i LEFT JOIN invite_applications a ON a.invite_id=i.id
    WHERE i.expires_at<=$cutoff OR (i.revoked=1 AND i.revoked_at<=$cutoff)
      OR (i.revoked=0 AND i.expires_at IS NULL AND i.activated_at IS NULL
        AND coalesce(i.issued_at,a.requested_at)<=$cutoff)
  `);
  const deleteStaleApplications = db.prepare(`
    DELETE FROM invite_applications WHERE requested_at<=?
      AND NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_applications.invite_id)
  `);
  const selectInvitationForDeletion = db.prepare("INSERT INTO prunable_invitations(id) VALUES(?)");
  const rememberDeletedCode = db.prepare(`INSERT INTO invite_deleted_codes(code_hash,deleted_at)
    SELECT code_hash,? FROM invitations WHERE id=?`);
  const pruneDeletedCodes = db.prepare("DELETE FROM invite_deleted_codes WHERE deleted_at<=?");
  let pruneTimer;

  function deleteSelectedInvitations() {
    db.exec(`
      DELETE FROM active_requests WHERE token_hash IN (
        SELECT token_hash FROM invite_clients WHERE invite_id IN (SELECT id FROM prunable_invitations)
      );
      DELETE FROM invite_clients WHERE invite_id IN (SELECT id FROM prunable_invitations);
      DELETE FROM invite_adjustments WHERE invite_id IN (SELECT id FROM prunable_invitations);
      DELETE FROM invite_quota_alerts WHERE invite_id IN (SELECT id FROM prunable_invitations);
      DELETE FROM invite_diagnostics WHERE inviteId IN (SELECT id FROM prunable_invitations);
      DELETE FROM invite_applications WHERE invite_id IN (SELECT id FROM prunable_invitations);
      DELETE FROM invitations WHERE id IN (SELECT id FROM prunable_invitations);
      DELETE FROM prunable_invitations;
    `);
  }

  function deleteInvitations(ids, { revokedOnly = false } = {}) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const at = now();
      let deleted = 0;
      for (const id of ids) {
        const row = detail.get(id);
        if (!row) continue;
        const status = invitationStatus(row, at);
        if (!(status === "revoked" || (!revokedOnly && status === "expired")))
          throw inviteError(409, revokedOnly ? "批量删除只适用于已撤销的邀请。" : "只能永久删除已到期或已撤销的邀请。");
        if (hasLiveRequest.get(id, at)) throw inviteError(409, revokedOnly
          ? `「${row.label || "未备注"}」（${id}）仍有请求在处理，请取消勾选或稍后重试。`
          : "这份邀请仍有请求在处理，请稍后删除。");
        // A retried issuance must not restore the deleted code during the admin session.
        rememberDeletedCode.run(at, id);
        selectInvitationForDeletion.run(id);
        deleted++;
      }
      if (deleted) deleteSelectedInvitations();
      db.exec("COMMIT");
      return deleted;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function pruneExpired(nowMs = now()) {
    const cutoff = nowMs - RETENTION_MS;
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(cutoff))
      throw new TypeError("Retention cleanup requires a timestamp in milliseconds.");

    db.exec("BEGIN IMMEDIATE");
    try {
      // Keep the candidate set stable while removing the foreign-key dependents.
      selectPrunableInvitations.run({ $cutoff: cutoff });
      deleteStaleApplications.run(cutoff);
      mail.prune(nowMs);
      diagnostics.prune(nowMs);
      forgetIntake.run(nowMs - DAY_MS);
      clearExpired.run(nowMs);
      deleteSelectedInvitations();
      pruneDeletedCodes.run(cutoff);
      db.exec(`
        DELETE FROM active_requests WHERE NOT EXISTS (
          SELECT 1 FROM invite_clients c JOIN invitations i ON i.id=c.invite_id
          WHERE c.token_hash=active_requests.token_hash
        );
        DELETE FROM invite_clients WHERE NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_clients.invite_id);
        DELETE FROM invite_adjustments WHERE NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_adjustments.invite_id);
        DELETE FROM invite_quota_alerts WHERE NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_quota_alerts.invite_id);
        COMMIT;
      `);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function authorizedRow(token) {
    if (typeof token !== "string" || !/^gls_[a-f0-9]{64}$/.test(token))
      throw inviteError(401, "A Gloss invitation token is required.");
    const tokenHash = digest(token);
    const row = byToken.get(tokenHash);
    if (!row) throw inviteError(401, "Unknown invitation token.");
    if (row.revoked || Number(row.expires_at) <= now())
      throw Object.assign(inactive(), { inviteId: row.id, gateReason: "invite_inactive" });
    return { tokenHash, row };
  }
  function authorize(token) {
    const { tokenHash, row } = authorizedRow(token);
    return { tokenHash, id: row.id, expiresAt: Number(row.expires_at), profile: row.profile, policy: row.policy ? JSON.parse(row.policy) : null };
  }
  function issueOnce(label, code, profile = "default", policy = null, { id: customId } = {}) {
    label = inviteLabel(label);
    if (typeof code !== "string" || !/^glinv_[a-f0-9]{32}$/.test(code))
      throw inviteError(400, "Invalid invitation format.");
    if (customId !== undefined && (typeof customId !== "string" || !/^[a-f0-9]{24}$/.test(customId)))
      throw inviteError(400, "Invalid invitation ID.");
    if (!["default", "direct", "mainland"].includes(profile)) throw inviteError(400, "Unknown invitation profile.");
    const codeHash = digest(code);
    const id = customId ?? randomBytes(12).toString("hex");
    if (insert.run(id, codeHash, label, now(), profile, policy ? JSON.stringify(policy) : null, codeHash).changes) return { id, code };
    const existing = byCode.get(codeHash);
    if (!existing) throw Object.assign(inviteError(409, "原邀请已永久删除。再次点「生成邀请」即可签发新邀请。"), { code: "INVITE_ISSUE_DELETED" });
    if (existing.issued_label !== label) throw inviteError(409, "This invitation was issued with a different label.");
    // A retry preserves the invitation's original routing after the default changes.
    return { id: existing.id, code };
  }
  function invitationItem(row, at, includeUsage, includeLinkMeta = false) {
    const policy = includeUsage && row.policy ? JSON.parse(row.policy) : null;
    return {
      id: row.id, label: row.label, status: invitationStatus(row, at),
      ...(row.profile !== "default" ? { profile: row.profile } : {}),
      issuedAt: row.issued_at === null ? null : new Date(row.issued_at).toISOString(),
      activatedAt: row.activated_at === null ? null : new Date(row.activated_at).toISOString(),
      expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
      ...(includeUsage ? { policy, usage: usageFor(row), limits: { requests: totalRequests, ...policy?.limits },
        ...(row.profile === "mainland" ? { budgetMicros: policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS } : {}),
      } : {}),
      ...(includeLinkMeta ? { codeHash: row.code_hash, applicationId: row.application_id ?? null } : {}),
    };
  }
  function application(id) {
    const row = applicationById.get(id);
    if (!row) throw inviteError(404, "找不到这份试用申请。");
    const status = invitationStatus(row, now());
    if (status === "revoked" || status === "expired") throw inviteError(409, "这份申请的邀请已撤销或已到期。");
    return row;
  }
  function checkApplicationCode(row, code) {
    if (!row.code_hash) throw inviteError(409, "这份申请尚未生成邀请。");
    if (row.code_hash !== digest(code)) throw inviteError(503, "发码配置已变更，请联系管理员。");
  }
  function applicationPage(before) {
    if (before !== undefined && (typeof before !== "string" || !/^[01]\.[1-9]\d{0,15}$/.test(before)))
      throw inviteError(400, "无效的申请页码。");
    const [priority = null, cursor = null] = before === undefined ? [] : before.split(".").map(Number);
    if (cursor !== null && !Number.isSafeInteger(cursor)) throw inviteError(400, "无效的申请页码。");
    const at = now();
    const rows = applicationRows.all({ $at: at, $priority: priority, $cursor: cursor });
    const nextCursor = rows.length > 50 ? rows[49].priority + "." + rows[49].cursor : null;
    const items = rows.slice(0, 50).map(row => {
      const inviteStatus = row.linked_invite ? invitationStatus(row, at) : null;
      const closed = row.invite_id && inviteStatus !== "active" && inviteStatus !== "pending";
      return {
        id: row.id, email: row.email, region: row.region, profile: row.profile,
        status: closed ? "closed" : row.sent_at !== null ? "sent" : row.invite_id ? "send_failed" : "pending",
        requestedAt: new Date(row.requested_at).toISOString(),
        sentAt: row.sent_at === null ? null : new Date(row.sent_at).toISOString(),
        inviteId: row.invite_id, inviteLabel: row.label, inviteStatus,
        mailId: row.mail_id, mailStatus: row.mail_status,
        note: row.note ?? "",
      };
    });
    return { items, ...applicationTotals.get({ $at: at }), nextCursor };
  }
  function defaultLimitsFor(profile) {
    if (!VALID_PROFILES.has(profile)) throw inviteError(400, "Unknown invitation profile.");
    const base = {
      ...DEFAULT_TRIAL_LIMITS,
      requests: totalRequests,
      ...(profile === "mainland" ? { budgetCents: DEFAULT_MAINLAND_BUDGET_CENTS } : {}),
    };
    const row = getSettingRow.get("default_limits:" + profile);
    if (!row) return base;
    try {
      const parsed = JSON.parse(row.value);
      return { ...base, ...validateTrialLimits(profile, parsed, { maxRequests: Math.max(MAX_TRIAL_LIMITS.requests, totalRequests), allowPartial: true }) };
    } catch {
      return base;
    }
  }
  return {
    requestLimit: totalRequests,
    diagnostics,
    mail,
    maxActive,
    getDefaultLimits: defaultLimitsFor,
    getAllDefaultLimits() {
      return {
        default: defaultLimitsFor("default"),
        direct: defaultLimitsFor("direct"),
        mainland: defaultLimitsFor("mainland"),
      };
    },
    setDefaultLimits(profile, limits) {
      const validated = validateTrialLimits(profile, limits, {
        maxRequests: Math.max(MAX_TRIAL_LIMITS.requests, totalRequests),
        allowPartial: false,
      });
      setSettingRow.run("default_limits:" + profile, JSON.stringify(validated), now());
      return validated;
    },
    historicalPricing() {
      const result = {};
      for (const row of historicalPricingRows.all()) {
        result[row.profile] = {
          invites: row.invites,
          pricedRequests: row.priced_requests,
          requests: row.requests,
          speechMs: row.speech_ms,
          totalMicros: row.total_micros,
        };
      }
      return result;
    },
    pruneExpired,
    startPruning() {
      if (pruneTimer) return;
      pruneExpired();
      pruneTimer = setInterval(() => {
        try { pruneExpired(); }
        catch (error) { console.error("Invitation retention cleanup failed.", error.code ?? error.name); }
      }, DAY_MS).unref();
    },
    issue(label = "", profile = "default", policy = null) {
      return issueOnce(label, "glinv_" + randomBytes(16).toString("hex"), profile, policy);
    },
    issueOnce,
    issueBatch(label, codes, profile, policy) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const invites = codes.map(entry => typeof entry === "string"
          ? issueOnce(label, entry, profile, policy)
          : issueOnce(label, entry.code, profile, policy, { id: entry.id }));
        db.exec("COMMIT");
        return invites;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    applyForTrial(email, region, { sourceHash, language = "zh", note = "" } = {}) {
      if (typeof note !== "string") throw inviteError(400, "申请备注格式无效。");
      const trimmedNote = note.trim();
      if (Array.from(trimmedNote).length > MAX_APPLICATION_NOTE_LENGTH)
        throw inviteError(400, `申请备注最多 ${MAX_APPLICATION_NOTE_LENGTH} 个字符。`);
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = findApplication.get(email, at);
        if (existing) {
          db.exec("COMMIT");
          return null;
        }
        // Keep one source from using the entire free mail budget. Intake
        // survives an operator deleting an application and expires after a day.
        forgetIntake.run(at - DAY_MS);
        const counts = intakeCounts.get(sourceHash ?? "");
        if (sourceHash && counts.source >= 5)
          throw inviteError(429, "这个网络最近提交过多份试用申请，请稍后再试。");
        if (counts.total >= 40 || countRecentApplications.get(at - DAY_MS).n >= 40)
          throw inviteError(429, "试用申请较多，请明天再试。");
        const id = randomBytes(12).toString("hex");
        insertApplication.run(id, email, region, at, language, trimmedNote);
        if (sourceHash) recordIntake.run(sourceHash, at);
        db.exec("COMMIT");
        return id;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listApplications() { return applicationPage().items; },
    applicationPage,
    rejectApplication(id) {
      if (!removePendingApplication.run(id).changes && applicationById.get(id))
        throw inviteError(409, "申请已生成邀请，请按邀请状态处理。");
    },
    approveApplication(id, { code, profile, policy, label, limits, regionOverride = false }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = application(id);
        if (row.invite_id) {
          if (row.profile !== profile) throw inviteError(409, "已为这份申请生成邀请，请沿用原路线。");
          checkApplicationCode(row, code);
        } else {
          if (row.region === "mainland" && profile !== "mainland" && regionOverride !== true)
            throw inviteError(409, "请先核对申请人的使用地区，再确认选用其他服务。");
          const { budgetCents, ...quotas } = limits ?? {};
          if (budgetCents !== undefined) {
            if (profile !== "mainland" || !Number.isSafeInteger(budgetCents) ||
                budgetCents <= 0 || budgetCents > MAX_TRIAL_LIMITS.budgetCents || !Number.isSafeInteger(budgetCents * 10_000))
              throw inviteError(400, "大陆邀请的美元预算不在允许范围内。");
            policy = { ...policy, mainlandBudgetMicros: budgetCents * 10_000 };
          }
          if (Object.keys(quotas).length) policy = { ...policy, limits: { ...policy?.limits, ...quotas } };
          const invite = issueOnce(label === undefined ? Array.from(row.email).slice(0, 80).join("") : label, code, profile, policy);
          linkApplication.run(invite.id, id);
        }
        db.exec("COMMIT");
        return { email: row.email, language: row.language, sent: row.sent_at !== null };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    applicationForMail(id, code) {
      const row = application(id);
      checkApplicationCode(row, code);
      return { email: row.email, language: row.language, mailId: row.mail_id, sent: row.sent_at !== null };
    },
    hasCompletedApplicationResend(id, requestId) { return !!completedResend.get(id, requestId); },
    markApplicationSent(id, mailId = null, { resendRequestId } = {}) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = applicationById.get(id);
        if (!row?.invite_id || row.revoked || (row.expires_at !== null && row.expires_at <= now()))
          throw inviteError(409, "邀请已撤销、删除或到期，收件人链接已失效。");
        if (resendRequestId === undefined) markApprovalSent.run(now(), mailId, mailId === null ? null : "sent", id);
        else if (saveResend.run(resendRequestId, id).changes) markResendSent.run(now(), mailId, id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listPendingMail() { return pendingMail.all(now() - 30 * DAY_MS).map(({ id, mailId }) => ({ id, mailId })); },
    updateMailStatus(id, mailId, status) {
      if (id) saveMailStatus.run(status, now(), id, mailId);
      mail.updateStatus(mailId, status);
    },
    getInvite(id, { includeLinkMeta = false } = {}) {
      const row = detail.get(id);
      return row ? invitationItem(row, now(), true, includeLinkMeta) : null;
    },
    listInvites({ before = null, limit = 50, q = "", profile = "", status = "", attention = "", includeUsage = false, includeLinkMeta = false } = {}) {
      if (!["", "low", "expiring"].includes(attention)) throw inviteError(400, "Invalid invitation filter.");
      const upperBound = before === null ? null : positiveInteger(before, "invitation cursor") - 1;
      const size = positiveInteger(limit, "invitation page size");
      if (size > 100) throw inviteError(400, "Invitation page size cannot exceed 100.");
      const filters = invitationFilters(q, profile, status);
      const at = now();
      const rows = page.all({ ...filters, $before: upperBound, $size: size + 1, $status: status, $at: at, $attention: attention });
      const nextCursor = rows.length > size ? String(rows[size - 1].cursor) : null;
      const items = rows.slice(0, size).map(row => invitationItem(row, at, includeUsage, includeLinkMeta));
      return { items, nextCursor };
    },
    listRevokedIds({ q = "", profile = "" } = {}) {
      return revokedIds.all(invitationFilters(q, profile)).map(({ id }) => id);
    },
    overview() {
      const at = now();
      const row = totals.get(at);
      return { active: row.active, total: row.total, usage: usageFor(row), paymentAlerts: recentPaymentAlerts.all(at - DAY_MS)
        .map(alert => ({ provider: alert.provider, at: new Date(alert.last_at).toISOString() })) };
    },
    noteUpstreamPayment(provider) { recordPaymentAlert.run(provider, now()); },
    adjustmentHistory(id) {
      return adjustmentHistory.all(id).map(row => {
        const { label, previewToken, ...changes } = JSON.parse(row.changes);
        return { at: row.created_at, changes, renamed: label !== undefined };
      });
    },
    adjust(id, requestId, addition, label, notification) {
      const newLabel = label === undefined ? undefined : inviteLabel(label);
      const encoded = JSON.stringify({ ...addition, label: newLabel, previewToken: notification?.previewToken });
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = adjustmentById.get(requestId);
        if (prior) {
          if (prior.invite_id !== id || prior.changes !== encoded) throw inviteError(409, "This adjustment was already used.");
        } else {
          const row = adjustmentTarget.get(id);
          if (!row) throw inviteError(404, "Unknown invitation ID.");
          if (row.revoked || (addition.days && row.expires_at === null)) throw inviteError(409, "This invitation cannot be extended.");
          const hasAddition = Object.values(addition).some(Boolean);
          const renamed = newLabel !== undefined && newLabel !== row.label;
          if (!hasAddition && !renamed)
            throw inviteError(400, "至少修改备注，或填写一项追加额度或延期天数");
          const expiry = addition.days ? Math.max(now(), row.expires_at) + addition.days * DAY_MS : row.expires_at;
          const policy = row.policy ? JSON.parse(row.policy) : {};
          const limits = { requests: totalRequests, ...policy.limits };
          for (const key of ["speechMinutes", "answers", "deepAnswers", "webSearches", "requests"]) {
            if (!addition[key]) continue;
            // Invitations from before web search had none: adding some starts from zero.
            if (key === "webSearches") limits.webSearches = limits.webSearches ?? 0;
            if (!Object.hasOwn(limits, key)) throw inviteError(409, "This legacy invitation has no limit for this category.");
            limits[key] += addition[key];
          }
          if (addition.budgetCents) {
            if (row.profile !== "mainland") throw inviteError(400, "Only mainland invitations have a dollar budget.");
            policy.mainlandBudgetMicros = (policy.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS) + addition.budgetCents * 10_000;
          }
          // Verify the exact preview against the pre-adjustment state under this
          // same writer lock. Any error rolls back both the grant and the outbox.
          notification?.enqueue();
          updateGrant.run(newLabel ?? row.label, renamed ? row.label : null, expiry,
            hasAddition ? JSON.stringify({ ...policy, limits }) : row.policy, id);
          saveAdjustment.run(requestId, id, encoded, now());
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    authorizeDownload(code) {
      if (typeof code !== "string" || !/^glinv_[a-f0-9]{32}$/.test(code))
        throw inviteError(400, "Invalid invitation format.");
      const row = byCode.get(digest(code));
      if (!row) throw inviteError(404, "Unknown invitation.");
      if (row.revoked || (row.expires_at !== null && Number(row.expires_at) <= now())) throw inactive();
    },
    redeem(code, token, { directEnabled = false, mainlandEnabled = false } = {}) {
      if (typeof code !== "string" || !/^glinv_[a-f0-9]{32}$/.test(code) ||
          typeof token !== "string" || !/^gls_[a-f0-9]{64}$/.test(token))
        throw inviteError(400, "Invalid invitation or client token format.");
      const codeHash = digest(code);
      const tokenHash = digest(token);
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const invitation = byCode.get(codeHash);
        if (!invitation) throw inviteError(404, "Unknown invitation.");
        if (invitation.revoked || (invitation.expires_at !== null && Number(invitation.expires_at) <= at)) throw inactive();
        if ((invitation.profile === "direct" && !directEnabled) || (invitation.profile === "mainland" && !mainlandEnabled))
          throw inviteError(503, "The invitation profile is unavailable.");
        const bound = byToken.get(tokenHash);
        if (bound && invitation.id !== bound.id) throw inviteError(409, "Choose a fresh client token for this invitation.");
        claim.run(tokenHash, at, at + INVITE_MS, invitation.id);
        addClient.run(tokenHash, invitation.id);
        const expiresAt = byId.get(invitation.id).expires_at;
        db.exec("COMMIT");
        return new Date(Number(expiresAt)).toISOString();
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    revoke(id) {
      if (!revoke.run(now(), id).changes) throw inviteError(404, "Unknown invitation ID.");
    },
    deleteInvite(id) {
      deleteInvitations([id]);
    },
    deleteRevokedInvites(ids) {
      return deleteInvitations(new Set(ids), { revokedOnly: true });
    },
    authorize,
    remaining(token, searchCostMicros = 0) {
      const { row } = authorizedRow(token);
      const policy = row.policy ? JSON.parse(row.policy) : null;
      const limits = policy?.limits;
      const budget = (policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS) - row.reserved_micros;
      const affordableSearches = row.profile === "mainland" && searchCostMicros > 0 ? Math.floor(budget / searchCostMicros) : Infinity;
      return {
        requests: Math.max(0, (limits?.requests ?? totalRequests) - row.requests),
        ...(limits?.speechMinutes !== undefined ? { speechMs: Math.max(0, limits.speechMinutes * 60_000 - row.speech_ms) } : {}),
        ...(limits?.answers !== undefined ? { answers: Math.max(0, limits.answers - row.answers) } : {}),
        ...(limits?.deepAnswers !== undefined ? { deepAnswers: Math.max(0, limits.deepAnswers - row.deep_answers) } : {}),
        ...(limits?.webSearches !== undefined ? { webSearches: Math.max(0, Math.min(affordableSearches, limits.webSearches - row.web_searches)) } : {}),
      };
    },
    reserve(token, costMicros = 0, { purpose, speechMs = 0, leaseMs = 120_000, onQuotaAlerts } = {}) {
      // A running request is leased until its upstream timeout. An unclean
      // shutdown therefore cannot permanently consume an invite's concurrency.
      db.exec("BEGIN IMMEDIATE");
      try {
        const { tokenHash, row } = authorizedRow(token);
        const policy = row.policy ? JSON.parse(row.policy) : null;
        const limits = policy?.limits;
        const answer = Number(purpose === "answer");
        const deep = Number(purpose === "deep");
        const search = Number(purpose === "search");
        // Web searches are counted on their own; an invitation without a number for them has none.
        if (search && row.web_searches + 1 > (limits?.webSearches ?? 0)) throw quotaError("INVITE_SEARCH_QUOTA_EXHAUSTED");
        if (row.speech_ms + speechMs > (limits?.speechMinutes ?? Infinity) * 60_000 ||
          row.answers + answer > (limits?.answers ?? Infinity) || row.deep_answers + deep > (limits?.deepAnswers ?? Infinity))
          throw quotaError(deep ? "INVITE_DEEP_QUOTA_EXHAUSTED" : answer ? "INVITE_ANSWER_QUOTA_EXHAUSTED" : "INVITE_SPEECH_QUOTA_EXHAUSTED");
        if (row.profile === "mainland") {
          if (!Number.isSafeInteger(costMicros) || costMicros < 1)
            throw inviteError(503, "The invitation price is unavailable.");
          if (row.reserved_micros + costMicros > (policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS)) throw quotaError();
        }
        const at = now();
        const minute = Math.floor(at / 60_000);
        clearExpired.run(at);
        if (Number(countActive.get(row.id).n) >= maxActive)
          throw Object.assign(inviteError(429, "Too many simultaneous meeting requests."), { gateReason: "concurrent_limit" });
        const reserved = row.profile === "mainland" ? costMicros : 0;
        const requestLimit = limits?.requests ?? totalRequests;
        const accepted = charge.run(minute, minute, reserved, speechMs, answer, deep, search, row.id, at, requestLimit, minute, perMinute);
        if (!accepted.changes) {
          throw row.requests >= requestLimit
            ? quotaError()
            : Object.assign(inviteError(429, "Invitation request limit reached."), {
                gateReason: "rate_limit",
                code: "INVITE_RATE_LIMITED",
                retryAfter: String(Math.max(1, 60 - Math.floor((at % 60_000) / 1000))),
              });
        }
        const id = randomBytes(16).toString("hex");
        const until = Math.min(row.expires_at, at + leaseMs);
        openRequest.run(id, tokenHash, until);
        const quotaChecks = [
          ["speechMinutes", row.speech_ms + speechMs, limits?.speechMinutes > 0 ? limits.speechMinutes * 60_000 : 0],
          ["answers", row.answers + answer, limits?.answers > 0 ? limits.answers : 0],
          ["deepAnswers", row.deep_answers + deep, limits?.deepAnswers > 0 ? limits.deepAnswers : 0],
          ["webSearches", (row.web_searches ?? 0) + search, limits?.webSearches > 0 ? limits.webSearches : 0],
          ["requests", row.requests + 1, requestLimit > 0 ? requestLimit : 0],
          ...(row.profile === "mainland"
            ? [["budgetMicros", row.reserved_micros + reserved, policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS]]
            : []),
        ];
        const checkAlerts = (checks) => {
          const alerts = [];
          for (const [metric, used, limit] of checks) {
            if (!(limit > 0) || used * 5 < limit * 4) continue;
            if (recordQuotaAlert.run(row.id, metric, now()).changes)
              alerts.push({ inviteId: row.id, profile: row.profile, metric, used, limit, ratio: used / limit });
          }
          return alerts;
        };
        const quotaAlerts = checkAlerts(quotaChecks);
        db.exec("COMMIT");
        let recorded = false;
        let meteredMs = speechMs;
        let meteredCost = reserved;
        return {
          meterSpeech(totalMs, totalMicros) {
            if (purpose !== "stt" || !Number.isSafeInteger(totalMs) || totalMs < meteredMs ||
                !Number.isSafeInteger(totalMicros) || totalMicros < 0) return false;
            const delta = totalMs - meteredMs;
            if (!delta) return true;
            const price = row.profile === "mainland" ? Math.max(0, totalMicros - meteredCost) : 0;
            const cap = limits?.speechMinutes === undefined ? Number.MAX_SAFE_INTEGER : limits.speechMinutes * 60_000;
            const budget = policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS;
            const updated = accrueSpeech.get(delta, price, row.id, delta, cap, price, budget, id);
            if (!updated) return false;
            const alerts = checkAlerts([
              ["speechMinutes", updated.speech_ms, cap],
              ["budgetMicros", updated.reserved_micros, row.profile === "mainland" ? budget : 0],
            ]);
            if (alerts.length) onQuotaAlerts?.(alerts);
            meteredMs = totalMs;
            meteredCost += price;
            return true;
          },
          timeoutMs: Math.max(1, until - at),
          quotaAlerts,
          release: () => { finishRequest.run(id); },
          recordCost(kind, micros) {
            if (recorded || !Number.isSafeInteger(micros) || micros < 0) return;
            recordSpend.run(kind === "reported" ? micros : 0, kind === "estimated" ? micros : 0, row.id);
            recorded = true;
          },
        };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close() {
      clearInterval(pruneTimer);
      db.close();
    },
  };
}
