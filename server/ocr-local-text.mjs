// Plain helpers for on-device OCR (server/ocr-local.mjs): the recognizer's
// character list from the model's YAML, and recognized boxes put back in
// reading order. No model, no worker: tested directly.

/**
 * The `character_dict` list of a PaddleOCR recognition model's inference.yml,
 * one entry per character, in order. Reads the YAML the exporter writes: one
 * item per line, single- or double-quoted where needed, plain otherwise.
 * @param {string} yml
 * @returns {string[]}
 */
export function parseCharacterDict(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*character_dict:\s*$/.test(line));
  if (start < 0) throw new Error("识别模型缺少字表。");
  const indent = lines[start + 1]?.match(/^(\s*)- /)?.[1];
  if (indent === undefined) throw new Error("识别模型缺少字表。");
  const dict = [];
  for (let i = start + 1; i < lines.length; i++) {
    const item = lines[i].match(/^(\s*)- (.*)$/);
    if (!item || item[1] !== indent) break;
    dict.push(scalar(item[2]));
  }
  return dict;
}

function scalar(raw) {
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))
    return JSON.parse(raw.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1"));
  return raw;
}

/**
 * @typedef {{ text: string, box: { x: number, y: number, width: number, height: number } }} OcrBox
 */

const overlap = (a, b) => {
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return Math.max(0, bottom - top) / Math.max(1, Math.min(a.height, b.height));
};

/**
 * Text lines in reading order. Boxes that sit side by side make one line,
 * left to right, joined by a space; lines run top to bottom. A row is followed
 * from box to box, so a slightly skewed scan keeps the cells of a table row
 * together even when its last cell is higher than its first.
 * @param {OcrBox[]} boxes
 * @returns {string[]}
 */
export function readingOrder(boxes) {
  const items = boxes
    .filter((b) => b && typeof b.text === "string" && b.text.trim() && b.box)
    .sort((a, b) => a.box.x - b.box.x);
  /** @type {OcrBox[][]} */
  const lines = [];
  for (const item of items) {
    let best = null;
    let bestScore = 0;
    for (const line of lines) {
      const last = line[line.length - 1];
      // Mostly to the right of the line's last box, and level with it.
      if (item.box.x < last.box.x + last.box.width * 0.6) continue;
      const score = overlap(last.box, item.box);
      if (score >= 0.5 && score > bestScore) {
        best = line;
        bestScore = score;
      }
    }
    if (best) best.push(item);
    else lines.push([item]);
  }
  const middle = (line) => line.reduce((sum, b) => sum + b.box.y + b.box.height / 2, 0) / line.length;
  return lines
    .map((line) => ({ y: middle(line), text: line.map((b) => b.text.trim()).join(" ") }))
    .sort((a, b) => a.y - b.y)
    .map((line) => line.text);
}
