import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { runInNewContext } from "node:vm";
import { dataRoutes, describeRoute } from "../src/lib/data-routes.mjs";
import { resolveGlobalShortcuts } from "../src/lib/shortcut-config.mjs";
import { CONFIG, settings as webSettings, patchSettings as patchWeb } from "../src/web-runtime/provider-settings.ts";

const desktop = ({ privacyAllowCompanion, globalShortcuts }) => ({ privacyAllowCompanion, globalShortcuts });
const defaults = { privacyAllowCompanion: false, globalShortcuts: {} };

test("desktop preferences round-trip through settings.json and the browser settings store identically", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-w2b-config-"));
  const file = join(dir, "settings.json");
  const original = process.env.GLOSS_DATA_DIR;
  process.env.GLOSS_DATA_DIR = dir;
  t.after(() => {
    if (original === undefined) delete process.env.GLOSS_DATA_DIR;
    else process.env.GLOSS_DATA_DIR = original;
    rmSync(dir, { recursive: true, force: true });
  });
  const legacy = { version: 2, providers: [], targetLang: "fr", privacy: true };
  writeFileSync(file, JSON.stringify(legacy));
  const server = await import("../server/config.mjs");
  assert.equal(server.dataDir, dir);
  // Match IndexedDB's structured-clone boundary so mutations cannot pass as saves.
  let stored = legacy;
  const db = {
    get(store, key) {
      assert.deepEqual([store, key], ["settings", CONFIG]);
      return structuredClone(stored);
    },
    put(store, key, value) {
      assert.deepEqual([store, key], ["settings", CONFIG]);
      stored = structuredClone(value);
    },
  };
  async function check(expected) {
    for (const config of [server.settings({ raw: true }), server.settings(), server.publicConfig(), await webSettings(db)]) {
      assert.deepEqual(desktop(config), expected);
      assert.equal(config.targetLang, "fr");
      assert.equal(config.privacy, true);
    }
  }
  async function save(patch, expected) {
    const next = await webSettings(db);
    patchWeb(next, patch);
    await db.put("settings", CONFIG, next);
    const raw = server.updateSettings(patch);
    assert.deepEqual(desktop(server.publicConfig(raw)), expected);
    assert.deepEqual(desktop(JSON.parse(readFileSync(file, "utf8"))), expected);
    assert.deepEqual(desktop(stored), expected);
    await check(expected);
  }
  assert.deepEqual(desktop(server.defaults), defaults);
  await check(defaults);
  const valid = { assistSnap: "  ctrl+shift+y  ", clickthrough: "", hide: "F9", scrollUp: "x".repeat(60) };
  const mixed = {
    ...valid, floating: 1, listen: null, capture: "y".repeat(61), cycleLayer: [], unknown: "F8",
    constructor: "F1", toString: "F2", ["__proto__"]: "F3",
  };
  stored = { ...legacy, privacyAllowCompanion: "false", globalShortcuts: mixed };
  writeFileSync(file, JSON.stringify(stored));
  await check({ ...defaults, globalShortcuts: valid });
  const enabled = { privacyAllowCompanion: true, globalShortcuts: valid };
  await save({ privacyAllowCompanion: true, globalShortcuts: mixed }, enabled);
  for (const invalid of [null, 1, "true", ["F4"]])
    await save({ privacyAllowCompanion: invalid, globalShortcuts: invalid }, enabled);
  await save({ alertOn: false }, enabled);
  server.patchSettings({ globalShortcuts: mixed, privacyAllowCompanion: "false" });
  assert.deepEqual(desktop(JSON.parse(readFileSync(file, "utf8"))), enabled);
  await save(defaults, defaults);
});

test("companion disclosure is opt-in, LAN-only, bilingual and additive to the existing routes", () => {
  const config = { providers: [], privacy: true, sttEngine: "auto", meetingLang: "en", targetLang: "zh" };
  const baseline = dataRoutes(config);
  assert.deepEqual(baseline.routes.map(({ job }) => job), ["stt", "translate", "answer", "deep", "notes", "screen", "search", "web"]);
  assert.deepEqual(dataRoutes({ ...config, ...defaults }), baseline);
  for (const [companionActive, privacyAllowCompanion] of [[true, false], [false, true], [true, true]]) {
    const { routes, mode } = dataRoutes({ ...config, privacyAllowCompanion }, { companionActive });
    assert.equal(mode, baseline.mode);
    assert.deepEqual(routes.slice(0, -1), baseline.routes);
    const route = routes.at(-1);
    assert.equal(route.job, "companion");
    assert.equal(route.place, "lan");
    assert.equal(route.how, companionActive ? "companion" : "permitted");
    assert.match(describeRoute(route, "zh"), /手动批准.*同一局域网.*自签名 HTTPS.*字幕、回答与提词.*不写入磁盘.*清除/);
    assert.match(describeRoute(route, "en"), /approve.*local network.*captions.*answers.*cues.*HTTPS.*self-signed.*memory only.*clears/);
  }
});

test("click-through requires a recovery shortcut, including after resolving duplicates", () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    assert.equal(resolveGlobalShortcuts({}, platform).clickThroughAvailable, true);
    assert.equal(resolveGlobalShortcuts({ clickthrough: "" }, platform).clickThroughAvailable, false);
    assert.equal(resolveGlobalShortcuts({ clickthrough: "F10", assist: "F10" }, platform).clickThroughAvailable, false);
  }
});

// Load the real shell with a fake Electron module and a dormant app lifecycle.
// Never open a window, register OS keys, or start a local server in a unit test.
test("preload and main IPC rebind independently and immediately restore the mouse on loss of the recovery key", async (t) => {
  const handlers = new Map(), keys = new Map(), sent = [], ignored = [];
  const sender = { send: (...args) => sent.push(args) };
  const main = { webContents: sender, isDestroyed: () => false };
  const floating = { isDestroyed: () => false, setIgnoreMouseEvents: (value) => ignored.push(value) };
  const globalShortcut = {
    register(key, callback) {
      if (key === "F11") throw new Error("refused");
      if (key === "F12") return false;
      keys.set(key, callback);
      return true;
    },
    unregisterAll: () => keys.clear(),
    isRegistered: (key) => keys.has(key),
  };
  const ipcMain = { on() {}, handle: (name, fn) => handlers.set(name, fn) };
  const ipcRenderer = { invoke: async (name, ...args) => handlers.get(name)({ sender }, ...args) };
  let bridge;
  const contextBridge = { exposeInMainWorld: (_, value) => { bridge = value; } };
  runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
    require: () => ({ contextBridge, ipcRenderer }), process: { platform: process.platform },
  });

  const previous = process.env.GLOSS_DOCUMENTS_DIR;
  const url = new URL("../electron/main.mjs", import.meta.url).href;
  const mock = `export const { globalShortcut, ipcMain } = globalThis.__glossDesktopMock;
    export const app = { getPath: () => "", requestSingleInstanceLock: () => true, on() {}, whenReady: () => ({ then() { return { catch() {} }; } }) };
    export let BrowserWindow, desktopCapturer, dialog, Menu, nativeTheme, screen, session, shell, systemPreferences;`;
  globalThis.__glossDesktopMock = { globalShortcut, ipcMain, main, floating };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && specifier === "electron")
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
      return next(specifier, context);
    },
    load(id, context, next) {
      if (id !== url) return next(id, context);
      const source = readFileSync(new URL(id), "utf8") + "\n({ main, floating } = globalThis.__glossDesktopMock);";
      return { shortCircuit: true, format: "module", source };
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__glossDesktopMock;
    if (previous === undefined) delete process.env.GLOSS_DOCUMENTS_DIR;
    else process.env.GLOSS_DOCUMENTS_DIR = previous;
  });
  await import(url);
  assert.equal(await bridge.setClickThrough(true), false);
  await bridge.syncGlobalShortcuts({ clickthrough: "F9" });
  assert.equal(await bridge.setClickThrough(true), true);
  assert.equal(handlers.get("sync-global-shortcuts")({ sender: {} }, { clickthrough: "" }), null);
  keys.get("F9")();
  assert.equal(ignored.at(-1), false);
  assert.deepEqual(sent.at(-1), ["floating-mouse-restored"]);
  for (const key of ["", "F11", "F12"]) {
    await bridge.syncGlobalShortcuts({ clickthrough: "F9" });
    assert.equal(await bridge.setClickThrough(true), true);
    const status = await bridge.syncGlobalShortcuts({ clickthrough: key, scrollDown: "F8" });
    assert.deepEqual(status, { unavailable: key ? ["clickthrough"] : [], clickThroughAvailable: false });
    assert.deepEqual(await bridge.getShortcutStatus(), status);
    assert.equal(ignored.at(-1), false);
    assert.equal(keys.has("F9"), false);
    assert.equal(await bridge.setClickThrough(true), false);
    keys.get("F8")();
    assert.deepEqual(sent.at(-1), ["shortcut", "scrollDown"]);
  }
  await bridge.syncGlobalShortcuts({ clickthrough: "F7" });
  keys.delete("F7");
  assert.equal(await bridge.setClickThrough(true), false);
});
