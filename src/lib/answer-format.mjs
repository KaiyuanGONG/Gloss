// A delimiter only has meaning on a line of its own outside a code fence.
// Reparse the current snapshot on each call so a stream reset needs no cleanup.
const markers = new Map([
  ["---REPLY---", "reply"], ["---EN---", "reply"], ["---NOTES---", "notes"],
  ["---DETAIL---", "detail"], ["---FOLLOWUPS---", "followups"],
]);
const prefixes = new Set();
for (const marker of markers.keys())
  for (let i = 1; i < marker.length; i++) prefixes.add(marker.slice(0, i));

// Share fence recognition between splitting, citation removal and minutes.
// A shorter run or a different fence character cannot close the block.
function* markdownLines(text) {
  let fence = "";
  for (const [full, line, eol] of text.matchAll(/([^\r\n]*)(\r\n|[\r\n]|$)/g)) {
    if (!full) break;
    const run = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    const inside = !!fence;
    if (run) {
      const [, ticks, tail] = run;
      if (inside) {
        if (ticks.startsWith(fence) && !tail.trim()) fence = "";
      } else if (ticks[0] !== "`" || !tail.includes("`")) {
        fence = ticks;
      }
    }
    yield { full, line, eol, fenced: inside || !!fence, open: !!fence };
  }
}

function followupText(line) {
  const match = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
  if (!match) return "";
  return match[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?(?:em|strong|b|i|code|span|a|br|div|p|img|script|style)\b[^>]*>/gi, "")
    .replace(/(`+|\*{1,2}|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .trim().slice(0, 120).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/**
 * @param {string} raw
 * @returns {{reply: string, notes: string, detail: string, followups: string[],
 *   format: "legacy" | "reply" | "solve", incomplete: boolean,
 *   englishReply: string, chineseText: string}}
 */
export function splitAnswer(raw) {
  const parts = { notes: [], reply: [], detail: [] };
  const followups = [];
  let layer = "notes", format = "legacy";
  let started = false, incomplete = false, detailEnded = false;
  for (const { full, line, eol, fenced, open } of markdownLines(typeof raw === "string" ? raw : "")) {
    const token = line.trim();
    const marker = !fenced && markers.get(token);
    const partial = !fenced && !eol && prefixes.has(line.trimStart());
    incomplete = open || partial;
    if (marker || partial) {
      if (layer === "detail") detailEnded = true;
      if (partial) break;
      if (marker === "detail" || marker === "followups") format = "solve";
      else if (!started && token === "---REPLY---") format = "reply";
      layer = marker;
      started = true;
      continue;
    }
    if (token) started = true;
    if (layer === "followups") {
      if (!fenced && followups.length < 3) {
        const item = followupText(token);
        if (item) followups.push(item);
      }
    } else {
      if (layer === "detail") detailEnded = false;
      parts[layer].push(full);
    }
  }

  const reply = parts.reply.join("").trim();
  const notes = parts.notes.join("").trim();
  // Only the line break before the next marker is structural. Keep indentation,
  // trailing spaces and the original line endings, even across repeated layers.
  const body = parts.detail.join("");
  const detail = detailEnded ? body.replace(/(?:\r\n|[\r\n])$/, "") : body;
  const result = {
    reply, notes, detail, followups, format, incomplete,
    englishReply: reply, chineseText: notes || detail,
  };
  // Older consumers compare or serialize the entire two-key object. Keep the
  // new properties directly readable on old formats without changing those keys.
  if (format !== "solve")
    for (const key of ["reply", "notes", "detail", "followups", "format", "incomplete"])
      Object.defineProperty(result, key, { enumerable: false });
  return result;
}

/** Deltas can split a marker, a word, or even a line's indentation. */
export function joinContinuation(priorRaw, nextChunk) {
  return priorRaw + nextChunk;
}

/**
 * Join a previous truncated HTTP response with a resumed stream. Preserve exact
 * indentation, open fences, solve layers, partial markers and mid-word splits,
 * while separating resumed prose clauses into a fresh paragraph.
 */
export function continueAnswerText(priorRaw, nextStream) {
  if (!priorRaw || !nextStream) return priorRaw + nextStream;
  const parsed = splitAnswer(priorRaw);
  const separateParagraph = !parsed.incomplete &&
    parsed.format !== "solve" &&
    !/\s$/.test(priorRaw) &&
    !/^[\s,.;:!?，。；：！？)\]}]/.test(nextStream) &&
    (/[.!?。！？；;”"’']$/.test(priorRaw) || /^[A-Z\p{Script=Han}]/u.test(nextStream));
  return separateParagraph ? `${priorRaw}\n\n${nextStream}` : priorRaw + nextStream;
}

/** Omit even unlabelled fenced code from an assistant suggestion for minutes. */
export function withoutCodeBlocks(text) {
  let prose = "";
  for (const { full, fenced } of markdownLines(text)) if (!fenced) prose += full;
  return prose.trim();
}

// Document references are one-based. Outside code, preserve subscripts, links
// and numeric array literals. Han prose commonly has no gap before a reference.
function isCitation(line, start, end) {
  if (/^(?:[\[(]|\.\p{ID_Start}|\s*(?:=>|[=+*/]))/u.test(line.slice(end))) return false;
  if (start === 0 && line[end] === ":") return false;
  const before = line.slice(0, start).replace(/^\s*[-*+]\s+/, "");
  if (/[\])$]$/u.test(before)) return false;
  if (/\p{ID_Continue}$/u.test(before) && !/\p{Script=Han}$/u.test(before)) return false;
  return !/(?:[=+\-*/,(]|\b(?:return|yield))\s*[\p{ID_Continue}$]*$/u.test(before);
}

// A dollar amount can precede a separate formula in the same paragraph.
// In "$15. See $x$" the next dollar starts a word, so it cannot close the price.
function opensFormula(text, at) {
  const next = text.indexOf("$", at + 1);
  if (next < 0) return false;
  return !(/\d/.test(text[at + 1]) && /\s/.test(text[next - 1]) && /\S/.test(text[next + 1] ?? ""));
}

/** Remove unsupported prose citations without touching Markdown code or math. */
export function stripCitations(text) {
  let result = "", inline = "", offset = 0;
  for (const { full, line, eol, fenced } of markdownLines(text)) {
    const lineStart = offset;
    offset += full.length;
    if (fenced) {
      result += full;
      inline = "";
      continue;
    }
    let from = 0;
    for (const match of line.matchAll(/\\.|`+|\$\$?|\[[1-9]\d*(?:[ \t]*[,，、][ \t]*[1-9]\d*)*\]/g)) {
      const token = match[0], start = match.index;
      if (token[0] === "\\") continue;
      if (inline) {
        if (inline === token) inline = "";
      } else if (token[0] !== "[") {
        if (token !== "$" || opensFormula(text, lineStart + start)) inline = token;
      } else if (isCitation(line, start, start + token.length)) {
        const space = start > from && /[ \t]/.test(line[start - 1]);
        result += line.slice(from, space ? start - 1 : start);
        from = start + token.length;
      }
    }
    result += line.slice(from) + eol;
  }
  return result;
}
