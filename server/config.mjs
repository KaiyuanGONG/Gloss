import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isLang, isMeetingLang } from "../src/lib/languages.mjs";
import { cleanNames } from "../src/lib/addressed.mjs";
import { isScene } from "../src/lib/scenes.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
if (existsSync(path.join(root, ".env")))
  process.loadEnvFile(path.join(root, ".env"));
export const dataDir = process.env.GLOSS_DATA_DIR || path.join(root, "data");
mkdirSync(dataDir, { recursive: true });

export const EFFORTS = ["none", "low", "medium", "high"];
const MODEL_ID = /^[a-zA-Z0-9_./:~-]{3,160}$/;
export const defaults = {
  translateModel: "google/gemini-2.5-flash-lite",
  qaModel: "google/gemini-3.5-flash-lite",
  deepModel: "anthropic/claude-sonnet-5.5",
  screenModel: "google/gemini-3.1-flash-lite",
  /** Glossary, running summaries and other background notes. */
  notesModel: "google/gemini-3.5-flash-lite",
  sttModel: "nvidia/parakeet-tdt-0.6b-v3",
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
  micEngine: "browser",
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
   * to the local model server, screens are read by local OCR. Nothing is
   * sent to a cloud service.
   */
  privacy: false,
  localBaseUrl: "http://127.0.0.1:11434/v1",
  /** e.g. "local/qwen3:8b"; used for every role in privacy mode. */
  localModel: "",
  /** Optional local embedding model (e.g. "nomic-embed-text") for privacy mode. */
  localEmbedModel: "",
  /** Speech recognition model run in the browser (Whisper, ONNX). */
  localStt: "onnx-community/whisper-base",
  /** Optional Hugging Face mirror URL for browser Whisper download. */
  hfMirror: "",
  /** OpenRouter API base (can be overridden with a proxy URL). */
  openrouterBaseUrl: "https://openrouter.ai/api/v1",
  /** Custom OpenAI-compatible cloud endpoint (e.g. OpenAI, DeepSeek, Groq, SiliconFlow). */
  customBaseUrl: "",
  customEmbedModel: "",
};
const LOCAL_STT = [
  "onnx-community/whisper-tiny",
  "onnx-community/whisper-base",
  "onnx-community/whisper-small",
];
const MODEL_KEYS = [
  "translateModel",
  "qaModel",
  "deepModel",
  "screenModel",
  "notesModel",
  "sttModel",
];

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
/**
 * Settings as requests use them. In privacy mode every model is the local
 * one and screens are read on this computer; `raw` returns what the user
 * chose (for the settings screen).
 */
export function settings({ raw = false } = {}) {
  const stored = readJson("settings.json", {});
  const saved = { ...defaults, ...stored };
  // Before there was a choice, "I follow the meeting's language" meant glosses.
  if (stored.translateMode === undefined && saved.understood.includes(saved.meetingLang))
    saved.translateMode = "gloss";
  if (raw || !saved.privacy) return saved;
  const local = saved.localModel;
  return {
    ...saved,
    ...(local
      ? {
          translateModel: local,
          qaModel: local,
          deepModel: local,
          screenModel: local,
          notesModel: local,
        }
      : {}),
    // Text read by local OCR goes to the local model (if there is one).
    screenMode: saved.screenMode === "local" || !local ? "local" : "smart",
  };
}

/** Validated settings from a PUT body; unknown fields are ignored. */
export function updateSettings(body) {
  const next = settings({ raw: true });
  for (const key of MODEL_KEYS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "string" || !MODEL_ID.test(body[key]))
      throw new Error("请输入有效的模型 ID。");
    next[key] = body[key];
  }
  for (const key of ["qaEffort", "deepEffort"])
    if (EFFORTS.includes(body[key])) next[key] = body[key];
  if (isMeetingLang(body.meetingLang)) next.meetingLang = body.meetingLang;
  if (isLang(body.targetLang)) next.targetLang = body.targetLang;
  if (["full", "gloss", "off"].includes(body.translateMode))
    next.translateMode = body.translateMode;
  if (typeof body.localTranslate === "boolean")
    next.localTranslate = body.localTranslate;
  if (["browser", "cloud"].includes(body.micEngine))
    next.micEngine = body.micEngine;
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
  if (typeof body.localBaseUrl === "string") {
    const url = body.localBaseUrl.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))
      throw new Error("本机模型地址格式不正确，例如 http://127.0.0.1:11434/v1");
    next.localBaseUrl = url || defaults.localBaseUrl;
  }
  for (const [key, label] of [
    ["openrouterBaseUrl", "OpenRouter 接口地址"],
    ["customBaseUrl", "自定义接口地址"],
    ["hfMirror", "Hugging Face 镜像地址"],
  ]) {
    if (typeof body[key] !== "string") continue;
    const url = body[key].trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url))
      throw new Error(`${label}格式不正确，请以 http:// 或 https:// 开头。`);
    next[key] = url || (key === "openrouterBaseUrl" ? defaults.openrouterBaseUrl : "");
  }
  if (body.localModel !== undefined) {
    if (body.localModel !== "" && !(typeof body.localModel === "string" && body.localModel.startsWith("local/") && MODEL_ID.test(body.localModel)))
      throw new Error("请选择本机模型。");
    next.localModel = body.localModel;
  }
  for (const key of ["localEmbedModel", "customEmbedModel"]) {
    if (body[key] === undefined) continue;
    if (body[key] !== "" && (typeof body[key] !== "string" || !MODEL_ID.test(body[key])))
      throw new Error("请输入有效的向量模型 ID。");
    next[key] = body[key];
  }
  if (LOCAL_STT.includes(body.localStt)) next.localStt = body.localStt;
  for (const key of ["alertOn", "alertSound", "autoGlossary", "checkpoints", "autoMinutes", "diarize"])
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

// API keys: entered in the app (data/secrets.json) or set in .env. The app's
// own entry wins, so a key typed into settings takes effect without a restart.
const secrets = () => readJson("secrets.json", {});
export function apiKey() {
  return (
    secrets().openrouter?.trim() || process.env.OPENROUTER_API_KEY?.trim() || ""
  );
}
export function anthropicKey() {
  return (
    secrets().anthropic?.trim() || process.env.ANTHROPIC_API_KEY?.trim() || ""
  );
}
export function customKey() {
  return (
    secrets().custom?.trim() ||
    process.env.OPENAI_COMPAT_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    ""
  );
}
export function saveKeys(body) {
  const next = secrets();
  for (const name of ["openrouter", "anthropic", "custom"]) {
    if (body[name] === undefined) continue;
    const value = typeof body[name] === "string" ? body[name].trim() : "";
    if (value && !/^[\x21-\x7e]{16,300}$/.test(value))
      throw new Error("API Key 格式不正确。");
    if (value) next[name] = value;
    else delete next[name];
  }
  saveJson("secrets.json", next);
}
// Only the last four characters ever leave the server.
const hint = (key) => (key ? `…${key.slice(-4)}` : null);
const source = (name, env) =>
  secrets()[name]?.trim() ? "app" : process.env[env]?.trim() ? "env" : null;

export function publicConfig() {
  const raw = settings({ raw: true });
  const hasOpenRouter = !!apiKey();
  const hasAnthropic = !!anthropicKey();
  const hasCustom = !!customKey() && !!raw.customBaseUrl;
  return {
    ...raw,
    available: hasOpenRouter || hasAnthropic || hasCustom || raw.privacy,
    openrouter: hasOpenRouter,
    anthropic: hasAnthropic,
    custom: hasCustom,
    keys: {
      openrouter: hint(apiKey()),
      openrouterSource: source("openrouter", "OPENROUTER_API_KEY"),
      anthropic: hint(anthropicKey()),
      anthropicSource: source("anthropic", "ANTHROPIC_API_KEY"),
      custom: hint(customKey()),
      customSource:
        secrets().custom?.trim()
          ? "app"
          : process.env.OPENAI_COMPAT_API_KEY?.trim()
            ? "env"
            : process.env.OPENAI_API_KEY?.trim()
              ? "env"
              : null,
    },
  };
}
