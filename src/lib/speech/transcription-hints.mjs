// Shared by the browser, local server and invite gateway. No engine registration here.
/** Connect to the service that minted the secret, including a custom API prefix. */
export function toRealtimeUrl(baseUrl = "https://api.openai.com/v1") {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:";
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/realtime$/, "") + "/realtime";
  url.searchParams.set("intent", "transcription");
  return url.href;
}

export const MAX_OPENAI_KEYWORDS = 40;
export const LANG_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/;

/**
 * Normalize and deduplicate language hints while strictly preserving caller order
 * (dominant language first). Drops meta values `"auto"` and `"en-fr"`.
 * @param {readonly string[] | undefined} languages
 * @returns {string[]}
 */
export function sanitizeTranscriptionLanguages(languages) {
  if (!Array.isArray(languages)) return [];
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const raw of languages) {
    if (typeof raw !== "string") continue;
    const code = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!code || code === "auto" || code === "en-fr" || !LANG_CODE.test(code)) continue;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function cleanSingleLineTerm(raw, maxLength) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trimEnd();
}

/**
 * Sanitize glossary keywords for `gpt-transcribe`:
 * - single-line (no CR/LF or control chars)
 * - strip `<` and `>`
 * - exclude user's personal names (`myNames`) by default unless `includeNames: true`
 * - deduplicate case-insensitively while preserving order, capped at `max`
 * @param {readonly unknown[] | undefined} keywords
 * @param {{
 *   myNames?: readonly string[],
 *   includeNames?: boolean,
 *   max?: number,
 *   maxTermLength?: number,
 * }} [options]
 * @returns {string[]}
 */
export function sanitizeKeywords(
  keywords,
  { myNames = [], includeNames = false, max = MAX_OPENAI_KEYWORDS, maxTermLength = 80 } = {},
) {
  const blockedNames = new Set();
  if (!includeNames && Array.isArray(myNames)) {
    for (const name of myNames) {
      const cleaned = cleanSingleLineTerm(name, maxTermLength).toLowerCase();
      if (cleaned) blockedNames.add(cleaned);
    }
  }
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    if (out.length >= max) return;
    const cleaned = cleanSingleLineTerm(raw, maxTermLength);
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (blockedNames.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  if (Array.isArray(keywords)) {
    for (const kw of keywords) push(kw);
  }
  if (includeNames && Array.isArray(myNames)) {
    for (const name of myNames) push(name);
  }
  return out;
}

/**
 * Sanitize one-line topic context for prompt field (max 400 chars, no `<>`, single-line).
 * @param {unknown} context
 * @param {number} [maxLength]
 * @returns {string}
 */
export function sanitizeContext(context, maxLength = 400) {
  return cleanSingleLineTerm(context, maxLength);
}
