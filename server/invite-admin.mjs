import { createHash, createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { publicInviteAddress } from "./invite-admin-applications.mjs";
import { ADMIN_SESSION_MS, clientAddress } from "./invite-admin-auth.mjs";
import { renderAdminPage } from "./invite-admin-ui/page.mjs";
import { MAX_TRIAL_LIMITS, inviteError } from "./invite-store.mjs";

const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const invitationIdPattern = /^[a-f0-9]{24}$/;
const maxAddition = {
  days: 30,
  speechMinutes: MAX_TRIAL_LIMITS.speechMinutes,
  answers: MAX_TRIAL_LIMITS.answers,
  deepAnswers: MAX_TRIAL_LIMITS.deepAnswers,
  webSearches: MAX_TRIAL_LIMITS.webSearches,
  requests: MAX_TRIAL_LIMITS.requests,
  budgetCents: MAX_TRIAL_LIMITS.budgetCents,
};

function loginAttempts() {
  const failures = new Map();
  return (req) => {
    const client = clientAddress(req);
    const now = Date.now();
    const item = failures.get(client);
    const count = item?.until > now ? item.count : 0;
    return {
      limited: count >= 12,
      failed() {
        if (failures.size >= 4096 && !failures.has(client)) failures.delete(failures.keys().next().value);
        failures.set(client, { count: count + 1, until: count ? item.until : now + 60_000 });
      },
      reset() { failures.delete(client); },
    };
  };
}

export function attachInviteAdmin(app, {
  auth, store, publicAddress, linkAddress, issueProfile, mainlandEnabled, snapshot, trialApplications, signingKey, openRouterStatus, modelSummary, upstreamErrors, gateRejections, routeHealth, pricing,
}) {
  const base = new URL(publicAddress);
  const secure = base.protocol === "https:";
  if ((!secure && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) ||
      base.username || base.password || base.hash || base.search || !/^\/v1\/?$/.test(base.pathname))
    throw new Error("Set a trusted public address for the invitation gateway.");
  const share = linkAddress ? publicInviteAddress(linkAddress) : base;
  const signingSecret = typeof signingKey === "string" && /^[a-f0-9]{64}$/i.test(signingKey) ? Buffer.from(signingKey, "hex") : null;
  const adminInviteCode = (id) => "glinv_" + createHmac("sha256", signingSecret).update("gloss-admin-invite:" + id).digest("hex").slice(0, 32);
  const shareUrl = (code) => {
    const url = new URL(share);
    url.hash = "invite=" + code;
    return url.href;
  };
  function resolveInviteLink(item) {
    if (!signingSecret || !item || (item.status !== "pending" && item.status !== "active") || !item.codeHash) return null;
    const adminCode = adminInviteCode(item.id);
    if (createHash("sha256").update(adminCode).digest("hex") === item.codeHash) return shareUrl(adminCode);
    if (item.applicationId && trialApplications)
      return trialApplications.invitationLinkForApplication(item.applicationId, item.codeHash);
    return null;
  }
  const cookie = secure ? "__Host-GlossInviteAdmin" : "GlossDevInviteAdmin";
  const cookieOptions = { httpOnly: true, secure, sameSite: "strict", path: "/" };
  const api = "/v1/admin/api";
  const rate = loginAttempts();
  function session(req) {
    const value = (req.get("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith(cookie + "="));
    return value?.slice(cookie.length + 1);
  }
  app.use("/v1/admin", (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow", "Permissions-Policy": "microphone=(), camera=(), display-capture=()",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'" });
    next();
  });
  app.get("/v1/admin", (_req, res) => {
    const defaultLimits = store.getAllDefaultLimits();
    res.type("html").send(renderAdminPage({
      mainlandEnabled, issueProfile, allowApplications: !!trialApplications,
      recoverableLinks: Boolean(signingSecret),
      defaultLimits,
      limits: defaultLimits[issueProfile],
      maxRequests: Math.max(MAX_TRIAL_LIMITS.requests, store.requestLimit),
    }));
  });
  // Each file is named relative to its folder: a folder above it whose name
  // starts with a dot (an install under ~/.local, say) is then not refused.
  const assets = { "app.mjs": "./invite-admin-ui/", "styles.css": "./invite-admin-ui/", "favicon.svg": "../public/",
    "mail.mjs": "./invite-admin-ui/", "announcement.mjs": "./invite-admin-ui/", "diagnostics.mjs": "./invite-admin-ui/" };
  for (const [name, folder] of Object.entries(assets)) {
    const root = fileURLToPath(new URL(folder, import.meta.url));
    const type = name.endsWith(".css") ? "text/css" : name.endsWith(".svg") ? "image/svg+xml" : "text/javascript";
    app.get("/v1/admin/assets/" + name, (_req, res) => res.type(type).sendFile(name, { root }));
  }
  app.use(api, (req, res, next) => {
    if (req.method === "POST") {
      if (req.get("Origin") !== base.origin || !req.is("application/json"))
        return res.status(403).json({ error: { message: "请在管理页面内操作。" } });
    }
    if (req.method === "POST" && req.path === "/login") return next();
    const token = session(req);
    if (!auth.authorized(token)) return res.status(401).json({ error: { message: "请先登录邀请管理。" } });
    res.locals.adminToken = token;
    next();
  });
  app.post(api + "/invitations/delete-revoked", express.json({ limit: "512kb", inflate: false }), (req, res) => {
    const { ids } = req.body ?? {};
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !invitationIdPattern.test(id)))
      throw inviteError(400, "请选择编号有效的邀请。");
    res.json({ deleted: store.deleteRevokedInvites(ids) });
  });
  app.use(api + "/mail/templates", express.json({ limit: "24kb", inflate: false }));
  app.use(api + "/mail/announcements", express.json({ limit: "32kb", inflate: false }));
  app.use(api, express.json({ limit: "2kb", inflate: false }));
  trialApplications?.registerAdmin(app, api);
  app.post(api + "/login", (req, res) => {
    const attempt = rate(req);
    if (attempt.limited) return res.status(429).set("Retry-After", "60").json({ error: { message: "请一分钟后再试。" } });
    const token = auth.login(req.body?.password);
    if (!token) {
      attempt.failed();
      return res.status(401).json({ error: { message: "管理登录码无效、已使用或已过期，请重新获取。" } });
    }
    attempt.reset();
    const prior = session(req);
    if (auth.authorized(prior)) auth.logout(prior);
    res.cookie(cookie, token, { ...cookieOptions, maxAge: ADMIN_SESSION_MS }).json({ ok: true });
  });
  app.post(api + "/logout", (req, res) => {
    auth.logout(res.locals.adminToken);
    res.clearCookie(cookie, cookieOptions).json({ ok: true });
  });
  app.get(api + "/overview", async (_req, res) => res.json({
    ...store.overview(),
    diagnostics: store.diagnostics?.summary() ?? null,
    openrouter: await openRouterStatus(),
    upstreamErrors: upstreamErrors?.() ?? [],
    gateRejections: gateRejections?.() ?? null,
    routeHealth: routeHealth?.(),
    defaultLimits: store.getAllDefaultLimits(),
    pricing: pricing?.() ?? null,
  }));
  app.get(api + "/diagnostics", (req, res) => res.json(store.diagnostics.list(req.query)));
  app.post(api + "/default-limits", (req, res) => {
    const { profile, limits } = req.body ?? {};
    if (profile !== undefined && profile !== "" && profile !== issueProfile && profile !== "mainland")
      return res.status(400).json({ error: { message: "未知的邀请类型。" } });
    const selected = profile === "mainland" ? "mainland" : issueProfile;
    if (selected === "mainland" && !mainlandEnabled)
      return res.status(503).json({ error: { message: "大陆邀请尚未启用。" } });
    store.setDefaultLimits(selected, limits);
    res.json({ defaultLimits: store.getAllDefaultLimits() });
  });
  const describeInvite = ({ policy, codeHash, applicationId, ...item }) => ({
    ...item,
    ...modelSummary(item.profile ?? "default", policy),
    mailRecipient: trialApplications?.center.recipient(item.id),
    canCopyLink: Boolean(resolveInviteLink({ ...item, codeHash, applicationId })),
  });
  app.get(api + "/invitations", (req, res) => {
    const { before, q, profile, status, attention } = req.query;
    const result = store.listInvites({ before, q, profile, status, attention, includeUsage: true, includeLinkMeta: Boolean(signingSecret) });
    res.json({ ...result, items: result.items.map(describeInvite) });
  });
  app.get(api + "/invitations/revoked-ids", (req, res) => {
    const { q, profile } = req.query;
    res.json({ ids: store.listRevokedIds({ q, profile }) });
  });
  app.get(api + "/invitations/:id", (req, res) => {
    if (!invitationIdPattern.test(req.params.id)) throw inviteError(400, "邀请编号无效。");
    const item = store.getInvite(req.params.id, { includeLinkMeta: Boolean(signingSecret) });
    if (!item) throw inviteError(404, "找不到这份邀请。");
    res.json({ ...describeInvite(item), adjustments: store.adjustmentHistory(item.id) });
  });
  app.post(api + "/invitations/:id/link", (req, res) => {
    const { id } = req.params;
    if (!invitationIdPattern.test(id)) throw inviteError(400, "邀请编号无效。");
    const item = store.getInvite(id, { includeLinkMeta: Boolean(signingSecret) });
    if (!item) throw inviteError(404, "找不到这份邀请。");
    if (item.status !== "pending" && item.status !== "active")
      throw inviteError(409, "这份邀请已撤销或已到期。");
    const link = resolveInviteLink(item);
    if (!link) throw inviteError(409, "这份历史邀请签发时未保留可恢复链接。");
    res.json({ invitation: link });
  });
  app.post(api + "/invitations", (req, res) => {
    const { label = "", requestId, profile, limits, count = 1 } = req.body || {};
    if (typeof requestId !== "string" || !requestIdPattern.test(requestId))
      return res.status(400).json({ error: { message: "请刷新管理页后重试。" } });
    if (!Number.isSafeInteger(count) || count < 1 || count > 20)
      throw inviteError(400, "每次可签发 1 到 20 份邀请。");
    if (profile !== undefined && profile !== "mainland") return res.status(400).json({ error: { message: "未知的邀请类型。" } });
    if (profile === "mainland" && !mainlandEnabled) return res.status(503).json({ error: { message: "大陆邀请尚未启用。" } });
    const scope = profile === "mainland" ? "gloss-issue-mainland-v1:" : "gloss-issue-v1:";
    const entries = Array.from({ length: count }, (_, index) => {
      const suffix = count === 1 ? "" : `:${count}:${index}`;
      if (signingSecret) {
        const id = createHmac("sha256", signingSecret).update(scope + requestId.toLowerCase() + suffix).digest("hex").slice(0, 24);
        return { id, code: adminInviteCode(id) };
      }
      return "glinv_" + createHmac("sha256", res.locals.adminToken).update(scope + requestId.toLowerCase() + suffix).digest("hex").slice(0, 32);
    });
    const selected = profile ?? issueProfile;
    const items = store.issueBatch(label, entries, selected, snapshot(selected, limits)).map(invite => ({
      ...invite,
      invitation: shareUrl(invite.code),
    }));
    res.status(201).json(count === 1 ? items[0] : { items });
  });
  function adjustment(req, preview = false) {
    const { id } = req.params;
    const { requestId, label } = req.body ?? {};
    if (!invitationIdPattern.test(id) || (!preview && (typeof requestId !== "string" || !requestIdPattern.test(requestId))))
      throw inviteError(400, "无效的邀请或操作编号。");
    if (label !== undefined && (typeof label !== "string" || Array.from(label.trim()).length > 80))
      throw inviteError(400, "受邀者备注最多 80 个字符。");
    const additions = {};
    for (const [key, maximum] of Object.entries(maxAddition)) {
      const amount = req.body?.[key] ?? 0;
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > maximum) throw inviteError(400, "额度超出允许范围。");
      if (amount) additions[key] = amount;
    }
    return { id, requestId: preview ? undefined : requestId.toLowerCase(), additions, label };
  }
  app.post(api + "/invitations/:id/adjust-preview", (req, res) => {
    const { id, additions, label } = adjustment(req, true);
    if (!trialApplications) throw inviteError(503, "邮件通知尚未启用。 / Mail is unavailable.");
    res.json(trialApplications.center.preview(id, additions, label));
  });
  app.post(api + "/invitations/:id/adjust", async (req, res) => {
    const { id, requestId, additions, label } = adjustment(req);
    const { notify = false, previewToken } = req.body;
    if (typeof notify !== "boolean" || (!notify && previewToken !== undefined))
      throw inviteError(400, "通知选项无效。 / Invalid notification option.");
    if (notify) {
      if (!trialApplications) throw inviteError(503, "邮件通知尚未启用。 / Mail is unavailable.");
      const mail = await trialApplications.center.adjust(id, requestId, additions, label, previewToken);
      return res.json({ ok: true, mail });
    }
    store.adjust(id, requestId, additions, label);
    res.json({ ok: true });
  });
  app.post(api + "/invitations/:id/revoke", (req, res) => {
    if (!invitationIdPattern.test(req.params.id)) return res.status(400).json({ error: { message: "邀请编号无效。" } });
    store.revoke(req.params.id);
    res.json({ ok: true });
  });
  app.post(api + "/invitations/:id/delete", (req, res) => {
    if (!invitationIdPattern.test(req.params.id)) throw inviteError(400, "邀请编号无效。");
    store.deleteInvite(req.params.id);
    res.json({ ok: true });
  });
}
