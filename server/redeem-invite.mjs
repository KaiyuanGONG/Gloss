import { createHmac, randomBytes } from "node:crypto";
import { providerKey, readJson, saveJson, saveProviderKey, saveProviders, settings, verifyInviteStatus } from "./config.mjs";
import { fail } from "./errors.mjs";
import { rememberInviteStatus, searchGrant } from "./invite-status.mjs";
import { inviteSpeech } from "../src/lib/invite-speech.mjs";

function invitation(input) {
  const value = typeof input === "string" ? input.trim() : "";
  let code = value;
  let address = process.env.GLOSS_INVITE_GATEWAY;
  if (/^https?:\/\//i.test(value)) {
    if (!URL.canParse(value)) throw fail("config", "请输入完整邀请码或邀请链接。");
    const link = new URL(value);
    code = new URLSearchParams(link.hash.slice(1)).get("invite") ?? "";
    link.hash = "";
    if (link.pathname === "/") link.pathname = "/v1";
    address = link.href;
  }
  if (!/^glinv_[a-f0-9]{32}$/.test(code)) throw fail("config", "请输入完整邀请码或邀请链接。");
  if (!address) throw fail("config", "这台设备尚未设置邀请服务地址，请粘贴管理员提供的完整邀请链接。");
  if (!URL.canParse(address)) throw fail("config", "邀请服务需要 HTTPS 地址，路径以 /v1 结尾。");
  const url = new URL(address);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || !/\/v1\/?$/.test(url.pathname))
    throw fail("config", "邀请服务需要 HTTPS 地址，路径以 /v1 结尾。");
  return { code, baseUrl: url.href.replace(/\/$/, "") };
}

// A lost response can be retried by this installation, even after a restart.
function leaseToken(baseUrl, code) {
  const secrets = readJson("secrets.json", {});
  if (!secrets.inviteSeed) {
    secrets.inviteSeed = randomBytes(32).toString("hex");
    saveJson("secrets.json", secrets);
  }
  return "gls_" + createHmac("sha256", secrets.inviteSeed).update(baseUrl + "\n" + code).digest("hex");
}

function checkCapacity(raw, baseUrl) {
  if (raw.privacy) throw fail("config", "本地隐私模式已开启。请先关闭它，再连接邀请服务。");
  if (raw.providers.length >= 12 && !raw.providers.some(p => p.inviteExpiresAt && p.baseUrl === baseUrl))
    throw fail("config", "最多添加 12 个服务，请先删除不用的。");
}

export async function redeemInvite(input) {
  const { code, baseUrl } = invitation(input);
  checkCapacity(settings({ raw: true }), baseUrl);
  const token = leaseToken(baseUrl, code);
  let response;
  try {
    response = await fetch(baseUrl + "/invites/redeem", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, token }),
    });
  } catch {
    throw fail("network", "连接邀请服务失败，请检查地址和网络后重试。");
  }
  if (!response.ok) {
    const message = response.status === 409 ? "试用登录冲突，请重新输入完整邀请链接。" :
      response.status === 429 ? "兑换过于频繁，请稍后再试。" :
      response.status >= 500 ? "邀请服务暂时不可用，请稍后重试。" : "邀请码无效、已到期或已撤销。";
    throw fail(response.status >= 500 ? "provider" : "config", message);
  }
  const grant = await response.json();
  const expires = Date.parse(grant?.expiresAt);
  const defaults = {};
  for (const slot of ["chat", "vision", "stt"]) {
    const model = grant?.defaults?.[slot];
    if (typeof model !== "string" || !/^[\w./:~-]{1,160}$/.test(model))
      throw fail("provider", "邀请服务返回的模型无效。");
    defaults[slot] = model;
  }
  for (const slot of ["translate", "deep"]) {
    const model = grant?.defaults?.[slot];
    if (model === undefined) continue;
    if (typeof model !== "string" || !/^[\w./:~-]{1,160}$/.test(model))
      throw fail("provider", "邀请服务返回的模型无效。");
    defaults[slot] = model;
  }
  if (!Number.isFinite(expires) || expires <= Date.now()) throw fail("config", "邀请已到期。");
  const raw = settings({ raw: true });
  checkCapacity(raw, baseUrl);
  const previous = raw.providers.find(p => p.inviteExpiresAt && p.baseUrl === baseUrl);
  let id = previous?.id ?? "gloss-invite";
  for (let n = 2; !previous && raw.providers.some(p => p.id === id); n++) id = "gloss-invite-" + n;
  const provider = {
    id, name: "Gloss Invite", kind: "openrouter", baseUrl, defaults,
    inviteExpiresAt: new Date(expires).toISOString(), caps: { text: true, vision: true, stt: true, embed: false },
    invite: {
      ...inviteSpeech(grant.speech),
      profile: ["direct", "mainland"].includes(grant.profile) ? grant.profile : "default",
      sources: Object.fromEntries(["stt", "chat", "translate", "vision", "deep"].flatMap((slot) =>
        typeof grant.sources?.[slot] === "string" ? [[slot, grant.sources[slot].slice(0, 60)]] : [])),
      deepChoices: Array.isArray(grant.deepChoices) ? grant.deepChoices.filter((item) =>
        typeof item?.model === "string" && /^[\w./:~-]{1,160}$/.test(item.model) && typeof item.source === "string")
        .map(({ model, source }) => ({ model, source: source.slice(0, 60) })) : [],
      // The gateway searches the web for questions, counted per invitation.
      ...searchGrant(grant),
    },
  };
  const previousDeep = raw.inviteService === id && provider.invite.deepChoices.some(({ model }) => model === raw.inviteDeepModel)
    ? raw.inviteDeepModel : "";
  saveProviderKey(id, token);
  saveProviders([...raw.providers.filter(p => p.id !== id), provider], { inviteService: id, inviteDeepModel: previousDeep });
  rememberInviteStatus(provider, token, grant);
  return id;
}

export async function inviteUsage(id) {
  const raw = settings({ raw: true });
  const provider = raw.providers.find((item) => item.id === id && item.inviteExpiresAt);
  if (!provider || raw.privacy) return null;
  const key = providerKey(provider.id, provider);
  return key ? verifyInviteStatus(provider, key, true) : null;
}
