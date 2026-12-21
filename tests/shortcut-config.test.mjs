import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_GLOBAL_SHORTCUTS,
  GLOBAL_SHORTCUT_ACTIONS,
  GLOBAL_SHORTCUT_LABELS,
  acceleratorMap,
  formatAccelerator,
  knownShortcutWarnings,
  normalizeAccelerator,
  resolveGlobalShortcuts,
} from "../src/lib/shortcut-config.mjs";

const base = "CommandOrControl+Alt+Shift+";

test("Defaults cover the nine desktop actions on the Ctrl+Alt+Shift layer", () => {
  assert.deepEqual({ ...DEFAULT_GLOBAL_SHORTCUTS }, {
    floating: base + "G",
    assist: base + "H",
    assistSnap: base + "A",
    capture: base + "S",
    listen: base + "L",
    clickthrough: base + "T",
    cycleLayer: base + "D",
    scrollUp: base + "PageUp",
    scrollDown: base + "PageDown",
  });
  assert.deepEqual(GLOBAL_SHORTCUT_ACTIONS, Object.keys(DEFAULT_GLOBAL_SHORTCUTS));
  assert.throws(() => { DEFAULT_GLOBAL_SHORTCUTS.floating = "F1"; }, TypeError);
});

test("Every action, including the macOS-only one, has a Chinese and an English label", () => {
  for (const action of [...GLOBAL_SHORTCUT_ACTIONS, "hide"]) {
    const [zh, en] = GLOBAL_SHORTCUT_LABELS[action];
    assert.match(zh, /[\u4e00-\u9fff]/, action);
    assert.match(en, /^[\x20-\x7e]+$/, action);
  }
});

test("With no overrides the defaults resolve cleanly and click-through stays available", () => {
  for (const platform of ["win32", "linux"]) {
    const resolved = resolveGlobalShortcuts({}, platform);
    assert.deepEqual(resolved.bindings, { ...DEFAULT_GLOBAL_SHORTCUTS });
    assert.deepEqual(resolved.errors, []);
    assert.deepEqual(resolved.ignored, []);
    assert.equal(resolved.clickThroughAvailable, true);
  }
  assert.deepEqual(resolveGlobalShortcuts().bindings, { ...DEFAULT_GLOBAL_SHORTCUTS });
});

test("macOS adds the optional hide shortcut; other platforms ignore it", () => {
  const mac = resolveGlobalShortcuts({}, "darwin");
  assert.equal(mac.bindings.hide, base + "B");
  assert.deepEqual(mac.errors, []);
  assert.equal(resolveGlobalShortcuts({ hide: "" }, "darwin").bindings.hide, "");
  assert.equal(resolveGlobalShortcuts({ hide: "Command+Shift+9" }, "darwin").bindings.hide, "Command+Shift+9");

  const windows = resolveGlobalShortcuts({ hide: base + "B" }, "win32");
  assert.equal("hide" in windows.bindings, false);
  assert.deepEqual(windows.ignored, ["hide"]);
  assert.deepEqual(windows.errors, []);
});

test("A rebind replaces one action and leaves the rest on their defaults", () => {
  const resolved = resolveGlobalShortcuts({ assist: "ctrl+shift+alt+k", scrollUp: "Alt+PageUp" });
  assert.equal(resolved.bindings.assist, "Control+Alt+Shift+K");
  assert.equal(resolved.bindings.scrollUp, "Alt+PageUp");
  assert.equal(resolved.bindings.floating, DEFAULT_GLOBAL_SHORTCUTS.floating);
  assert.deepEqual(resolved.errors, []);
});

test("An empty string turns an action off without an error", () => {
  const resolved = resolveGlobalShortcuts({ capture: "", listen: "   " });
  assert.equal(resolved.bindings.capture, "");
  assert.equal(resolved.bindings.listen, "");
  assert.deepEqual(resolved.errors, []);
  assert.equal(resolved.clickThroughAvailable, true);
});

test("Turning the click-through shortcut off marks click-through as unavailable", () => {
  const resolved = resolveGlobalShortcuts({ clickthrough: "" });
  assert.equal(resolved.bindings.clickthrough, "");
  assert.equal(resolved.clickThroughAvailable, false);
  assert.deepEqual(resolved.errors, []);
});

test("An invalid accelerator is reported and the action keeps its default", () => {
  for (const bad of ["Ctrl+Alt+", "Hyper+K", "Ctrl+Alt+Shift+KK", "Ctrl+Alt+G+H", "Ctrl++", 42, null, ["Ctrl+K"]]) {
    const resolved = resolveGlobalShortcuts({ floating: bad });
    assert.equal(resolved.bindings.floating, DEFAULT_GLOBAL_SHORTCUTS.floating, String(bad));
    assert.equal(resolved.errors.length, 1, String(bad));
    assert.deepEqual(
      { action: resolved.errors[0].action, code: resolved.errors[0].code },
      { action: "floating", code: "invalid" },
    );
    const [zh, en] = resolved.errors[0].message;
    assert.ok(zh && en);
  }
});

test("A printable key needs Ctrl, Alt, Command or Super; function keys may stand alone", () => {
  // AltGr+letter types a character on many European layouts (€ on AltGr+E).
  for (const bare of ["G", "Shift+G", "Shift+[", "Space", "AltGr+E", "AltGr+Shift+E"]) {
    const resolved = resolveGlobalShortcuts({ floating: bare });
    assert.equal(resolved.errors[0]?.code, "needs-modifier", bare);
    assert.equal(resolved.bindings.floating, DEFAULT_GLOBAL_SHORTCUTS.floating, bare);
  }
  const resolved = resolveGlobalShortcuts({ floating: "F8", listen: "Shift+F9" });
  assert.deepEqual(resolved.errors, []);
  assert.equal(resolved.bindings.floating, "F8");
  assert.equal(resolved.bindings.listen, "Shift+F9");
});

test("Two actions on one key: the earlier action keeps it, the later one is turned off", () => {
  const resolved = resolveGlobalShortcuts({ assistSnap: base + "H" });
  assert.equal(resolved.bindings.assist, base + "H");
  assert.equal(resolved.bindings.assistSnap, "");
  assert.equal(resolved.errors.length, 1);
  assert.deepEqual(
    { action: resolved.errors[0].action, code: resolved.errors[0].code, conflictsWith: resolved.errors[0].conflictsWith },
    { action: "assistSnap", code: "duplicate", conflictsWith: "assist" },
  );
});

test("Duplicates are found through aliases, key case and modifier order", () => {
  const resolved = resolveGlobalShortcuts({ floating: "Shift+Alt+CmdOrCtrl+g", listen: "Option+Shift+Ctrl+G" }, "win32");
  assert.equal(resolved.bindings.floating, base + "G");
  assert.equal(resolved.bindings.listen, "");
  assert.equal(resolved.errors[0].code, "duplicate");
  assert.equal(resolved.errors[0].conflictsWith, "floating");
});

test("Control and CommandOrControl are different keys on macOS only", () => {
  const overrides = { floating: "CommandOrControl+Alt+K", listen: "Control+Alt+K" };
  assert.equal(resolveGlobalShortcuts(overrides, "win32").errors[0]?.code, "duplicate");
  assert.deepEqual(resolveGlobalShortcuts(overrides, "darwin").errors, []);
  const mac = { floating: "CommandOrControl+Alt+K", listen: "Cmd+Alt+K" };
  assert.equal(resolveGlobalShortcuts(mac, "darwin").errors[0]?.code, "duplicate");
});

test("Click-through losing a duplicate also makes click-through unavailable", () => {
  const resolved = resolveGlobalShortcuts({ floating: base + "T" });
  assert.equal(resolved.bindings.clickthrough, "");
  assert.equal(resolved.clickThroughAvailable, false);
});

test("Unknown actions and non-object overrides are ignored rather than registered", () => {
  const resolved = resolveGlobalShortcuts({ teleport: base + "Z", assist: base + "K" });
  assert.deepEqual(resolved.ignored, ["teleport"]);
  assert.equal("teleport" in resolved.bindings, false);
  assert.equal(resolved.bindings.assist, base + "K");
  for (const junk of [null, undefined, "Ctrl+K", 7, []])
    assert.deepEqual(resolveGlobalShortcuts(junk).bindings, { ...DEFAULT_GLOBAL_SHORTCUTS });
  const polluted = JSON.parse('{"__proto__":"Ctrl+Alt+P","constructor":"Ctrl+Alt+Q"}');
  assert.deepEqual(resolveGlobalShortcuts(polluted).bindings, { ...DEFAULT_GLOBAL_SHORTCUTS });
});

test("normalizeAccelerator canonicalises names and rejects what Electron would refuse", () => {
  assert.equal(normalizeAccelerator(" cmdorctrl + shift + alt + ] "), base + "]");
  assert.equal(normalizeAccelerator("ctrl+esc"), "Control+Escape");
  assert.equal(normalizeAccelerator("Alt+return"), "Alt+Enter");
  assert.equal(normalizeAccelerator("Super+pagedown"), "Super+PageDown");
  assert.equal(normalizeAccelerator("Ctrl+Plus"), "Control+Plus");
  assert.equal(normalizeAccelerator("Ctrl+num5"), "Control+num5");
  assert.equal(normalizeAccelerator("f12"), "F12");
  for (const bad of ["", "Ctrl", "Ctrl+Ctrl+K", "Ctrl+Control+K", "Ctrl+F25", "Ctrl+Alt+中", "Ctrl + K + ", undefined])
    assert.equal(normalizeAccelerator(bad), "", String(bad));
});

test("acceleratorMap lists only the active shortcuts, keyed for registration", () => {
  const { bindings } = resolveGlobalShortcuts({ capture: "" });
  const map = acceleratorMap(bindings);
  assert.equal(map[base + "G"], "floating");
  assert.equal(map[base + "PageUp"], "scrollUp");
  assert.equal(Object.values(map).includes("capture"), false);
  assert.equal(Object.keys(map).length, GLOBAL_SHORTCUT_ACTIONS.length - 1);
});

test("formatAccelerator writes the keys as they are printed on each platform's keyboard", () => {
  assert.equal(formatAccelerator(base + "T", "win32"), "Ctrl+Alt+Shift+T");
  assert.equal(formatAccelerator(base + "[", "linux"), "Ctrl+Alt+Shift+[");
  assert.equal(formatAccelerator(base + "B", "darwin"), "⌥⇧⌘B");
  assert.equal(formatAccelerator("Control+Alt+Up", "darwin"), "⌃⌥↑");
  assert.equal(formatAccelerator("", "win32"), "");
  assert.equal(formatAccelerator("not a key", "win32"), "");
});

test("The defaults warn about the two JetBrains shortcuts they share on Windows", () => {
  const warnings = knownShortcutWarnings(resolveGlobalShortcuts().bindings, "win32");
  assert.deepEqual(warnings.map(w => w.action).sort(), ["capture", "clickthrough"]);
  const refactor = warnings.find(w => w.action === "clickthrough");
  assert.equal(refactor.accelerator, base + "T");
  const [zh, en] = refactor.message;
  assert.match(zh, /Ctrl\+Alt\+Shift\+T/);
  assert.match(zh, /JetBrains/);
  assert.match(en, /Ctrl\+Alt\+Shift\+T/);
  assert.match(en, /Refactor This/);
});

test("The paging defaults avoid the IDE change-navigation keys; binding those warns", () => {
  const defaults = knownShortcutWarnings(resolveGlobalShortcuts().bindings, "win32");
  assert.equal(defaults.some(w => w.action === "scrollUp" || w.action === "scrollDown"), false);
  const { bindings } = resolveGlobalShortcuts({ scrollUp: "Ctrl+Shift+Alt+Up", scrollDown: base + "Down" });
  const warnings = knownShortcutWarnings(bindings, "win32");
  assert.deepEqual(warnings.filter(w => w.action.startsWith("scroll")).map(w => w.action), ["scrollUp", "scrollDown"]);
  for (const warning of warnings) {
    assert.equal(warning.message.length, 2);
    assert.match(warning.message[0], /[\u4e00-\u9fff]/);
  }
});

test("Warnings follow the platform keymap and skip disabled or unrecognised bindings", () => {
  assert.deepEqual(knownShortcutWarnings(resolveGlobalShortcuts({}, "darwin").bindings, "darwin"), []);
  assert.deepEqual(knownShortcutWarnings({ clickthrough: "", capture: "", floating: "bogus" }, "win32"), []);
  assert.deepEqual(knownShortcutWarnings(null, "win32"), []);
  assert.equal(knownShortcutWarnings({ clickthrough: base + "T" }, "linux").length, 1);
  assert.equal(knownShortcutWarnings({ clickthrough: base + "T" }).length, 1);
});
