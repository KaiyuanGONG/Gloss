import { v2SpeechRoutes } from "../lib/speech/v2-pipeline.mjs";
import { inviteSpeech } from "../lib/invite-speech.mjs";
import { refreshInviteDeep } from "../lib/invite-models.mjs";
import { sanitizeKeywords, toRealtimeUrl } from "../lib/speech/transcription-hints.mjs";
import { supportsOpenAiSpeech } from "../lib/providers.mjs";
import { sttModelFor } from "../lib/languages.mjs";
import {
  isLocalUrl, isLoopbackUrl, makeRef, namedVision, OPENROUTER_MODELS, parseRef, presetOf, resolveRoles,
} from "../lib/providers.mjs";
import type { AiConfig, InviteUsage, ModelCatalog, ModelOption, Role, SearchService } from "../lib/ai.ts";
import type { WebStorage } from "./storage.ts";
import {
  buildSessionConfig,
  mintOpenAiClientSecret,
  requestTrialRealtimeSession,
} from "../lib/speech/engines/openai-live.mjs";
import {
  CONFIG, LOCAL_URL, MODEL_ID, ProviderError, SEARCH_KEY, configError, draftProvider, fields, inputError, localize, mask, patchSettings,
  providerAddress, publicProvider, secretKey, settings, str, uniqueId, usageCounts,
  type SavedProvider, type Settings,
} from "./provider-settings.ts";
import {
  chatStream, fetchModels, jsonPost, outbound, responseData, transcribeAudio, verifyRouterKey,
  type ChatMessage, type ChatOptions, type ModelRecord, type SpeechOptions, type Target,
} from "./provider-transport.ts";
import { isSearch, searchName, searchService, type SearchOptions } from "./provider-search.ts";
import { forgetGlossaryPreset } from "./glossary.ts";

export type { ChatMessage, ChatOptions, SpeechOptions } from "./provider-transport.ts";
export type BrowserProviders = ReturnType<typeof createProviders>;
type ProviderOptions = { fetch: typeof fetch; gateway: string };
type InviteRecord = {
  key: string;
  remaining?: InviteUsage;
  enabled?: boolean;
  searchProvider?: NonNullable<SavedProvider["invite"]>["webSearchProvider"];
};
type LeaseGrant = {
  expiresAt: string;
  defaults: SavedProvider["defaults"];
  invite: NonNullable<SavedProvider["invite"]>;
  remaining?: InviteUsage;
};

const INVITE_CODE = /^glinv_[a-f0-9]{32}$/;
const DEFAULT_GATEWAY = "https://try.meetgloss.com/v1";
const INVITE_SEED = "invite-seed";

type Endpoint = Pick<SavedProvider, "kind" | "baseUrl">;
const onDevice = (provider: Endpoint) => provider.kind === "local" && isLoopbackUrl(provider.baseUrl);

function permittedAddress(provider: Endpoint, privacy: boolean) {
  return privacy ? onDevice(provider) : provider.kind !== "local" || isLocalUrl(provider.baseUrl);
}

function addressError(privacy: boolean, lang?: string) {
  return privacy
    ? configError(lang, "隐私模式下，本机模型地址只能使用 127.0.0.1、localhost 或 [::1]。",
      "In privacy mode, use 127.0.0.1, localhost or [::1] for local models.")
    : configError(lang, "本机模型地址必须是本机或局域网地址。", "Use an address on this computer or the local network for local models.");
}

function gatewayEndpoint(value: string) {
  if (!URL.canParse(value)) return "";
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !/\/v1\/?$/.test(url.pathname)) return "";
  if (url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return "";
  return url.href.replace(/\/$/, "");
}

function inviteCode(value: unknown, gateway: string, lang?: string) {
  let code = str(value);
  if (/^https?:\/\//i.test(code) && URL.canParse(code)) {
    const url = new URL(code);
    code = new URLSearchParams(url.hash.slice(1)).get("invite") ?? "";
    url.hash = "";
    const gatewayRoot = gateway !== "" && url.pathname === "/" && !url.search && !url.username && !url.password &&
      url.origin === new URL(gateway).origin;
    if (!gatewayRoot && gatewayEndpoint(url.href) !== gateway && url.origin !== globalThis.location?.origin)
      throw configError(lang, "此链接与配置的 Gloss 邀请网关不匹配。", "This link does not match the configured Gloss invitation gateway.");
  }
  if (!INVITE_CODE.test(code))
    throw inputError(lang, "请输入完整邀请码或邀请链接。", "Enter a complete invitation code or link.");
  return code;
}

function invitationGrant(data: Record<string, unknown>, lang?: string): LeaseGrant {
  const expires = Date.parse(str(data.expiresAt));
  if (!Number.isFinite(expires)) throw new ProviderError(localize(lang, "邀请服务返回了无效的到期时间。", "The invitation gateway returned an invalid expiration date."), "provider", 502);
  if (expires <= Date.now()) throw configError(lang, "邀请已到期。", "This invitation has expired.");
  const defaults: LeaseGrant["defaults"] = {};
  const sources: LeaseGrant["invite"]["sources"] = {};
  for (const slot of ["chat", "vision", "stt", "translate", "deep"] as const) {
    const model = str(fields(data.defaults)[slot]);
    if ((model || !["translate", "deep"].includes(slot)) && !MODEL_ID.test(model))
      throw new ProviderError(localize(lang, "邀请服务返回了无效的模型。", "The invitation gateway returned an invalid model."), "provider", 502);
    if (model) defaults[slot] = model;
    const source = str(fields(data.sources)[slot]);
    if (source) sources[slot] = source.slice(0, 60);
  }
  const deepChoices = Array.isArray(data.deepChoices) ? data.deepChoices.slice(0, 40).map(fields).flatMap(({ model, source }) =>
    typeof model === "string" && MODEL_ID.test(model) && typeof source === "string" ? [{ model, source: source.slice(0, 60) }] : []) : [];
  const searchProvider = str(data.webSearchProvider);
  return { expiresAt: new Date(expires).toISOString(), defaults, remaining: usageCounts(data.remaining), invite: {
    profile: data.profile === "direct" || data.profile === "mainland" ? data.profile : "default",
    ...inviteSpeech(data.speech),
    sources, deepChoices, webSearch: data.webSearch === true, webSearchProvider: isSearch(searchProvider) ? searchProvider : null,
  } };
}

function chatPurpose(role: Role, options: ChatOptions, provider: SavedProvider, model: string) {
  if (["answer", "deep", "minutes", "notes", "screen", "translate"].includes(options.purpose ?? "")) return options.purpose;
  if (options.model && role === "answer" && provider.defaults.chat !== model && provider.invite?.deepChoices.some((item) => item.model === model))
    return "deep";
  return role;
}

function modelDefaults(provider: SavedProvider): ModelRecord[] {
  const { defaults } = provider;
  const chat = [...new Set([defaults.chat, defaults.vision, defaults.translate, defaults.deep, ...provider.invite?.deepChoices.map(({ model }) => model) ?? []])];
  return [
    ...chat.flatMap((id) => id ? [{ id, name: id, chat: true, vision: id === defaults.vision || namedVision(id, provider.kind) }] : []),
    ...(defaults.stt ? [{ id: defaults.stt, name: defaults.stt, stt: true }] : []),
    ...(defaults.embed ? [{ id: defaults.embed, name: defaults.embed, embed: true }] : []),
  ];
}

export function createProviders(db: WebStorage, options: ProviderOptions) {
  const gateway = gatewayEndpoint(options.gateway || DEFAULT_GATEWAY);
  const send = outbound(options.fetch);
  const invites = new Map<string, InviteRecord>();
  const redemptions = new Map<string, Promise<string>>();
  const usageChecks = new Map<string, symbol>();
  let cloud = new AbortController();
  let catalogCache: { at: number; snapshot: string; promise: Promise<ModelCatalog> } | undefined;

  function cloudSignal(cancel: AbortSignal, signal?: AbortSignal) {
    return signal ? AbortSignal.any([signal, cancel]) : cancel;
  }

  async function readSnapshot(tx: WebStorage, saved: Settings) {
    const entries = await Promise.all(saved.providers.map(async (provider) =>
      [provider.id, await tx.get<string>("secrets", secretKey(provider.id)) ?? ""] as const));
    const keys = new Map(entries);
    const providers = saved.providers.map((provider) => publicProvider(provider, keys.get(provider.id) ?? "", gateway));
    const searchKey = await tx.get<string>("secrets", SEARCH_KEY) ?? "";
    return { saved, keys, providers, searchKey };
  }

  function snapshot() {
    return db.update(["settings", "secrets"], async (tx) => readSnapshot(tx, await settings(tx)));
  }

  function searchView(snap: Awaited<ReturnType<typeof snapshot>>): SearchService | null {
    const { saved, providers, keys, searchKey } = snap;
    if (saved.inviteService) {
      const provider = providers.find((p) => p.id === saved.inviteService);
      const invite = saved.providers.find((p) => p.id === saved.inviteService);
      const key = keys.get(saved.inviteService);
      const record = invites.get(saved.inviteService);
      const current = record?.key === key ? record : undefined;
      const remote = current?.searchProvider ?? invite?.invite?.webSearchProvider;
      const status = saved.privacy ? "privacy"
        : provider?.inviteExpiresAt && Date.parse(provider.inviteExpiresAt) <= Date.now() ? "expired"
        : !provider?.usable || !(current?.enabled ?? invite?.invite?.webSearch) ? "unavailable"
        : current?.remaining && (!current.remaining.webSearches || current.remaining.requests === 0) ? "exhausted" : "ready";
      return { kind: "trial", provider: remote ?? null, name: remote ? searchName(remote) : "Gloss Invite", key: null, status, usable: status === "ready" };
    }
    if (!saved.search) return null;
    const { kind, baseUrl } = saved.search;
    return { kind, name: searchName(kind), baseUrl, key: mask(searchKey), usable: !saved.privacy && Boolean(baseUrl || searchKey) };
  }

  function configView(snap: Awaited<ReturnType<typeof snapshot>>): AiConfig {
    const { saved, providers } = snap;
    const jobs = resolveRoles({ ...saved, providers });
    const resolved = Object.fromEntries(Object.entries(jobs).map(([role, r]) => [
      role, r ? { ref: r.ref, provider: r.provider.id, name: r.provider.name, model: r.model, auto: r.auto } : null,
    ])) as AiConfig["resolved"];
    const local = providers.find((p) => p.kind === "local");
    const screenMode = saved.privacy ? (resolved.screen && saved.screenMode !== "local" ? "smart" : "local") : saved.screenMode;
    return { ...saved, providers, resolved, search: searchView(snap), screenMode,
      localBaseUrl: local?.baseUrl ?? LOCAL_URL, localModel: local?.defaults.chat ?? "", localEmbedModel: local?.defaults.embed ?? "",
      available: saved.privacy || (saved.inviteService ? Boolean(resolved.answer) : providers.some((p) => p.usable && !p.inviteExpiresAt)) };
  }

  // Only an in-flight internal configuration can recover its private snapshot.
  // No raw key, including a key with the same masked suffix, crosses the API.
  type Snapshot = Awaited<ReturnType<typeof snapshot>>;
  const requestSnapshots = new WeakMap<AiConfig["providers"], Snapshot>();
  async function config() {
    const snap = await snapshot();
    const result = configView(snap);
    requestSnapshots.set(result.providers, snap);
    return result;
  }

  const save = (tx: WebStorage, value: Settings) => tx.put("settings", CONFIG, value);

  async function updateConfig(body: Record<string, unknown>, lang?: string) {
    const deletingPreset = fields(body.presetAction).type === "delete" ? str(fields(body.presetAction).id) : "";
    const snap = await db.update(deletingPreset ? ["settings", "secrets", "glossary"] : ["settings", "secrets"], async (tx) => {
      const next = await settings(tx);
      const oldLocal = next.providers.find((p) => p.kind === "local");
      patchSettings(next, body, lang);
      if (oldLocal && next.providers.find((p) => p.id === oldLocal.id)?.baseUrl !== oldLocal.baseUrl)
        await tx.delete("secrets", secretKey(oldLocal.id));
      await save(tx, next);
      if (deletingPreset) await forgetGlossaryPreset(tx, deletingPreset);
      if (body.presetAction !== undefined) return readSnapshot(tx, next);
    });
    if (body.privacy === true) {
      cloud.abort(new DOMException("Privacy mode is enabled.", "AbortError"));
      cloud = new AbortController();
    }
    catalogCache = undefined;
    return snap ? configView(snap) : config();
  }

  function checkInvite(settings: Settings, lang?: string) {
    if (!gateway) throw configError(lang, "邀请服务需要以 /v1 结尾的 HTTPS 地址。", "The invitation gateway needs an HTTPS address ending in /v1.");
    if (settings.privacy) throw configError(lang, "请先关闭本地隐私模式，再连接邀请服务。", "Turn off local privacy mode before connecting an invitation.");
    if (settings.providers.length >= 12 && !settings.providers.some((p) => p.inviteExpiresAt && p.baseUrl === gateway))
      throw configError(lang, "最多添加 12 个服务，请先删除不用的服务。", "You can add up to 12 services. Remove an unused service first.");
  }

  async function leaseToken(code: string) {
    const random = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const seed = await db.update(["secrets"], async (tx) => {
      const existing = await tx.get<string>("secrets", INVITE_SEED);
      if (existing) return existing;
      await tx.put("secrets", INVITE_SEED, random);
      return random;
    });
    const encode = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encode.encode(seed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const hash = await crypto.subtle.sign("HMAC", key, encode.encode(gateway + "\n" + code));
    return "gls_" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function redeem(invitation: unknown, signal?: AbortSignal, lang?: string) {
    const code = inviteCode(invitation, gateway, lang);
    const existing = redemptions.get(code);
    if (existing) return existing;
    const cancel = cloud.signal;
    const redemption = (async () => {
      checkInvite(await settings(db), lang);
      const token = await leaseToken(code);
      const response = await send(gateway + "/invites/redeem", jsonPost({ code, token }, cloudSignal(cancel, signal)), lang, 10_000);
      const grant = invitationGrant(await responseData(response, lang), lang);
      const id = await db.update(["settings", "secrets"], async (tx) => {
        const next = await settings(tx);
        checkInvite(next, lang);
        const previous = next.providers.find((provider) => provider.inviteExpiresAt && provider.baseUrl === gateway);
        const id = previous?.id ?? uniqueId(next.providers, "gloss-invite");
        const provider: SavedProvider = { id, name: "Gloss Invite", kind: "openrouter", baseUrl: gateway, defaults: grant.defaults,
          inviteExpiresAt: grant.expiresAt, invite: grant.invite, caps: { text: true, vision: true, stt: true, embed: false } };
        if (next.inviteService !== id || !grant.invite.deepChoices.some(({ model }) => model === next.inviteDeepModel)) next.inviteDeepModel = "";
        next.inviteService = id;
        next.onboarded = true;
        next.providers = [...next.providers.filter((p) => p.id !== id), provider];
        await tx.put("secrets", secretKey(id), token);
        await save(tx, next);
        return id;
      });
      usageChecks.delete(id);
      invites.set(id, { key: token, remaining: grant.remaining, enabled: grant.invite.webSearch, searchProvider: grant.invite.webSearchProvider });
      catalogCache = undefined;
      return id;
    })();
    redemptions.set(code, redemption);
    try { return await redemption; }
    finally { redemptions.delete(code); }
  }

  async function activate(location: Pick<Location, "href">, history: Pick<History, "replaceState"> & { state?: unknown }) {
    const url = new URL(location.href);
    const params = new URLSearchParams(url.hash.slice(1));
    const code = params.get("invite");
    if (!code) return;
    params.delete("invite");
    url.hash = params.size ? params.toString() : "";
    history.replaceState(history.state ?? null, "", url.pathname + url.search + url.hash);
    const lang = /^en\b/i.test(globalThis.document?.documentElement.lang ?? "") ? "en" : undefined;
    await redeem(code, undefined, lang);
  }

  function recordUsage(id: string, key: string, res: Response) {
    const raw = res.headers.get("X-Gloss-Trial-Remaining");
    if (!raw) return;
    try {
      const remaining = usageCounts(JSON.parse(raw));
      const record = invites.get(id);
      if (remaining && (!record || record.key === key)) invites.set(id, { ...(record ?? { key }), remaining });
    } catch { /* Older gateways may omit or misformat quota headers. */ }
  }

  async function inviteUsage(id: string, signal?: AbortSignal, lang?: string) {
    const cancel = cloud.signal;
    const { saved, providers, keys } = await snapshot();
    const visible = providers.find((p) => p.id === id);
    const key = keys.get(id);
    if (!visible?.inviteExpiresAt || !gateway || visible.baseUrl !== gateway || !key || saved.privacy) return null;
    const check = Symbol();
    usageChecks.set(id, check);
    // The operator may have extended the same lease after the cached deadline.
    // Never let a late status response modify a replacement invitation.
    const updateExpiry = async (expiry: unknown, grant?: Record<string, unknown>) => db.update(["settings", "secrets"], async tx => {
      const current = await settings(tx);
      const provider = current.providers.find(p => p.id === id && p.baseUrl === gateway && p.inviteExpiresAt);
      if (!provider || usageChecks.get(id) !== check || provider.inviteExpiresAt !== visible.inviteExpiresAt ||
        current.privacy || cancel.aborted || signal?.aborted ||
        await tx.get<string>("secrets", secretKey(id)) !== key) return false;
      const time = Date.parse(str(expiry));
      const changed = time > Date.now() && refreshInviteDeep(current, provider, grant);
      if (Number.isFinite(time) && (changed || time !== Date.parse(provider.inviteExpiresAt!))) {
        provider.inviteExpiresAt = new Date(time).toISOString();
        await save(tx, current);
        catalogCache = undefined;
      }
      return true;
    });
    try {
      const response = await send(gateway + "/invites/status", { headers: { Authorization: "Bearer " + key }, signal: cloudSignal(cancel, signal) }, lang, 3500);
      const data = await responseData(response, lang);
      const remaining = usageCounts(data.remaining);
      const web = str(data.webSearchProvider);
      if (!await updateExpiry(data.expiresAt, data)) return null;
      invites.set(id, { key, remaining, enabled: data.webSearch === true, searchProvider: isSearch(web) ? web : null });
      return remaining ?? null;
    } catch (error) {
      if (!(error instanceof ProviderError) || ![401, 403].includes(error.status)) throw error;
      const deadline = Date.parse(visible.inviteExpiresAt) <= Date.now() ? visible.inviteExpiresAt : new Date().toISOString();
      if (await updateExpiry(deadline)) invites.set(id, { key, enabled: false });
      return null;
    } finally {
      if (usageChecks.get(id) === check) usageChecks.delete(id);
    }
  }

  function selectProvider(snap: Awaited<ReturnType<typeof snapshot>>, role: Role, opts: ChatOptions = {}) {
    const { saved, keys, providers } = snap;
    const current = configView(snap);
    const route = current.resolved[role];
    if ((opts.expectedRef && route?.ref !== opts.expectedRef) ||
      (opts.expectedScreenMode && current.screenMode !== opts.expectedScreenMode))
      throw configError(opts.lang, "AI 服务已切换，请重试。", "The AI service changed. Please try again.");
    const override = opts.model ? parseRef(opts.model) : undefined;
    if (opts.model && (!override || !MODEL_ID.test(override.model)))
      throw inputError(opts.lang, "请输入有效的模型 ID。", "Enter a valid model reference.");
    const provider = saved.providers.find((p) => p.id === (override?.id ?? route?.provider));
    let model = override?.model ?? route?.model;
    if (!provider || !model || !providers.find((p) => p.id === provider.id)?.usable)
      throw configError(opts.lang, "请先在「设置 → AI 服务」中连接此功能使用的模型。", "Connect a model for this feature in Settings → AI services.");
    if (saved.privacy && provider.kind !== "local")
      throw configError(opts.lang, "本地隐私模式下只使用本机模型。", "Local privacy mode uses local models only.");
    if (!permittedAddress(provider, saved.privacy)) throw addressError(saved.privacy, opts.lang);
    if (provider.inviteExpiresAt && opts.purpose === "minutes") model = provider.defaults.deep ?? provider.defaults.chat ?? model;
    return { provider, model, key: keys.get(provider.id) ?? "" };
  }

  function metered(target: Target, transport = send) {
    if (!target.provider.inviteExpiresAt) return transport;
    return (async (...args: Parameters<typeof transport>) => {
      const response = await transport(...args);
      recordUsage(target.provider.id, target.key, response);
      return response;
    });
  }

  async function* chat(role: Role, messages: ChatMessage[], opts: ChatOptions = {}, expected?: AiConfig) {
    let streamed = false;
    let initial = expected && requestSnapshots.get(expected.providers);
    for (let attempt = 0; attempt < 2; attempt++) {
      const cancel = cloud.signal;
      const snap = await snapshot();
      const target = selectProvider(snap, role, opts);
      if (initial) {
        const prior = selectProvider(initial, role, opts);
        if (initial.saved.inviteService !== snap.saved.inviteService || initial.saved.privacy !== snap.saved.privacy ||
          prior.provider.id !== target.provider.id || prior.provider.kind !== target.provider.kind ||
          prior.provider.baseUrl !== target.provider.baseUrl || prior.key !== target.key || prior.model !== target.model)
          throw configError(opts.lang, "AI 服务已切换，请重新提问。", "The AI service changed. Please ask again.");
      } else initial = snap;
      const signal = onDevice(target.provider) ? opts.signal : cloudSignal(cancel, opts.signal);
      const purpose = target.provider.inviteExpiresAt ? chatPurpose(role, opts, target.provider, target.model) : undefined;
      try {
        for await (const delta of chatStream(metered(target), target, target.model, messages, { ...opts, signal }, purpose)) {
          streamed = true;
          yield delta;
        }
        return;
      } catch (error) {
        const retryable = error instanceof ProviderError && error.code === "STALL_FIRST";
        if (attempt > 0 || opts.retry === false || streamed || !retryable || signal?.aborted) throw error;
      }
    }
  }

  async function transcribe(audio: Blob, opts: SpeechOptions = {}) {
    const cancel = cloud.signal;
    const snap = await snapshot();
    if (snap.saved.privacy) throw configError(opts.lang, "本地隐私模式下语音由浏览器识别。", "Speech recognition runs in the browser in local privacy mode.");
    const target = selectProvider(snap, "stt", { lang: opts.lang, ...(opts.model ? { model: opts.model } : {}) });
    if (target.provider.kind === "anthropic")
      throw configError(opts.lang, "Anthropic 不提供听写，请选择另外的语音服务。", "Anthropic does not provide speech transcription. Select another speech service.");
    const model = opts.model
      ? target.model
      : target.provider.kind === "openrouter" && !target.provider.inviteExpiresAt
        ? sttModelFor(opts.meetingLang ?? snap.saved.meetingLang, target.model)
        : target.model;
    const signal = onDevice(target.provider) ? opts.signal : cloudSignal(cancel, opts.signal);
    return transcribeAudio(metered(target), target, model, audio, { ...opts, signal });
  }

  async function realtimeSession(body: Record<string, unknown>, signal: AbortSignal, lang?: string) {
    const cancel = cloud.signal;
    const snap = await snapshot();
    const sig = cloudSignal(cancel, signal);
    if (snap.saved.privacy)
      throw configError(lang, "本地隐私模式下不连接云端服务。", "Local privacy mode does not connect to cloud services.");

    const engine = str(body.engine) || undefined;
    const model = str(body.model) || undefined;
    const languages = Array.isArray(body.languages)
      ? body.languages.filter((item): item is string => typeof item === "string")
      : [];
    const keywords = sanitizeKeywords(Array.isArray(body.keywords) ? body.keywords : [], { myNames: snap.saved.myNames, max: 100 });
    const context = str(body.context) || undefined;
    const meetingId = str(body.meetingId) || undefined;
    const fetchViaSend = (url: RequestInfo | URL, init?: RequestInit) =>
      send(String(url), { ...init, signal: sig }, lang, 10_000);

    try {
      if (snap.saved.inviteService) {
        const invite = snap.providers.find((p) => p.id === snap.saved.inviteService && p.inviteExpiresAt);
        const inviteToken = snap.keys.get(snap.saved.inviteService) ?? "";
        if (!invite?.usable || !inviteToken)
          throw configError(lang, "邀请已到期或不可用。", "The invitation expired or is unavailable.");
        return await requestTrialRealtimeSession({
          gatewayUrl: invite.baseUrl,
          inviteToken,
          engine,
          model,
          languages,
          keywords,
          meetingId,
          fetch: fetchViaSend,
        });
      }

      const sttRoleId = parseRef(snap.saved.roles?.stt)?.id;
      const isUsableOpenAi = (p: SavedProvider) =>
        supportsOpenAiSpeech(p) && Boolean(snap.providers.find((v) => v.id === p.id)?.usable);
      const oa =
        (sttRoleId ? snap.saved.providers.find((p) => p.id === sttRoleId && isUsableOpenAi(p)) : undefined) ??
        snap.saved.providers.find(isUsableOpenAi);
      if (!oa)
        throw configError(lang, "没有可用的实时听写服务。", "No realtime transcription service is available.");
      const apiKey = snap.keys.get(oa.id) ?? "";
      const endpoint = `${oa.baseUrl.replace(/\/+$/, "")}/realtime/client_secrets`;
      const secret = await mintOpenAiClientSecret({
        apiKey,
        sessionConfig: buildSessionConfig({ languages, keywords, context }, { model, excludeNames: snap.saved.myNames }),
        endpoint,
        fetch: fetchViaSend,
      });
      return {
        mode: "ephemeral" as const,
        token: secret.value,
        url: toRealtimeUrl(oa.baseUrl),
        expiresAt: secret.expiresAt,
        maxDurationSec: 1800,
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      const err = error as { status?: number; message?: string; speechError?: { kind?: string } };
      const kind = err?.speechError?.kind === "auth" || err?.speechError?.kind === "quota" ? "config" : "provider";
      throw new ProviderError(
        err?.message || localize(lang, "无法建立实时听写会话。", "Could not start realtime transcription session."),
        kind,
        err?.status && err.status >= 400 ? err.status : 502,
      );
    }
  }

  async function search(query: string, opts: SearchOptions = {}, expected?: AiConfig) {
    const cancel = cloud.signal;
    const snap = await snapshot();
    const view = searchView(snap);
    const initial = expected && requestSnapshots.get(expected.providers);
    if (initial) {
      const id = initial.saved.inviteService;
      if (id !== snap.saved.inviteService || initial.saved.privacy !== snap.saved.privacy ||
        (id ? initial.keys.get(id) !== snap.keys.get(id) :
          initial.saved.search?.kind !== snap.saved.search?.kind ||
          initial.saved.search?.baseUrl !== snap.saved.search?.baseUrl || initial.searchKey !== snap.searchKey))
        throw configError(opts.lang, "联网查询服务已切换，请重新提问。", "The search service changed. Please ask again.");
    }
    if (!view?.usable) {
      if (snap.saved.privacy) throw configError(opts.lang, "隐私模式下不联网查询。", "Web search is disabled in local privacy mode.");
      if (view?.status === "expired") throw configError(opts.lang, "邀请已到期。", "The invitation expired.");
      if (view?.status === "exhausted") throw configError(opts.lang, "试用的联网查询次数用完了。", "The invitation's web search quota is exhausted.");
      throw configError(opts.lang, "联网查询服务不可用，请检查 AI 服务设置。", "Web search is unavailable. Check your AI service settings.");
    }
    const id = snap.saved.inviteService;
    const key = id ? snap.keys.get(id) ?? "" : snap.searchKey;
    const result = await searchService(send, { kind: view.kind, name: view.name, baseUrl: id ? gateway : view.baseUrl, key }, query,
      { ...opts, signal: cloudSignal(cancel, opts.signal) }, id ? (response) => recordUsage(id, key, response) : undefined);
    return result;
  }

  async function saveSearch(body: Record<string, unknown>, lang?: string) {
    await db.update(["settings", "secrets"], async (tx) => {
      const next = await settings(tx);
      const kind = str(body.kind);
      if (!kind) {
        delete next.search;
        await save(tx, next);
        await tx.delete("secrets", SEARCH_KEY);
        return;
      }
      if (!isSearch(kind)) throw inputError(lang, "不认识这个联网查询服务。", "Unknown web search service.");
      const old = next.search;
      const baseUrl = kind === "searxng" ? providerAddress(body.baseUrl, isLocalUrl(str(body.baseUrl)) ? "local" : "openai", lang) : undefined;
      const keepKey = old?.kind === kind && old?.baseUrl === baseUrl;
      const key = str(body.key) || (keepKey ? await tx.get<string>("secrets", SEARCH_KEY) : "") || "";
      if (!key && kind !== "searxng") throw inputError(lang, "请输入联网查询服务的 API Key。", "Enter the web search service's API Key.");
      await tx.put("secrets", SEARCH_KEY, key);
      next.search = { kind, baseUrl };
      await save(tx, next);
    });
    return config();
  }

  async function changeProvider(body: Record<string, unknown>, id?: string, lang?: string) {
    const created = await db.update(["settings", "secrets"], async (tx) => {
      const next = await settings(tx);
      const current = next.providers.find((p) => p.id === id);
      if (id && !current) throw configError(lang, "这个服务不存在。", "This service does not exist.");
      if (current?.inviteExpiresAt) throw configError(lang, "请使用新的邀请码更新邀请服务。", "Use a new invitation to update this service.");
      if (!current && next.providers.length >= 12)
        throw configError(lang, "最多添加 12 个服务，请先删除不用的服务。", "You can add up to 12 services. Remove an unused service first.");
      const nameStem = str(body.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 22);
      const newId = id ?? uniqueId(next.providers, presetOf(str(body.preset))?.id ?? (nameStem.length > 1 ? nameStem : "service"));
      const provider = draftProvider(body, newId, current, lang);
      const savedKey = current ? await tx.get<string>("secrets", secretKey(current.id)) : "";
      const key = typeof body.key === "string" ? body.key.trim() : savedKey ?? "";
      if (current && current.baseUrl !== provider.baseUrl && savedKey && !str(body.key) && typeof body.key !== "string")
        throw configError(lang, "更改服务地址时，请重新输入密钥或清除原有密钥。", "When changing the service address, re-enter the key or clear the existing one.");
      if (key) await tx.put("secrets", secretKey(newId), key);
      else await tx.delete("secrets", secretKey(newId));
      next.providers = current ? next.providers.map((p) => p.id === newId ? provider : p) : [...next.providers, provider];
      if (!current && !next.roles.deep && provider.kind === "openrouter" && provider.defaults.chat === OPENROUTER_MODELS.answer) {
        const providers = await Promise.all(next.providers.map(async (p) =>
          publicProvider(p, await tx.get<string>("secrets", secretKey(p.id)) ?? "", gateway)));
        const answer = resolveRoles({ ...next, providers }).answer;
        if (answer?.auto && answer.provider.id === newId) next.roles.deep = makeRef(newId, OPENROUTER_MODELS.deep);
      }
      await save(tx, next);
      return newId;
    });
    catalogCache = undefined;
    return { ...await config(), ...(id ? {} : { created }) };
  }

  async function removeProvider(id: string, lang?: string) {
    await db.update(["settings", "secrets"], async (tx) => {
      const next = await settings(tx);
      if (!next.providers.some((p) => p.id === id)) throw configError(lang, "这个服务不存在。", "This service does not exist.");
      next.providers = next.providers.filter((p) => p.id !== id);
      for (const role of Object.keys(next.roles) as Role[]) if (parseRef(next.roles[role])?.id === id) delete next.roles[role];
      if (next.inviteService === id) { next.inviteService = null; next.inviteDeepModel = ""; }
      await tx.delete("secrets", secretKey(id));
      await save(tx, next);
    });
    catalogCache = undefined;
    invites.delete(id);
    return config();
  }

  async function checkProvider(body: Record<string, unknown>, signal: AbortSignal, lang?: string) {
    const cancel = cloud.signal;
    const snap = await snapshot();
    const saved = snap.saved.providers.find((p) => p.id === body.id);
    const next = saved?.inviteExpiresAt ? saved : draftProvider({ name: saved?.name ?? presetOf(str(body.preset))?.name ?? "API", ...body }, "check", saved, lang);
    const key = (saved?.inviteExpiresAt ? "" : str(body.key)) || (saved && saved.baseUrl === next.baseUrl ? snap.keys.get(saved.id) : "") || "";
    if (snap.saved.privacy && next.kind !== "local")
      throw configError(lang, "本地隐私模式下不连接云端服务。", "Local privacy mode does not connect to cloud services.");
    // URL parsing can canonicalize a non-literal host such as 127.1.
    // Check the typed address as well as the actual destination of the probe.
    if (!permittedAddress(next, snap.saved.privacy) ||
        (snap.saved.privacy && str(body.baseUrl) && !isLoopbackUrl(str(body.baseUrl))))
      throw addressError(snap.saved.privacy, lang);
    if (next.inviteExpiresAt && !publicProvider(next, key, gateway).usable)
      return { ok: false, code: "auth", message: localize(lang, "邀请已到期或不可用。", "The invitation expired or is unavailable.") };
    if (!key && next.kind !== "local" && !next.inviteExpiresAt)
      return { ok: false, code: "auth", message: localize(lang, "请先填写 API Key。", "Enter your API Key first.") };
    let models: ModelRecord[];
    let noList = false;
    try {
      const targetSignal = onDevice(next) ? signal : cloudSignal(cancel, signal);
      const [, fetched] = await Promise.all([
        verifyRouterKey(send, { provider: next, key }, targetSignal, lang),
        fetchModels(send, { provider: next, key }, targetSignal, lang),
      ]);
      models = fetched;
      noList = models.length === 0;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      if ([404, 405].includes(error.status)) { models = []; noList = true; }
      else return { ok: false, code: error.kind === "network" ? "network" : error.kind === "config" ? "auth" : "other", message: error.message };
    }
    const ids = (slot: "chat" | "vision" | "stt" | "embed") => [...new Set(models.filter((m) => m[slot]).map((m) => m.id))];
    const lists = { chat: ids("chat"), vision: ids("vision"), stt: ids("stt"), embed: ids("embed") };
    const caps = { text: next.caps?.text ?? (noList || lists.chat.length > 0),
      vision: next.caps?.vision ?? lists.vision.length > 0, stt: next.caps?.stt ?? lists.stt.length > 0, embed: next.caps?.embed ?? lists.embed.length > 0 };
    const suggestions = (presetOf(next.preset)?.defaults ?? {});
    return { ok: true, ...(noList ? { noList } : {}), models: models.length, lists, caps,
      suggested: { chat: lists.chat[0], vision: lists.vision[0], stt: lists.stt[0], embed: lists.embed[0], ...suggestions } };
  }

  async function catalog(lang?: string): Promise<ModelCatalog> {
    const cancel = cloud.signal;
    const snap = await snapshot();
    const tag = JSON.stringify([lang, snap.saved.privacy, snap.providers, [...snap.keys]]);
    if (catalogCache?.snapshot === tag && Date.now() - catalogCache.at < 60_000) return catalogCache.promise;
    const load = async () => {
      const result: ModelCatalog = { chat: [], stt: [], embed: [], services: [], privacy: snap.saved.privacy };
      const items = await Promise.all(snap.saved.providers.map(async (provider) => {
        const p = snap.providers.find((item) => item.id === provider.id)!;
        if (!p.usable || !permittedAddress(provider, snap.saved.privacy))
          return { p, usable: false, models: [] as ModelRecord[] };
        const defaults = modelDefaults(provider);
        try {
          const models = await fetchModels(send, { provider, key: snap.keys.get(provider.id) ?? "" }, onDevice(provider) ? undefined : cancel, lang);
          const known = new Map(models.map((model) => [model.id, model]));
          for (const model of defaults) known.set(model.id, { ...model, ...known.get(model.id) });
          return { p, usable: true, models: [...known.values()] };
        } catch (error) {
          return { p, usable: true, models: defaults, error: error instanceof ProviderError ? error.message : localize(lang, "无法获取模型列表。", "Could not load models.") };
        }
      }));
      for (const { p, usable, models, error } of items) {
        result.services.push({ id: p.id, name: p.name, kind: p.kind, usable, count: models.length, ...(error ? { error } : {}) });
        for (const { chat, stt, embed, ...item } of models) {
          const model: ModelOption = { ...item, id: makeRef(p.id, item.id), service: p.id, serviceName: p.name, kind: p.kind };
          if (chat) result.chat.push(model);
          if (stt) result.stt.push(model);
          if (embed) result.embed.push(model);
        }
      }
      return result;
    };
    const promise = load();
    catalogCache = { at: Date.now(), snapshot: tag, promise };
    return promise;
  }

  async function localStatus(signal: AbortSignal, lang?: string) {
    const cancel = cloud.signal;
    const snap = await snapshot();
    const local = snap.saved.providers.find((p) => p.kind === "local");
    const provider = local ?? { id: "local", name: "Ollama", kind: "local" as const, baseUrl: LOCAL_URL, defaults: {} };
    if (!permittedAddress(provider, snap.saved.privacy))
      return { baseUrl: provider.baseUrl, reachable: false, models: [], code: "address", error: addressError(snap.saved.privacy, lang).message };
    try {
      const targetSignal = onDevice(provider) ? signal : cloudSignal(cancel, signal);
      const models = await fetchModels(send, { provider, key: snap.keys.get(provider.id) ?? "" }, targetSignal, lang, 2500);
      return { baseUrl: provider.baseUrl, reachable: true, models };
    } catch (error) {
      return { baseUrl: provider.baseUrl, reachable: false, models: [],
        error: error instanceof ProviderError ? error.message : localize(lang, "无法连接本机模型。", "Cannot reach the local model.") };
    }
  }

  async function preflight(lang?: string) {
    const current = await config();
    if (current.privacy) return { ok: true, engine: "local" };
    const v2 = current.speechPipeline === "v2" ? v2SpeechRoutes(current) : null;
    if (v2?.plan.mode === "local") return { ok: true, engine: "local" };
    const stt = v2 ? v2.primary : current.resolved.stt;
    const provider = current.providers.find((p) => p.id === stt?.provider);
    if (!stt || !provider?.usable)
      return { ok: false, engine: "cloud", reason: localize(lang, "没有可用的云端听写服务。", "No cloud transcription service is available."), fix: "keys" };
    if (provider.kind === "anthropic")
      return { ok: false, engine: "cloud", reason: localize(lang, "该服务不支持听写。", "This service does not support transcription."), fix: "models" };
    const model = provider.kind === "openrouter" && !provider.inviteExpiresAt ? sttModelFor(current.meetingLang, stt.model) : stt.model;
    return { ok: true, engine: "cloud", model, service: provider.name };
  }

  async function route(request: Request, path: string): Promise<Response | undefined> {
    const lang = request.headers.get("X-Gloss-Lang") ?? undefined;
    const body = async () => fields(await request.json());
    const { method, signal } = request;
    const is = (verb: string, url: string) => method === verb && path === url;
    if (is("GET", "/api/config")) return Response.json(await config());
    if (is("PUT", "/api/config")) return Response.json(await updateConfig(await body(), lang));
    if (is("GET", "/api/models")) return Response.json(await catalog(lang));
    if (is("GET", "/api/local")) return Response.json(await localStatus(signal, lang));
    if (is("GET", "/api/preflight")) return Response.json(await preflight(lang));
    if (is("POST", "/api/speech/realtime-session")) return Response.json(await realtimeSession(await body(), signal, lang));
    if (is("POST", "/api/invites/redeem")) {
      const created = await redeem((await body()).invitation, signal, lang);
      return Response.json({ ...await config(), created });
    }
    if (is("GET", "/api/invites/usage")) {
      const id = new URL(request.url).searchParams.get("service") ?? "";
      return Response.json(await inviteUsage(id, signal, lang));
    }
    if (is("POST", "/api/providers/check")) return Response.json(await checkProvider(await body(), signal, lang));
    if (is("POST", "/api/providers")) return Response.json(await changeProvider(await body(), undefined, lang));
    const provider = /^\/api\/providers\/([a-z0-9-]{2,32})$/.exec(path)?.[1];
    if (provider && method === "PUT") return Response.json(await changeProvider(await body(), provider, lang));
    if (provider && method === "DELETE") return Response.json(await removeProvider(provider, lang));
    if (is("PUT", "/api/search")) return Response.json(await saveSearch(await body(), lang));
    if (is("POST", "/api/search/check")) {
      const began = performance.now();
      const result = await search("Gloss meeting assistant", { signal, lang });
      return Response.json({ ok: true, count: result.results.length, service: result.service, ms: Math.round(performance.now() - began) });
    }
  }

  return { activate, chat, config, route, search, transcribe };
}
