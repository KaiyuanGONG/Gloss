// Adding, changing and removing AI services, and checking that one answers.
import {
  providerKey,
  providerUsable,
  saveProviderKey,
  saveProviders,
  settings,
} from "./config.mjs";
import { anthropicModels } from "./anthropic.mjs";
import { compatModels } from "./openai-compat.mjs";
import { localModels } from "./local.mjs";
import { listModels } from "./openrouter.mjs";
import {
  KINDS,
  OPENROUTER_MODELS,
  PROVIDER_ID,
  REQUIRED_ROLES,
  isLocalUrl,
  makeRef,
  parseRef,
  presetOf,
  resolveRoles,
} from "../src/lib/providers.mjs";

const MODEL_ID = /^[a-zA-Z0-9_./:~@-]{1,160}$/;
const URL_SHAPE = /^https?:\/\/[^\s/]+(\/\S*)?$/;
const SLOTS = ["chat", "vision", "stt", "embed"];
const CAPS = ["text", "vision", "stt", "embed"];

function cleanUrl(value, kind) {
  const url = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  if (!url) {
    // The Anthropic SDK knows its own address.
    if (kind === "anthropic") return "";
    throw new Error("请填写接口地址。");
  }
  if (!URL_SHAPE.test(url)) throw new Error("接口地址格式不正确，请以 http:// 或 https:// 开头。");
  if (kind === "local" && !isLocalUrl(url)) throw new Error("本机模型地址必须是本机或局域网地址。");
  return url;
}
function cleanDefaults(value) {
  const out = {};
  for (const slot of SLOTS) {
    const id = typeof value?.[slot] === "string" ? value[slot].trim() : "";
    if (!id) continue;
    if (!MODEL_ID.test(id)) throw new Error("请输入有效的模型 ID。");
    out[slot] = id;
  }
  return out;
}
function cleanCaps(value) {
  const out = {};
  for (const cap of CAPS) if (typeof value?.[cap] === "boolean") out[cap] = value[cap];
  return Object.keys(out).length ? out : undefined;
}
function cleanName(value) {
  const name = typeof value === "string" ? value.trim().slice(0, 40) : "";
  if (!name) throw new Error("请给这个服务起个名字。");
  return name;
}
const RESERVED_ENV_IDS = new Set(["openrouter", "anthropic", "openai", "gemini", "custom"]);
/** An unused id: the preset's, else one made from the name (never claims reserved env IDs). */
function newId(list, preset, name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const baseStem = preset?.id ?? (slug.length >= 2 ? slug : "service");
  const stem = !preset && RESERVED_ENV_IDS.has(baseStem) ? `svc-${baseStem}` : baseStem;
  let id = stem;
  for (let n = 2; list.some((p) => p.id === id); n++) id = `${stem}-${n}`;
  return id;
}

export function createProvider(body) {
  const raw = settings({ raw: true });
  if (raw.providers.length >= 12) throw new Error("最多添加 12 个服务，请先删除不用的。");
  if (!KINDS.includes(body.kind)) throw new Error("不认识这种服务。");
  const preset = presetOf(body.preset);
  if (preset && preset.kind !== body.kind) throw new Error("服务类型与所选预设不匹配。");
  const name = cleanName(body.name ?? preset?.name);
  const id = newId(raw.providers, preset, name);
  const caps = cleanCaps(body.caps);
  const provider = {
    id,
    name,
    kind: body.kind,
    baseUrl: cleanUrl(body.baseUrl, body.kind),
    ...(preset ? { preset: preset.id } : {}),
    defaults: cleanDefaults(body.defaults),
    ...(caps ? { caps } : {}),
  };
  if (typeof body.key === "string" && body.key.trim()) saveProviderKey(id, body.key);
  const providers = [...raw.providers, provider];
  // OpenRouter answering on its benchmarked model keeps the benchmarked model for deep answers too.
  const answer = resolveRoles({ ...raw, providers: providers.map((p) => ({ ...p, usable: providerUsable(p) })) }).answer;
  const deep =
    !raw.roles.deep && answer?.auto && answer.provider.id === id && answer.model === OPENROUTER_MODELS.answer
      ? { roles: { ...raw.roles, deep: makeRef(id, OPENROUTER_MODELS.deep) } }
      : {};
  saveProviders(providers, deep);
  return provider;
}

export function updateProvider(id, body) {
  const raw = settings({ raw: true });
  const current = raw.providers.find((p) => p.id === id);
  if (!current) throw new Error("这个服务不存在。");
  if (current.inviteExpiresAt) throw new Error("邀请服务由管理员配置，请使用新邀请码续期。");
  const next = { ...current };
  if (body.name !== undefined) next.name = cleanName(body.name);
  if (body.baseUrl !== undefined) next.baseUrl = cleanUrl(body.baseUrl, current.kind);
  if (next.baseUrl !== current.baseUrl && current.kind !== "local" && providerKey(id, current) && !body.key?.trim())
    throw new Error("更改服务地址时，请重新输入这个地址的密钥。");
  if (body.defaults !== undefined) next.defaults = cleanDefaults(body.defaults);
  if (body.caps !== undefined) {
    const caps = cleanCaps(body.caps);
    if (caps) next.caps = caps;
    else delete next.caps;
  }
  // "" removes the saved key; leaving it out keeps it.
  if (typeof body.key === "string") saveProviderKey(id, body.key);
  saveProviders(raw.providers.map((p) => (p.id === id ? next : p)));
  return next;
}

/** Removes a service and its key; jobs that pointed at it go back to "auto". */
export function deleteProvider(id) {
  const raw = settings({ raw: true });
  if (!PROVIDER_ID.test(id) || !raw.providers.some((p) => p.id === id)) throw new Error("这个服务不存在。");
  const roles = {};
  for (const [role, ref] of Object.entries(raw.roles)) {
    if (parseRef(ref)?.id !== id) roles[role] = ref;
    else if (REQUIRED_ROLES.includes(role)) roles[role] = "auto";
  }
  saveProviders(
    raw.providers.filter((p) => p.id !== id),
    { roles },
  );
  saveProviderKey(id, "");
}

// Speech models worth suggesting first, when a service lists several.
const STT_ORDER = [/sensevoice/i, /whisper-large-v3-turbo/i, /transcribe/i, /whisper/i];
const firstBy = (list, order) => {
  for (const pattern of order) {
    const hit = list.find((id) => pattern.test(id));
    if (hit) return hit;
  }
  return list[0];
};

/**
 * Asks a service for its model list and nothing else, so it costs nothing.
 * `body` describes a service being added, or names an existing one by `id`
 * (its saved key is used unless another is given).
 * @returns {Promise<{ ok: true, noList?: boolean, models: number, lists: Record<string, string[]>, caps: Record<string, boolean>, suggested: Record<string, string> } | { ok: false, code: "auth" | "network" | "other", message: string }>}
 */
export async function checkProvider(body) {
  const raw = settings({ raw: true });
  const saved = raw.providers.find((p) => p.id === body.id);
  const kind = saved?.kind ?? body.kind;
  if (raw.privacy && kind !== "local") return { ok: false, code: "other", message: "本地隐私模式已开启，仅可检测本机服务。" };
  if (saved?.inviteExpiresAt && Date.parse(saved.inviteExpiresAt) <= Date.now())
    return { ok: false, code: "auth", message: "七天邀请已到期。请使用新邀请码续期。" };
  if (!KINDS.includes(kind)) throw new Error("不认识这种服务。");
  const preset = presetOf(saved?.preset ?? body.preset);
  const provider = {
    id: saved?.id ?? preset?.id ?? "new",
    name: saved?.name ?? body.name ?? preset?.name ?? "",
    kind,
    baseUrl: cleanUrl(body.baseUrl ?? saved?.baseUrl, kind),
    key: typeof body.key === "string" ? body.key.trim() : "",
  };
  // A service being added under a preset's id may have its key in the environment.
  if (!provider.key && saved && provider.baseUrl === saved.baseUrl) provider.key = providerKey(saved.id, saved);
  if (!provider.key && !saved && preset && provider.baseUrl === preset.baseUrl && !raw.providers.some(p => p.id === preset.id))
    provider.key = providerKey(preset.id, { ...preset, baseUrl: provider.baseUrl });
  let models,
    noList = false;
  try {
    if (kind === "openrouter") {
      const [chat, stt] = await Promise.all([listModels(provider), listModels(provider, "transcription")]);
      models = [
        ...chat
          .filter((m) => m.architecture?.output_modalities?.includes("text"))
          .map((m) => ({ id: m.id, chat: true, vision: !!m.architecture?.input_modalities?.includes("image") })),
        ...stt.map((m) => ({ id: m.id, stt: true })),
        ...(preset?.defaults?.embed ? [{ id: preset.defaults.embed, embed: true }] : []),
      ];
    } else if (kind === "anthropic") {
      if (!provider.key) return { ok: false, code: "auth", message: "请先填写密钥。" };
      models = (await anthropicModels(provider)).map((m) => ({ id: m.id, chat: true, vision: m.vision }));
    } else if (kind === "local") models = await localModels(provider);
    else {
      if (!provider.key) return { ok: false, code: "auth", message: "请先填写密钥。" };
      models = await compatModels(provider);
    }
  } catch (error) {
    const status = Number(error?.status);
    if (status === 401 || status === 403) return { ok: false, code: "auth", message: error.message };
    // No model list (404, or a page that is not a list): its models are typed in.
    if (status === 404 || status === 405 || error instanceof SyntaxError) {
      models = [];
      noList = true;
    } else if (error?.name === "TimeoutError" || error?.name === "AbortError" || error?.message === "fetch failed" || error?.kind === "network")
      return { ok: false, code: "network", message: error.message };
    else return { ok: false, code: "other", message: error?.message || "请求失败" };
  }
  // An address that answers with something other than a list has none either.
  if (!models.length && kind === "openai") noList = true;
  const ids = (flag) => models.filter((m) => m[flag]).map((m) => m.id);
  const lists = { chat: ids("chat"), vision: ids("vision"), stt: ids("stt"), embed: ids("embed") };
  const known = preset?.caps ?? {};
  const caps = {
    text: known.text ?? (lists.chat.length > 0 || noList),
    vision: known.vision ?? lists.vision.length > 0,
    stt: known.stt ?? lists.stt.length > 0,
    embed: known.embed ?? lists.embed.length > 0,
  };
  const suggested = preset?.defaults
    ? { ...preset.defaults }
    : {
        ...(lists.chat.length === 1 ? { chat: lists.chat[0] } : {}),
        ...(caps.vision && lists.vision.length ? { vision: lists.vision[0] } : {}),
        ...(caps.stt && lists.stt.length ? { stt: firstBy(lists.stt, STT_ORDER) } : {}),
        ...(caps.embed && lists.embed.length ? { embed: lists.embed[0] } : {}),
      };
  return { ok: true, ...(noList ? { noList } : {}), models: models.length, lists, caps, suggested };
}
