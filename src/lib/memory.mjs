// Meeting memory: what was said and what was shown, oldest first, as the
// question-answering model reads it. Shared by the browser (to send and to show
// it) and the server (to build the prompt).

import { checkpointLine } from "./checkpoints.mjs";

/** @typedef {import("./speech/contracts.ts").SpeakerRef} SpeakerRef */

/**
 * @typedef {{
 *   at: number,
 *   kind: "speech" | "screen",
 *   who?: "me" | "them",
 *   spk?: string,
 *   speakerRef?: SpeakerRef,
 *   confirmed?: boolean,
 *   speakerName?: string,
 *   name?: string,
 *   n?: number,
 *   text: string,
 * }} MemoryEntry
 */

const clock = (at) =>
  new Date(at).toLocaleTimeString("en-GB", { hour12: false });

function sanitizeSpeakerName(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/:/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * Normalize either a speakers map `{ A: { name, confirmed } }` or a UI
 * participants array `[{ id, name }]` into a lookup map. Items from a
 * participants array represent user-confirmed labels unless `confirmed === false`.
 * @param {unknown} value
 * @returns {Record<string, { name?: string, confirmed?: boolean }> | null}
 */
export function speakerMapFromParticipants(value) {
  if (!value || typeof value !== "object") return null;
  if (!Array.isArray(value)) return /** @type {Record<string, { name?: string, confirmed?: boolean }>} */ (value);
  /** @type {Record<string, { name?: string, confirmed?: boolean }>} */
  const map = {};
  let count = 0;
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = sanitizeSpeakerName(item.name);
    if (!id || !name || item.confirmed === false) continue;
    map[id] = { name, confirmed: true };
    count++;
  }
  return count > 0 ? map : null;
}

/**
 * Resolve a speaker name ONLY when explicitly confirmed (`confirmed === true`).
 * Unconfirmed voiceprint labels or unconfirmed name suggestions never enter model input.
 * @param {MemoryEntry} e
 * @param {Record<string, { name?: string, confirmed?: boolean }> | null} speakers
 */
function confirmedSpeakerName(e, speakers) {
  if (e?.speakerRef) {
    if (e.speakerRef.confirmed !== true) return "";
    const direct = sanitizeSpeakerName(e.speakerRef.name);
    if (direct) return direct;
    const id = e.speakerRef.id;
    const entry = id && speakers ? speakers[id] : null;
    if (entry && entry.confirmed !== false) {
      return sanitizeSpeakerName(entry.name);
    }
    return "";
  }
  if (e?.confirmed === true) {
    const direct = sanitizeSpeakerName(e.speakerName ?? e.name);
    if (direct) return direct;
    const entry = e.spk && speakers ? speakers[e.spk] : null;
    if (entry && entry.confirmed !== false) {
      return sanitizeSpeakerName(entry.name);
    }
  }
  const entry = e?.spk && speakers ? speakers[e.spk] : null;
  if (entry && entry.confirmed === true) {
    return sanitizeSpeakerName(entry.name);
  }
  return "";
}

/**
 * @param {MemoryEntry} e
 * @param {unknown} [speakers]
 */
export function memoryLine(e, speakers) {
  const speakerMap = speakerMapFromParticipants(speakers);
  const confirmedName = confirmedSpeakerName(e, speakerMap);
  const isMe =
    e.who === "me" || (e.speakerRef?.id === "me" && e.speakerRef.confirmed === true);
  const isThem = Boolean(e.who === "them" || e.spk || e.speakerRef);
  const label =
    e.kind === "screen"
      ? `SCREEN${e.n ? ` #${e.n}` : ""}`
      : isMe
        ? "ME (the user)"
        : confirmedName
          ? confirmedName
          : isThem
            ? "THEM"
            : "SPEAKER";
  return `[${clock(e.at)}] ${label}: ${e.text.replace(/\s+/g, " ").trim()}`;
}

/** Lines per chunk. Appending entries never changes an earlier chunk. */
export const CHUNK = 20;
// When the budget forces old chunks out, drop them several at a time so the
// start of the prompt (and its cache) changes rarely.
const DROP_STEP = 4;

/**
 * Memory as stable chunks of lines, newest last, within a character budget.
 * What no longer fits is kept as the running notes that cover it, plus the
 * screens shown then, as a compact list.
 * @param {MemoryEntry[]} entries in the order they became known
 * @param {number} budgetChars
 * @param {{ from: number, to: number, title: string, points: string[] }[]} [notes]
 * @param {unknown} [speakers]
 * @returns {{ earlier: string, chunks: string[], omitted: number }}
 */
export function memoryChunks(entries, budgetChars, notes = [], speakers) {
  const lines = entries.map((e) => memoryLine(e, speakers));
  /** @type {string[]} */
  const chunks = [];
  for (let i = 0; i < lines.length; i += CHUNK)
    chunks.push(lines.slice(i, i + CHUNK).join("\n"));
  let total = 0,
    start = chunks.length;
  while (start > 0 && total + chunks[start - 1].length + 1 <= budgetChars)
    total += chunks[--start].length + 1;
  if (start > 0) start = Math.min(chunks.length - 1, Math.ceil(start / DROP_STEP) * DROP_STEP);
  if (start >= chunks.length && chunks.length) start = chunks.length - 1;
  const left = entries.slice(0, start * CHUNK);
  const firstKept = entries[start * CHUNK]?.at ?? Infinity;
  const earlier = left.length
    ? [
        ...notes
          .filter((n) => n.from < firstKept)
          .map((n) => ({ at: n.from, line: checkpointLine(n) })),
        ...left
          .filter((e) => e.kind === "screen")
          .map((e) => ({ at: e.at, line: memoryLine(e, speakers) })),
      ]
        .sort((a, b) => a.at - b.at)
        .map((x) => x.line)
        .join("\n")
    : "";
  const kept = chunks.slice(start);
  // A single chunk larger than the budget keeps its newest part.
  if (kept.length === 1 && kept[0].length > budgetChars)
    kept[0] = kept[0].slice(-budgetChars);
  return { earlier, chunks: kept, omitted: start * CHUNK };
}

/** Rough token count for display: ~4 characters per token, CJK ~1 each. */
export function estimateTokens(text) {
  const cjk = (text.match(/[　-鿿가-힯＀-￯]/g) || [])
    .length;
  return Math.round(cjk + (text.length - cjk) / 4);
}
