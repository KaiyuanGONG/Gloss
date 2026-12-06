// The text of PowerPoint (.pptx), Excel (.xlsx) and web pages (.html), and of
// plain text in UTF-8 or GB18030. Office files are zip archives of XML; their
// text is read straight from the XML, so no Office or LibreOffice is needed.
import JSZip from "jszip";

/** Excel: sheets, rows per sheet and cells in all, before the rest is left out. */
export const XLSX_LIMITS = { sheets: 20, rows: 2000, cells: 100_000 };
/** No XML part of an Office file is read past this size once unpacked. */
const PART_LIMIT = 64 * 1024 * 1024;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Character references and the common named entities, as text. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ref) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ref] ?? HTML_ENTITIES[ref] ?? whole;
  });
}
// Named entities that turn up in ordinary web pages.
const HTML_ENTITIES = {
  copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’",
  ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•", times: "×", divide: "÷",
  euro: "€", pound: "£", yen: "¥", cent: "¢", deg: "°", plusmn: "±", sect: "§", para: "¶", ensp: " ",
  emsp: " ", thinsp: " ", larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", hearts: "♥",
};

/** Plain text: UTF-8 (with or without a byte order mark), else GB18030. */
export function decodeText(buffer) {
  const text = new TextDecoder("utf-8").decode(buffer);
  return text.includes("�") ? new TextDecoder("gb18030").decode(buffer) : text;
}

async function openZip(buffer, kind) {
  try {
    return await JSZip.loadAsync(buffer);
  } catch {
    throw new Error(kind === "pptx" ? "这个 PPTX 文件打不开，可能已损坏或加了密码。" : "这个 XLSX 文件打不开，可能已损坏或加了密码。");
  }
}

/** One part of the archive as text, or "" when it is not there. */
async function part(zip, name) {
  const file = zip.file(name);
  if (!file) return "";
  const size = file._data?.uncompressedSize;
  if (typeof size === "number" && size > PART_LIMIT) throw new Error("文件里有一部分太大，无法读取。");
  return file.async("string");
}

/** Relationship id → target path, resolved against the part the rels belong to. */
async function relationships(zip, owner) {
  const dir = owner.includes("/") ? owner.slice(0, owner.lastIndexOf("/")) : "";
  const rels = await part(zip, `${dir ? `${dir}/` : ""}_rels/${owner.slice(owner.lastIndexOf("/") + 1)}.rels`);
  const map = new Map();
  for (const tag of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(tag, "Id");
    const target = attr(tag, "Target");
    if (!id || !target || attr(tag, "TargetMode") === "External") continue;
    map.set(id, { target: resolvePath(dir, target), type: attr(tag, "Type") ?? "" });
  }
  return map;
}
function resolvePath(dir, target) {
  const parts = (target.startsWith("/") ? target.slice(1) : `${dir}/${target}`).split("/");
  const out = [];
  for (const piece of parts) {
    if (!piece || piece === ".") continue;
    if (piece === "..") out.pop();
    else out.push(piece);
  }
  return out.join("/");
}
const attr = (tag, name) => {
  const hit = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return hit ? decodeEntities(hit[1]) : undefined;
};

// --- PowerPoint --------------------------------------------------------------

/** Text runs of one DrawingML paragraph; breaks and tabs kept. */
function paragraphText(xml) {
  let out = "";
  for (const hit of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<a:tab\b[^>]*\/>/g)) {
    if (hit[1] !== undefined) out += decodeEntities(hit[1]);
    else out += hit[0].startsWith("<a:br") ? "\n" : "\t";
  }
  return out;
}
/** Paragraphs of a shape tree, tables as tab-separated rows. */
function shapeText(xml) {
  const lines = [];
  const tables = [];
  const rest = xml.replace(/<a:tbl>[\s\S]*?<\/a:tbl>/g, (table) => {
    tables.push(
      (table.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) ?? []).map((row) =>
        (row.match(/<a:tc\b[\s\S]*?<\/a:tc>/g) ?? [])
          .map((cell) => (cell.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? []).map(paragraphText).join(" ").trim())
          .join("\t")
          .replace(/\t+$/, ""),
      ),
    );
    return `<gloss:table n="${tables.length - 1}"/>`;
  });
  for (const piece of rest.match(/<a:p\b[\s\S]*?<\/a:p>|<gloss:table n="\d+"\/>/g) ?? []) {
    const table = piece.match(/^<gloss:table n="(\d+)"\/>$/);
    if (table) lines.push(...tables[Number(table[1])].filter((row) => row.trim()));
    else {
      const text = paragraphText(piece).replace(/[  ]+$/g, "");
      if (text.trim()) lines.push(text);
    }
  }
  return lines;
}
/** The text a notes page holds in its body placeholder (not the slide image or number). */
function notesText(xml) {
  const lines = [];
  for (const shape of xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? []) {
    if (!/<p:ph\b[^>]*\stype="body"/.test(shape)) continue;
    lines.push(...shapeText(shape));
  }
  return lines;
}

/**
 * The slides in show order, each with its text and speaker notes.
 * @param {Buffer | Uint8Array} buffer
 * @returns {Promise<{ content: string, slides: number }>}
 */
export async function pptxText(buffer) {
  const zip = await openZip(buffer, "pptx");
  const presentation = await part(zip, "ppt/presentation.xml");
  if (!presentation) throw new Error("这个 PPTX 文件打不开，可能已损坏或加了密码。");
  const rels = await relationships(zip, "ppt/presentation.xml");
  const ids = (presentation.match(/<p:sldId\b[^>]*>/g) ?? []).map((tag) => attr(tag, "r:id")).filter(Boolean);
  const blocks = [];
  let n = 0;
  for (const id of ids) {
    const slide = rels.get(id)?.target;
    if (!slide) continue;
    const xml = await part(zip, slide);
    if (!xml) continue;
    n++;
    const hidden = /<p:sld\b[^>]*\sshow="0"/.test(xml);
    const lines = shapeText(xml.replace(/<p:extLst>[\s\S]*?<\/p:extLst>/g, ""));
    const slideRels = await relationships(zip, slide);
    const notesPart = [...slideRels.values()].find((r) => r.type.endsWith("/notesSlide"))?.target;
    const notes = notesPart ? notesText(await part(zip, notesPart)) : [];
    const head = `[第 ${n} 张幻灯片${hidden ? "（隐藏）" : ""}]`;
    blocks.push([head, ...lines, ...(notes.length ? [`备注：${notes.join("\n")}`] : [])].join("\n"));
  }
  if (!n) throw new Error("这个 PPTX 文件里没有幻灯片。");
  return { content: blocks.join("\n\n"), slides: n };
}

// --- Excel ----------------------------------------------------------------

/** "AB12" → 27 (0-based column). */
function columnIndex(ref) {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
// Built-in number formats that show a date or time.
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
function isDateFormat(code) {
  // Quoted text and colour or condition brackets say nothing about dates.
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[ymdhs]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}
/** Excel serial date → "2026-12-02" (or with the time when it has one). */
export function excelDate(serial, date1904 = false) {
  if (!Number.isFinite(serial)) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86_400_000);
  const day = new Date(epoch + ms);
  if (Number.isNaN(day.getTime())) return null;
  const iso = day.toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}
/** A number as Excel would show it in a plain cell: no floating-point noise. */
const plainNumber = (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : raw;
};

/**
 * Every sheet's cells, row by row, as tab-separated lines. Very large sheets
 * are cut short; `cut` says how many rows were left out.
 * @param {Buffer | Uint8Array} buffer
 * @returns {Promise<{ content: string, sheets: number, cut: number, skippedSheets: string[] }>}
 */
export async function xlsxText(buffer) {
  const zip = await openZip(buffer, "xlsx");
  const workbook = await part(zip, "xl/workbook.xml");
  if (!workbook) throw new Error("这个 XLSX 文件打不开，可能已损坏或加了密码。");
  const date1904 = /<workbookPr\b[^>]*\sdate1904="(?:1|true)"/.test(workbook);
  const rels = await relationships(zip, "xl/workbook.xml");

  // Shared strings: rich text runs joined, phonetic guides left out.
  const shared = ((await part(zip, "xl/sharedStrings.xml")).match(/<si\b[\s\S]*?<\/si>/g) ?? []).map((si) =>
    decodeEntities((si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")),
  );
  // Which cell styles show dates.
  const styles = await part(zip, "xl/styles.xml");
  const custom = new Map((styles.match(/<numFmt\b[^>]*>/g) ?? []).map((tag) => [Number(attr(tag, "numFmtId")), attr(tag, "formatCode") ?? ""]));
  const xfs = styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? "";
  const dateStyle = (xfs.match(/<xf\b[^>]*?(?:\/>|>)/g) ?? []).map((tag) => {
    const id = Number(attr(tag, "numFmtId") ?? 0);
    return DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)));
  });

  const blocks = [];
  let cells = 0;
  const skippedSheets = [];
  let cut = 0;
  let sheets = 0;
  for (const tag of workbook.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = attr(tag, "name") ?? `Sheet${sheets + skippedSheets.length + 1}`;
    const target = rels.get(attr(tag, "r:id") ?? "")?.target;
    if (!target) continue;
    if (sheets >= XLSX_LIMITS.sheets) {
      skippedSheets.push(name);
      continue;
    }
    const xml = await part(zip, target);
    if (!xml) continue;
    sheets++;
    const hidden = /\sstate="(?:hidden|veryHidden)"/.test(tag);
    const lines = [];
    // An empty row is self-closing: matched first, so it never swallows the next one.
    const rows = xml.match(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g) ?? [];
    for (const row of rows) {
      if (lines.length >= XLSX_LIMITS.rows || cells >= XLSX_LIMITS.cells) {
        cut++;
        continue;
      }
      const values = [];
      for (const cell of row.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) ?? []) {
        const open = cell.match(/^<c\b[^>]*>/)[0];
        const ref = attr(open, "r");
        const type = attr(open, "t") ?? "n";
        const raw = cell.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value = "";
        if (type === "s") value = shared[Number(raw)] ?? "";
        else if (type === "inlineStr")
          value = decodeEntities((cell.match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join(""));
        else if (type === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : "";
        else if (raw !== undefined) {
          const text = decodeEntities(raw);
          const style = Number(attr(open, "s") ?? 0);
          value = type === "n" && dateStyle[style] ? excelDate(Number(text), date1904) ?? text : type === "n" ? plainNumber(text) : text;
        }
        value = value.replace(/[\r\n\t]+/g, " ").trim();
        if (!value) continue;
        const at = ref ? columnIndex(ref) : values.length;
        while (values.length < at) values.push("");
        values[at] = value;
        cells++;
      }
      if (values.some(Boolean)) lines.push(values.join("\t").replace(/\t+$/, ""));
    }
    blocks.push([`[工作表：${name}${hidden ? "（隐藏）" : ""}]`, ...lines].join("\n"));
  }
  if (!sheets) throw new Error("这个 XLSX 文件里没有工作表。");
  return { content: blocks.join("\n\n"), sheets, cut, skippedSheets };
}

// --- Web pages ---------------------------------------------------------------

const BLOCK = /<\/?(?:address|article|aside|blockquote|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|thead|tfoot|tr|ul|caption)\b[^>]*>/gi;

/** The charset a page declares in its <meta>, if any. */
function declaredCharset(head) {
  return head.match(/<meta\b[^>]*charset\s*=\s*["']?\s*([\w-]+)/i)?.[1]?.toLowerCase();
}

/**
 * What a reader sees of a web page: its title and visible text, line by line.
 * Scripts, styles and markup are left out; table cells are tab-separated.
 * @param {Buffer | Uint8Array} buffer
 */
export function htmlText(buffer) {
  let source = new TextDecoder("utf-8").decode(buffer);
  const charset = declaredCharset(source.slice(0, 4096));
  if (charset && !/^utf-?8$/.test(charset) && source.includes("�")) {
    try {
      source = new TextDecoder(charset).decode(buffer);
    } catch {
      source = new TextDecoder("gb18030").decode(buffer);
    }
  } else if (source.includes("�")) source = new TextDecoder("gb18030").decode(buffer);

  const title = decodeEntities(source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|math|head|title|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, "\t")
    .replace(BLOCK, "\n")
    .replace(/<[^>]+>/g, "");
  // One line per block of text; blank lines from the markup are dropped.
  const text = decodeEntities(body)
    .split("\n")
    .map((line) => line.replace(/[  \f\v\r]+/g, " ").replace(/ ?\t ?/g, "\t").replace(/\t+$/, "").trim())
    .filter(Boolean)
    .join("\n");
  return title && !text.startsWith(title) ? `${title}\n\n${text}` : text;
}

/** Separate fully omitted sheets from rows omitted inside the imported sheets. */
export function spreadsheetNotice({ cut, skippedSheets }, english = false) {
  const notes = [];
  if (skippedSheets.length) {
    const names = skippedSheets.join(english ? ", " : "、");
    notes.push(english ? `Skipped ${skippedSheets.length} worksheet(s): ${names}.` : `已略过 ${skippedSheets.length} 张工作表：${names}。`);
  }
  if (cut) {
    const rows = XLSX_LIMITS.rows.toLocaleString("en-US");
    notes.push(english ? `Skipped ${cut.toLocaleString("en-US")} rows in the imported worksheets.` : `每张工作表最多收入 ${rows} 行，有 ${cut.toLocaleString("en-US")} 行没有收入。`);
  }
  return notes.join(english ? " " : "");
}
