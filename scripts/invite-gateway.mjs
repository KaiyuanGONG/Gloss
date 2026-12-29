// Run on the operator's host, under the same account and database path for
// issuing, serving and revoking. Only "serve" needs the upstream key.
import path from "node:path";
import { Agent } from "undici";
import { publicInviteAddress } from "../server/invite-admin-applications.mjs";
import { DEFAULT_TRIAL_LIMITS, openInviteStore } from "../server/invite-store.mjs";
import { openAdminAuth } from "../server/invite-admin-auth.mjs";
import { createInviteGateway, defaultInviteModels } from "../server/invite-gateway.mjs";

function positive(value, fallback, name) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(name + " must be a positive integer.");
  return n;
}

function publicAddress(value) {
  if (!value) return null;
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, "") !== "/v1")
    throw new Error("GLOSS_INVITE_GATEWAY must be an HTTPS URL ending in /v1 (HTTP loopback works for testing).");
  return url;
}

function configuredModels(env, prefix) {
  const chat = env[prefix + "CHAT_MODEL"];
  const translate = env[prefix + "TRANSLATE_MODEL"];
  const deep = env[prefix + "DEEP_MODEL"];
  return {
    chat: chat || defaultInviteModels.chat,
    vision: env[prefix + "VISION_MODEL"] || chat || defaultInviteModels.vision,
    stt: env[prefix + "STT_MODEL"] || defaultInviteModels.stt,
    ...(translate ? { translate } : {}),
    ...(deep ? { deep } : {}),
  };
}

function configuredSearch(env, name) {
  const kind = env[name]?.trim();
  return kind ? { kind, key: env[`${name}_KEY`]?.trim(), baseUrl: env[`${name}_URL`]?.trim() } : undefined;
}

function run() {
  const [command, id, ...rest] = process.argv.slice(2);
  if (!["issue", "issue-direct", "serve", "revoke", "login"].includes(command) || rest.length || (command === "revoke" ? !id : !!id))
    throw new Error("Usage: npm run invite -- issue | issue-direct | serve | login | revoke <invitation-id>");
  const env = process.env;
  const address = publicAddress(env.GLOSS_INVITE_GATEWAY);
  const directEnabled = Boolean(env.GLOSS_INVITE_DIRECT_CHAT_MODEL);
  if (command === "issue-direct" && !directEnabled) throw new Error("Set GLOSS_INVITE_DIRECT_CHAT_MODEL first.");
  process.umask(0o077);
  const file = path.resolve(env.GLOSS_INVITE_DB || "data/invite-gateway/access.sqlite");
  if ((command === "login" || env.GLOSS_INVITE_ADMIN === "1") && !address) throw new Error("Set GLOSS_INVITE_GATEWAY for the admin page.");
  const store = openInviteStore(file, {
    perMinute: positive(env.GLOSS_INVITE_PER_MINUTE, 600, "GLOSS_INVITE_PER_MINUTE"),
    totalRequests: positive(env.GLOSS_INVITE_REQUESTS, 6000, "GLOSS_INVITE_REQUESTS"),
    maxActive: positive(env.GLOSS_INVITE_MAX_ACTIVE, 12, "GLOSS_INVITE_MAX_ACTIVE"),
  });
  if (command === "serve") {
    const auth = env.GLOSS_INVITE_ADMIN === "1" ? openAdminAuth(file) : undefined;
    let geminiIpv4Agent;
    const closeGeminiIpv4 = () => { void geminiIpv4Agent?.destroy().catch(() => {}); };
    try {
      const geminiIpv4InviteIds = (env.GLOSS_INVITE_GEMINI_IPV4_INVITE_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
      if (geminiIpv4InviteIds.some(id => !/^[a-f0-9]{24}$/.test(id)))
        throw new Error("GLOSS_INVITE_GEMINI_IPV4_INVITE_IDS must contain comma-separated invitation IDs.");
      const geminiIpv4Enabled = env.GLOSS_INVITE_GEMINI_IPV4 !== "0" &&
        (Boolean(env.GLOSS_INVITE_GEMINI_API_KEY?.trim()) || geminiIpv4InviteIds.length > 0);
      if (geminiIpv4Enabled) geminiIpv4Agent = new Agent({ connect: { family: 4 }, autoSelectFamily: false });
      const app = createInviteGateway({
        store,
        upstreamKey: env.GLOSS_INVITE_OPENROUTER_API_KEY,
        upstreams: {
          openrouter: { key: env.GLOSS_INVITE_OPENROUTER_API_KEY, baseUrl: env.GLOSS_INVITE_OPENROUTER_BASE_URL },
          openai: { key: env.GLOSS_INVITE_OPENAI_API_KEY, baseUrl: env.GLOSS_INVITE_OPENAI_BASE_URL },
          gemini: { key: env.GLOSS_INVITE_GEMINI_API_KEY, baseUrl: env.GLOSS_INVITE_GEMINI_BASE_URL },
          anthropic: { key: env.GLOSS_INVITE_ANTHROPIC_API_KEY, baseUrl: env.GLOSS_INVITE_ANTHROPIC_BASE_URL },
        },
        windowsExe: env.GLOSS_INVITE_WINDOWS_EXE,
        windowsZip: env.GLOSS_INVITE_WINDOWS_ZIP,
        admin: auth ? { auth, publicAddress: address.href, linkAddress: env.GLOSS_INVITE_PUBLIC_LINK_URL } : undefined,
        models: configuredModels(env, "GLOSS_INVITE_"),
        directModels: directEnabled ? configuredModels(env, "GLOSS_INVITE_DIRECT_") : undefined,
        directDeepChoices: (env.GLOSS_INVITE_DIRECT_DEEP_CHOICES ?? "").split(";").map((item) => item.trim()).filter(Boolean),
        retiredDirectDeep: (env.GLOSS_INVITE_DIRECT_RETIRED_DEEP ?? "").split(";").map((item) => item.trim()).filter(Boolean),
        geminiIpv4InviteIds,
        geminiIpv4Fetch: geminiIpv4Agent && ((url, init) => fetch(url, { ...init, dispatcher: geminiIpv4Agent })),
        mainlandEnabled: env.GLOSS_INVITE_MAINLAND === "1",
        webappUrl: env.GLOSS_INVITE_WEBAPP_URL,
        douyinUrl: env.GLOSS_INVITE_DOUYIN_URL,
        xiaohongshuUrl: env.GLOSS_INVITE_XIAOHONGSHU_URL,
        contactEmail: env.GLOSS_INVITE_CONTACT_EMAIL || undefined,
        webOrigins: env.GLOSS_INVITE_WEB_ORIGINS,
        showGitHub: env.GLOSS_INVITE_SHOW_GITHUB === "1",
        search: configuredSearch(env, "GLOSS_INVITE_SEARCH"),
        mainlandSearch: configuredSearch(env, "GLOSS_INVITE_SEARCH_MAINLAND"),
        applications: env.GLOSS_INVITE_RESEND_API_KEY ? {
          publicAddress: env.GLOSS_INVITE_PUBLIC_LINK_URL,
          sender: env.GLOSS_INVITE_MAIL_FROM,
          signingKey: env.GLOSS_INVITE_MAIL_SIGNING_KEY,
          resendKey: env.GLOSS_INVITE_RESEND_API_KEY,
          douyinUrl: env.GLOSS_INVITE_DOUYIN_URL,
          xiaohongshuUrl: env.GLOSS_INVITE_XIAOHONGSHU_URL,
          applyOrigins: (env.GLOSS_INVITE_APPLY_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean),
        } : undefined,
      });
      const port = positive(env.GLOSS_INVITE_PORT, 4387, "GLOSS_INVITE_PORT");
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        closeGeminiIpv4();
        auth?.close();
        store.close();
      };
      const server = app.listen(port, "127.0.0.1", (error) => {
        if (error) {
          console.error("Gateway could not start:", error.message);
          process.exitCode = 1;
          cleanup();
          return;
        }
        console.log("Invitation gateway listening on 127.0.0.1:" + port);
      });
      server.on("close", cleanup);
      const close = () => server.close();
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    } catch (error) {
      closeGeminiIpv4();
      auth?.close();
      store.close();
      throw error;
    }
  } else {
    try {
      if (command === "revoke") {
        store.revoke(id);
        console.log("Invitation revoked.");
      } else if (command === "login") {
        const auth = openAdminAuth(file);
        try {
          const login = auth.issueLogin();
          address.pathname = "/v1/admin";
          address.hash = "login=" + login.code;
          console.log(JSON.stringify({ ...login, login: address.href }, null, 2));
        } finally { auth.close(); }
      } else {
        const share = env.GLOSS_INVITE_PUBLIC_LINK_URL ? publicInviteAddress(env.GLOSS_INVITE_PUBLIC_LINK_URL) : address;
        const policy = { limits: { webSearches: DEFAULT_TRIAL_LIMITS.webSearches } };
        const invitation = command === "issue-direct" ? store.issue("官方 API 混搭", "direct", policy) : store.issue("", "default", policy);
        if (share) share.hash = "invite=" + invitation.code;
        console.log(JSON.stringify({ ...invitation, ...(share ? { invitation: share.href } : {}) }, null, 2));
      }
    } finally {
      store.close();
    }
  }
}

try { run(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
