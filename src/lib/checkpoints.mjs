// Running notes: every couple of minutes, or when the slide changes, the notes
// model summarizes what was said since the last note. Shared by the browser
// (when to write one, how to show it) and the server (memory for answers).

import { parseScreen } from "./screen-format.mjs";
import { speakerText } from "./minutes.mjs";

/**
 * @typedef {{ id: string, n: number, from: number, to: number, at: number,
 *   status: "pending" | "ready" | "error" | "skipped", trigger: "time" | "screen" | "final" | "manual",
 *   raw: string, title: string, points: string[], error?: string,
 *   coverage?: {id:string,at:number,key:string}[], needsRefresh?:boolean }} Checkpoint
 * @typedef {{ at: number, en?:string }} Timed
 */

/** Notes stream as "TITLE: …" then "- point" lines, or SKIP. */
export function parseCheckpoint(raw, speakers = {}, ui = "zh") {
  const { skip, title, summary, points } = parseScreen(speakerText(raw, speakers, ui));
  return { skip, title, points: summary ? [summary, ...points] : points };
}

/** Hold only the last unfinished token so a label split across SSE packets never reaches the UI. */
export function checkpointStream(send, speakers, ui) {
  let tail = "", last;
  return packet => {
    if (packet.type === "delta") {
      const text = tail + (packet.delta ?? "");
      last = packet;
      tail = text.match(/(?:(?<![a-z0-9_])(?:speaker\s+[a-z0-9_-]*|[a-z0-9_-]+)|说(?:话(?:人\s*[a-z0-9_-]*)?)?)$/i)?.[0] ?? "";
      const delta = speakerText(text.slice(0, text.length - tail.length), speakers, ui);
      if (delta) send({ ...packet, delta });
      return;
    }
    if (packet.type === "done" && tail) send({ ...last, delta: speakerText(tail, speakers, ui) });
    if (packet.type === "done" || packet.type === "reset" || packet.type === "error") tail = "";
    send(packet);
  };
}

/** One note as a line of the meeting memory. */
export function checkpointText({ title, points }) {
  return [title && `「${title}」`, points.join("；")].filter(Boolean).join(" ");
}

const clock = (at) =>
  new Date(at).toLocaleTimeString("en-GB", { hour12: false }).slice(0, 5);

/** "10:02–10:06 「Pricing」 point; point" for the model. */
export function checkpointLine(c, speakers = {}) {
  return `[${clock(c.from)}–${clock(c.to)}] NOTES: ${speakerText(checkpointText(c), speakers, "en")}`;
}

const MIN_GAP = 45_000;

/**
 * Whether to write a note now, and which stretch of speech it covers.
 * A note starts after the previous one; a new slide closes the stretch spoken
 * over the old slide; otherwise a note comes every `intervalMs`.
 * @param {{ speech: Timed[], screens: (Timed & { readyAt?: number })[], checkpoints: Checkpoint[],
 *   now: number, intervalMs: number, final?: boolean, manual?: boolean }} state
 * @returns {{ from: number, to: number, trigger: Checkpoint["trigger"], replaceId?:string } | null}
 */
export function planCheckpoint({
  speech,
  screens,
  checkpoints,
  now,
  intervalMs,
  final = false,
  manual = false,
}) {
  const repair = checkpoints.find(c => c.needsRefresh && speech.some(s => s.at >= c.from && s.at <= c.to));
  if (repair) return { from: repair.from, to: repair.to, trigger: repair.trigger, replaceId: repair.id };
  const sorted = [...checkpoints].sort((a, b) => a.to - b.to);
  const last = sorted.at(-1);
  const after = last ? last.to : -Infinity;
  // A second channel can close a turn between two notes or before the first.
  // Do not infer this gap for legacy notes whose source rows are unknown.
  if (last && sorted.every(c => c.coverage?.length)) {
    const ids = new Set(sorted.flatMap(c => c.coverage?.map(row => row.at) ?? []));
    const late = speech.find(s => s.at <= after && !ids.has(s.at));
    if (late) {
      const end = sorted.find(c => c.from > late.at)?.from ?? Infinity;
      const to = speech.filter(s => s.at >= late.at && s.at < end && !ids.has(s.at)).at(-1)?.at ?? late.at;
      return { from: late.at, to, trigger: "time" };
    }
  }
  const fresh = speech.filter((s) => s.at > after);
  if (!fresh.length) return null;
  const from = fresh[0].at;
  const to = fresh.at(-1).at;
  if (manual) return { from, to, trigger: "manual" };
  if (final) return fresh.length >= 2 || fresh[0].en?.trim() ? { from, to, trigger: "final" } : null;
  const since = last ? now - last.at : now - from;
  // A slide shown after this stretch began: summarize what was said before
  // the first one that had a few sentences spoken over the previous slide.
  if (since >= MIN_GAP)
    for (const slide of screens
      .filter((s) => s.at > from && s.at <= now)
      .sort((a, b) => a.at - b.at)) {
      const before = fresh.filter((s) => s.at < slide.at);
      if (before.length >= 3)
        return { from, to: before.at(-1).at, trigger: "screen" };
    }
  if (since >= intervalMs && fresh.length >= 4) return { from, to, trigger: "time" };
  return null;
}
