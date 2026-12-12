import { createHmac } from "node:crypto";
import { adjustmentVariables, isAdjustment, renderMail, validateTemplate } from "./invite-mail-templates.mjs";
import { inviteError } from "./invite-store.mjs";

const mask = email => email ? email[0] + "•••" + email.slice(email.lastIndexOf("@")) : "";
const blocked = new Set(["bounced", "complained", "suppressed"]);
const messages = {
  failed: "邮件未发送成功。 / Delivery failed.",
  unknown: "结果待核实，请先查询服务商。 / Check with the provider before resending.",
  bounced: "邮件退回。 / Bounced.",
  complained: "收件人投诉。 / Complaint.",
  suppressed: "已停止发送。 / Sending suppressed.",
  delivery_delayed: "服务商延迟投递。 / Delivery delayed.",
};

export function createMailCenter({ store, secret, send, sender, readEmail, socials }) {
  const { mail } = store;
  const sign = (...parts) => createHmac("sha256", secret).update("gloss-mail-v1:" + JSON.stringify(parts)).digest("hex");
  const binding = row => sign("recipient", row.applicationId, row.email, row.language);
  function reason(row) {
    if (!row || row.sentAt === null || !readEmail(row.email) || !["zh", "en"].includes(row.language))
      return "缺少已关联的申请邮箱。 / No confirmed application address.";
    if (row.revoked) return "邀请已撤销。 / Invitation revoked.";
    if (row.blocked || blocked.has(row.mailStatus))
      return "曾退信或投诉，已暂停通知。 / Delivery blocked after bounce or complaint.";
    return "";
  }
  function recipient(inviteId) {
    const row = mail.recipient(inviteId);
    const error = reason(row);
    return { enabled: !error, maskedEmail: mask(row?.email), language: row?.language ?? "zh", reason: error };
  }

  function preview(inviteId, additions, label) {
    const row = mail.recipient(inviteId);
    const error = reason(row);
    if (error) throw inviteError(409, error);
    const pending = row.expiresAt === null;
    const expired = !pending && row.expiresAt <= mail.now();
    const vars = { ...adjustmentVariables(additions), pending };
    if (!vars.daysAdded && !vars.benefits.length)
      throw inviteError(400, "仅修改内部字段时无法发信。 / No user-facing change to announce.");
    if (vars.daysAdded && pending)
      throw inviteError(409, "未激活的邀请不能延期。 / Pending invitations cannot be extended.");
    if (expired && !vars.daysAdded)
      throw inviteError(409, "邀请已到期，请同时延长体验或取消勾选通知。 / This trial has expired. Extend it or save without email.");
    const kind = !vars.daysAdded ? "benefits" : (expired ? "restore" : "extend") + (vars.benefits.length ? "Benefits" : "");
    const selected = mail.template(kind, row.language);
    const message = renderMail(selected, vars);
    const recipientKey = binding(row);
    const previewToken = sign("preview", inviteId, recipientKey, additions, label?.trim(), row.label, row.expiresAt,
      row.policy, selected.kind, selected.version, message);
    return {
      data: { ...message, kind, language: row.language, version: selected.version, maskedEmail: mask(row.email), previewToken },
      job: { inviteId, applicationId: row.applicationId, kind, language: row.language,
        version: selected.version, binding: recipientKey, variables: vars },
    };
  }

  function verify(row) {
    const target = mail.recipient(row.invite_id);
    if (reason(target) || binding(target) !== row.binding) return null;
    if (target.expiresAt !== null && target.expiresAt <= mail.now()) return null;
    try {
      const variables = JSON.parse(row.variables);
      if (variables.pending !== (target.expiresAt === null)) return null;
      const selected = mail.template(row.kind, row.language, row.version);
      // Recheck even a frozen draft from an earlier release. Never substitute
      // example data or fall back to today's template when retrying old mail.
      return { email: target.email, message: renderMail(selected, variables) };
    } catch { return null; }
  }
  function describe(row) {
    const admin = row.kind === "application" || row.kind === "quota";
    const target = !admin && mail.recipient(row.invite_id);
    const canRetry = isAdjustment(row.kind) && row.status === "failed" && !!verify(row);
    return {
      id: row.id, inviteId: row.invite_id, kind: row.kind, language: row.language,
      version: row.version, status: row.status, reason: messages[row.status] ?? "",
      maskedEmail: admin ? mask(sender) : target && binding(target) === row.binding ? mask(target.email) : "",
      createdAt: row.created_at, updatedAt: row.updated_at, canRetry,
    };
  }
  function deliveryError(row, error) {
    const status = error?.rejected ? "failed" : "unknown";
    mail.finish(row, status);
    store.diagnostics?.record({ kind: "mail", route: "mail", reason: "delivery_failed",
      inviteId: row.invite_id ?? undefined, status: error?.providerStatus ?? 502 });
  }

  // This method never calls adjust(). A conflicting claim or an ambiguous delivery
  // is reported, not re-sent. Explicitly rejected attempts are retried by an admin.
  async function deliver(id, retry = false) {
    const entry = mail.get(id);
    if (!entry || !isAdjustment(entry.kind)) throw inviteError(404, "未找到调整通知。 / Notification not found.");
    if (retry && !describe(entry).canRetry)
      throw inviteError(409, "该通知不能重试。 / This notification cannot be retried.");
    if (!retry && entry.status !== "queued") return describe(entry);
    const row = mail.claim(entry);
    if (!row) return describe(mail.get(id));
    const target = verify(row);
    if (!target) {
      mail.finish(row, "suppressed");
    } else {
      try {
        const mailId = await send(target.email, target.message, row.purpose_key + "/" + row.attempts);
        mail.finish(row, "accepted", mailId);
      } catch (error) {
        deliveryError(row, error);
      }
    }
    // A revoked invitation can be deleted while the provider is responding.
    const result = mail.get(id);
    return result ? describe(result) : { id, status: "unknown", canRetry: false };
  }

  async function adjust(id, requestId, additions, label, previewToken) {
    if (typeof previewToken !== "string" || !/^[a-f0-9]{64}$/.test(previewToken))
      throw inviteError(400, "请先预览调整通知。 / Preview the notification first.");
    store.adjust(id, requestId, additions, label, {
      previewToken,
      enqueue() {
        const { data, job } = preview(id, additions, label);
        if (data.previewToken !== previewToken)
          throw inviteError(409, "内容或收件人已变更，请重新预览。 / Changes detected. Preview again.");
        mail.enqueue({ ...job, id: requestId, key: "invite-adjustment/" + requestId });
      },
    });
    // The grant is already committed. A provider failure is a delivery result,
    // never an instruction for the browser to submit another adjustment.
    if (!mail.get(requestId)) return { id: requestId, status: "unknown", canRetry: false };
    return deliver(requestId);
  }
  // Existing approval, resend and admin operations use their original idempotency
  // keys. The mail center keeps their receipts separate from the current link.
  async function sendTracked({ key, kind, language = "zh", applicationId, inviteId, to, variables, legacy }) {
    inviteId ??= applicationId && mail.inviteForApplication(applicationId);
    const target = inviteId && mail.recipient(inviteId);
    const prior = mail.getByKey(key);
    const selected = mail.template(kind, language, prior?.version);
    const entry = prior ?? mail.enqueue({ key, kind, language, version: selected.version, applicationId, inviteId,
      binding: target && binding(target) });
    if (entry.mail_id) return entry.mail_id;
    const row = mail.claim(entry);
    if (!row) throw inviteError(409, "投递状态待核实。 / Check delivery status first.");
    try {
      const message = renderMail(selected, variables);
      const mailId = await send(to, message, key, legacy);
      mail.finish(row, "accepted", mailId);
      return mailId;
    } catch (error) {
      deliveryError(row, error);
      throw error;
    }
  }

  async function resume() {
    // Recovery is limited to jobs with no provider attempt. No timer owns the DB.
    for (const { id } of mail.queued()) await deliver(id);
  }

  function register(app, api, sync) {
    app.get(api + "/mail/templates", (_req, res) => res.json({ items: mail.items() }));
    for (const action of ["draft", "publish", "preview"]) {
      app.post(api + "/mail/templates/" + action, (req, res) => {
        const { kind, language, fields, daysAdded, benefits, pending } = req.body ?? {};
        if (action === "preview") {
          const clean = validateTemplate(kind, language, fields);
          return res.json(renderMail({ kind, language, fields: clean }, {
            ...socials, daysAdded: daysAdded ?? 7, benefits: benefits ?? ["speechMinutes", "deepAnswers"], pending: pending === true,
          }));
        }
        // Admin sessions use one-time sign-in codes and have no personal accounts.
        const operator = "admin-" + sign("editor", res.locals.adminToken).slice(0, 8);
        res.json(mail.save(req.body ?? {}, action === "publish", operator));
      });
    }
    app.get(api + "/mail/deliveries", (req, res) => {
      const result = mail.deliveries(req.query);
      res.json({ ...result, items: result.items.map(describe) });
    });
    app.post(api + "/mail/deliveries/sync", async (_req, res) => res.json(await sync(true)));
    app.post(api + "/mail/deliveries/:id/retry", async (req, res) => {
      res.json({ mail: await deliver(req.params.id, true) });
    });
  }
  return { recipient, preview: (...args) => preview(...args).data, adjust, sendTracked, resume, register };
}
