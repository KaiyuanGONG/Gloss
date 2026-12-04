// Presentation mode: speaker cues for every slide, which slide is on screen,
// and which cues the presenter has already said. Pure functions, shared by the
// browser (cue card, tracker, editor) and the server (session file, prompts).
//
// Cues come from the deck in the documents (a PowerPoint's text and speaker
// notes, or a PDF's pages; server/document-formats.mjs and pdf-text.mjs mark
// each slide with a "[第 n 张幻灯片]" or "[第 n 页]" line) or from an outline
// the user writes. A point starting with * or ★ is a key point: one left
// unsaid when the slide is left is pointed out, gently. In a deck, points
// with figures are key points until the user says otherwise.

/**
 * @typedef {{ text: string, key?: boolean }} CuePoint
 * @typedef {{ n: number, title: string, points: CuePoint[], match?: string }} SlideCue
 * @typedef {{ cues?: SlideCue[], source?: string, slide?: number, since?: number, covered?: string[] }} Presentation
 * @typedef {{ missed?: { n: number, count: number, point: string }, jump?: { to: number, from: number, until: number } }} SlideNotice
 */

export const MAX_SLIDES = 300;
export const MAX_POINTS = 12;
/** Points a slide of a deck gets at most; the outline editor allows more. */
const DECK_POINTS = 6;

const clip = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const BULLET = /^\s*(?:[•·▪►●○◦‣⁃]+\s*|[-–—]+\s+|\d{1,2}[.)、]\s+)/;
const STAR = /^\s*[*★]+\s*/;

/** A line of cues as a point: without its bullet; a leading * or ★ makes it a key point. */
export function cuePoint(line) {
  let text = String(line ?? "").replace(BULLET, "");
  const key = STAR.test(text);
  text = clip(text.replace(STAR, "").replace(BULLET, ""), 300);
  if (!text) return null;
  return key ? { text, key: true } : { text };
}

/** Speaker notes come as paragraphs; a long one is cut into its sentences. */
function sentences(line) {
  const text = line.trim();
  if (text.length <= 140) return [text];
  return text.split(/(?<=[。！？；])|(?<=[.!?;])\s+/).map((s) => s.trim()).filter(Boolean);
}

const SLIDE_HEAD = /^\[第 (\d+) 张幻灯片(（隐藏）)?\]$/;
const PAGE_HEAD = /^\[第 (\d+) 页\]$/;
const NOTES = /^备注：/;
const solid = (line) => line.replace(/\s/g, "").length >= 2 && !/^\d{1,3}$/.test(line.trim());

/**
 * The slides of one document's text: a PowerPoint (title, text, speaker
 * notes; hidden slides left out) or a PDF (one slide per page). Other
 * documents have none.
 * @returns {SlideCue[]}
 */
export function deckFromText(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const first = lines.find((line) => SLIDE_HEAD.test(line) || PAGE_HEAD.test(line));
  if (!first) return [];
  const head = SLIDE_HEAD.test(first) ? SLIDE_HEAD : PAGE_HEAD;
  /** @type {{ n: number, hidden: boolean, body: string[], notes: string[], inNotes: boolean }[]} */
  const slides = [];
  for (const line of lines) {
    const hit = line.match(head);
    if (hit) {
      slides.push({ n: Number(hit[1]), hidden: !!hit[2], body: [], notes: [], inNotes: false });
      continue;
    }
    const slide = slides.at(-1);
    if (!slide) continue;
    if (head === SLIDE_HEAD && NOTES.test(line)) {
      slide.inNotes = true;
      const rest = line.replace(NOTES, "");
      if (rest.trim()) slide.notes.push(rest);
      continue;
    }
    (slide.inNotes ? slide.notes : slide.body).push(line);
  }
  return slides
    .filter((slide) => !slide.hidden)
    .slice(0, MAX_SLIDES)
    .map(({ n, body, notes }) => {
      const shown = body.map((line) => line.replace(/\t+/g, " · ").trim()).filter(solid);
      const spoken = notes.flatMap(sentences).map(cuePoint).filter(Boolean);
      const points = (spoken.length ? spoken : shown.slice(1).map(cuePoint).filter(Boolean)).slice(0, DECK_POINTS);
      // Figures are what a presenter must not skip; the user can change this in the editor.
      const starred = points.some((p) => p.key);
      return {
        n,
        title: clip(shown[0] ?? "", 120),
        points: starred ? points : points.map((p) => (/\d/.test(p.text) ? { ...p, key: true } : p)),
        match: shown.join("\n").slice(0, 2000),
      };
    });
}

/**
 * The deck a presentation follows: the newest PowerPoint in the documents,
 * else the newest PDF, read into slides.
 * @param {{ name: string, text: string, addedAt?: number }[]} docs
 * @returns {{ source: string, slides: SlideCue[] }}
 */
export function deckFromDocs(docs = []) {
  const ranked = docs
    .map((doc) => ({ doc, kind: /^\[第 \d+ 张幻灯片/m.test(doc.text ?? "") ? 2 : /^\[第 \d+ 页\]/m.test(doc.text ?? "") ? 1 : 0 }))
    .filter((d) => d.kind)
    .sort((a, b) => b.kind - a.kind || (b.doc.addedAt ?? 0) - (a.doc.addedAt ?? 0));
  for (const { doc } of ranked) {
    const slides = deckFromText(doc.text);
    if (slides.length) return { source: doc.name, slides };
  }
  return { source: "", slides: [] };
}

// --- The outline the user writes -------------------------------------------

const SEP = "[.:：、)\\-–—]?";
// A number ends at a space, a separator or the end of the line ("P2P" is no slide 2).
const AFTER = "(?=\\s|[.:：、)\\-–—]|$)";
const HEADS = [
  new RegExp(`^\\s*#{1,6}\\s*(?:(\\d+)${AFTER})?\\s*${SEP}\\s*(.*)$`),
  new RegExp(`^\\s*第\\s*(\\d+)\\s*(?:页|张)(?:幻灯片)?\\s*${SEP}\\s*(.*)$`),
  new RegExp(`^\\s*(?:slide|page|p\\.?)\\s*(\\d+)${AFTER}\\s*${SEP}\\s*(.*)$`, "i"),
];
/** "# 3 Title", "第 3 页：标题", "Slide 3 - Title", "P3 Title": a slide's first line. */
function headOf(line) {
  for (const pattern of HEADS) {
    const hit = line.match(pattern);
    if (hit) return { n: hit[1] ? Number(hit[1]) : undefined, title: hit[2] ?? "" };
  }
  return null;
}

/**
 * Cues from an outline: slides headed by "# 3 Title" (or "第 3 页", "Slide 3",
 * "P3"), or, without such lines, separated by blank lines with the title
 * first. Points follow, one per line; "* " marks a key point.
 * @returns {SlideCue[]}
 */
export function parseOutline(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const heads = lines.map(headOf);
  /** @type {{ n?: number, title: string, points: CuePoint[] }[]} */
  const slides = [];
  if (heads.some(Boolean)) {
    lines.forEach((line, i) => {
      if (heads[i]) return void slides.push({ n: heads[i].n, title: clip(heads[i].title, 120), points: [] });
      const point = slides.length ? cuePoint(line) : null;
      if (point) slides.at(-1).points.push(point);
    });
  } else {
    let block = [];
    const flush = () => {
      if (block.length) slides.push({ title: clip(block[0].replace(STAR, "").replace(BULLET, ""), 120), points: block.slice(1).map(cuePoint).filter(Boolean) });
      block = [];
    };
    for (const line of lines) {
      if (line.trim()) block.push(line);
      else flush();
    }
    flush();
  }
  return cleanCues(slides);
}

/** Cues as the outline the editor shows: "# 3 Title", then "* key" and "- point" lines. */
export function formatOutline(slides = []) {
  return slides
    .map((s) => [`# ${s.n}${s.title ? ` ${s.title}` : ""}`, ...s.points.map((p) => `${p.key ? "*" : "-"} ${p.text}`)].join("\n"))
    .join("\n\n");
}

/**
 * Cues from anywhere (the editor, the session file), in a safe shape: numbered
 * once each, in slide order, with a limited number of points.
 * @returns {SlideCue[]}
 */
export function cleanCues(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const s of list.slice(0, MAX_SLIDES)) {
    if (!s || typeof s !== "object") continue;
    let n = Number.isInteger(s.n) && s.n > 0 && s.n < 10_000 ? s.n : (out.at(-1)?.n ?? 0) + 1;
    while (seen.has(n)) n++;
    seen.add(n);
    const points = (Array.isArray(s.points) ? s.points : [])
      .map((p) => {
        if (typeof p === "string") return cuePoint(p);
        const text = clip(p?.text, 300);
        return text ? (p.key === true ? { text, key: true } : { text }) : null;
      })
      .filter(Boolean)
      .slice(0, MAX_POINTS);
    out.push({ n, title: clip(s.title, 120), points, ...(typeof s.match === "string" && s.match.trim() ? { match: s.match.slice(0, 2000) } : {}) });
  }
  return out.sort((a, b) => a.n - b.n);
}

/** The presentation state of a meeting, as the session file keeps it. */
export function cleanPresentation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out = {};
  if (Array.isArray(value.cues)) out.cues = cleanCues(value.cues);
  if (typeof value.source === "string" && value.source.trim()) out.source = clip(value.source, 200);
  if (Number.isInteger(value.slide) && value.slide > 0 && value.slide < 10_000) out.slide = value.slide;
  if (Number.isFinite(value.since)) out.since = value.since;
  if (Array.isArray(value.covered))
    out.covered = [...new Set(value.covered.filter((x) => typeof x === "string").map((x) => x.slice(0, 340)))].slice(-2000);
  return Object.keys(out).length ? out : undefined;
}

/** The slide a question is about, sent with it: number, place in the deck, title and points. */
export function cleanSlide(value) {
  if (!value || typeof value !== "object" || !Number.isInteger(value.n)) return null;
  const [cue] = cleanCues([value]);
  if (!cue) return null;
  const total = Number.isInteger(value.total) && value.total > 0 ? Math.min(value.total, MAX_SLIDES) : undefined;
  return { n: cue.n, ...(total ? { total } : {}), title: cue.title, points: cue.points };
}

// --- Following the talk ------------------------------------------------------

const STOP = new Set(
  ("the a an and or of to in on for with is are be was were we our you your this that it its as at by from will can have has had " +
    "not but so if then than more most all about into over also they their there here what which who how why when where do does did " +
    "i me my us just very le la les de des du et en un une pour sur avec dans est sont nous vous ce cette ces au aux par pas plus que qui " +
    "我们 你们 他们 这个 那个 一个 就是 然后 因为 所以 可以 没有 什么 这些 那些 的是 是一 一下 我们的 也是")
    .split(" "),
);
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const CJK_RUNS = /[぀-ヿ㐀-鿿가-힯]+|[^぀-ヿ㐀-鿿가-힯]+/g;

/**
 * The words of a text that tell it apart: numbers (without thousands
 * separators or %), words of two letters or more (no stop words, plural s
 * dropped), and pairs of characters in Chinese, Japanese and Korean.
 * @returns {Set<string>}
 */
export function cueTokens(text) {
  const out = new Set();
  const word = (w) => {
    if (w.length < 2 || STOP.has(w)) return;
    out.add(w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  };
  const lower = String(text ?? "").normalize("NFKC").toLowerCase();
  for (const [token] of lower.matchAll(/\d+(?:[.,]\d+)*%?|[\p{L}\p{M}]+/gu)) {
    if (/^\d/.test(token)) {
      const number = token.replace(/%$/, "");
      out.add(/^\d{1,3}(,\d{3})+$/.test(number) ? number.replace(/,/g, "") : number);
      continue;
    }
    if (!CJK.test(token)) {
      word(token);
      continue;
    }
    for (const run of token.match(CJK_RUNS) ?? []) {
      if (!CJK.test(run)) word(run);
      else for (let i = 0; i + 1 < run.length; i++) if (!STOP.has(run.slice(i, i + 2))) out.add(run.slice(i, i + 2));
    }
  }
  return out;
}

/**
 * The slide a screen shows, by its text: the slide most of whose words are
 * on the screen. Ties (a presenter view shows the next slide too) go to the
 * current slide, else to the earliest one.
 * @param {SlideCue[]} slides
 * @param {string} text what was read off the screen
 * @param {number} [current]
 * @returns {{ n: number, score: number } | null}
 */
export function matchSlide(slides, text, current) {
  const screen = cueTokens(text);
  if (screen.size < 3) return null;
  const scored = [];
  for (const slide of slides) {
    const own = cueTokens(slide.match ?? [slide.title, ...slide.points.map((p) => p.text)].join("\n"));
    if (own.size < 2) continue;
    let hit = 0;
    for (const token of own) if (screen.has(token)) hit++;
    const share = hit / own.size;
    if (hit < 2 || share < 0.5) continue;
    scored.push({ n: slide.n, score: 0.7 * share + (0.3 * 2 * hit) / (own.size + screen.size) });
  }
  if (!scored.length) return null;
  const best = Math.max(...scored.map((s) => s.score));
  const ties = scored.filter((s) => best - s.score <= 0.03);
  const pick = ties.find((s) => s.n === current) ?? ties.reduce((a, b) => (b.n < a.n ? b : a));
  return { n: pick.n, score: Math.round(pick.score * 1000) / 1000 };
}

/** How a said point is remembered: the slide and the point's words. */
export const coverKey = (n, point) => `${n}|${point.text}`;

/**
 * Whether what was said covers a point: most of its words, and one of its
 * figures when it has any.
 * @param {CuePoint} point
 * @param {Set<string>} spoken tokens of what the presenter said (cueTokens)
 */
export function pointCovered(point, spoken) {
  const own = [...cueTokens(point.text)];
  if (!own.length) return false;
  const figures = own.filter((t) => /^\d/.test(t));
  if (figures.length && !figures.some((t) => spoken.has(t))) return false;
  const hit = own.filter((t) => spoken.has(t)).length;
  return hit >= Math.min(2, own.length) && hit / own.length >= (own.length <= 4 ? 0.5 : 0.4);
}

/** The points of a slide that what was said covers and that were not marked yet. */
export function newlyCovered(slide, spokenText, covered = new Set()) {
  const spoken = cueTokens(spokenText);
  if (!spoken.size || !slide) return [];
  return slide.points.filter((p) => !covered.has(coverKey(slide.n, p)) && pointCovered(p, spoken)).map((p) => coverKey(slide.n, p));
}

/**
 * What to point out when the talk moves on from slide `from` to slide `to`:
 * key points of the slide left behind that were not said, and slides jumped
 * over. Going back, or to the next slide with everything said, is nothing.
 * @param {SlideCue[]} slides
 * @param {Set<string>} covered
 * @returns {SlideNotice | null}
 */
export function slideTransition(slides, from, to, covered = new Set()) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from) return null;
  /** @type {SlideNotice} */
  const notice = {};
  const left = slides.find((s) => s.n === from);
  const unsaid = left ? left.points.filter((p) => p.key && !covered.has(coverKey(left.n, p))) : [];
  if (unsaid.length) notice.missed = { n: from, count: unsaid.length, point: unsaid[0].text };
  const skipped = slides.filter((s) => s.n > from && s.n < to);
  if (skipped.length) notice.jump = { to, from: skipped[0].n, until: skipped.at(-1).n };
  return notice.missed || notice.jump ? notice : null;
}

/** The notice in words, one line per part. */
export function noticeLines(notice, ui = "zh") {
  if (!notice) return [];
  const en = ui === "en";
  const lines = [];
  if (notice.jump) {
    const { to, from, until } = notice.jump;
    const range = from === until ? `${from}` : `${from}–${until}`;
    lines.push(en ? `Jumped to slide ${to} (skipped ${range})` : `已跳至第 ${to} 页（略过第 ${range} 页）`);
  }
  if (notice.missed) {
    const { n, count, point } = notice.missed;
    lines.push(en ? `${count} key point${count > 1 ? "s" : ""} left on slide ${n}: ${point}` : `第 ${n} 页还有 ${count} 个重点未提：${point}`);
  }
  return lines;
}
