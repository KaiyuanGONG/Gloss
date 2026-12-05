import { createHmac } from "node:crypto";
import express from "express";
import { inviteError } from "./invite-store.mjs";

const regions = { mainland: "中国大陆", other: "其他地区" };
const mailbox = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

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
  applyOrigins = [],
}) {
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

  async function send(to, subject, text, key) {
    try {
      const response = await sendFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + resendKey, "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ from: "Gloss <" + sender + ">", to: [to], reply_to: sender, subject, text }),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      if (response.ok && (await response.json()).id) return;
      await response.body?.cancel();
    } catch { /* Keep mail provider responses and credentials out of gateway errors. */ }
    throw inviteError(502, "邮件发送失败，请重试。");
  }

  return {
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
      }, express.json({ limit: "1kb", inflate: false }), async (req, res) => {
        const { region } = req.body ?? {};
        const email = readEmail(req.body?.email);
        if (!email || typeof region !== "string" || !Object.hasOwn(regions, region))
          throw inviteError(400, "请填写有效的邮箱并选择使用地区。");
        const id = store.applyForTrial(email, region);
        res.status(202).json({ ok: true });
        if (id) {
          try {
            await send(sender, "Gloss 收到新的试用申请", `${email}（${regions[region]}）申请试用。请打开 Gloss 邀请管理查看。`, "invite-notice/" + id);
          } catch {
            console.warn("The trial application was saved, but its notification email was not accepted.");
          }
        }
      });
    },
    registerAdmin(app, api) {
      app.get(api + "/applications", (_req, res) => res.json({ items: store.listApplications() }));
      app.post(api + "/applications/:id/approve", async (req, res) => {
        const { id } = req.params;
        const profile = req.body?.profile;
        if (!/^[a-f0-9]{24}$/.test(id) || !profiles.has(profile))
          throw inviteError(400, "请选择可用的试用路线。");
        const code = "glinv_" + createHmac("sha256", secret).update("gloss-trial-application:" + id).digest("hex").slice(0, 32);
        const approval = store.approveApplication(id, { code, profile, policy: snapshot(profile) });
        if (!approval.sent) {
          const link = new URL(base);
          link.hash = "invite=" + code;
          await send(approval.email, "你的 Gloss 7 天试用邀请",
            `你的 Gloss 试用申请已通过。\n\n${link.href}\n\n首次激活起可用 7 天，可以用同一邀请在网页版和 Windows 客户端试用。需要帮助可以直接回复这封邮件。`,
            "invite-approval/" + id);
          store.markApplicationSent(id);
        }
        res.json({ ok: true });
      });
    },
  };
}
