import { randomUUID } from "node:crypto";

const DAY = 86_400_000;
const LIMIT = 25_000;
const routes = new Set(["stt", "realtime", "session", "answer", "translate", "screen", "notes", "minutes",
  "deep", "chat", "search", "status", "mail", "legacy"]);
const reasons = new Set([
  "concurrent_limit", "rate_limit", "invite_inactive", "INVITE_QUOTA_EXHAUSTED",
  "INVITE_SPEECH_QUOTA_EXHAUSTED", "INVITE_ANSWER_QUOTA_EXHAUSTED", "INVITE_DEEP_QUOTA_EXHAUSTED",
  "INVITE_SEARCH_QUOTA_EXHAUSTED", "INVITE_RATE_LIMITED", "delivery_failed", "network_error",
  "provider_region_unavailable", "provider_endpoint_unavailable", "model_unavailable", "unsupported_parameter", "timeout",
  "primary_timeout", "access", "billing", "upstream_limit", "request_error", "stream_error",
  "disconnected", "length", "context_window", "incomplete", "refusal", "empty", "circuit_open",
]);
const kinds = new Set(["upstream", "gate", "mail"]);
const safeId = (id) => typeof id === "string" && /^[a-f0-9]{16,64}$/i.test(id) ? id : null;
const safeModel = (s) => typeof s === "string" && /^[a-z0-9][a-z0-9_.:/-]{0,100}$/i.test(s)
  && !/^(?:sk-|glinv_|gloss_|https?:)/i.test(s) ? s : null;
const integer = (value, max, fallback = 0) => {
  const n = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : fallback;
};
const string = (s) => typeof s === "string" ? s.trim().slice(0, 100) : "";
const columns = "id,at,kind,route,provider,model,status,reason,inviteId,requestId,outcome,retryAfterSec,attempts";

export function diagnosticReason(status, reason) {
  if (reasons.has(reason)) return reason;
  if (status === 429) return "upstream_limit";
  if (status === 402) return "billing";
  if (status === 401 || status === 403) return "access";
  if (status === 408 || status === 504) return "timeout";
  return "request_error";
}

// Only the final disposition of each request is stored. No payloads, response
// bodies, headers, raw exception messages or client-provided IDs enter SQLite.
export function createInviteDiagnostics(db, now = Date.now) {
  let available = true;
  let nextPurge = 0;
  let initialized = false;
  function initialize() {
    if (initialized) return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS invite_diagnostic_meta (id INTEGER PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invite_diagnostics (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
        route TEXT NOT NULL, provider TEXT, model TEXT, status INTEGER NOT NULL, reason TEXT NOT NULL,
        inviteId TEXT, requestId TEXT NOT NULL UNIQUE, outcome TEXT NOT NULL, retryAfterSec INTEGER,
        attempts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS invite_diag_at ON invite_diagnostics(at);
      CREATE INDEX IF NOT EXISTS invite_diag_invite ON invite_diagnostics(inviteId,id);
      CREATE TABLE IF NOT EXISTS invite_diagnostic_days (
        day INTEGER NOT NULL, kind TEXT NOT NULL, outcome TEXT NOT NULL, requests INTEGER NOT NULL,
        PRIMARY KEY(day,kind,outcome)
      );
      CREATE TRIGGER IF NOT EXISTS invite_diag_count AFTER INSERT ON invite_diagnostics
      BEGIN
        INSERT INTO invite_diagnostic_days(day,kind,outcome,requests)
          VALUES (NEW.at / 86400000 * 86400000, NEW.kind, NEW.outcome, 1)
          ON CONFLICT(day,kind,outcome) DO UPDATE SET requests=requests+1;
      END;
    `);
    db.prepare("INSERT OR IGNORE INTO invite_diagnostic_meta VALUES (1,?)").run(now());
    initialized = true;
  }
  function clean(at) {
    initialize();
    if (at < nextPurge) return;
    db.prepare("DELETE FROM invite_diagnostics WHERE at < ?").run(at - 7 * DAY);
    db.prepare("DELETE FROM invite_diagnostic_days WHERE day < ?").run(Math.floor(at / DAY) * DAY - 29 * DAY);
    nextPurge = at + 60_000;
  }
  function start() {
    const { since } = db.prepare("SELECT since FROM invite_diagnostic_meta WHERE id=1").get();
    return Math.max(since, now() - 7 * DAY);
  }
  function fault() {
    if (available) console.warn("Gloss invitation diagnostics unavailable");
    available = false;
  }
  try { clean(now()); } catch { fault(); }

  function record(event) {
    try {
      const at = now();
      clean(at);
      const status = integer(event.status, 4999);
      const id = typeof event.requestId === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(event.requestId)
        ? event.requestId : randomUUID();
      const result = db.prepare(`INSERT OR IGNORE INTO invite_diagnostics (${columns.slice(3)})
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        at, kinds.has(event.kind) ? event.kind : "upstream", routes.has(event.route) ? event.route : "legacy",
        safeModel(event.provider), safeModel(event.model), status, diagnosticReason(status, event.reason),
        safeId(event.inviteId), id, event.outcome === "recovered" ? "recovered" : "failed",
        integer(event.retryAfterSec, 604800, null), integer(event.attempts, 100, 1) || 1,
      );
      if (result.changes && Number(result.lastInsertRowid) > LIMIT) {
        const cutoff = Number(result.lastInsertRowid) - LIMIT;
        db.prepare(`UPDATE invite_diagnostic_meta SET since = max(since,coalesce(
          (SELECT max(at) FROM invite_diagnostics WHERE id <= ?),since)) WHERE id=1`).run(cutoff);
        db.prepare("DELETE FROM invite_diagnostics WHERE id <= ?").run(cutoff);
      }
      available = true;
    } catch { fault(); }
  }
  function list(query = {}) {
    try {
      clean(now());
      const since = start();
      const limit = integer(query.limit, 100, 50) || 50;
      const where = ["at >= ?"];
      const args = [Math.max(since, integer(query.since, Number.MAX_SAFE_INTEGER))];
      if (query.before) {
        where.push("id < ?");
        args.push(integer(query.before, Number.MAX_SAFE_INTEGER));
      }
      for (const key of ["inviteId", "kind", "outcome", "route", "provider", "reason"]) {
        const value = string(query[key]);
        if (!value) continue;
        where.push(["route", "provider", "reason"].includes(key) ? `instr(lower(${key}), lower(?)) > 0` : `${key} = ?`);
        args.push(value);
      }
      const items = db.prepare(`SELECT ${columns} FROM invite_diagnostics WHERE ${where.join(" AND ")}
        ORDER BY id DESC LIMIT ?`).all(...args, limit + 1);
      const more = items.length > limit;
      if (more) items.pop();
      return { available, since, items, nextCursor: more ? items.at(-1).id : null };
    } catch { fault(); return { available: false, items: [], nextCursor: null }; }
  }
  function summary() {
    try {
      const at = now();
      clean(at);
      const stats = db.prepare(`SELECT count(*) FILTER(WHERE outcome='failed') AS failed,
        count(*) FILTER(WHERE outcome='recovered') AS recovered, count(DISTINCT inviteId) AS affected
        FROM invite_diagnostics WHERE at >= ?`);
      const recent = list({ limit: 12 }).items;
      const days = db.prepare("SELECT * FROM invite_diagnostic_days ORDER BY day DESC,kind,outcome").all();
      return { available, since: start(), lastAt: recent[0]?.at ?? null, recent, days,
        hour: stats.get(at - 3_600_000), today: stats.get(Math.floor(at / DAY) * DAY) };
    } catch { fault(); return { available: false }; }
  }
  function prune(at) {
    try { nextPurge = 0; clean(at); } catch { fault(); }
  }
  return { record, list, summary, prune };
}
