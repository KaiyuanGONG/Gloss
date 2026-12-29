import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  copyFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isLang, isMeetingLang } from "../src/lib/languages.mjs";
import { GLOBAL_SHORTCUT_LABELS } from "../src/lib/shortcut-config.mjs";
import { cleanNames } from "../src/lib/addressed.mjs";
import { SPEECH_PIPELINES, STT_PLANS } from "../src/lib/speech/defaults.mjs";
import { DEFAULT_REPLY_STYLE, patchMeetingPresetSettings, readMeetingPresetSettings } from "../src/lib/meeting-presets.mjs";
import {
  PRESETS,
  REQUIRED_ROLES,
  ROLES,
  STT_ENGINES,
  capsOf,
  isLocalUrl,
  isRef,
  makeRef,
  namedVision,
  readProviderSettings,
  resolveRoles,
} from "../src/lib/providers.mjs";
import { isV1Secrets, isV1Settings, migrateV1 } from "./migrate.mjs";
import { SEARCH_NAMES } from "./search-services.mjs";
import { inviteSearchView, readInviteStatus, updateInviteRemaining } from "./invite-status.mjs";
import { refreshInviteDeep } from "../src/lib/invite-models.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
if (existsSync(path.join(root, ".env")))
  process.loadEnvFile(path.join(root, ".env"));
export const dataDir = process.env.GLOSS_DATA_DIR || path.join(root, "data");
mkdirSync(dataDir, { recursive: true });

const MODEL_ID = /^[a-zA-Z0-9_./:~@-]{1,160}$/;

export const EFFORTS = ["none", "low", "medium", "high"];
export const defaults = {
  version: 2,
  /** AI services, in the order "auto" tries them (src/lib/providers.mjs). */
  providers: [],
  /** Which model does each job: "<service>::<model>", or "auto". */
  roles: { stt: "auto", translate: "auto", answer: "auto", screen: "auto" },
  /** How speech is recognized: "auto", "cloud", "browser" or "local" (Whisper in the browser). */
  sttEngine: "auto",
  /** Speech pipeline generation: "v1" (legacy) or "v2" (v1.2.0 staged pipeline). */
  speechPipeline: "v2",
  /** STT routing plan for v2 pipeline ("auto", "mai-hybrid", "openai-only", "chunked"). */
  sttPlan: "auto",
  /** Optimize capture/STT plan for far-field room audio. */
  farField: false,
  /** The first-run guide was finished or skipped. */
  onboarded: false,
  /** Where saved meetings go (an absolute path); "" is the default place (server/library.mjs). */
  libraryDir: "",
  /** Keep the screenshots of a meeting when it is saved. */
  saveScreens: false,
  /**
   * Keep the meeting's recording when it is saved. Off: the recording made
   * during the meeting stays on this device and is deleted when it ends.
   */
  saveAudio: false,
  qaEffort: "none",
  deepEffort: "medium",
  meetingLang: "en",
  targetLang: "zh",
  /**
   * What is done with what is said: "full" translates it into the user's
   * language, "gloss" only notes the hard words, "off" leaves it as it is.
   */
  translateMode: "full",
  localTranslate: false,
  screenSensitivity: "normal",
  /**
   * "smart": local OCR first, the screenshot only for charts and pictures;
   * "image": always the screenshot; "local": nothing leaves the computer.
   */
  screenMode: "smart",
  /** What colleagues call the user, for the "you were addressed" alert. */
  myNames: [],
  alertOn: true,
  /** "name": only when a name is said; "view": also "what do you think?". */
  alertScope: "view",
  alertSound: false,
  /** Build glossary terms from each new document. */
  autoGlossary: true,
  /** Running notes every few minutes and at slide changes. */
  checkpoints: true,
  checkpointMinutes: 2,
  /** Minutes and a follow-up email when listening stops. */
  autoMinutes: true,
  /** Languages the user follows: only hard words are glossed, no translation. */
  understood: [],
  /** "fewer": rare words only; "more": also upper-intermediate vocabulary. */
  annotateLevel: "fewer",
  /** Tell apart the voices on the other side (A, B, …) by voiceprint. */
  diarize: true,
  speakerMax: 0, // 0 lets the tracker choose up to eight speakers.
  separation: "normal",
  /**
   * Session mode (src/lib/scenes.mjs): general, interview, business,
   * presentation or lecture; and the user's own note about the meeting.
   */
  scene: "general",
  sceneNote: "",
  replyStyle: DEFAULT_REPLY_STYLE,
  presets: [],
  activePresetId: null,
  /**
   * Privacy mode: speech is recognized in the browser, every model call goes
   * to a local service, screens are read by local OCR. Nothing is sent to a
   * cloud service.
   */
  privacy: false,
  privacyAllowCompanion: false,
  globalShortcuts: {},
  /** Speech recognition model run in the browser (Whisper, ONNX). */
  localStt: "onnx-community/whisper-base",
  /** Optional Hugging Face mirror URL for browser Whisper download. */
  hfMirror: "",
};
const LOCAL_STT = [
  "onnx-community/whisper-tiny",
  "onnx-community/whisper-base",
  "onnx-community/whisper-small",
];
const LOCAL_URL = "http://127.0.0.1:11434/v1";

export function readJson(name, fallback) {
  try {
    return JSON.parse(readFileSync(path.join(dataDir, name), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`${name} 无法读取：${error.message}`);
  }
}
const RETRY_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
let writeSeq = 0;

/**
 * Writes to a unique sibling temp file and renames into place, retrying
 * briefly on Windows EPERM/EBUSY/EACCES locks (e.g. concurrent readers or AV).
 */
export function writeAtomic(target, content, ops = {}) {
  const write = ops.write ?? writeFileSync;
  const rename = ops.rename ?? renameSync;
  const unlink = ops.unlink ?? unlinkSync;
  const sleep = ops.sleep ?? ((ms) => Atomics.wait(sleepBuf, 0, 0, ms));
  const tmp = `${target}.${process.pid}.${++writeSeq}.tmp`;
  write(tmp, content, "utf8");
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        rename(tmp, target);
        return;
      } catch (error) {
        if (!RETRY_RENAME.has(error?.code) || attempt >= 4) throw error;
        sleep(15 * (attempt + 1));
      }
    }
  } catch (error) {
    try { unlink(tmp); } catch { /* already gone */ }
    throw error;
  }
}

export function saveJson(name, value) {
  writeAtomic(path.join(dataDir, name), JSON.stringify(value, null, 2));
}
// Version 1 settings and keys become services, once; the old files are kept
// beside the new ones. Running it again changes nothing.
export function migrateSettings() {
  const file = (name) => path.join(dataDir, name);
  const stored = existsSync(file("settings.json")) ? readJson("settings.json", {}) : null;
  const keys = existsSync(file("secrets.json")) ? readJson("secrets.json", {}) : null;
  const oldSettings = stored ? isV1Settings(stored) : true,
    oldSecrets = keys ? isV1Secrets(keys) : !keys;
  if (!oldSettings && !(keys && oldSecrets)) return false;
  // Keys already in the new form (written by a later version) are the keys
  // to set the services up with; the file itself stays as it is.
  const keyMap = keys ? (oldSecrets ? keys : (keys.providers ?? {})) : {};
  const migrated = migrateV1(oldSettings ? (stored ?? {}) : {}, keyMap, process.env);
  // A fresh folder with nothing in the environment stays empty.
  if (!stored && !keys && !migrated.settings.providers.length) return false;
  if (stored && oldSettings) {
    if (!existsSync(file("settings.v1.json"))) copyFileSync(file("settings.json"), file("settings.v1.json"));
    saveJson("settings.json", migrated.settings);
  } else if (!stored) saveJson("settings.json", migrated.settings);
  if (keys && oldSecrets) {
    if (!existsSync(file("secrets.v1.json"))) copyFileSync(file("secrets.json"), file("secrets.v1.json"));
    saveJson("secrets.json", migrated.secrets);
  }
  return true;
}
migrateSettings();

// API keys: entered in the app (data/secrets.json) or set in .env. The app's
// own entry wins, so a key typed into settings takes effect without a restart.
const secrets = () => readJson("secrets.json", {}).providers ?? {};
const envNames = (id, provider) => {
  if (!provider) return [];
  const url = String(provider.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (id === "openrouter") {
    const customBase = process.env.OPENROUTER_BASE_URL?.trim().replace(/\/+$/, "");
    return provider.kind === "openrouter" && (!url || url === "https://openrouter.ai/api/v1" || (!!customBase && url === customBase))
      ? ["OPENROUTER_API_KEY"]
      : [];
  }
  if (id === "anthropic") {
    return provider.kind === "anthropic" && (!url || url === "https://api.anthropic.com")
      ? ["ANTHROPIC_API_KEY"]
      : [];
  }
  if (id === "openai") {
    return provider.kind === "openai" && url === "https://api.openai.com/v1" ? ["OPENAI_API_KEY"] : [];
  }
  if (id === "gemini") {
    return provider.kind === "openai" && url === "https://generativelanguage.googleapis.com/v1beta/openai"
      ? ["GEMINI_API_KEY"]
      : [];
  }
  if (id === "custom" && provider.kind === "openai" && provider.id === "custom") {
    return url === "https://api.openai.com/v1"
      ? ["OPENAI_COMPAT_API_KEY", "OPENAI_API_KEY"]
      : ["OPENAI_COMPAT_API_KEY"];
  }
  return [];
};
const ENV_KEYS = {
  "web-search": ["GLOSS_SEARCH_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
  custom: ["OPENAI_COMPAT_API_KEY", "OPENAI_API_KEY"],
};
const resolveProvider = (id, provider) =>
  provider ?? readJson("settings.json", {}).providers?.find((p) => p.id === id);
const envKeyFor = (id, provider) => {
  for (const name of envNames(id, provider)) if (process.env[name]?.trim()) return process.env[name].trim();
  return "";
};
export const envKey = (id, provider) => {
  const names = provider !== undefined ? envNames(id, provider) : (ENV_KEYS[id] ?? []);
  for (const name of names) if (process.env[name]?.trim()) return process.env[name].trim();
  return "";
};
/** Every key Gloss knows of, saved or in the environment, to keep them out of messages and logs. */
export function knownKeys() {
  const stored = readJson("secrets.json", {});
  const saved = [stored.webSearch, ...Object.values(stored.providers ?? {})];
  const env = Object.values(ENV_KEYS)
    .flat()
    .map((name) => process.env[name]?.trim());
  return [...new Set([...saved, ...env].filter((key) => typeof key === "string" && key.length >= 8))];
}
/** The key of a service: saved in the app, else from the environment (bound to expected service). */
export const providerKey = (id, provider) => secrets()[id]?.trim() || envKeyFor(id, resolveProvider(id, provider));
/** "app", "env" or null: where a service's key comes from. */
export const keySource = (id, provider) =>
  secrets()[id]?.trim() ? "app" : envKeyFor(id, resolveProvider(id, provider)) ? "env" : null;
function validatedKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (key && !/^[\x21-\x7e]{8,300}$/.test(key)) throw new Error("API Key 格式不正确。");
  return key;
}
export function saveProviderKey(id, value) {
  const all = readJson("secrets.json", {});
  const next = { ...(all.providers ?? {}) };
  const key = validatedKey(value);
  if (key) next[id] = key;
  else delete next[id];
  saveJson("secrets.json", { ...all, providers: next });
}

/** Whether requests can be sent to a service at all: an address, and a key where one is needed. */
export function providerUsable(provider) {
  if (provider.inviteExpiresAt && Date.parse(provider.inviteExpiresAt) <= Date.now()) return false;
  if (provider.kind === "local") return isLocalUrl(provider.baseUrl);
  if (provider.kind === "anthropic") return !!providerKey(provider.id, provider);
  return !!provider.baseUrl && !!providerKey(provider.id, provider);
}
const withUsable = (list) => list.map((p) => ({ ...p, usable: providerUsable(p) }));

// Keep the raw accelerator, including "" for disabled. Resolution and conflicts
// depend on the desktop platform, so validate only the stored shape here.
function desktopSettings(source, fallback = defaults) {
  const { privacyAllowCompanion, globalShortcuts } = source;
  return {
    privacyAllowCompanion: typeof privacyAllowCompanion === "boolean" ? privacyAllowCompanion : fallback.privacyAllowCompanion,
    globalShortcuts: globalShortcuts && typeof globalShortcuts === "object" && !Array.isArray(globalShortcuts)
      ? Object.fromEntries(Object.entries(globalShortcuts).filter(([action, key]) =>
          Object.hasOwn(GLOBAL_SHORTCUT_LABELS, action) && typeof key === "string" && key.length <= 60))
      : { ...fallback.globalShortcuts },
  };
}

/**
 * Settings as requests use them: with the model each job resolves to (as
 * `translateModel`, `qaModel`, …; "" when no service can do it). In privacy
 * mode only local services are used and screens are read on this computer;
 * `raw` returns what the user chose (for the settings screen).
 */
export function settings({ raw = false } = {}) {
  const stored = readJson("settings.json", {});
  const saved = {
    ...defaults,
    ...stored,
    ...readMeetingPresetSettings(stored),
    ...readProviderSettings(stored, defaults),
    ...desktopSettings(stored),
  };
  if (raw) return saved;
  const resolved = resolveRoles({ ...saved, providers: withUsable(saved.providers) });
  const ref = (role) => resolved[role]?.ref ?? "";
  const invitation = saved.inviteService && !saved.privacy ? resolved.answer?.provider : null;
  return {
    ...saved,
    resolved,
    translateModel: ref("translate"),
    qaModel: ref("answer"),
    deepModel: ref("deep"),
    minutesModel: invitation ? makeRef(invitation.id, invitation.defaults.deep ?? invitation.defaults.chat) : ref("deep"),
    screenModel: ref("screen"),
    notesModel: ref("notes"),
    sttModel: ref("stt"),
    embedModel: ref("embed"),
    // Text read by local OCR goes to the local model (if there is one).
    ...(saved.privacy ? { screenMode: saved.screenMode === "local" || !resolved.screen ? "local" : "smart" } : {}),
  };
}

/** Saves settings that have their own validation elsewhere. */
export function patchSettings(patch) {
  const raw = settings({ raw: true });
  saveJson("settings.json", { ...raw, ...patch, ...desktopSettings(patch, raw) });
}
export function saveProviders(providers, patch = {}) {
  const raw = settings({ raw: true });
  const removedActiveInvite = selectedInvite(raw) && !providers.some((p) => p.id === raw.inviteService);
  saveJson("settings.json", { ...raw, ...(removedActiveInvite ? { inviteService: null } : {}), ...patch, ...desktopSettings(patch, raw), providers });
}

/** The local service the privacy page shows: the first one, or where one would be. */
export function localView(raw = settings({ raw: true })) {
  const local = raw.providers.find((p) => p.kind === "local");
  return {
    localBaseUrl: local?.baseUrl ?? LOCAL_URL,
    localModel: local?.defaults?.chat ?? "",
    localEmbedModel: local?.defaults?.embed ?? "",
  };
}
// The privacy page edits the local service through these three fields; the
// service is created the first time one of them is set.
function applyLocalFields(next, body) {
  const view = localView(next);
  const patch = {};
  if (typeof body.localBaseUrl === "string") {
    const url = body.localBaseUrl.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))
      throw new Error("本机模型地址格式不正确，例如 http://127.0.0.1:11434/v1");
    // Privacy mode trusts this service with everything; it must really be local.
    if (url && !isLocalUrl(url)) throw new Error("本机模型地址必须是本机或局域网地址。");
    if ((url || LOCAL_URL) !== view.localBaseUrl) patch.baseUrl = url || LOCAL_URL;
  }
  for (const [field, slot, message] of [
    ["localModel", "chat", "请选择本机模型。"],
    ["localEmbedModel", "embed", "请输入有效的向量模型 ID。"],
  ]) {
    if (body[field] === undefined || body[field] === view[field]) continue;
    if (body[field] !== "" && !(typeof body[field] === "string" && MODEL_ID.test(body[field]))) throw new Error(message);
    patch[slot] = body[field];
  }
  if (!Object.keys(patch).length) return;
  let local = next.providers.find((p) => p.kind === "local");
  if (!local) {
    const preset = PRESETS.find((p) => p.kind === "local" && p.baseUrl === (patch.baseUrl ?? LOCAL_URL));
    local = {
      id: next.providers.some((p) => p.id === "local") ? `local-${Date.now().toString(36)}` : "local",
      name: preset?.name ?? "Ollama",
      kind: "local",
      baseUrl: LOCAL_URL,
      defaults: {},
    };
    next.providers = [...next.providers, local];
  }
  const defaults = { ...local.defaults };
  if (patch.chat !== undefined) {
    if (patch.chat) defaults.chat = patch.chat;
    else delete defaults.chat;
    // A local model that reads images also reads the screens.
    if (patch.chat && namedVision(patch.chat, "local")) defaults.vision = patch.chat;
    else if (defaults.vision === local.defaults?.chat) delete defaults.vision;
  }
  if (patch.embed !== undefined) {
    if (patch.embed) defaults.embed = patch.embed;
    else delete defaults.embed;
  }
  next.providers = next.providers.map((p) =>
    p.id === local.id ? { ...p, ...(patch.baseUrl ? { baseUrl: patch.baseUrl } : {}), defaults } : p,
  );
}

/** Validated settings from a PUT body; unknown fields are ignored. */
export function updateSettings(body, lang = "zh") {
  const next = settings({ raw: true });
  if (body.inviteService === null) next.inviteService = null;
  else if (typeof body.inviteService === "string") {
    if (!next.providers.some((p) => p.id === body.inviteService && p.inviteExpiresAt)) throw new Error("找不到这份邀请。");
    next.inviteService = body.inviteService;
  }
  if (next.inviteService && typeof body.inviteDeepModel === "string") {
    const provider = next.providers.find((p) => p.id === next.inviteService);
    if (body.inviteDeepModel && !provider?.invite?.deepChoices?.some(({ model }) => model === body.inviteDeepModel))
      throw new Error("此邀请不提供这个深度模型。");
    next.inviteDeepModel = body.inviteDeepModel;
  }
  if (body.roles && typeof body.roles === "object" && !Array.isArray(body.roles)) {
    const roles = {};
    for (const role of ROLES) {
      const value = body.roles[role];
      if (value === undefined || value === null || value === "") continue;
      if (value !== "auto" && !isRef(value)) throw new Error("请输入有效的模型 ID。");
      // "auto" is what an optional job has when it is not set at all.
      if (value === "auto" && !REQUIRED_ROLES.includes(role)) continue;
      roles[role] = value;
    }
    next.roles = { ...defaults.roles, ...roles };
  }
  if (STT_ENGINES.includes(body.sttEngine)) next.sttEngine = body.sttEngine;
  if (SPEECH_PIPELINES.includes(body.speechPipeline)) next.speechPipeline = body.speechPipeline;
  if (STT_PLANS.includes(body.sttPlan)) next.sttPlan = body.sttPlan;
  if (typeof body.farField === "boolean") next.farField = body.farField;
  for (const key of ["qaEffort", "deepEffort"])
    if (EFFORTS.includes(body[key])) next[key] = body[key];
  if (isMeetingLang(body.meetingLang)) next.meetingLang = body.meetingLang;
  if (isLang(body.targetLang)) next.targetLang = body.targetLang;
  if (["full", "gloss", "off"].includes(body.translateMode))
    next.translateMode = body.translateMode;
  if (typeof body.localTranslate === "boolean")
    next.localTranslate = body.localTranslate;
  if (["high", "normal", "low"].includes(body.screenSensitivity))
    next.screenSensitivity = body.screenSensitivity;
  if (["smart", "image", "local"].includes(body.screenMode))
    next.screenMode = body.screenMode;
  if (body.myNames !== undefined) next.myNames = cleanNames(body.myNames);
  if (["fewer", "normal", "more"].includes(body.separation))
    next.separation = body.separation;
  if (Number.isInteger(body.speakerMax) && body.speakerMax >= 0 && body.speakerMax <= 8)
    next.speakerMax = body.speakerMax;
  if (typeof body.privacy === "boolean") next.privacy = body.privacy;
  Object.assign(next, desktopSettings(body, next));
  applyLocalFields(next, body);
  if (typeof body.hfMirror === "string") {
    const url = body.hfMirror.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))
      throw new Error("Hugging Face 镜像地址格式不正确，请以 http:// 或 https:// 开头。");
    next.hfMirror = url;
  }
  if (LOCAL_STT.includes(body.localStt)) next.localStt = body.localStt;
  for (const key of ["alertOn", "alertSound", "autoGlossary", "checkpoints", "autoMinutes", "diarize", "onboarded", "saveScreens", "saveAudio"])
    if (typeof body[key] === "boolean") next[key] = body[key];
  if ([1, 2, 3, 5].includes(body.checkpointMinutes))
    next.checkpointMinutes = body.checkpointMinutes;
  if (Array.isArray(body.understood))
    next.understood = [...new Set(body.understood.filter(isLang))];
  if (["fewer", "more"].includes(body.annotateLevel))
    next.annotateLevel = body.annotateLevel;
  if (["name", "view"].includes(body.alertScope)) next.alertScope = body.alertScope;
  patchMeetingPresetSettings(next, body, lang);
  saveJson("settings.json", next);
  return next;
}

// The search credential has its own slot. A legacy collision belongs to the custom provider.
export const SEARCH_KINDS = Object.keys(SEARCH_NAMES);
export const SEARCH_KEY_ID = "web-search";
export const SEARCH_LABEL = SEARCH_NAMES;
// A self-hosted endpoint uses the key entered for it in Settings.
function searchSecrets() {
  const all = readJson("secrets.json", {});
  if (all.providers?.[SEARCH_KEY_ID] && !resolveProvider(SEARCH_KEY_ID)) {
    all.webSearch ??= all.providers[SEARCH_KEY_ID];
    delete all.providers[SEARCH_KEY_ID];
    saveJson("secrets.json", all);
  }
  return all;
}
export function saveSearchKey(value) {
  const key = validatedKey(value);
  const all = searchSecrets();
  if (key) all.webSearch = key;
  else delete all.webSearch;
  saveJson("secrets.json", { providers: {}, ...all });
}
export const searchKey = (kind) => searchSecrets().webSearch || (kind === "searxng" ? "" : envKey(SEARCH_KEY_ID));
export function selectedInvite(raw) {
  return raw.providers.find((p) => p.id === raw.inviteService && p.inviteExpiresAt);
}
export function captureSearchRoute(raw = settings({ raw: true })) {
  const invite = selectedInvite(raw);
  if (raw.inviteService) return {
    kind: "trial", inviteId: raw.inviteService, invite, baseUrl: invite?.baseUrl,
    key: invite ? providerKey(invite.id, invite) : "", privacy: raw.privacy,
  };
  const service = raw.search;
  return {
    kind: service?.kind, baseUrl: service?.baseUrl, key: service ? searchKey(service.kind) : "", privacy: raw.privacy,
  };
}
export function sameSearchRoute(a, b) {
  return a.kind === b.kind && a.inviteId === b.inviteId && a.baseUrl === b.baseUrl && a.key === b.key && a.privacy === b.privacy;
}
export async function verifyInviteStatus(invite, key, force = false) {
  return readInviteStatus(invite, key, { force, onExpiry(expiresAt, grant) {
    const raw = settings({ raw: true });
    const found = raw.providers.find(p => p.id === invite.id && p.inviteExpiresAt && p.baseUrl === invite.baseUrl);
    if (!found || raw.privacy || found.inviteExpiresAt !== invite.inviteExpiresAt ||
        providerKey(found.id, found) !== key) return;
    const changed = Date.parse(expiresAt) > Date.now() && refreshInviteDeep(raw, found, grant);
    if (!changed && found.inviteExpiresAt === expiresAt) return;
    found.inviteExpiresAt = expiresAt;
    saveProviders(raw.providers, changed ? { inviteDeepModel: raw.inviteDeepModel } : {});
  } });
}
export async function refreshSearchStatus(expected) {
  const current = captureSearchRoute();
  const { invite, key, privacy } = current;
  if (!invite || !key || privacy || Date.parse(invite.inviteExpiresAt) <= Date.now()) return;
  if (expected && !sameSearchRoute(current, expected)) return;
  await verifyInviteStatus(invite, key);
}
/** The search service that is set up and usable, or null. */
export function searchSetup(raw = settings({ raw: true }), route = captureSearchRoute(raw)) {
  const { invite, key, kind, baseUrl } = route;
  if (invite) {
    const view = inviteSearchView(invite, key, raw.privacy);
    return view.usable ? {
      kind: "trial", name: view.name, baseUrl: invite.baseUrl, key,
      onRemaining: (remaining) => updateInviteRemaining(invite, key, remaining),
    } : null;
  }
  if (SEARCH_KINDS.includes(kind)) {
    if (kind === "searxng") return baseUrl ? { kind, baseUrl, key } : null;
    return key ? { kind, key } : null;
  }
  return null;
}
/** The search service as the browser sees it. */
export function searchView(raw = settings({ raw: true })) {
  const invite = selectedInvite(raw);
  if (invite) return inviteSearchView(invite, providerKey(invite.id, invite), raw.privacy);
  if (raw.inviteService) return { kind: "trial", provider: null, name: "Gloss 试用", key: null, usable: false, status: raw.privacy ? "privacy" : "unavailable" };
  const s = raw.search;
  if (!s || !SEARCH_KINDS.includes(s.kind)) return null;
  const key = searchKey(s.kind);
  return { kind: s.kind, name: SEARCH_LABEL[s.kind], ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}), key: hint(key), usable: !!searchSetup(raw) };
}

// Only the last four characters of a key ever leave the server.
const hint = (key) => (key ? `…${key.slice(-4)}` : null);

/** Settings for the browser: services without their keys, and what each job resolves to. */
export function publicConfig(raw = settings({ raw: true })) {
  const providers = raw.providers.map((p) => ({
    ...p,
    key: hint(providerKey(p.id, p)),
    keySource: keySource(p.id, p),
    usable: providerUsable(p),
    caps: capsOf(p),
  }));
  const resolved = resolveRoles({ ...raw, providers });
  const view = (r) => (r ? { ref: r.ref, provider: r.provider.id, name: r.provider.name, model: r.model, auto: r.auto } : null);
  return {
    ...raw,
    ...desktopSettings(raw),
    providers,
    resolved: Object.fromEntries(Object.entries(resolved).map(([role, r]) => [role, view(r)])),
    ...localView(raw),
    search: searchView(raw),
    available: raw.privacy || (raw.inviteService ? Boolean(resolved.answer) : providers.some((p) => p.usable && !p.inviteExpiresAt)),
  };
}
