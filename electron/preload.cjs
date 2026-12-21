// The small bridge between the Gloss page and the desktop app.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("glossNative", {
  platform: process.platform,
  // ScreenCaptureKit may include protected windows in a Mac screen share.
  captureProtected: process.platform === "win32",
  ...(process.platform === "darwin" && {
    ...(process.argv?.includes("--gloss-preview-check") && {
      previewDevice: () => ipcRenderer.invoke("mac-preview-device"),
      previewLibraries: () => ipcRenderer.invoke("mac-preview-libraries"),
      cancelPreviewPick: () => ipcRenderer.send("mac-preview-cancel-pick"),
    }),
    getMediaAccessStatus: (type) => ipcRenderer.invoke("mac-media-access", type),
    requestMicrophone: () => ipcRenderer.invoke("mac-request-mic"),
    openMediaSettings: (type) => ipcRenderer.invoke("mac-media-settings", type),
    getUnavailableShortcuts: () => ipcRenderer.invoke("mac-unavailable-shortcuts"),
    hideWindows: () => ipcRenderer.send("mac-hide-windows"),
    onOpenMacCheck(handler) {
      const listener = () => handler();
      ipcRenderer.on("open-mac-check", listener);
      return () => ipcRenderer.removeListener("open-mac-check", listener);
    },
  }),
  syncGlobalShortcuts(overrides) {
    return ipcRenderer.invoke("sync-global-shortcuts", overrides);
  },
  getShortcutStatus() {
    return ipcRenderer.invoke("get-shortcut-status");
  },
  onShortcut(handler) {
    const listener = (_, name) => handler(name);
    ipcRenderer.on("shortcut", listener);
    return () => ipcRenderer.removeListener("shortcut", listener);
  },
  // Someone addressed the user: flash the taskbar.
  attention() {
    ipcRenderer.send("attention");
  },
  // The floating window lets clicks through to the meeting app below it.
  setClickThrough(on) {
    return ipcRenderer.invoke("floating-click-through", !!on);
  },
  onFloatingMouseRestored(handler) {
    const listener = () => handler();
    ipcRenderer.on("floating-mouse-restored", listener);
    return () => ipcRenderer.removeListener("floating-mouse-restored", listener);
  },
  setFloatingOpacity(value) {
    ipcRenderer.send("floating-opacity", Number(value));
  },
  ...((process.platform === "win32" || process.platform === "darwin") && {
    setFloatingLayout(layout, height) {
      ipcRenderer.send("floating-layout", layout, height);
    },
    unlockFloatingHeight() {
      ipcRenderer.send("floating-unlock-height");
    },
    onFloatingState(handler) {
      const listener = (_, state) => handler(state);
      ipcRenderer.on("floating-state", listener);
      return () => ipcRenderer.removeListener("floating-state", listener);
    },
    getFloatingState() {
      return ipcRenderer.invoke("floating-get-state");
    },
  }),
  // The system's folder dialog; resolves with the chosen path, or null.
  pickFolder(current) {
    return ipcRenderer.invoke("pick-folder", current);
  },
  // The app shows its own screen/window picker; the choice goes back here.
  onPickSource(handler) {
    const listener = async (_, { id, sources, audio }) => {
      let choice = null;
      try {
        choice = await handler(sources, audio);
      } finally {
        ipcRenderer.send("source-picked", { id, choice });
      }
    };
    ipcRenderer.on("pick-source", listener);
    return () => ipcRenderer.removeListener("pick-source", listener);
  },
});
