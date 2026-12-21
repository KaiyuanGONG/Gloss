import type { MemoryEntry } from "./memory.mjs";
import { attributedSpeaker } from "./meeting-format.mjs";
import { screenMemoryText } from "./screen-format.mjs";
import { hasScreenSummary } from "./session-merge.mjs";
import {
  describedScreen,
  type ScreenCard,
  type Speakers,
  type Utterance,
} from "./store";

/**
 * The meeting so far, in the order things became known: speech when it was
 * recognized, a screen when its description finished. New entries only ever
 * go at the end, which keeps the model's prompt cache valid.
 */
export function buildMemory(
  utterances: Utterance[],
  screens: ScreenCard[],
): MemoryEntry[] {
  const entries: (MemoryEntry & { order: number })[] = utterances.map((u) => ({
    order: u.at,
    at: u.at,
    kind: "speech",
    ...(u.speaker ? { who: u.speaker } : {}),
    ...(attributedSpeaker(u) ? { spk: u.spk } : {}),
    text: u.en,
  }));
  for (const s of screens) {
    if (s.status !== "ready" || !hasScreenSummary(s)) continue;
    const shown = describedScreen(screens, s);
    if (!hasScreenSummary(shown)) continue;
    // The exact words and numbers read from the screen, when there are any.
    const words = shown.ocr ? ` 屏幕原文：${shown.ocr.replace(/\n/g, " / ").slice(0, 600)}` : "";
    const text = screenMemoryText(shown) + (s.repeatOf ? "" : words);
    if (!text) continue;
    entries.push({
      order: s.readyAt ?? s.at,
      at: s.at,
      kind: "screen",
      n: s.n,
      text: s.repeatOf ? `(same as SCREEN #${shown.n}) ${text}` : text,
    });
  }
  return entries
    .sort((a, b) => a.order - b.order)
    .map(({ order: _, ...entry }) => entry);
}

/** Speakers the model should know by name: [{ id: "A", name: "Marc" }]. */
export function participants(speakers: Speakers) {
  return Object.entries(speakers)
    .filter(([, s]) => s?.name && !("confirmed" in s && s.confirmed === false))
    .map(([id, s]) => ({ id, name: s.name! }));
}
