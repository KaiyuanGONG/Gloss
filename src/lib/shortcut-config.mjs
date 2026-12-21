// Global shortcuts of the desktop app: the defaults, user rebinds and their
// validation. Pure data and functions, shared by the desktop shell (which
// registers the keys) and the settings screen (which shows and edits them).
//
// Every default sits on Ctrl+Alt+Shift so it stays out of the way of the
// meeting app and the editor in front. Paging uses PageUp and PageDown so it
// works on European AZERTY keyboards (where [ and ] require AltGr) and avoids
// Ctrl+Alt+Shift+Up / Down, which move between changes in JetBrains IDEs.

/** @typedef {"floating" | "assist" | "assistSnap" | "capture" | "listen" | "clickthrough" | "cycleLayer" | "scrollUp" | "scrollDown" | "hide"} ShortcutAction */
/** @typedef {"win32" | "linux" | "darwin" | (string & {})} ShortcutPlatform */
/** @typedef {[zh: string, en: string]} Bilingual */
/** @typedef {{ action: ShortcutAction, code: "invalid" | "needs-modifier" | "duplicate", accelerator: string, conflictsWith?: ShortcutAction, message: Bilingual }} ShortcutError */
/** @typedef {{ action: ShortcutAction, accelerator: string, app: string, command: string, message: Bilingual }} ShortcutWarning */
/** @typedef {Partial<Record<ShortcutAction, string>>} ShortcutBindings */

/** Windows and Linux; macOS adds `hide` (see DARWIN_HIDE_SHORTCUT). */
export const DEFAULT_GLOBAL_SHORTCUTS = Object.freeze({
  floating: "CommandOrControl+Alt+Shift+G",
  assist: "CommandOrControl+Alt+Shift+H",
  assistSnap: "CommandOrControl+Alt+Shift+A",
  capture: "CommandOrControl+Alt+Shift+S",
  listen: "CommandOrControl+Alt+Shift+L",
  clickthrough: "CommandOrControl+Alt+Shift+T",
  cycleLayer: "CommandOrControl+Alt+Shift+D",
  scrollUp: "CommandOrControl+Alt+Shift+PageUp",
  scrollDown: "CommandOrControl+Alt+Shift+PageDown",
});
/** macOS only: its windows cannot be kept out of a screen share. */
export const DARWIN_HIDE_SHORTCUT = "CommandOrControl+Alt+Shift+B";

/** In the order they are listed and checked for clashes: on a clash the earlier one keeps the key. */
export const GLOBAL_SHORTCUT_ACTIONS = /** @type {ShortcutAction[]} */ (Object.freeze(Object.keys(DEFAULT_GLOBAL_SHORTCUTS)));

/** @type {Readonly<Record<ShortcutAction, Bilingual>>} */
export const GLOBAL_SHORTCUT_LABELS = Object.freeze({
  floating: ["显示 / 隐藏悬浮窗", "Show / hide floating window"],
  assist: ["一键求助：我现在该怎么说？", "Quick assist: What should I say?"],
  assistSnap: ["抓屏解题：读当前屏幕并给出解法", "Solve from screen: read the screen and work it out"],
  capture: ["仅识别屏幕", "Read the screen only"],
  listen: ["开始 / 停止聆听", "Start / stop listening"],
  clickthrough: ["悬浮窗鼠标穿透 开 / 关", "Toggle floating click-through"],
  cycleLayer: ["切换悬浮窗内容：思路 / 代码 / 字幕", "Cycle floating content: approach / code / captions"],
  scrollUp: ["悬浮窗上翻页", "Page up in the floating window"],
  scrollDown: ["悬浮窗下翻页", "Page down in the floating window"],
  hide: ["隐藏 / 显示 Gloss 窗口", "Hide / show Gloss windows"],
});

const MODIFIERS = new Map([
  ["commandorcontrol", "CommandOrControl"], ["cmdorctrl", "CommandOrControl"],
  ["command", "Command"], ["cmd", "Command"],
  ["control", "Control"], ["ctrl", "Control"],
  ["alt", "Alt"], ["option", "Alt"],
  ["altgr", "AltGr"],
  ["shift", "Shift"],
  ["super", "Super"], ["meta", "Super"],
]);
const MODIFIER_ORDER = ["CommandOrControl", "Command", "Control", "Alt", "AltGr", "Shift", "Super"];

// Key names Electron accepts, lower-cased → as written in its documentation.
const NAMED_KEYS = new Map([
  "Plus", "Space", "Tab", "Capslock", "Numlock", "Scrolllock", "Backspace", "Delete", "Insert",
  "Enter", "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown", "Escape",
  "VolumeUp", "VolumeDown", "VolumeMute", "MediaNextTrack", "MediaPreviousTrack", "MediaStop",
  "MediaPlayPause", "PrintScreen", "numdec", "numadd", "numsub", "nummult", "numdiv",
  ...Array.from({ length: 24 }, (_, i) => "F" + (i + 1)),
  ...Array.from({ length: 10 }, (_, i) => "num" + i),
].map((name) => [name.toLowerCase(), name]));
NAMED_KEYS.set("return", "Enter").set("esc", "Escape");
// "+" separates the parts, so the plus key is spelled Plus.
const PUNCTUATION = "`~!@#$%^&*()-_=[]{}\\|;:'\",.<>/?";
/** Safe as a system-wide key without Ctrl, Alt or Command: nobody types with them. */
const STANDALONE = /^(?:F\d{1,2}|Volume|Media|PrintScreen)/;

/** @returns {{ modifiers: string[], key: string } | null} */
function parse(value) {
  if (typeof value !== "string") return null;
  const parts = value.split("+").map((part) => part.trim());
  if (parts.length < 1 || parts.some((part) => !part)) return null;
  const keyText = parts[parts.length - 1];
  const modifiers = [];
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (!modifier || modifiers.includes(modifier)) return null;
    modifiers.push(modifier);
  }
  let key = NAMED_KEYS.get(keyText.toLowerCase());
  if (!key && keyText.length === 1) {
    if (/^[a-z0-9]$/i.test(keyText)) key = keyText.toUpperCase();
    else if (PUNCTUATION.includes(keyText)) key = keyText;
  }
  if (!key) return null;
  modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  return { modifiers, key };
}

const written = (parsed) => [...parsed.modifiers, parsed.key].join("+");

/**
 * An Electron accelerator in its canonical spelling ("ctrl+shift+alt+k" →
 * "Control+Alt+Shift+K"), or "" when Electron would not accept it.
 * @param {unknown} value
 */
export function normalizeAccelerator(value) {
  const parsed = parse(value);
  return parsed ? written(parsed) : "";
}

/** The physical keys pressed on this platform, so that aliases of one chord compare equal. */
function chord(parsed, platform) {
  const mac = platform === "darwin";
  const held = new Set(parsed.modifiers.map((modifier) => {
    if (modifier === "CommandOrControl") return mac ? "Command" : "Control";
    // Electron maps Super to the Command key on macOS.
    if (modifier === "Super" && mac) return "Command";
    return modifier;
  }));
  return [...MODIFIER_ORDER.filter((modifier) => held.has(modifier)), parsed.key].join("+");
}

// Shift and AltGr only pick another character on the same key.
const usable = (parsed) =>
  STANDALONE.test(parsed.key) || parsed.modifiers.some((modifier) => modifier !== "Shift" && modifier !== "AltGr");

const MAC_SYMBOLS = { Control: "⌃", Alt: "⌥", AltGr: "⌥", Shift: "⇧", Command: "⌘" };
const MAC_ORDER = ["Control", "Alt", "AltGr", "Shift", "Command"];
const MAC_KEYS = { Up: "↑", Down: "↓", Left: "←", Right: "→", Enter: "↩", Escape: "⎋", Backspace: "⌫", Delete: "⌦", Tab: "⇥" };
const PC_NAMES = { CommandOrControl: "Ctrl", Control: "Ctrl", Command: "Cmd", Super: "Win" };

/**
 * A shortcut as people read it: "Ctrl+Alt+Shift+T", or "⌥⇧⌘T" on macOS.
 * "" for a disabled or invalid shortcut.
 * @param {unknown} accelerator
 * @param {ShortcutPlatform} [platform]
 */
export function formatAccelerator(accelerator, platform = "win32") {
  const parsed = parse(accelerator);
  if (!parsed) return "";
  if (platform === "darwin") {
    const held = new Set(parsed.modifiers.map((modifier) =>
      modifier === "CommandOrControl" || modifier === "Super" ? "Command" : modifier));
    return MAC_ORDER.filter((modifier) => held.has(modifier)).map((modifier) => MAC_SYMBOLS[modifier]).join("")
      + (MAC_KEYS[parsed.key] ?? parsed.key);
  }
  return [...parsed.modifiers.map((modifier) => PC_NAMES[modifier] ?? modifier), parsed.key].join("+");
}

const quoted = (value) => (typeof value === "string" ? value.trim() : String(value)).slice(0, 60);

/**
 * The shortcuts to register: defaults with the user's rebinds merged in.
 *
 * An override of "" turns that action off. One that is not a valid Electron
 * accelerator, or a printable key without Ctrl / Alt / Command / Super (it
 * would swallow ordinary typing in every app), is reported and the default
 * is kept. When two actions end up on the same keys, the one listed first
 * keeps them and the other is turned off and reported.
 *
 * @param {Partial<Record<string, unknown>> | null} [overrides] Saved rebinds, by action.
 * @param {ShortcutPlatform} [platform] `process.platform`; "darwin" adds `hide`.
 * @returns {{
 *   bindings: ShortcutBindings,
 *   errors: ShortcutError[],
 *   ignored: string[],
 *   clickThroughAvailable: boolean,
 * }} `bindings`: accelerator per action ("" = off). `ignored`: override names
 *   that are not actions on this platform. `clickThroughAvailable`: false when
 *   the click-through key is off, because that key is the only way back to
 *   the mouse; click-through must then stay disabled.
 */
export function resolveGlobalShortcuts(overrides = {}, platform = "win32") {
  const source = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
  const actions = platform === "darwin" ? [...GLOBAL_SHORTCUT_ACTIONS, /** @type {ShortcutAction} */ ("hide")] : GLOBAL_SHORTCUT_ACTIONS;
  /** @type {ShortcutBindings} */
  const bindings = {};
  /** @type {ShortcutError[]} */
  const errors = [];
  const owners = new Map();
  for (const action of actions) {
    const fallback = action === "hide" ? DARWIN_HIDE_SHORTCUT : DEFAULT_GLOBAL_SHORTCUTS[action];
    let parsed = parse(fallback);
    if (Object.hasOwn(source, action)) {
      const value = source[action];
      if (typeof value === "string" && !value.trim()) {
        bindings[action] = "";
        continue;
      }
      const wanted = parse(value);
      if (wanted && usable(wanted)) parsed = wanted;
      else {
        const shown = quoted(value);
        errors.push({
          action,
          code: wanted ? "needs-modifier" : "invalid",
          accelerator: shown,
          message: wanted
            ? [
              `「${shown}」需要带上 ${platform === "darwin" ? "⌘、⌥ 或 ⌃" : "Ctrl、Alt 或 Win"}，否则会在所有软件里占用正常打字的键。已沿用默认快捷键。`,
              `"${shown}" needs ${platform === "darwin" ? "⌘, ⌥ or ⌃" : "Ctrl, Alt or Win"}; on its own it would take an ordinary typing key in every app. The default is kept.`,
            ]
            : [
              `「${shown}」不是可用的快捷键写法。已沿用默认快捷键。`,
              `"${shown}" is not a valid shortcut. The default is kept.`,
            ],
        });
      }
    }
    const keys = chord(parsed, platform);
    const owner = owners.get(keys);
    if (owner) {
      const shown = formatAccelerator(written(parsed), platform);
      bindings[action] = "";
      errors.push({
        action,
        code: "duplicate",
        accelerator: written(parsed),
        conflictsWith: owner,
        message: [
          `${shown} 已用于「${GLOBAL_SHORTCUT_LABELS[owner][0]}」，「${GLOBAL_SHORTCUT_LABELS[action][0]}」暂时停用。请给其中一个换个键。`,
          `${shown} is already used for "${GLOBAL_SHORTCUT_LABELS[owner][1]}", so "${GLOBAL_SHORTCUT_LABELS[action][1]}" is off. Give one of them another key.`,
        ],
      });
      continue;
    }
    owners.set(keys, action);
    bindings[action] = written(parsed);
  }
  return {
    bindings,
    errors,
    ignored: Object.keys(source).filter((name) => !actions.includes(/** @type {ShortcutAction} */ (name))),
    clickThroughAvailable: !!bindings.clickthrough,
  };
}

/**
 * Active shortcuts as `{ accelerator: action }`, ready for
 * `globalShortcut.register`. Disabled actions are left out.
 * @param {ShortcutBindings} bindings
 * @returns {Record<string, ShortcutAction>}
 */
export function acceleratorMap(bindings) {
  /** @type {Record<string, ShortcutAction>} */
  const map = {};
  for (const [action, accelerator] of Object.entries(bindings ?? {})) {
    const normal = normalizeAccelerator(accelerator);
    if (normal) map[normal] = /** @type {ShortcutAction} */ (action);
  }
  return map;
}

// Shortcuts of widely used IDEs that a global key would take away, on the
// Windows and Linux keymaps (macOS keymaps use other chords). From the
// IntelliJ IDEA "Predefined Windows keymap" reference and reference card;
// VS Code uses Ctrl+Shift+Alt+arrows for column selection and copying lines.
const IDE_SHORTCUTS = [
  ["Control+Alt+Shift+T", "JetBrains IDE", "Refactor This", "重构（Refactor This）"],
  ["Control+Alt+Shift+S", "JetBrains IDE", "Project Structure", "项目结构（Project Structure）"],
  ["Control+Alt+Shift+N", "JetBrains IDE", "Go to Symbol", "跳转到符号（Go to Symbol）"],
  ["Control+Alt+Shift+C", "JetBrains IDE", "Copy Reference", "复制引用（Copy Reference）"],
  ["Control+Alt+Shift+V", "JetBrains IDE", "Paste as Plain Text", "粘贴为纯文本（Paste as Plain Text）"],
  ["Control+Alt+Shift+J", "JetBrains IDE", "Select All Occurrences", "选中所有相同项（Select All Occurrences）"],
  ["Control+Alt+Shift+I", "JetBrains IDE", "Run Inspection by Name", "按名称运行检查（Run Inspection by Name）"],
  ["Control+Alt+Shift+Up", "JetBrains IDE / VS Code", "Previous Change / column selection", "上一处改动 / 列选择"],
  ["Control+Alt+Shift+Down", "JetBrains IDE / VS Code", "Next Change / column selection", "下一处改动 / 列选择"],
  ["Control+Alt+Shift+Left", "JetBrains IDE / VS Code", "Move Element Left / column selection", "左移元素 / 列选择"],
  ["Control+Alt+Shift+Right", "JetBrains IDE / VS Code", "Move Element Right / column selection", "右移元素 / 列选择"],
];

/**
 * Gentle notes for the settings screen: bindings that are also a well-known
 * IDE shortcut. While Gloss runs, a global shortcut reaches Gloss and never
 * the IDE. Nothing is blocked; the user decides whether to rebind.
 * @param {ShortcutBindings | null | undefined} bindings As returned by resolveGlobalShortcuts().
 * @param {ShortcutPlatform} [platform]
 * @returns {ShortcutWarning[]} In the order of `bindings`.
 */
export function knownShortcutWarnings(bindings, platform = "win32") {
  if (!bindings || typeof bindings !== "object" || platform === "darwin") return [];
  /** @type {ShortcutWarning[]} */
  const warnings = [];
  for (const [action, accelerator] of Object.entries(bindings)) {
    const parsed = parse(accelerator);
    if (!parsed) continue;
    const keys = chord(parsed, platform);
    const known = IDE_SHORTCUTS.find(([shortcut]) => shortcut === keys);
    if (!known) continue;
    const [, app, command, commandZh] = known;
    const shown = formatAccelerator(accelerator, platform);
    warnings.push({
      action: /** @type {ShortcutAction} */ (action),
      accelerator: written(parsed),
      app,
      command,
      message: [
        `${shown} 在 ${app} 里是「${commandZh}」。Gloss 运行时这个键会先交给 Gloss；常用它的话，可以在这里换一个键。`,
        `${shown} is "${command}" in ${app}. While Gloss is running, Gloss receives this key first; if you rely on it there, pick another key here.`,
      ],
    });
  }
  return warnings;
}
