// Screens read by local OCR: turning text lines into rows a model (or a
// person) can read, and deciding whether the text is enough or the screenshot
// itself must go to the screen model (charts, diagrams, photos).

import { CJK_CHAR } from "./languages.mjs";

/** Size of the colorfulness grid sent with each screenshot (image.ts). */
export const COLOR_W = 64;
export const COLOR_H = 36;

/**
 * @typedef {{ t: string, x: number, y: number, w: number, h: number }} OcrLine
 * @typedef {{ y: number, h: number, cells: OcrLine[] }} OcrRow
 */

const cjkCount = (s) => [...s].filter((c) => CJK_CHAR.test(c)).length;
const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / Math.min(a.w * a.h, b.w * b.h || 1) : 0;
};

// Chinese and Japanese typically write without spaces. Korean uses spaces
// between words, so Hangul must not be joined like individual Han characters.
const WIDE =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー\\u3000-\\u303f\\uff01-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";
const BETWEEN_WIDE = new RegExp(`(?<=[${WIDE}]) +(?=[${WIDE}])`, "gu");
const WIDE_DIGIT = new RegExp(`(?<=[${WIDE}]) +(?=\\d)|(?<=\\d) +(?=[${WIDE}])`, "gu");

/**
 * CJK OCR puts a space between every character ("预 算 上 限 1 9 万"):
 * remove them, and turn full-width digits and signs into normal ones.
 */
export function tidyCjk(text) {
  return text
    .replace(BETWEEN_WIDE, "")
    .replace(WIDE_DIGIT, "")
    .replace(/\b\d(?: +\d)+\b/g, (digits) => digits.replaceAll(" ", ""))
    .replace(/[０-９Ａ-Ｚａ-ｚ．％]/g, (c) => c.normalize("NFKC"))
    .trim();
}

/**
 * Lines from the meeting-language engine, with Chinese/Japanese/Korean lines
 * from a CJK engine replacing what the first one misread there.
 * @param {OcrLine[]} primary
 * @param {OcrLine[]} secondary
 */
export function mergeOcr(primary, secondary = []) {
  // Mostly CJK: a checkbox read as "囗" does not make an English line Chinese.
  const cjk = secondary
    .filter((l) => {
      const n = cjkCount(l.t);
      return n >= 2 && n >= l.t.replace(/[\s\p{P}]/gu, "").length * 0.3;
    })
    .map((l) => ({ ...l, t: tidyCjk(l.t) }));
  return [
    ...primary.filter((p) => !cjk.some((c) => overlap(p, c) > 0.3)),
    ...cjk,
  ];
}

/**
 * Lines grouped into rows top to bottom (a table row is one row), cells left
 * to right.
 * @param {OcrLine[]} lines
 * @returns {OcrRow[]}
 */
export function ocrRows(lines) {
  /** @type {OcrRow[]} */
  const rows = [];
  for (const line of [...lines].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const mid = line.y + line.h / 2;
    const row = rows.find(
      (r) => Math.abs(r.y + r.h / 2 - mid) < Math.max(r.h, line.h) * 0.6,
    );
    if (row) {
      row.cells.push(line);
      const top = Math.min(row.y, line.y);
      row.h = Math.max(row.y + row.h, line.y + line.h) - top;
      row.y = top;
    } else rows.push({ y: line.y, h: line.h, cells: [line] });
  }
  for (const row of rows) row.cells.sort((a, b) => a.x - b.x);
  return rows.sort((a, b) => a.y - b.y);
}

// A CJK meeting can use its native OCR engine directly, without mergeOcr.
// Clean one cell at a time to retain the separation between table columns.
const rowText = (row) => row.cells.map(({ t }) => CJK_CHAR.test(t) ? tidyCjk(t) : t.trim()).join(" | ");

/** Plain text of a screen, one row per line. */
export function ocrText(rows) {
  return rows.map(rowText).join("\n");
}

/** Rows with position and size, for the screen model. */
export function ocrPrompt(rows, height) {
  return rows
    .map((r) => {
      const y = Math.round((r.y / height) * 100);
      const h = Math.max(1, Math.round((r.h / height) * 1000) / 10);
      return `[y${y}% h${h}] ${rowText(r)}`;
    })
    .join("\n");
}

const NUMERIC = /^[\s$€£¥%+\-–.,:/0-9kKmMbB]+$/;

const CELLS = COLOR_W * COLOR_H;

/**
 * Share of the screen that is colorful but not text, ignoring full-width
 * bands (title bars) and a colored background: charts, diagrams, photos.
 * @param {Uint8Array | number[]} colors COLOR_W × COLOR_H chroma values, then
 *   (optionally) as many hue values (0-35)
 */
export function colorfulShare(colors, lines, width, height) {
  if (!colors || (colors.length !== CELLS && colors.length !== CELLS * 2)) return 0;
  // The most common hue of the colorful cells is a background when it
  // covers a large part of the screen.
  let background = -1;
  if (colors.length === CELLS * 2) {
    const counts = new Array(36).fill(0);
    for (let i = 0; i < CELLS; i++) if (colors[i] > 64) counts[colors[CELLS + i]]++;
    const top = counts.indexOf(Math.max(...counts));
    if (counts[top] > CELLS * 0.3) background = top;
  }
  const isBackground = (i) =>
    background >= 0 && Math.min(Math.abs(colors[CELLS + i] - background), 36 - Math.abs(colors[CELLS + i] - background)) <= 1;
  const text = new Uint8Array(COLOR_W * COLOR_H);
  for (const l of lines) {
    const x1 = Math.max(0, Math.floor((l.x / width) * COLOR_W) - 1);
    const x2 = Math.min(COLOR_W - 1, Math.ceil(((l.x + l.w) / width) * COLOR_W));
    const y1 = Math.max(0, Math.floor((l.y / height) * COLOR_H) - 1);
    const y2 = Math.min(COLOR_H - 1, Math.ceil(((l.y + l.h) / height) * COLOR_H));
    for (let y = y1; y <= y2; y++)
      for (let x = x1; x <= x2; x++) text[y * COLOR_W + x] = 1;
  }
  let colorful = 0;
  for (let y = 0; y < COLOR_H; y++) {
    let inRow = 0;
    for (let x = 0; x < COLOR_W; x++) if (colors[y * COLOR_W + x] > 64) inRow++;
    // A colored band across the screen (a title bar); with a colored
    // background, other hues on it are what counts instead.
    if (background < 0 && inRow > COLOR_W * 0.85) continue;
    for (let x = 0; x < COLOR_W; x++) {
      const i = y * COLOR_W + x;
      if (colors[i] > 64 && !text[i] && !isBackground(i)) colorful++;
    }
  }
  return colorful / CELLS;
}

/**
 * Whether the OCR text is enough for this screen ("text"), or the screenshot
 * must be seen ("image"); "local" keeps everything on this computer.
 * @param {{ lines: OcrLine[], width: number, height: number, colors?: Uint8Array | number[], mode: "smart" | "image" | "local" }} input
 * @returns {{ route: "text" | "image" | "local", reason: string }}
 */
export function screenRoute({ lines, width, height, colors, mode }) {
  if (mode === "local") return { route: "local", reason: "只在本机识别" };
  if (mode === "image") return { route: "image", reason: "设置为总是发截图" };
  const chars = lines.reduce((n, l) => n + l.t.replace(/\s/g, "").length, 0);
  if (chars < 20) return { route: "image", reason: "画面里文字很少" };
  const share = colorfulShare(colors, lines, width, height);
  if (share > 0.02) return { route: "image", reason: "画面里有图表或图片" };
  // Axis labels and data labels: short numbers standing alone in their row.
  const lone = ocrRows(lines).filter(
    (r) => r.cells.length === 1 && r.cells[0].t.length <= 8 && NUMERIC.test(r.cells[0].t),
  ).length;
  if (lone >= 5) return { route: "image", reason: "画面像是图表" };
  return { route: "text", reason: "文字为主" };
}

/**
 * A screen card from the text alone, without any model: the biggest line near
 * the top is the title, the other rows are the points.
 * @returns {string} in the TITLE / SUMMARY / bullet format of screen-format.mjs
 */
export function localScreen(rows, height) {
  if (!rows.length) return "SKIP";
  const top = rows.filter((r) => r.y < height * 0.35);
  const title = (top.length ? top : rows).reduce((a, b) => (b.h > a.h ? b : a));
  const rest = rows
    .filter((r) => r !== title)
    .map((r) => rowText(r).replace(/^[·•●▪■□☐◦*\-–]\s*/u, ""))
    .filter((t) => t.length > 1);
  return [
    `TITLE: ${rowText(title).slice(0, 80)}`,
    "SUMMARY: 本机识别的文字（未发送给模型）",
    ...rest.slice(0, 12).map((t) => `- ${t}`),
  ].join("\n");
}
