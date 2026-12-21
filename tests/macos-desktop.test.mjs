import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import {
  isMainFrame, macShareSources, macWindowControls, mediaAccessStatus, mediaSettingsURL, microphoneAccess, registerShortcuts, startupMessage,
} from "../electron/mac-desktop.mjs";

function preload(platform, argv = []) {
  const calls = [];
  let bridge;
  const electron = {
    contextBridge: { exposeInMainWorld(name, value) {
      assert.equal(name, "glossNative");
      bridge = value;
    } },
    ipcRenderer: Object.assign(new EventEmitter(), {
      invoke: async (...args) => { calls.push(args); return args[0] === "floating-click-through" && args[1]; },
      send: (...args) => { calls.push(args); },
    }),
  };
  vm.runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
    require: (id) => { assert.equal(id, "electron"); return electron; },
    process: { platform, argv },
  });
  return { bridge, calls, ipc: electron.ipcRenderer };
}

test("Mac source choices retain a Gloss checklist in Safari and exclude only live app windows by CGWindowID", () => {
  const list = [
    { name: "Gloss", id: "window:42:0" },
    { name: "Gloss Preview · Safari", id: "window:412:0" },
    { name: "Other", id: "window:5:9" },
    { name: "Gloss", id: "screen:42:0" },
  ];
  const fake = id => ({ getMediaSourceId: () => id, isDestroyed: () => false });
  assert.deepEqual(macShareSources(list, [null, fake("window:42:0"), fake("window:5:0"),
    { isDestroyed: () => true }]), [list[1], list[3]]);
});

test("only the packaged Mac preflight exposes device checks and pending pick cancellation", async () => {
  const flag = ["--gloss-preview-check"];
  assert.equal(preload("darwin").bridge.previewDevice, undefined);
  assert.equal(preload("win32", flag).bridge.previewDevice, undefined);
  const { calls, bridge } = preload("darwin", flag);
  await bridge.previewDevice();
  await bridge.previewLibraries();
  bridge.cancelPreviewPick();
  assert.deepEqual(calls, [["mac-preview-device"], ["mac-preview-libraries"], ["mac-preview-cancel-pick"]]);
});

test("Mac preload returns the native click-through decision and notifies the page of recovery", async () => {
  const { bridge, calls, ipc } = preload("darwin");
  let restored = 0;
  const off = bridge.onFloatingMouseRestored(() => { restored++; });
  assert.equal(await bridge.setClickThrough(true), true);
  ipc.emit("floating-mouse-restored");
  off();
  ipc.emit("floating-mouse-restored");
  assert.equal(restored, 1);
  assert.equal(await bridge.setClickThrough(false), false);
  assert.deepEqual(calls, [["floating-click-through", true], ["floating-click-through", false]]);
});

test("Mac bridge enables compact layout separately from screen-share exclusion", async () => {
  const { bridge, calls } = preload("darwin");
  assert.equal(bridge.platform, "darwin");
  assert.equal(bridge.captureProtected, false);
  assert.equal(typeof bridge.unlockFloatingHeight, "function");
  assert.deepEqual(calls, [], "no media access or settings on launch");
  bridge.setFloatingLayout("compact", 200);
  await bridge.getMediaAccessStatus("microphone");
  await bridge.openMediaSettings("screen");
  await bridge.getUnavailableShortcuts();
  bridge.hideWindows();
  assert.deepEqual(calls, [
    ["floating-layout", "compact", 200], ["mac-media-access", "microphone"],
    ["mac-media-settings", "screen"], ["mac-unavailable-shortcuts"], ["mac-hide-windows"],
  ]);
  const win = preload("win32").bridge;
  assert.equal(win.captureProtected, true);
  assert.equal(typeof win.setFloatingLayout, "function");
  assert.equal(win.openMediaSettings, undefined);
  assert.equal(win.hideWindows, undefined);
  const linux = preload("linux").bridge;
  assert.equal(linux.captureProtected, false);
  assert.equal(linux.setFloatingLayout, undefined);
});

test("media settings accept fixed destinations only and never infer audio authorization", () => {
  const preferences = { getMediaAccessStatus: (type) => type === "screen" ? "granted" : "denied" };
  const prefix = "x-apple.systempreferences:com.apple.preference.security?Privacy_";
  assert.equal(mediaSettingsURL("microphone"), prefix + "Microphone");
  assert.equal(mediaSettingsURL("screen"), prefix + "ScreenCapture");
  assert.equal(mediaSettingsURL("audio"), mediaSettingsURL("screen"));
  for (const other of ["https://localhost", "camera", "constructor", ["screen"], null]) {
    assert.equal(mediaSettingsURL(other), null);
    assert.equal(mediaAccessStatus(preferences, other), "unknown");
  }
  assert.equal(mediaAccessStatus(preferences, "microphone"), "denied");
  assert.equal(mediaAccessStatus(preferences, "screen"), "granted");
  assert.equal(mediaAccessStatus(preferences, "audio"), "unknown");
  assert.equal(mediaAccessStatus({}, "microphone"), "unknown");
});

test("Mac microphone prompts only when permission is undecided", async () => {
  for (const status of ["granted", "denied", "restricted", "unknown", "not-determined"]) {
    const calls = [];
    const result = await microphoneAccess({
      getMediaAccessStatus: type => { calls.push(type); return status; },
      askForMediaAccess: async type => { calls.push(type); return true; },
    });
    assert.equal(result, status === "not-determined" ? "granted" : status);
    assert.deepEqual(calls, status === "not-determined" ? ["microphone", "microphone"] : ["microphone"]);
  }
  assert.equal(await microphoneAccess({ getMediaAccessStatus: () => "not-determined", askForMediaAccess: async () => false }), "denied");
  assert.equal(await microphoneAccess({ getMediaAccessStatus: () => "not-determined" }), "unknown");
  for (const zh of [false, true]) {
    assert.match(startupMessage("server", zh), /MAC-SERVER/);
    assert.doesNotMatch(startupMessage("private path", zh), /private path/);
  }
});

test("Mac IPC requires the main frame of the exact app origin", () => {
  const origin = "http://127.0.0.1:3221";
  const mainFrame = { url: origin + "/?app=1" };
  const sender = { mainFrame };
  const main = { webContents: sender, isDestroyed: () => false };
  const event = { senderFrame: mainFrame, sender };
  assert.equal(isMainFrame(event, main, origin), true);
  assert.equal(isMainFrame(event, main, origin + "0"), false);
  assert.equal(isMainFrame({ ...event, senderFrame: { ...mainFrame } }, main, origin), false);
  assert.equal(isMainFrame({ ...event, sender: {} }, main, origin), false);
  assert.equal(isMainFrame(event, null, origin), false);
  mainFrame.url = "about:blank";
  assert.equal(isMainFrame(event, main, origin), false);
});

test("failed shortcut registration does not prevent other registrations", () => {
  const actions = [];
  const globalShortcut = { register(key, run) {
    if (key === "B") return false;
    if (key === "T") throw new Error("unavailable");
    run();
    return true;
  } };
  assert.deepEqual(registerShortcuts(globalShortcut, {
    B: "hide", T: "clickthrough", G: "floating",
  }, (action) => actions.push(action)), ["hide", "clickthrough"]);
  assert.deepEqual(actions, ["floating"]);
});

test("hide is idempotent and Dock/menu recovery handles a missing floating window", () => {
  const events = [];
  const windows = {
    main: {
      isDestroyed: () => false, isMinimized: () => true,
      show: () => events.push("main"), hide: () => events.push("hide main"),
      restore: () => events.push("restore"),
    },
    floating: {
      isDestroyed: () => false, hide: () => events.push("hide float"),
      showInactive: () => events.push("inactive"),
    },
  };
  const controls = macWindowControls(() => windows);
  controls.hide();
  controls.hide();
  assert.equal(controls.isHidden(), true);
  assert.deepEqual(events, ["hide float", "hide main", "hide float", "hide main"]);
  events.length = 0;
  controls.toggle();
  assert.equal(controls.isHidden(), false);
  assert.deepEqual(events, ["restore", "main", "inactive"]);
  controls.toggle();
  windows.floating = null;
  events.length = 0;
  controls.show();
  assert.deepEqual(events, ["restore", "main"]);
});
