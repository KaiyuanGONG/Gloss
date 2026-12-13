import { randomUUID } from "node:crypto";
import { inviteError } from "./invite-store.mjs";
import { templateDefaults, templateKinds, validateTemplate } from "./invite-mail-templates.mjs";

const issues = "('failed','unknown','bounced','complained','suppressed','delivery_delayed')";
const statuses = ["accepted", "queued", "sending", "unknown", "sent", "delivery_delayed", "delivered",
  "opened", "clicked", "failed", "bounced", "complained", "suppressed"];
const expired = () => inviteError(409, "模板已被修改，重新读取后再试。 / This template changed. Reload it first.");
const day = 86_400_000;

export function openMailStore(db, now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invite_mail_templates (
      kind TEXT NOT NULL, language TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL,
      draft TEXT, PRIMARY KEY(kind,language)
    );
    CREATE TABLE IF NOT EXISTS invite_mail_versions (
      kind TEXT NOT NULL, language TEXT NOT NULL, version INTEGER NOT NULL, fields TEXT NOT NULL,
      operator TEXT NOT NULL, published_at INTEGER NOT NULL, PRIMARY KEY(kind,language,version)
    );
    CREATE TABLE IF NOT EXISTS invite_mail_deliveries (
      id TEXT PRIMARY KEY, purpose_key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, language TEXT NOT NULL,
      version INTEGER NOT NULL, invite_id TEXT REFERENCES invitations(id) ON DELETE CASCADE,
      application_id TEXT REFERENCES invite_applications(id) ON DELETE CASCADE,
      binding TEXT, variables TEXT, status TEXT NOT NULL, mail_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, checked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS deliveries_by_invite ON invite_mail_deliveries(invite_id,created_at);
    CREATE INDEX IF NOT EXISTS deliveries_by_application ON invite_mail_deliveries(application_id,status);
    CREATE INDEX IF NOT EXISTS deliveries_by_status ON invite_mail_deliveries(status,checked_at);
    CREATE INDEX IF NOT EXISTS deliveries_by_mail ON invite_mail_deliveries(mail_id);
  `);
  const getTemplate = db.prepare("SELECT * FROM invite_mail_templates WHERE kind=? AND language=?");
  const getVersion = db.prepare("SELECT fields FROM invite_mail_versions WHERE kind=? AND language=? AND version=?");
  const history = db.prepare(`SELECT fields,version,operator,published_at AS at FROM invite_mail_versions
    WHERE kind=? AND language=? AND version>0 ORDER BY version DESC LIMIT 20`);
  const freezeDefault = db.prepare("INSERT OR IGNORE INTO invite_mail_versions VALUES(?,?,0,?,'system',?)");
  const insertVersion = db.prepare("INSERT INTO invite_mail_versions VALUES(?,?,?,?,?,?)");
  const updateTemplate = db.prepare(`INSERT INTO invite_mail_templates VALUES(?,?,?,?,?)
    ON CONFLICT(kind,language) DO UPDATE SET version=excluded.version,revision=excluded.revision,draft=excluded.draft`);
  function template(kind, language, version) {
    const defaults = templateDefaults(kind, language);
    const frozen = version !== undefined;
    version ??= getTemplate.get(kind, language)?.version ?? 0;
    const snapshot = getVersion.get(kind, language, version);
    if ((frozen || version) && !snapshot) throw inviteError(409, "模板版本不可用。 / Template version unavailable.");
    const fields = snapshot ? JSON.parse(snapshot.fields) : defaults;
    return { kind, language, version, fields };
  }
  function editor(kind, language) {
    const row = getTemplate.get(kind, language);
    return {
      ...template(kind, language), revision: row?.revision ?? 0,
      defaults: templateDefaults(kind, language), draft: row?.draft ? JSON.parse(row.draft) : null,
      history: history.all(kind, language).map(row => ({ ...row, fields: JSON.parse(row.fields) })),
    };
  }
  function save({ kind, language, revision, fields }, publish, operator) {
    const clean = validateTemplate(kind, language, fields, !publish);
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = getTemplate.get(kind, language);
      if ((row?.revision ?? 0) !== revision) throw expired();
      const version = (row?.version ?? 0) + Number(publish);
      if (publish) insertVersion.run(kind, language, version, JSON.stringify(clean), operator, now());
      updateTemplate.run(kind, language, version, revision + 1, publish ? null : JSON.stringify(clean));
      const item = editor(kind, language);
      db.exec("COMMIT");
      return item;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const recipient = db.prepare(`SELECT a.id AS applicationId,a.email,a.language,a.sent_at AS sentAt,a.mail_status AS mailStatus,
      i.revoked, i.expires_at AS expiresAt, i.label, i.policy,
      EXISTS(SELECT 1 FROM invite_mail_deliveries d WHERE d.application_id=a.id AND
        d.kind<>'application' AND d.mail_id IS NOT NULL AND d.status IN ('bounced','complained','suppressed')) AS blocked
    FROM invite_applications a INNER JOIN invitations i ON i.id=a.invite_id WHERE i.id=?`);
  const byApp = db.prepare("SELECT invite_id FROM invite_applications WHERE id=?");
  // An address can have several applications. Only offer its latest issued invitation,
  // and honour opt-outs and bounces on any earlier issue of the same address.
  const audience = db.prepare(`SELECT a.invite_id AS inviteId,a.id AS applicationId,a.email,a.language,
      a.sent_at AS sentAt,a.requested_at AS requestedAt,i.expires_at AS expiresAt,i.revoked
    FROM invite_applications a INNER JOIN invitations i ON i.id=a.invite_id
    WHERE a.sent_at IS NOT NULL AND i.revoked=0 AND ($invite='' OR a.invite_id=$invite)
      AND a.rowid=(SELECT x.rowid FROM invite_applications x WHERE x.email=a.email AND x.sent_at IS NOT NULL
                   ORDER BY x.requested_at DESC,x.rowid DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM invite_applications x WHERE x.email=a.email
        AND x.mail_status IN ('bounced','complained','suppressed'))
      AND NOT EXISTS (SELECT 1 FROM invite_applications x JOIN invite_mail_deliveries d ON d.application_id=x.id
        WHERE x.email=a.email AND d.kind NOT IN ('application','quota') AND d.mail_id IS NOT NULL
          AND d.status IN ('bounced','complained','suppressed'))
    ORDER BY a.requested_at DESC,a.rowid DESC`);
  const getDelivery = db.prepare("SELECT * FROM invite_mail_deliveries WHERE id=?");
  const byKey = db.prepare("SELECT * FROM invite_mail_deliveries WHERE purpose_key=?");
  const insert = db.prepare(`INSERT INTO invite_mail_deliveries
    (id,purpose_key,kind,language,version,invite_id,application_id,binding,variables,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT(purpose_key) DO NOTHING`);
  const claim = db.prepare(`UPDATE invite_mail_deliveries SET status='sending', updated_at=?, attempts=attempts+1
    WHERE id=? AND status=? AND attempts=? RETURNING *`);
  const finish = db.prepare(`UPDATE invite_mail_deliveries SET status=?, mail_id=?, updated_at=?, checked_at=NULL
    WHERE id=? AND attempts=? AND status IN ('sending','unknown')`);
  const interrupted = db.prepare(`UPDATE invite_mail_deliveries SET status='unknown',updated_at=?
    WHERE status='sending' AND updated_at<?`);
  const updateEvent = db.prepare(`UPDATE invite_mail_deliveries SET status=coalesce(?,status),checked_at=?,
      updated_at=CASE WHEN ? IS NOT NULL AND ?<>status THEN ? ELSE updated_at END
    WHERE mail_id=? AND status IN ('sent','delivery_delayed','accepted','delivered','opened','clicked')`);
  const pending = db.prepare(`SELECT mail_id AS mailId FROM invite_mail_deliveries d
    WHERE mail_id IS NOT NULL AND status IN ('accepted','sent','delivery_delayed') AND created_at>=?
      AND (? OR kind NOT IN ('application','quota'))
      AND NOT EXISTS(SELECT 1 FROM invite_applications a WHERE a.id=d.application_id AND a.mail_id=d.mail_id)
    ORDER BY checked_at,created_at DESC LIMIT 12`);
  // Only an explicit sync in the mail center revisits positive receipts. Include
  // pre-upgrade approvals and avoid counting the latest approval in both tables.
  const rechecks = db.prepare(`SELECT id,mailId,1 AS recheck FROM (
    SELECT id,mail_id AS mailId,mail_status_checked_at AS checked,sent_at AS sent
    FROM invite_applications WHERE mail_id IS NOT NULL AND mail_status IN ('delivered','opened','clicked')
    UNION ALL
    SELECT NULL,mail_id,checked_at,created_at FROM invite_mail_deliveries d
    WHERE mail_id IS NOT NULL AND status IN ('delivered','opened','clicked')
      AND kind NOT IN ('application','quota')
      AND NOT EXISTS(SELECT 1 FROM invite_applications a WHERE a.id=d.application_id AND a.mail_id=d.mail_id)
    ) WHERE sent>=? AND (checked IS NULL OR checked<=?) ORDER BY checked,sent DESC LIMIT 4`);
  const queue = db.prepare(`SELECT id FROM invite_mail_deliveries WHERE status='queued'
    AND kind NOT IN ('quota','application','approval','resend') ORDER BY created_at`);
  const issueCount = db.prepare(`SELECT count(*) AS n FROM invite_mail_deliveries WHERE status IN ${issues}`);
  const list = db.prepare(`SELECT rowid AS cursor,* FROM invite_mail_deliveries
    WHERE rowid < coalesce($before,9223372036854775807) AND ($invite='' OR invite_id=$invite)
      AND ($status='' OR status=$status) AND ($kind='' OR kind=$kind) AND ($language='' OR language=$language)
      AND ($issues=0 OR status IN ${issues}) AND created_at >= $since
    ORDER BY rowid DESC LIMIT 51`);
  const cleanup = db.prepare("DELETE FROM invite_mail_deliveries WHERE created_at<?");
  const cleanupVersions = db.prepare(`DELETE FROM invite_mail_versions AS v WHERE published_at<?
    AND version <= (SELECT version-20 FROM invite_mail_templates WHERE kind=v.kind AND language=v.language)
    AND NOT EXISTS(SELECT 1 FROM invite_mail_deliveries d WHERE d.kind=v.kind AND d.language=v.language AND d.version=v.version)`);

  function enqueue({ key, id = randomUUID(), kind, language, version, inviteId, applicationId, binding, variables }) {
    const at = now();
    if (!version) freezeDefault.run(kind, language, JSON.stringify(templateDefaults(kind, language)), at);
    insert.run(id, key, kind, language, version, inviteId ?? null, applicationId ?? null, binding ?? null,
      variables ? JSON.stringify(variables) : null, at, at);
    return byKey.get(key);
  }

  // Freeze one shared version and its individual outbox records atomically.
  // A free-form notice has no path to either grants or the approval mail ID.
  function confirmAnnouncement(prepare, operator) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { item, fields, jobs } = prepare();
      const { language, revision } = item;
      let version = item.version;
      const fresh = jobs.filter(job => !byKey.get(job.key));
      if (fresh.length && item.draft) {
        version++;
        insertVersion.run("announcement", language, version, JSON.stringify(fields), operator, now());
        updateTemplate.run("announcement", language, version, revision + 1, null);
      }
      for (const job of fresh) enqueue({ ...job, kind: "announcement", language, version });
      const result = { queued: fresh.length, skipped: jobs.length - fresh.length, item: editor("announcement", language) };
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function deliveries({ before, inviteId = "", status = "", kind = "", language = "", issues = "0", since = "0" }) {
    if ((before !== undefined && (typeof before !== "string" || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(+before))) ||
      typeof since !== "string" || !/^\d+$/.test(since) || !Number.isSafeInteger(+since) || !["1", "0"].includes(issues) ||
      typeof inviteId !== "string" || (inviteId && !/^[a-f0-9]{24}$/.test(inviteId)) ||
      !["", "en", "zh"].includes(language) || (status !== "" && !statuses.includes(status)) ||
      (kind !== "" && !templateKinds.includes(kind)))
      throw inviteError(400, "发信筛选条件无效。 / Invalid mail filter.");
    interrupted.run(now(), now() - 60_000);
    const rows = list.all({ $before: before ? +before : null, $invite: inviteId, $status: status, $kind: kind,
      $language: language, $issues: Number(issues), $since: Number(since) });
    return { items: rows.slice(0, 50), nextCursor: rows.length > 50 ? String(rows[49].cursor) : null, issues: issueCount.get().n };
  }

  return {
    template, items: () => templateKinds.flatMap(kind => ["zh", "en"].map(language => editor(kind, language))), save,
    recipient: id => recipient.get(id), inviteForApplication: id => byApp.get(id)?.invite_id, now,
    announcement: language => editor("announcement", language), confirmAnnouncement,
    audience: (inviteId = "") => audience.all({ $invite: inviteId }),
    enqueue, deliveries, get: id => getDelivery.get(id), getByKey: key => byKey.get(key),
    claim(row) {
      // Approval/resend retries carry the exact same provider key. Limit
      // recovery of an uncertain result to a recent, explicitly retried request.
      const recover = row.status === "unknown" && ["approval", "resend"].includes(row.kind)
        && row.created_at > now() - 3_600_000;
      if (!recover && !["queued", "failed"].includes(row.status)) return;
      return claim.get(now(), row.id, row.status, row.attempts);
    },
    finish(row, status, mailId = null) { return finish.run(status, mailId, now(), row.id, row.attempts).changes; },
    pending: includeAdmin => pending.all(now() - 30 * day, Number(includeAdmin)),
    rechecks: () => rechecks.all(now() - 30 * day, now() - 6 * 3_600_000),
    updateStatus(mailId, status) { updateEvent.run(status, now(), status, status, now(), mailId); },
    queued: () => queue.all(),
    prune(at) {
      cleanup.run(at - 90 * day);
      cleanupVersions.run(at - 90 * day);
    },
  };
}
