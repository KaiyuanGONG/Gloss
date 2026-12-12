import { cleanResults } from "./search-services.mjs";

/** Reuse the web results in their original citation order; never fetch them again. */
export function answerContinuation(value) {
  if (!value || typeof value.text !== "string") return null;
  const { web } = value;
  const sources = web && Array.isArray(web.results) && typeof web.query === "string"
    ? { query: web.query.slice(0, 300), results: cleanResults(web.results.slice(0, 5)), service: String(web.service ?? "").slice(0, 60) }
    : null;
  return { text: value.text.slice(-12_000), web: sources };
}

export function answerBudget(mode, deep, withWeb) {
  if (deep) return withWeb ? 2400 : 1800;
  return mode === "explain" ? 1100 : mode === "addressed" ? 500 : 900;
}

// Keep citation numbers fixed. Only re-use excerpts still present in the
// original, currently accessible document at the recorded position. Re-ranking
// after several more turns could silently reassign [1] to another document.
export function continuationSources(value, documents) {
  const sources = Array.isArray(value?.sources) ? value.sources : [];
  if (sources.length > 32) return null;
  const hits = [];
  let length = 0;
  for (const original of sources) {
    const doc = documents.find(d => d.id === original?.docId);
    const offset = original?.offset;
    const excerpt = original?.excerpt;
    if (!doc || !Number.isSafeInteger(offset) || offset < 0 ||
        typeof excerpt !== "string" || !excerpt || (length += excerpt.length) > 16000) return null;
    const suffix = doc.text.slice(offset);
    // Older local builds record the start of the chunk before trimming it.
    if (!suffix.startsWith(excerpt) && !suffix.trimStart().startsWith(excerpt)) return null;
    hits.push({ docId: doc.id, title: doc.name, excerpt, offset });
  }
  const mode = ["full", "keyword", "semantic", "empty"].includes(value?.retrievalMode)
    ? value.retrievalMode : "keyword";
  return { hits, mode };
}
