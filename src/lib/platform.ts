/** Running inside the Gloss desktop app (Electron) rather than a browser tab. */
export const isElectron =
  typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

export const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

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
  setClickThrough?: (on: boolean) => void;
  setFloatingOpacity?: (value: number) => void;
  setFloatingLayout?: (layout: "compact" | "full", height?: number) => void;
  /** The system's folder dialog; null when it was cancelled. */
  pickFolder?: (current?: string) => Promise<string | null>;
};
export const native = (globalThis as { glossNative?: NativeBridge })
  .glossNative;
