import { createHash, createHmac } from "node:crypto";
import express from "express";
import { clientAddress } from "./invite-admin-auth.mjs";
import { MAX_APPLICATION_NOTE_LENGTH, inviteError } from "./invite-store.mjs";

const regions = { mainland: "中国大陆", other: "其他地区" };
const quotaProfiles = { direct: "直连优先", default: "默认", mainland: "大陆" };
const quotaNames = {
  speechMinutes: "听写",
  answers: "普通问答",
  deepAnswers: "深度问答",
  webSearches: "联网查询",
  requests: "总请求",
  budgetMicros: "大陆预算",
};
const formatMinutes = (ms) => (ms / 60_000).toFixed(1).replace(/\.0$/, "");
const formatUsd = (micros) => {
  const usd = micros / 1e6;
  if (!Number.isFinite(usd) || usd === 0) return "$0";
  if (Math.abs(usd) < 0.01) return "$" + usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return "$" + usd.toFixed(2).replace(/\.00$/, "");
};
function formatQuotaLine({ metric, used, limit, ratio }) {
  const name = quotaNames[metric] ?? metric;
  const pct = Math.min(999, Math.round(ratio * 100));
  if (metric === "speechMinutes") return `${name}：${formatMinutes(used)} / ${formatMinutes(limit)} 分钟（${pct}%）`;
  if (metric === "budgetMicros") return `${name}：${formatUsd(used)} / ${formatUsd(limit)}（${pct}%）`;
  return `${name}：${used} / ${limit} 次（${pct}%）`;
}
function quotaAlertMessage(inviteId, profile, items) {
  const profileName = quotaProfiles[profile] ?? profile;
  const lines = items.map(formatQuotaLine);
  const intro = "有试用邀请的额度使用已达到 80%。";
  const footer = "系统未自动调整该邀请额度；同一邀请的同一项额度仅提醒一次。如需查看或调整，请打开 Gloss 邀请管理搜索上述编号。";
  return {
    subject: `Gloss 试用额度提醒（已达 80%）：${profileName} · ${inviteId.slice(-8)}`,
    text: `${intro}\n\n邀请编号：${inviteId}\n试用档位：${profileName}\n达标项目：\n${lines.map((line) => `- ${line}`).join("\n")}\n\n${footer}`,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><p>${htmlEscape(intro)}</p><p><strong>邀请编号：</strong>${htmlEscape(inviteId)}<br><strong>试用档位：</strong>${htmlEscape(profileName)}</p><ul>${lines.map((line) => `<li>${htmlEscape(line)}</li>`).join("")}</ul><p>${htmlEscape(footer)}</p></body></html>`,
  };
}
const mailbox = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const applicationId = /^[a-f0-9]{24}$/;
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const resendEmails = "https://api.resend.com/emails";
const mailIdPattern = /^[a-z0-9_-]{1,128}$/i;
const mailStatuses = new Set(["sent", "delivered", "delivery_delayed", "bounced", "complained", "failed", "suppressed", "opened", "clicked"]);
const htmlEscape = (value) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function optionalHttps(value) {
  if (!value) return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

function approvalMessage(link, language, { douyinUrl, xiaohongshuUrl } = {}) {
  const escapedLink = htmlEscape(link);
  const socialItems = [
    ...(douyinUrl ? [[language === "en" ? "Douyin" : "抖音", douyinUrl]] : []),
    ...(xiaohongshuUrl ? [[language === "en" ? "Xiaohongshu" : "小红书", xiaohongshuUrl]] : []),
  ];
  if (language === "en") {
    const intro = "Your Gloss trial invitation is ready.";
    const button = "Open Gloss and activate your trial";
    const duration = "Your 7 days start with the first activation. Use the same invitation in the Web App (PWA) and the Windows Desktop App.";
    const socialText = socialItems.length
      ? `\n\nDemo videos & guides:\n${socialItems.map(([name, url]) => `${name}: ${url}`).join("\n")}`
      : "";
    const socialHtml = socialItems.length
      ? `<p>Demo videos &amp; guides: ${socialItems.map(([name, url]) => `<a href="${htmlEscape(url)}">${htmlEscape(name)}</a>`).join(" · ")}</p>`
      : "";
    const footer = "If you did not request this invitation, you can ignore this email. Reply here if you need help.";
    return {
      subject: "Your 7-day Gloss trial invitation",
      text: `${intro}\n\n${button}\n${link}\n\n${duration}${socialText}\n\n${footer}`,
      html: `<!doctype html><html lang="en"><body><p>${intro}</p><p><a href="${escapedLink}">${button}</a></p><p>${escapedLink}</p><p>${duration}</p>${socialHtml}<p>${footer}</p></body></html>`,
    };
  }
  const intro = "这是你在 meetgloss.com 提交申请后收到的专属 7 天体验邀请。";
  const duration = "体验从首次激活起计 7 天，在线网页版（PWA）和 Windows 桌面版可共用这一邀请。";
  const socialText = socialItems.length
    ? `\n\n实机演示与使用指南：\n${socialItems.map(([name, url]) => `${name}：${url}`).join("\n")}`
    : "";
  const socialHtml = socialItems.length
    ? `<p>实机演示与使用指南：${socialItems.map(([name, url]) => `<a href="${htmlEscape(url)}" style="color:#2454a0">${htmlEscape(name)}</a>`).join(" · ")}</p>`
    : "";
  const footer = "如非本人申请，请直接忽略此邮件。有疑问可直接回复本邮件联系我们。";
  const button = "打开 Gloss 开始体验";
  return {
    subject: "你在 Gloss 申请的 7 天免费体验已开通",
    text: `${intro}\n\n${button}\n${link}\n\n${duration}${socialText}\n\n${footer}`,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body style="font:16px/1.6 sans-serif;color:#20242a">
<main style="max-width:560px;margin:24px auto;padding:0 16px">
<p>${intro}</p>
<p><a href="${escapedLink}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#2454a0;color:#fff;text-decoration:none">${button}</a></p>
<p>如果按钮无法打开，请复制完整链接。<br><span style="overflow-wrap:anywhere">${escapedLink}</span></p>
<p>${duration}</p>
${socialHtml}
<p>${footer}</p>
</main></body></html>`,
  };
}

function approvalSettings(body, profile, snapshot) {
  const { label, limits } = body;
  if (label !== undefined && (typeof label !== "string" || Array.from(label.trim()).length > 80))
    throw inviteError(400, "受邀者备注最多 80 个字符。");
  if (limits !== undefined && (!limits || typeof limits !== "object" || Array.isArray(limits)))
    throw inviteError(400, "请填写有效的初始额度。");
  return { label, policy: snapshot(profile, limits) };
}

export function readEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim();
  if (email.length > 254 || !mailbox.test(email) || email.includes("..") || email.startsWith(".") || email.includes(".@")) return null;
  return email;
}

export function publicInviteAddress(value) {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash || !/^\/(?:v1\/?)?$/.test(url.pathname))
    throw new Error("GLOSS_INVITE_PUBLIC_LINK_URL must be an HTTPS URL at the root or /v1.");
  return url;
}

// Another page that may post applications, such as the product site: an HTTPS
// origin, or plain HTTP on this computer for tests.
function siteOrigin(value) {
  let url;
  try { url = new URL(value); } catch { /* Reported below without the value. */ }
  const local = url?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!url || (url.protocol !== "https:" && !local) || url.origin !== String(value).replace(/\/$/, ""))
    throw new Error("GLOSS_INVITE_APPLY_ORIGINS must list origins such as https://meetgloss.com, separated by commas.");
  return url.origin;
}

export function createInviteApplications({
  store, adminAddress, issueProfile, mainlandEnabled, snapshot, publicAddress, sender, signingKey, resendKey, fetch: sendFetch = fetch,
  applyOrigins = [], douyinUrl, xiaohongshuUrl,
}) {
  const socials = { douyinUrl: optionalHttps(douyinUrl), xiaohongshuUrl: optionalHttps(xiaohongshuUrl) };
  const base = publicInviteAddress(publicAddress);
  if (!readEmail(sender) || sender !== sender.trim()) throw new Error("GLOSS_INVITE_MAIL_FROM must be a sender address.");
  if (typeof signingKey !== "string" || !/^[a-f0-9]{64}$/i.test(signingKey))
    throw new Error("GLOSS_INVITE_MAIL_SIGNING_KEY must be 32 bytes encoded as hex.");
  if (typeof resendKey !== "string" || !resendKey.trim()) throw new Error("Set GLOSS_INVITE_RESEND_API_KEY for trial applications.");
  const secret = Buffer.from(signingKey, "hex");
  // Pages elsewhere post across origins, so only they get CORS headers.
  const sites = new Set(applyOrigins.map(siteOrigin));
  const origins = new Set([base.origin, new URL(adminAddress).origin, ...sites]);
  function allowSite(req, res) {
    const origin = req.get("Origin");
    if (sites.has(origin)) res.set({ "Access-Control-Allow-Origin": origin, Vary: "Origin" });
  }
  const profiles = new Set([issueProfile]);
  if (mainlandEnabled) profiles.add("mainland");
  const authorization = "Bearer " + resendKey;
  const sending = new Map();
  let pendingRefresh;
  let sendingOnlyUntil = 0;
  let retryStatusAfter = 0;

  function invitation(id) {
    const code = "glinv_" + createHmac("sha256", secret).update("gloss-trial-application:" + id).digest("hex").slice(0, 32);
    const link = new URL(base);
    link.hash = "invite=" + code;
    return { code, link: link.href };
  }

  async function send(to, message, key, legacyMessage) {
    const signal = AbortSignal.timeout(6000);
    const post = (content) => sendFetch(resendEmails, {
      method: "POST",
      headers: { Authorization: authorization, "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ from: "Gloss <" + sender + ">", to: [to], reply_to: sender, ...content }),
      redirect: "error",
      signal,
    });
    try {
      let response = await post(message);
      if (response.status === 409 && legacyMessage) {
        // Recover the existing mail ID if the previous gateway already sent the old payload with this key.
        if ((await response.json()).name === "invalid_idempotent_request") response = await post(legacyMessage);
        else throw new Error("Mail send already in progress.");
      }
      if (response.ok) {
        const { id } = await response.json();
        if (typeof id === "string" && mailIdPattern.test(id)) return id;
      } else {
        await response.body?.cancel();
      }
    } catch { /* Keep mail provider responses and credentials out of gateway errors. */ }
    throw inviteError(502, "邮件发送失败，请重试。");
  }

  function sendOnce(id, key, operation) {
    const current = sending.get(id);
    if (current) {
      if (current.key === key) return current.pending;
      throw inviteError(409, "正在发送邀请邮件，请稍后重试。");
    }
    const pending = operation().finally(() => sending.delete(id));
    sending.set(id, { key, pending });
    return pending;
  }

  async function refreshMailStatus() {
    if (sendingOnlyUntil > Date.now()) return { sendingOnly: true, unavailable: false };
    if (retryStatusAfter > Date.now()) return { sendingOnly: false, unavailable: true };
    const pending = store.listPendingMail();
    const signal = AbortSignal.timeout(4000);
    let sendingOnly = false;
    let throttled = false;
    let unavailable = false;

    async function check({ id, mailId }) {
      let status = null;
      try {
        const response = await sendFetch(`${resendEmails}/${encodeURIComponent(mailId)}`, {
          method: "GET", headers: { Authorization: authorization }, redirect: "error", signal,
        });
        if (response.ok) {
          const event = (await response.json()).last_event;
          if (mailStatuses.has(event)) status = event;
        } else {
          sendingOnly ||= response.status === 401 || response.status === 403;
          if (response.status === 429) {
            throttled = true;
            const retry = response.headers.get("Retry-After")?.trim() || "";
            const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
            retryStatusAfter = Math.max(retryStatusAfter, Number.isFinite(until) ? until : Date.now() + 60_000);
          }
          await response.body?.cancel();
        }
      } catch { /* Keep the previously recorded event when a lookup fails. */ }
      if (!sendingOnly) {
        unavailable ||= status === null;
        store.updateMailStatus(id, mailId, status);
      }
    }

    // Probe once so sending-only keys do not trigger a batch of denied requests.
    const first = pending.shift();
    if (first) await check(first);
    async function worker() {
      while (pending.length && !sendingOnly && !throttled && !signal.aborted) await check(pending.shift());
    }
    await Promise.all([worker(), worker()]);
    if (sendingOnly) sendingOnlyUntil = Date.now() + 5 * 60_000;
    return { sendingOnly, unavailable: !sendingOnly && (unavailable || signal.aborted) };
  }

  return {
    invitationLinkForApplication(id, codeHash) {
      if (!applicationId.test(id) || typeof codeHash !== "string") return null;
      const { code, link } = invitation(id);
      return createHash("sha256").update(code).digest("hex") === codeHash ? link : null;
    },
    async notifyQuotaAlerts(alerts) {
      if (!Array.isArray(alerts) || !alerts.length) return;
      const byInvite = new Map();
      for (const alert of alerts) {
        const group = byInvite.get(alert.inviteId) ?? { profile: alert.profile, items: [] };
        group.items.push(alert);
        byInvite.set(alert.inviteId, group);
      }
      for (const [inviteId, { profile, items }] of byInvite) {
        const metrics = items.map((item) => item.metric).sort().join("+");
        try {
          await send(sender, quotaAlertMessage(inviteId, profile, items), `invite-quota-alert/${inviteId}/${metrics}`);
        } catch {
          console.warn("Quota threshold alert email was not accepted.");
        }
      }
    },
    registerPublic(app) {
      // The browser asks before a JSON post from another site.
      app.options("/v1/invites/apply", (req, res) => {
        if (!sites.has(req.get("Origin"))) return res.status(403).end();
        allowSite(req, res);
        res.set({ "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
        res.status(204).end();
      });
      app.post("/v1/invites/apply", (req, res, next) => {
        allowSite(req, res);
        if (!origins.has(req.get("Origin")) || !req.is("application/json"))
          return res.status(403).json({ error: { message: "请通过 Gloss 试用页面提交申请。" } });
        next();
      }, express.json({ limit: "4kb", inflate: false }), async (req, res) => {
        const { region } = req.body ?? {};
        const email = readEmail(req.body?.email);
        if (!email || typeof region !== "string" || !Object.hasOwn(regions, region))
          throw inviteError(400, "请填写有效的邮箱并选择使用地区。");
        const rawNote = req.body?.note;
        if (rawNote !== undefined && typeof rawNote !== "string")
          throw inviteError(400, "申请备注格式无效。");
        const note = (rawNote ?? "").trim();
        if (Array.from(note).length > MAX_APPLICATION_NOTE_LENGTH)
          throw inviteError(400, `申请备注最多 ${MAX_APPLICATION_NOTE_LENGTH} 个字符。`);
        const sourceHash = createHmac("sha256", secret).update("gloss-apply-source:" + clientAddress(req)).digest("hex");
        const id = store.applyForTrial(email, region, { sourceHash, language: req.body.language === "en" ? "en" : "zh", note });
        res.status(202).json({ ok: true });
        if (id) {
          try {
            const intro = `${email}（${regions[region]}）申请试用。请打开 Gloss 邀请管理查看。`;
            const text = note ? `${intro}\n\n申请备注：\n${note}` : intro;
            const html = note
              ? `<p>${htmlEscape(intro)}</p><p><strong>申请备注：</strong><br>${htmlEscape(note).replace(/\r?\n/g, "<br>")}</p>`
              : `<p>${htmlEscape(intro)}</p>`;
            await send(sender, { subject: "Gloss 收到新的试用申请", text, html }, "invite-notice/" + id);
          } catch {
            console.warn("The trial application was saved, but its notification email was not accepted.");
          }
        }
      });
    },
    registerAdmin(app, api) {
      app.get(api + "/applications", (req, res) => res.json(store.applicationPage(req.query.before)));
      app.post(api + "/applications/mail-status", async (req, res) => {
        pendingRefresh ??= refreshMailStatus().finally(() => { pendingRefresh = undefined; });
        const result = await pendingRefresh;
        res.json({ ...store.applicationPage(req.body?.before), ...result });
      });
      app.post(api + "/applications/:id/reject", (req, res) => {
        if (!applicationId.test(req.params.id)) throw inviteError(400, "无效的试用申请编号。");
        store.rejectApplication(req.params.id);
        res.json({ ok: true });
      });
      app.post(api + "/applications/:id/approve", async (req, res) => {
        const { id } = req.params;
        const profile = req.body?.profile;
        if (!applicationId.test(id) || !profiles.has(profile))
          throw inviteError(400, "请选择可用的试用路线。");
        const { code, link } = invitation(id);
        const approval = store.approveApplication(id, { code, profile, ...approvalSettings(req.body, profile, snapshot) });
        const key = "invite-approval/" + id;
        if (!approval.sent) await sendOnce(id, key, async () => {
          const legacyMessage = {
            subject: "你的 Gloss 7 天试用邀请",
            text: `你的 Gloss 试用申请已通过。\n\n${link}\n\n首次激活起可用 7 天，可以用同一邀请在网页版和 Windows 客户端试用。需要帮助可以直接回复这封邮件。`,
          };
          const mailId = await send(approval.email, approvalMessage(link, approval.language, socials), key,
            approval.language === "en" ? undefined : legacyMessage);
          store.markApplicationSent(id, mailId);
        });
        res.json({ ok: true });
      });
      app.post(api + "/applications/:id/link", (req, res) => {
        const { id } = req.params;
        if (!applicationId.test(id)) throw inviteError(400, "无效的试用申请编号。");
        const { code, link } = invitation(id);
        store.applicationForMail(id, code);
        res.json({ invitation: link });
      });
      app.post(api + "/applications/:id/resend", async (req, res) => {
        const { id } = req.params;
        const requestId = req.body?.requestId;
        if (!applicationId.test(id) || typeof requestId !== "string" || !requestIdPattern.test(requestId))
          throw inviteError(400, "无效的申请或操作编号。");
        const resendRequestId = requestId.toLowerCase();
        const { code, link } = invitation(id);
        const { email, language } = store.applicationForMail(id, code);
        if (!store.hasCompletedApplicationResend(id, resendRequestId)) {
          const key = `invite-resend/${id}/${resendRequestId}`;
          await sendOnce(id, key, async () => {
            const mailId = await send(email, approvalMessage(link, language, socials), key);
            store.markApplicationSent(id, mailId, { resendRequestId });
          });
        }
        res.json({ ok: true });
      });
    },
  };
}
