// Meeting memory: what was said and what was shown, oldest first, as the
// question-answering model reads it. Shared by the browser (to send and to show
// it) and the server (to build the prompt).

import { checkpointLine } from "./checkpoints.mjs";

/**
 * @typedef {{ at: number, kind: "speech" | "screen", who?: "me" | "them", spk?: string, n?: number, text: string }} MemoryEntry
 * `spk` tells apart several voices on the other side (A, B, …): THEM-A.
 */

const clock = (at) =>
  new Date(at).toLocaleTimeString("en-GB", { hour12: false });

/** @param {MemoryEntry} e */
export function memoryLine(e) {
  const voice = e.spk ? `-${e.spk}` : "";
  const label =
    e.kind === "screen"
      ? `SCREEN${e.n ? ` #${e.n}` : ""}`
      : e.who === "me"
        ? "ME (the user)"
        : e.who === "them"
          ? `THEM${voice}`
          : `SPEAKER${voice}`;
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
 * @returns {{ earlier: string, chunks: string[], omitted: number }}
 */
export function memoryChunks(entries, budgetChars, notes = []) {
  const lines = entries.map(memoryLine);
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
          .map((e) => ({ at: e.at, line: memoryLine(e) })),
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
