// Operator-side only. Both the CLI and the gateway use the same SQLite file.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAINLAND_INVITE_BUDGET_MICROS = 80_000;
export const DEFAULT_TRIAL_LIMITS = { speechMinutes: 120, answers: 60, deepAnswers: 10, webSearches: 20 };
export const inviteError = (status, message) => Object.assign(new Error(message), { status });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const inactive = () => inviteError(403, "This invitation has expired or was revoked.");
const quotaError = (code = "INVITE_QUOTA_EXHAUSTED") => Object.assign(inviteError(429, "Invitation request limit reached."), { code });
const DAY_MS = INVITE_MS / 7;
const RETENTION_MS = 90 * DAY_MS;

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

export function openInviteStore(file, { now = Date.now, perMinute = 120, totalRequests = 6000, maxActive = 6 } = {}) {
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
    CREATE TEMP TABLE prunable_invitations (id TEXT PRIMARY KEY);
  `);
  // Both the operator CLI and the serving process may open an older file.
  // Inspect and upgrade it under the same writer lock. Legacy creation times
  // are unknown; a null date preserves that distinction in the dashboard.
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(invitations)").all().map(row => row.name);
    if (!columns.includes("label")) db.exec("ALTER TABLE invitations ADD COLUMN label TEXT NOT NULL DEFAULT ''");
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
    db.exec("INSERT OR IGNORE INTO invite_clients(token_hash,invite_id) SELECT token_hash,id FROM invitations WHERE token_hash IS NOT NULL");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  const insert = db.prepare(`INSERT INTO invitations(id,code_hash,label,issued_at,profile,policy) VALUES(?,?,?,?,?,?)
    ON CONFLICT(code_hash) DO NOTHING`);
  const page = db.prepare(`SELECT rowid AS cursor, id, label, issued_at, activated_at, expires_at, revoked, profile, policy,
      speech_ms, answers, deep_answers, web_searches, requests, reported_micros, estimated_micros, priced_requests, reserved_micros FROM invitations
    WHERE rowid <= coalesce($before, 9223372036854775807)
      AND ($search='' OR instr(lower(label), lower($search))>0 OR instr(id, lower($search))>0)
      AND ($profile='' OR profile=$profile)
      AND ($status='' OR $status=CASE WHEN revoked=1 THEN 'revoked' WHEN expires_at IS NULL THEN 'pending'
        WHEN expires_at<=$at THEN 'expired' ELSE 'active' END)
    ORDER BY rowid DESC LIMIT $size`);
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
  const recentPaymentAlerts = db.prepare("SELECT provider,last_at FROM invite_payment_alerts WHERE last_at>? ORDER BY last_at DESC");
  const adjustmentById = db.prepare("SELECT invite_id,changes FROM invite_adjustments WHERE request_id=?");
  const saveAdjustment = db.prepare("INSERT INTO invite_adjustments(request_id,invite_id,changes) VALUES(?,?,?)");
  const adjustmentTarget = db.prepare("SELECT expires_at,revoked,profile,policy FROM invitations WHERE id=?");
  const updateGrant = db.prepare("UPDATE invitations SET expires_at=?,policy=? WHERE id=?");
  const claim = db.prepare(`
    UPDATE invitations SET token_hash=?, activated_at=?, expires_at=?
    WHERE id=? AND expires_at IS NULL AND revoked=0
  `);
  const byCode = db.prepare("SELECT id, label, expires_at, revoked, profile FROM invitations WHERE code_hash=?");
  const byToken = db.prepare(`SELECT i.* FROM invitations i JOIN invite_clients c ON i.id=c.invite_id WHERE c.token_hash=?`);
  const byId = db.prepare("SELECT expires_at FROM invitations WHERE id=?");
  const addClient = db.prepare("INSERT INTO invite_clients(token_hash,invite_id) VALUES(?,?) ON CONFLICT(token_hash) DO NOTHING");
  const revoke = db.prepare("UPDATE invitations SET revoked=1,revoked_at=coalesce(revoked_at,?) WHERE id=?");
  const clearExpired = db.prepare("DELETE FROM active_requests WHERE until_ms<=?");
  const countActive = db.prepare(`SELECT COUNT(*) AS n FROM active_requests a JOIN invite_clients c ON a.token_hash=c.token_hash WHERE c.invite_id=?`);
  const openRequest = db.prepare("INSERT INTO active_requests(id,token_hash,until_ms) VALUES(?,?,?)");
  const finishRequest = db.prepare("DELETE FROM active_requests WHERE id=?");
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
  const insertApplication = db.prepare("INSERT INTO invite_applications(id,email,region,requested_at) VALUES(?,?,?,?)");
  const applicationRows = db.prepare(`
    SELECT a.*, i.profile, i.revoked, i.expires_at FROM invite_applications a LEFT JOIN invitations i ON i.id=a.invite_id
    ORDER BY (a.sent_at IS NULL AND (i.revoked IS NULL OR i.revoked=0) AND (i.expires_at IS NULL OR i.expires_at>?)) DESC,
      a.rowid DESC LIMIT 50
  `);
  const applicationById = db.prepare(`
    SELECT a.*, i.profile, i.revoked, i.expires_at, i.code_hash FROM invite_applications a
    LEFT JOIN invitations i ON i.id=a.invite_id WHERE a.id=?
  `);
  const linkApplication = db.prepare("UPDATE invite_applications SET invite_id=? WHERE id=?");
  const markApplicationSent = db.prepare("UPDATE invite_applications SET sent_at=? WHERE id=? AND sent_at IS NULL");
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
  let pruneTimer;

  function pruneExpired(nowMs = now()) {
    const cutoff = nowMs - RETENTION_MS;
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(cutoff))
      throw new TypeError("Retention cleanup requires a timestamp in milliseconds.");

    db.exec("BEGIN IMMEDIATE");
    try {
      // Keep the candidate set stable while removing the foreign-key dependents.
      selectPrunableInvitations.run({ $cutoff: cutoff });
      deleteStaleApplications.run(cutoff);
      clearExpired.run(nowMs);
      db.exec(`
        DELETE FROM active_requests WHERE NOT EXISTS (
          SELECT 1 FROM invite_clients c JOIN invitations i ON i.id=c.invite_id
          WHERE c.token_hash=active_requests.token_hash
            AND NOT EXISTS (SELECT 1 FROM prunable_invitations p WHERE p.id=i.id)
        );
        DELETE FROM invite_clients WHERE invite_id IN (SELECT id FROM prunable_invitations)
          OR NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_clients.invite_id);
        DELETE FROM invite_adjustments WHERE invite_id IN (SELECT id FROM prunable_invitations)
          OR NOT EXISTS (SELECT 1 FROM invitations WHERE id=invite_adjustments.invite_id);
        DELETE FROM invite_applications WHERE invite_id IN (SELECT id FROM prunable_invitations);
        DELETE FROM invitations WHERE id IN (SELECT id FROM prunable_invitations);
        DELETE FROM prunable_invitations;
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
    if (row.revoked || Number(row.expires_at) <= now()) throw inactive();
    return { tokenHash, row };
  }
  function authorize(token) {
    const { tokenHash, row } = authorizedRow(token);
    return { tokenHash, id: row.id, expiresAt: Number(row.expires_at), profile: row.profile, policy: row.policy ? JSON.parse(row.policy) : null };
  }
  function issueOnce(label, code, profile = "default", policy = null) {
    if (typeof label !== "string" || Array.from(label.trim()).length > 80)
      throw inviteError(400, "Invitation label must be at most 80 characters.");
    if (typeof code !== "string" || !/^glinv_[a-f0-9]{32}$/.test(code))
      throw inviteError(400, "Invalid invitation format.");
    if (!["default", "direct", "mainland"].includes(profile)) throw inviteError(400, "Unknown invitation profile.");
    label = label.trim();
    const codeHash = digest(code);
    const id = randomBytes(12).toString("hex");
    if (insert.run(id, codeHash, label, now(), profile, policy ? JSON.stringify(policy) : null).changes) return { id, code };
    const existing = byCode.get(codeHash);
    if (existing.label !== label) throw inviteError(409, "This invitation was issued with a different label.");
    // A retry preserves the invitation's original routing after the default changes.
    return { id: existing.id, code };
  }
  return {
    requestLimit: totalRequests,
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
        const invites = codes.map(code => issueOnce(label, code, profile, policy));
        db.exec("COMMIT");
        return invites;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    applyForTrial(email, region) {
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = findApplication.get(email, at);
        if (existing) {
          db.exec("COMMIT");
          return null;
        }
        // A new application and its approved invitation use two emails on the free mail plan.
        if (countRecentApplications.get(at - 86_400_000).n >= 40)
          throw inviteError(429, "试用申请较多，请明天再试。");
        const id = randomBytes(12).toString("hex");
        insertApplication.run(id, email, region, at);
        db.exec("COMMIT");
        return id;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listApplications() {
      const at = now();
      return applicationRows.all(at).map(row => ({
        id: row.id, email: row.email, region: row.region, profile: row.profile,
        status: row.revoked || (row.expires_at !== null && row.expires_at <= at) ? "closed"
          : row.sent_at !== null ? "sent" : row.invite_id ? "send_failed" : "pending",
        requestedAt: new Date(row.requested_at).toISOString(),
      }));
    },
    approveApplication(id, { code, profile, policy }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = applicationById.get(id);
        if (!row) throw inviteError(404, "找不到这份试用申请。");
        if (row.revoked || (row.expires_at !== null && row.expires_at <= now()))
          throw inviteError(409, "这份申请的邀请已撤销或已到期。");
        if (row.invite_id) {
          if (row.profile !== profile) throw inviteError(409, "已为这份申请生成邀请，请沿用原路线。");
          if (row.code_hash !== digest(code)) throw inviteError(503, "发码配置已变更，请联系管理员。");
        } else {
          const invite = issueOnce("试用申请 · " + id.slice(-8), code, profile, policy);
          linkApplication.run(invite.id, id);
        }
        db.exec("COMMIT");
        return { email: row.email, sent: row.sent_at !== null };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    markApplicationSent(id) { markApplicationSent.run(now(), id); },
    listInvites({ before = null, limit = 50, q = "", profile = "", status = "", includeUsage = false } = {}) {
      const upperBound = before === null ? null : positiveInteger(before, "invitation cursor") - 1;
      const size = positiveInteger(limit, "invitation page size");
      if (size > 100) throw inviteError(400, "Invitation page size cannot exceed 100.");
      if (typeof q !== "string" || q.length > 80 || !["", "default", "direct", "mainland"].includes(profile) ||
          !["", "pending", "active", "expired", "revoked"].includes(status)) throw inviteError(400, "Invalid invitation filters.");
      const at = now();
      const rows = page.all({ $before: upperBound, $size: size + 1, $search: q.trim(), $profile: profile, $status: status, $at: at });
      const nextCursor = rows.length > size ? String(rows[size - 1].cursor) : null;
      const items = rows.slice(0, size).map(row => {
        let status = "pending";
        if (row.revoked) status = "revoked";
        else if (row.expires_at !== null) status = row.expires_at <= at ? "expired" : "active";
        const policy = includeUsage && row.policy ? JSON.parse(row.policy) : null;
        return {
          id: row.id, label: row.label, status,
          ...(row.profile !== "default" ? { profile: row.profile } : {}),
          issuedAt: row.issued_at === null ? null : new Date(row.issued_at).toISOString(),
          activatedAt: row.activated_at === null ? null : new Date(row.activated_at).toISOString(),
          expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
          ...(includeUsage ? { policy, usage: usageFor(row), limits: { requests: totalRequests, ...policy?.limits },
            ...(row.profile === "mainland" ? { budgetMicros: policy?.mainlandBudgetMicros ?? MAINLAND_INVITE_BUDGET_MICROS } : {}),
          } : {}),
        };
      });
      return { items, nextCursor };
    },
    overview() {
      const at = now();
      const row = totals.get(at);
      return { active: row.active, total: row.total, usage: usageFor(row), paymentAlerts: recentPaymentAlerts.all(at - DAY_MS)
        .map(alert => ({ provider: alert.provider, at: new Date(alert.last_at).toISOString() })) };
    },
    noteUpstreamPayment(provider) { recordPaymentAlert.run(provider, now()); },
    adjust(id, requestId, addition) {
      const encoded = JSON.stringify(addition);
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = adjustmentById.get(requestId);
        if (prior) {
          if (prior.invite_id !== id || prior.changes !== encoded) throw inviteError(409, "This adjustment was already used.");
        } else {
          const row = adjustmentTarget.get(id);
          if (!row) throw inviteError(404, "Unknown invitation ID.");
          if (row.revoked || (addition.days && row.expires_at === null)) throw inviteError(409, "This invitation cannot be extended.");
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
          updateGrant.run(expiry, JSON.stringify({ ...policy, limits }), id);
          saveAdjustment.run(requestId, id, encoded);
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
    reserve(token, costMicros = 0, { purpose, speechMs = 0 } = {}) {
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
          throw inviteError(429, "Too many simultaneous meeting requests.");
        const reserved = row.profile === "mainland" ? costMicros : 0;
        const requestLimit = limits?.requests ?? totalRequests;
        const accepted = charge.run(minute, minute, reserved, speechMs, answer, deep, search, row.id, at, requestLimit, minute, perMinute);
        if (!accepted.changes) {
          throw row.requests >= requestLimit ? quotaError() : inviteError(429, "Invitation request limit reached.");
        }
        const id = randomBytes(16).toString("hex");
        const until = Math.min(row.expires_at, at + 120_000);
        openRequest.run(id, tokenHash, until);
        db.exec("COMMIT");
        let recorded = false;
        return {
          timeoutMs: Math.max(1, until - at),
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
