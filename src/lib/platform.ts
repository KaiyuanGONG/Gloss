/** Running inside the Gloss desktop app (Electron) rather than a browser tab. */
export const isElectron =
  typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

export const isWebOnly = import.meta.env?.VITE_WEB_ONLY === "1";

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
export type MacDevice = {
  os: string | null;
  arch: "arm64" | "x64" | null;
  translated: boolean;
  audio: "test" | "limited" | "unknown";
};
export type MacLibraries = { sherpa: boolean; canvas: boolean };
/** Bridge exposed by electron/preload.cjs; absent in the browser. */
export type NativeBridge = {
  platform?: string;
  previewDevice?: () => Promise<MacDevice | null>;
  previewLibraries?: () => Promise<MacLibraries | null>;
  cancelPreviewPick?: () => void;
  getMediaAccessStatus?: (kind: "microphone" | "screen") => Promise<string>;
  requestMicrophone?: () => Promise<string>;
  openMediaSettings?: (kind: "microphone" | "screen" | "audio") => Promise<boolean>;
  getUnavailableShortcuts?: () => Promise<string[]>;
  hideWindows?: () => void;
  onOpenMacCheck?: (handler: () => void) => () => void;
  syncGlobalShortcuts?: (overrides: Record<string, string | undefined>) => Promise<{ unavailable: string[]; clickThroughAvailable: boolean }>;
  getShortcutStatus?: () => Promise<{ unavailable: string[]; clickThroughAvailable: boolean }>;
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
  unlockFloatingHeight?: () => void;
  onFloatingState?: (handler: (state: { compactHeightLocked?: boolean }) => void) => () => void;
  getFloatingState?: () => Promise<{ compactHeightLocked?: boolean }>;
  /** The system's folder dialog; null when it was cancelled. */
  pickFolder?: (current?: string) => Promise<string | null>;
};
export const native = (globalThis as { glossNative?: NativeBridge })
  .glossNative;
export const isMacDesktop = isElectron && native?.platform === "darwin";

// The mic meter, PCM worklets and recording mixer never play through the
// speakers. In Chromium a default output device that is still starting or
// switching can leave a "running" context at time zero. Use its silent clock
// on Mac. Audible playback and notifications keep their normal destination.
export function inputAudioContext(options: AudioContextOptions = {}) {
  if (isMacDesktop && "sinkId" in AudioContext.prototype) {
    // At the default 10 ms callback interval a silent 44.1/48 kHz device
    // can lag wall time and shorten recordings. Match the PCM worklets'
    // 20 ms hint without resampling the mixer or changing audible playback.
    const silent = { ...options, latencyHint: options.latencyHint ?? 0.020, sinkId: { type: "none" as const } };
    try { return new AudioContext(silent); }
    catch (error) {
      if (!(error instanceof TypeError || (error instanceof DOMException && error.name === "NotSupportedError")))
        throw error;
    }
  }
  return new AudioContext(options);
}
