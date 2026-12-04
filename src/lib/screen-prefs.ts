import { create } from "zustand";
import type { Crop } from "./store";

type CaptureStatus = "" | "unchanged" | "empty" | "unavailable";
const modeKey = "gloss-screen-manual";
function read(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* session only */ } }

export const useScreenPrefs = create<{
  manual: boolean; status: CaptureStatus; choosing: boolean; setManual: (value: boolean) => void;
}>(set => ({
  manual: read(modeKey) === "1", status: "", choosing: false,
  setManual: manual => { write(modeKey, manual ? "1" : "0"); set({ manual, status: "" }); },
}));

/** Some browsers expose only a generic share label. It cannot identify a previous window. */
export async function cropKey(track: MediaStreamTrack) {
  const surface = track.getSettings().displaySurface;
  const label = track.label.trim();
  if (!surface || !label || /^(screen|window|tab|entire screen|chrome tab|画面|窗口|整个屏幕)$/i.test(label)) return null;
  if (!globalThis.crypto?.subtle) return null;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(surface + "\n" + label)));
  return "gloss-crop-" + [...hash.slice(0, 12)].map(v => v.toString(16).padStart(2, "0")).join("");
}
export function rememberedCrop(key: string | null): Crop | null {
  if (!key) return null;
  try {
    const r = JSON.parse(read(key) || "null");
    if (r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.x >= 0 && r.y >= 0 &&
      r.w >= 0.05 && r.h >= 0.05 && r.x + r.w <= 1.001 && r.y + r.h <= 1.001) return r;
  } catch { /* invalid old preference */ }
  return null;
}
export function rememberCrop(key: string | null, crop: Crop | null) {
  if (key) write(key, JSON.stringify(crop));
}
