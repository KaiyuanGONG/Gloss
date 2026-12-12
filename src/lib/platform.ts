/** Running inside the Gloss desktop app (Electron) rather than a browser tab. */
export const isElectron =
  typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

export const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

/** Whether this browser can share a screen or tab with Gloss. */
export const screenCaptureSupported = (() => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) return false;
  const ua = navigator.userAgent;
  const mobile =
    (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua) ||
    // iPadOS presents itself as a Mac.
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return !mobile;
})();

export type ShareSource = {
  id: string;
  name: string;
  kind: "screen" | "window";
  /** PNG data URL. */
  thumbnail: string;
};
/** Bridge exposed by electron/preload.cjs; absent in the browser. */
export type NativeBridge = {
  captureProtected?: boolean;
  onShortcut?: (handler: (name: string) => void) => () => void;
  onPickSource?: (
    handler: (sources: ShareSource[], audio: boolean) => Promise<string | null>,
  ) => () => void;
  /** Flash the taskbar buttons of windows that are not in front. */
  attention?: () => void;
  /** Floating window: let clicks through to the app below; window opacity. */
  /** Older desktop shells only offered a fire-and-forget setter. */
  setClickThrough?: (on: boolean) => Promise<boolean> | void;
  onFloatingMouseRestored?: (handler: () => void) => () => void;
  setFloatingOpacity?: (value: number) => void;
  setFloatingLayout?: (layout: "compact" | "full", height?: number) => void;
  /** The system's folder dialog; null when it was cancelled. */
  pickFolder?: (current?: string) => Promise<string | null>;
};
export const native = (globalThis as { glossNative?: NativeBridge })
  .glossNative;
