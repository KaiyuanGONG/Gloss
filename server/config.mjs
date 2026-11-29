import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  copyFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isLang, isMeetingLang } from "../src/lib/languages.mjs";
import { cleanNames } from "../src/lib/addressed.mjs";
import { isScene } from "../src/lib/scenes.mjs";
import {
  PRESETS,
  REQUIRED_ROLES,
  ROLES,
  STT_ENGINES,
  capsOf,
  isLocalUrl,
  isRef,
  namedVision,
  resolveRoles,
} from "../src/lib/providers.mjs";
import { isV1Secrets, isV1Settings, migrateV1 } from "./migrate.mjs";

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
  /** The first-run guide was finished or skipped. */
  onboarded: false,
  /** Where saved meetings go (an absolute path); "" is the default place (server/library.mjs). */
  libraryDir: "",
  /** Keep the screenshots of a meeting when it is saved. */
  saveScreens: false,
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
  separation: "normal",
  /** Meeting type (src/lib/scenes.mjs) and the user's own note about it. */
  scene: "general",
  sceneNote: "",
  /**
   * Privacy mode: speech is recognized in the browser, every model call goes
   * to a local service, screens are read by local OCR. Nothing is sent to a
   * cloud service.
   */
  privacy: false,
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
export function saveJson(name, value) {
  const target = path.join(dataDir, name);
  writeFileSync(`${target}.tmp`, JSON.stringify(value, null, 2), "utf8");
  renameSync(`${target}.tmp`, target);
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
const ENV_KEYS = {
  openrouter: ["OPENROUTER_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  custom: ["OPENAI_COMPAT_API_KEY", "OPENAI_API_KEY"],
};
export const envKey = (id) => {
  for (const name of ENV_KEYS[id] ?? []) if (process.env[name]?.trim()) return process.env[name].trim();
  return "";
};
/** Every key Gloss knows of, saved or in the environment, to keep them out of messages and logs. */
export function knownKeys() {
  const saved = Object.values(readJson("secrets.json", {}).providers ?? {});
  const env = Object.values(ENV_KEYS)
    .flat()
    .map((name) => process.env[name]?.trim());
  return [...new Set([...saved, ...env].filter((key) => typeof key === "string" && key.length >= 8))];
}
/** The key of a service: saved in the app, else from the environment. */
export const providerKey = (id) => secrets()[id]?.trim() || envKey(id);
/** "app", "env" or null: where a service's key comes from. */
export const keySource = (id) => (secrets()[id]?.trim() ? "app" : envKey(id) ? "env" : null);
export function saveProviderKey(id, value) {
  const all = readJson("secrets.json", {});
  const next = { ...(all.providers ?? {}) };
  const key = typeof value === "string" ? value.trim() : "";
  if (key && !/^[\x21-\x7e]{8,300}$/.test(key)) throw new Error("API Key 格式不正确。");
  if (key) next[id] = key;
  else delete next[id];
  saveJson("secrets.json", { ...all, providers: next });
}

/** Whether requests can be sent to a service at all: an address, and a key where one is needed. */
export function providerUsable(provider) {
  if (provider.kind === "local") return isLocalUrl(provider.baseUrl);
  if (provider.kind === "anthropic") return !!providerKey(provider.id);
  return !!provider.baseUrl && !!providerKey(provider.id);
}
const withUsable = (list) => list.map((p) => ({ ...p, usable: providerUsable(p) }));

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
    providers: Array.isArray(stored.providers) ? stored.providers : [],
    roles: { ...defaults.roles, ...stored.roles },
  };
  // Before there was a choice, "I follow the meeting's language" meant glosses.
  if (stored.translateMode === undefined && saved.understood.includes(saved.meetingLang))
    saved.translateMode = "gloss";
  if (raw) return saved;
  const resolved = resolveRoles({ ...saved, providers: withUsable(saved.providers) });
  const ref = (role) => resolved[role]?.ref ?? "";
  return {
    ...saved,
    resolved,
    translateModel: ref("translate"),
    qaModel: ref("answer"),
    deepModel: ref("deep"),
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
  saveJson("settings.json", { ...settings({ raw: true }), ...patch });
}
export function saveProviders(providers, patch = {}) {
  saveJson("settings.json", { ...settings({ raw: true }), ...patch, providers });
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
export function updateSettings(body) {
  const next = settings({ raw: true });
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
  if (isScene(body.scene)) next.scene = body.scene;
  if (typeof body.sceneNote === "string")
    next.sceneNote = body.sceneNote.trim().slice(0, 1500);
  if (typeof body.privacy === "boolean") next.privacy = body.privacy;
  applyLocalFields(next, body);
  if (typeof body.hfMirror === "string") {
    const url = body.hfMirror.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))
      throw new Error("Hugging Face 镜像地址格式不正确，请以 http:// 或 https:// 开头。");
    next.hfMirror = url;
  }
  if (LOCAL_STT.includes(body.localStt)) next.localStt = body.localStt;
  for (const key of ["alertOn", "alertSound", "autoGlossary", "checkpoints", "autoMinutes", "diarize", "onboarded", "saveScreens"])
    if (typeof body[key] === "boolean") next[key] = body[key];
  if ([1, 2, 3, 5].includes(body.checkpointMinutes))
    next.checkpointMinutes = body.checkpointMinutes;
  if (Array.isArray(body.understood))
    next.understood = [...new Set(body.understood.filter(isLang))];
  if (["fewer", "more"].includes(body.annotateLevel))
    next.annotateLevel = body.annotateLevel;
  if (["name", "view"].includes(body.alertScope)) next.alertScope = body.alertScope;
  saveJson("settings.json", next);
  return next;
}

// Only the last four characters of a key ever leave the server.
const hint = (key) => (key ? `…${key.slice(-4)}` : null);

/** Settings for the browser: services without their keys, and what each job resolves to. */
export function publicConfig() {
  const raw = settings({ raw: true });
  const providers = raw.providers.map((p) => ({
    ...p,
    key: hint(providerKey(p.id)),
    keySource: keySource(p.id),
    usable: providerUsable(p),
    caps: capsOf(p),
  }));
  const resolved = resolveRoles({ ...raw, providers });
  const view = (r) => (r ? { ref: r.ref, provider: r.provider.id, name: r.provider.name, model: r.model, auto: r.auto } : null);
  return {
    ...raw,
    providers,
    resolved: Object.fromEntries(Object.entries(resolved).map(([role, r]) => [role, view(r)])),
    ...localView(raw),
    available: raw.privacy || providers.some((p) => p.usable),
  };
}
