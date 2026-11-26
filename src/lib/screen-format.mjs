// The screen model answers in a small plain-text format that can be shown while
// it streams:
//   TITLE: …
//   SUMMARY: …
//   - point
// or the single word SKIP when the screenshot has nothing worth remembering.

const clean = (s) =>
  s
    .replace(/\*\*/g, "")
    .replace(/^["“「『]+|["”」』]+$/g, "")
    .trim();

/**
 * @param {string} raw
 * @returns {{ skip: boolean, title: string, summary: string, points: string[] }}
 */
export function parseScreen(raw) {
  const text = raw.replace(/\r/g, "").trim();
  const empty = { skip: false, title: "", summary: "", points: [] };
  if (/^SKIP\b/i.test(text)) return { ...empty, skip: true };
  // Still streaming the word SKIP: show nothing yet.
  if ("SKIP".startsWith(text.toUpperCase())) return empty;
  let title = "",
    summary = "",
    current = "";
  /** @type {string[]} */
  const points = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let m;
    if ((m = t.match(/^[#*\s]*(?:TITLE|标题)\s*\**\s*[:：]\s*(.*)$/i))) {
      title = m[1];
      current = "title";
    } else if ((m = t.match(/^[#*\s]*(?:SUMMARY|摘要)\s*\**\s*[:：]\s*(.*)$/i))) {
      summary = m[1];
      current = "summary";
    } else if (/^[#*\s]*(?:POINTS|KEY POINTS|要点)\s*\**\s*[:：]?\s*$/i.test(t)) {
      current = "points";
    } else if ((m = t.match(/^(?:[-*•·]|\d+[.)、])\s+(.*)$/))) {
      points.push(m[1]);
      current = "points";
    } else if (current === "summary") summary += (summary ? " " : "") + t;
    else if (current === "points" && points.length)
      points[points.length - 1] += ` ${t}`;
    else if (!title) title = t;
    else if (!summary) summary = t;
    else points.push(t);
  }
  return {
    skip: false,
    title: clean(title).slice(0, 80),
    summary: clean(summary),
    points: points.map(clean).filter(Boolean),
  };
}

/** One line for the meeting memory. */
export function screenMemoryText({ title, summary, points }) {
  return [title && `「${title}」`, summary, points.length ? points.join("；") : ""]
    .filter(Boolean)
    .join(" ");
}
