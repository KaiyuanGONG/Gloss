// Shared by the file and IndexedDB archives. The original stream is the only
// answer body: derived layers, UI state and screenshot bytes stay out of storage.
import { splitAnswer, withoutCodeBlocks } from "./answer-format.mjs";

const answerFields = [
  "id", "at", "question", "asker", "mode", "deep", "automatic", "auto", "raw",
  "status", "truncated", "sourceId", "sourceIds", "sourceRevised", "retrievalMode",
  "intent", "imageRequested", "imageAttached", "screenId", "screenN", "screenLabel",
];

function pick(record, keys) {
  const out = {};
  for (const key of keys)
    if (Object.hasOwn(record, key) && record[key] !== undefined) out[key] = record[key];
  return out;
}

export function compactAnswer(answer) {
  const saved = pick(answer, answerFields);
  // Dropping a transient error or streaming flag must never promote a failed
  // draft to a completed 1.x record. Do not persist the provider error itself.
  if (!hasAnswer(answer)) saved.incomplete = true;
  if (Array.isArray(answer.sources))
    saved.sources = answer.sources.map(s => pick(s, ["docId", "title", "excerpt", "offset"]));
  if (answer.web) {
    saved.web = pick(answer.web, ["service", "query"]);
    if (Array.isArray(answer.web.results))
      saved.web.results = answer.web.results.map(r => pick(r, ["title", "url", "snippet"]));
  }
  return saved;
}

// Saved 1.x answers have no live status. Reject transient and failed rows before
// considering their text. A correction does not change the original screen ID.
function hasAnswer(answer) {
  return typeof answer?.raw === "string" && !!answer.raw.trim() &&
    (answer.status == null || ["ready", "done", "complete", "completed"].includes(answer.status)) &&
    !answer.error && !answer.incomplete && !answer.streaming && !answer.pending && answer.done !== false;
}

/** Pass all screens before filtering for ready summaries. Preserve capture order,
 * never infer references by matching a screen number or by recency. */
export function preserveReferencedScreens(screens = [], answers = []) {
  const referenced = new Set(answers.filter(hasAnswer).map(a => a.screenId).filter(Boolean));
  const kept = [];
  for (const screen of screens) {
    if (screen.status == null || screen.status === "ready") {
      kept.push(screen);
    } else if (screen.status === "pending" && referenced.has(screen.id)) {
      const { id, n, at, title, summary, points } = screen;
      kept.push({
        id, n, at, title: title ?? "", summary: summary ?? "",
        points: Array.isArray(points) ? points : [], summaryPending: true,
      });
    }
  }
  return kept;
}

/** A labelled suggestion for the minutes prompt, or an empty string to skip.
 * Never use the legacy chineseText alias here: it can fall back to DETAIL. */
export function answerForMinutes(answer) {
  if (!hasAnswer(answer) || answer.sourceRevised || answer.truncated) return "";
  const { reply, notes, incomplete } = splitAnswer(answer.raw);
  if (incomplete) return "";
  const core = withoutCodeBlocks(reply) || withoutCodeBlocks(notes);
  if (!core) return "";
  // Quote the suggestion on one line so a newline cannot create another speaker.
  return "[助手建议回答 / Assistant suggested reply] " + core.replace(/\s+/g, " ");
}
