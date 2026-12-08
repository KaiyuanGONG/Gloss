import { isLang, isMeetingLang } from "./languages.mjs";
import { isKnownScene, normalizeScene, sceneDefaults } from "./scenes.mjs";

/** @typedef {import("./ai.ts").MeetingPreset} MeetingPreset */
/** @typedef {import("./ai.ts").ReplyStyle} ReplyStyle */
/** @typedef {import("./ai.ts").AskMode} AskMode */

export const REPLY_STYLES = /** @type {const} */ (["concise", "balanced", "detailed"]);
export const DEFAULT_REPLY_STYLE = "balanced";
export const PRESET_NAME_MAX = 60;

/** @param {unknown} value @returns {value is ReplyStyle} */
const isReplyStyle = (value) => REPLY_STYLES.some((style) => style === value);
/** @param {unknown} value */
export const normalizeReplyStyle = (value) => isReplyStyle(value) ? value : DEFAULT_REPLY_STYLE;

/** @param {unknown} value @returns {AskMode | undefined} */
const knownAskMode = (value) => value === "reply" || value === "explain" ? value : undefined;
const sceneId = (value) => isKnownScene(value) ? normalizeScene(value) : "general";
export const normalizePresetId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : "";
const presetId = normalizePresetId;
const presetName = (value) => typeof value === "string" ? value.trim().slice(0, PRESET_NAME_MAX).trimEnd() : "";
const sceneNote = (value) => typeof value === "string" ? value.trim().slice(0, 1500).trimEnd() : "";

/** @param {unknown} value @returns {MeetingPreset | null} */
function readPreset(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const saved = /** @type {Record<string, unknown>} */ (value);
  const id = presetId(saved.id);
  const name = presetName(saved.name);
  if (!id || !name) return null;
  const scene = sceneId(saved.scene);
  const defaults = sceneDefaults(scene);
  const { source, screenOn, meetingLang, targetLang, translateMode, autoAnswer, alertOn } = saved;
  return {
    id,
    name,
    scene,
    sceneNote: sceneNote(saved.sceneNote),
    replyStyle: normalizeReplyStyle(saved.replyStyle),
    source: source === "tab" || source === "both" || source === "demo" ? source : "mic",
    screenOn: screenOn === true,
    meetingLang: typeof meetingLang === "string" && isMeetingLang(meetingLang) ? meetingLang : "en",
    targetLang: typeof targetLang === "string" && isLang(targetLang) ? targetLang : "zh",
    translateMode: translateMode === "off" || translateMode === "gloss" ? translateMode : "full",
    autoAnswer: typeof autoAnswer === "boolean" ? autoAnswer : defaults.autoAnswer,
    alertOn: typeof alertOn === "boolean" ? alertOn : defaults.alertOn,
    askMode: knownAskMode(saved.askMode) ?? defaults.askMode,
  };
}

/** Read the same legacy defaults and handle damaged preset entries in both runtimes. */
export function readMeetingPresetSettings(stored) {
  /** @type {Map<string, MeetingPreset>} */
  const presets = new Map();
  for (const candidate of Array.isArray(stored.presets) ? stored.presets : []) {
    const preset = readPreset(candidate);
    if (preset && !presets.has(preset.id)) presets.set(preset.id, preset);
  }
  const active = presetId(stored.activePresetId);
  return {
    scene: sceneId(stored.scene),
    sceneNote: sceneNote(stored.sceneNote),
    replyStyle: normalizeReplyStyle(stored.replyStyle),
    askMode: knownAskMode(stored.askMode),
    presets: [...presets.values()],
    activePresetId: presets.has(active) ? active : null,
  };
}

function inputError(lang, zh, en) {
  return Object.assign(new Error(lang === "en" ? en : zh), { kind: "input", status: 400 });
}

/** Applies the preset fields otherwise held in settings to the current session defaults. */
function activate(next, preset) {
  const { id, scene, sceneNote, replyStyle, meetingLang, targetLang, translateMode, alertOn, askMode } = preset;
  Object.assign(next, { activePresetId: id, scene, sceneNote, replyStyle, meetingLang, targetLang, translateMode, alertOn, askMode });
}

/** In-place config patch. The caller persists once after validating all fields. */
export function patchMeetingPresetSettings(next, body, lang) {
  if (isKnownScene(body.scene)) {
    const scene = normalizeScene(body.scene);
    if (scene !== next.scene) next.askMode = undefined;
    next.scene = scene;
  }
  if (typeof body.sceneNote === "string") next.sceneNote = sceneNote(body.sceneNote);
  if (isReplyStyle(body.replyStyle)) next.replyStyle = body.replyStyle;
  if (body.askMode === null) next.askMode = undefined;
  else if (knownAskMode(body.askMode)) next.askMode = body.askMode;
  if (body.activePresetId === null) next.activePresetId = null;
  if (body.presetAction === undefined) return;

  const action = body.presetAction;
  if (action?.type === "save" || action?.type === "update") {
    const preset = readPreset(action.preset);
    if (!preset) throw inputError(lang, "请输入有效的常用方案名称。", "Enter a valid name for this preset.");
    const previous = next.presets.find((item) => item.id === preset.id);
    if (action.type === "update") {
      if (!previous) throw inputError(lang, "找不到这个常用方案。", "This preset could not be found.");
      next.presets = next.presets.map((item) => item === previous ? { ...preset, name: previous.name } : item);
    } else {
      if (previous) throw inputError(lang, "这个常用方案已存在。", "This preset already exists.");
      next.presets = [...next.presets, preset];
    }
    activate(next, preset);
    return;
  }

  const id = presetId(action?.id);
  const existing = next.presets.find((preset) => preset.id === id);
  if (action?.type === "delete") {
    if (!existing) return;
    next.presets = next.presets.filter((preset) => preset !== existing);
    if (next.activePresetId === id) next.activePresetId = null;
    return;
  }
  if (action?.type === "apply" || action?.type === "rename") {
    if (!existing) throw inputError(lang, "找不到这个常用方案。", "This preset could not be found.");
    if (action.type === "apply") activate(next, existing);
    else {
      const name = presetName(action.name);
      if (!name) throw inputError(lang, "请输入有效的常用方案名称。", "Enter a valid name for this preset.");
      next.presets = next.presets.map((item) => item === existing ? { ...item, name } : item);
    }
    return;
  }
  throw inputError(lang, "无法识别这个常用方案操作。", "This preset action is unavailable.");
}
