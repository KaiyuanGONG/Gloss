import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";

// Exercise the real Electron entry point and preload with an isolated Windows
// desktop. No host shortcuts, windows, settings, or network connections.
const mainUrl = new URL("../electron/main.mjs", import.meta.url);
const source = readFileSync(mainUrl, "utf8").replace("import.meta.url", JSON.stringify(mainUrl.href));
const boot = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText);
const preload = new Script(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"));
const key = "CommandOrControl+Alt+Shift+T";

async function desktop(registration) {
  const callbacks = new Map(), handlers = new Map(), ignore = [];
  const ipcRenderer = new EventEmitter();
  const ipcMain = new EventEmitter();
  const noop = () => {};
  const ready = Promise.withResolvers();
  let main, bridge, menu;
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  ipcRenderer.invoke = async (name, ...args) => handlers.get(name)({ sender: main.webContents }, ...args);
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: noop,
      send: (name, ...args) => ipcRenderer.emit(name, {}, ...args),
    });
    loadURL(url) { main = this; ready.resolve(url); }
    isDestroyed() { return false; }
    setContentProtection() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(on) { ignore.push(on); }
  }
  const electron = {
    app: Object.assign(new EventEmitter(), {
      getLocale: () => "en-US", getPath: () => ".", requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
    }),
    BrowserWindow, ipcMain, ipcRenderer, nativeTheme: {},
    Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { menu = value; } },
    contextBridge: { exposeInMainWorld: (_, value) => { bridge = value; } },
    session: { defaultSession: { setPermissionRequestHandler: noop, setDisplayMediaRequestHandler: noop } },
    globalShortcut: {
      register(accelerator, callback) {
        if (accelerator === key && registration === "throw") throw new Error("unavailable");
        if (accelerator === key && !registration) return false;
        callbacks.set(accelerator, callback);
        return true;
      },
      isRegistered: accelerator => callbacks.has(accelerator),
    },
  };
  const env = {
    process: { platform: "win32", env: { GLOSS_HIDE_WINDOWS: "1" } },
    URL, AbortSignal, exports: {},
    fetch: async () => ({ json: async () => ({}) }),
    require(name) {
      if (name === "electron") return electron;
      if (name === "node:fs") return { readFileSync: () => "{}" };
      // Imported modules run outside this VM. Keep the port probe and server
      // startup isolated even when the host has no running Gloss process.
      if (name === "../server/local-port.mjs") return { runningLocalPort: async () => 23210 };
      if (name === "../server/app.mjs") throw new Error("Shortcut tests must never start a server");
      if (name === "./privacy-guard.mjs") return { installPrivacyRequestGuard: noop, createPrivacyModeReader: noop };
      return createRequire(mainUrl)(name);
    },
  };
  boot.runInNewContext({ ...env });
  preload.runInNewContext({ ...env });
  assert.equal(await ready.promise, "http://127.0.0.1:23210");
  const child = new BrowserWindow();
  main.webContents.emit("did-create-window", child);
  const restore = menu[0].submenu.find(item => item.label === "Restore floating window interaction");
  return { bridge, ignore, callbacks, handlers, child, restore };
}

for (const result of [false, "throw"]) {
  test("Desktop keeps mouse interaction when the escape key registration fails: " + result, async () => {
    const { bridge, ignore, callbacks } = await desktop(result);
    assert.equal(await bridge.setClickThrough(true), false);
    assert.deepEqual(ignore, [false]);
    assert.equal(callbacks.size, 4);
  });
}

test("Desktop restores the mouse natively via shortcut or menu and never re-enables after losing the key", async () => {
  const { bridge, ignore, callbacks, handlers, child, restore } = await desktop(true);
  let restored = 0;
  const off = bridge.onFloatingMouseRestored(() => { restored++; });
  assert.equal(handlers.get("floating-click-through")({ sender: child.webContents }, true), false);
  assert.deepEqual(ignore, []);
  assert.equal(await bridge.setClickThrough(true), true);
  callbacks.get(key)();
  assert.deepEqual(ignore, [true, false]);
  assert.equal(restored, 1);
  assert.equal(await bridge.setClickThrough(true), true);
  callbacks.delete(key);
  restore.click();
  assert.equal(restored, 2);
  off();
  assert.equal(await bridge.setClickThrough(true), false);
  assert.equal(await bridge.setClickThrough(false), false);
  assert.deepEqual(ignore, [true, false, true, false, false, false]);
  child.emit("closed");
  assert.equal(await bridge.setClickThrough(true), false);
});
