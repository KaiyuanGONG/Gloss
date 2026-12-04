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
