// Scanned PDF pages: pdf.js reads the text layer, local OCR reads the rest.
// OCR is mocked here; the real Windows engine is tested at the end, on
// Windows only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  OCR_PAGE_LIMIT,
  extractPdf,
  pdfPages,
  scanLanguages,
} from "../server/pdf-text.mjs";
const dir = mkdtempSync(path.join(tmpdir(), "gloss-ocr-pdf-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");

const {
  ocrLanguages,
  ocrSupported,
  readPdfText,
  recognizePdfPages,
  stopOcr,
} = await import("../server/ocr.mjs");

test.after(() => {
  stopOcr();
  rmSync(dir, { recursive: true, force: true });
});

// --- A tiny PDF writer: text pages, empty pages and pages that are one image ---

// 5×7 letters for the image pages, so a "scan" has real letter shapes.
const FONT = {
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};

/** Black letters on white, `cell` pixels per dot, as 8-bit gray. */
function letterImage(text, cell = 10) {
  const margin = 4 * cell;
  const width = margin * 2 + text.length * 6 * cell;
  const height = margin * 2 + 7 * cell;
  const pixels = new Uint8Array(width * height).fill(255);
  [...text].forEach((ch, k) => {
    FONT[ch].forEach((row, y) =>
      [...row].forEach((dot, x) => {
        if (dot !== "#") return;
        for (let dy = 0; dy < cell; dy++)
          for (let dx = 0; dx < cell; dx++)
            pixels[(margin + y * cell + dy) * width + margin + (k * 6 + x) * cell + dx] = 0;
      }),
    );
  });
  return { width, height, hex: Buffer.from(pixels).toString("hex") };
}

/**
 * @param {({ text: string, size?: number } | { image: string } | null)[]} pages
 *   text drawn in Helvetica, a picture of letters, or nothing
 */
function makePdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const catalog = add(null);
  const tree = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = pages.map((page) => {
    let resources = "<< >>";
    let ops = "";
    if (page && "text" in page) {
      const size = page.size ?? 14;
      resources = `<< /Font << /F1 ${font} 0 R >> >>`;
      ops = page.text
        .split("\n")
        .map((line, i) => `BT /F1 ${size} Tf 72 ${720 - i * size * 1.4} Td (${line}) Tj ET`)
        .join("\n");
    } else if (page && "image" in page) {
      const img = letterImage(page.image);
      const image = add(
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${img.hex.length + 1} >>\nstream\n${img.hex}>\nendstream`,
      );
      resources = `<< /XObject << /Im1 ${image} 0 R >> >>`;
      const w = 468;
      const h = Math.round((w * img.height) / img.width);
      ops = `q ${w} 0 0 ${h} 72 ${700 - h} cm /Im1 Do Q`;
    }
    const contents = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contents} 0 R >>`,
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const REPORT = "Quarterly revenue grew twelve percent across all regions.";
const PLAN = "Next quarter we open the Singapore office and hire two engineers.";
const mixed = () => makePdf([{ text: REPORT }, { image: "HELLO WORLD" }, { text: PLAN }]);

/** An OCR stand-in that records what it was asked. */
function fakeOcr(read = (page) => `Scanned text of page ${page}, read by OCR.`) {
  const calls = [];
  const ocr = async (buffer, options) => {
    calls.push({ bytes: buffer.length, ...options });
    return { lang: "en-US", pages: options.pages.map((page) => ({ page, text: read(page) })) };
  };
  return { ocr, calls };
}

// --- pdf.js text layer ---

test("Each page's text layer is read separately; a picture of text has none", async () => {
  const pages = await pdfPages(mixed());
  assert.equal(pages.length, 3);
  assert.match(pages[0].text, /Quarterly revenue/);
  assert.equal(pages[1].text.trim(), "");
  assert.match(pages[2].text, /Singapore office/);
});

// --- Merging OCR back in ---

test("Scanned pages go to OCR and come back in their place", async () => {
  const { ocr, calls } = fakeOcr();
  const pdf = await extractPdf(mixed(), { ocr, langs: { meetingLang: "en", targetLang: "zh" } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].pages, [2], "only the page without text is read");
  assert.equal(calls[0].maxPages, OCR_PAGE_LIMIT);
  assert.deepEqual(calls[0].lang, ["en"], "the text pages show the script: Latin, the meeting language");
  assert.deepEqual(pdf.scannedPages, [2]);
  assert.deepEqual(pdf.ocrPages, [2]);
  assert.equal(pdf.ocrRan, true);
  assert.equal(pdf.pageCount, 3);
  const order = ["[第 1 页]", REPORT, "[第 2 页]", "Scanned text of page 2", "[第 3 页]", PLAN].map((s) =>
    pdf.content.indexOf(s),
  );
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), pdf.content);
});

test("A page with a little text (a page number, a logo) still counts as scanned", async () => {
  const { ocr, calls } = fakeOcr();
  const pdf = await extractPdf(makePdf([{ text: REPORT }, { text: "Page 2 of 3" }]), { ocr });
  assert.deepEqual(calls[0].pages, [2]);
  assert.deepEqual(pdf.ocrPages, [2]);
  assert.match(pdf.content, /\[第 2 页\]\nScanned text of page 2/);
});

test("OCR that finds no more than the text layer leaves the page as it was", async () => {
  const { ocr } = fakeOcr((page) => (page === 2 ? "Pg 2" : ""));
  const pdf = await extractPdf(makePdf([{ text: REPORT }, { text: "Page 2 of 3" }, null]), { ocr });
  assert.deepEqual(pdf.scannedPages, [2, 3]);
  assert.deepEqual(pdf.ocrPages, []);
  assert.match(pdf.content, /Page 2 of 3/);
});

test("Pages OCR was not asked about are ignored", async () => {
  const ocr = async () => ({ pages: [{ page: 1, text: "Something else entirely, much longer than the page" }, { page: 9, text: "Nine" }] });
  const pdf = await extractPdf(mixed(), { ocr });
  assert.deepEqual(pdf.ocrPages, []);
  assert.match(pdf.content, /Quarterly revenue/);
});

test("When OCR fails the text pages are still saved", async () => {
  const ocr = async () => {
    throw new Error("本机文字识别超时。");
  };
  const pdf = await extractPdf(mixed(), { ocr });
  assert.equal(pdf.ocrError, "本机文字识别超时。");
  assert.equal(pdf.ocrRan, true);
  assert.deepEqual(pdf.ocrPages, []);
  assert.deepEqual(pdf.scannedPages, [2]);
  assert.match(pdf.content, /Quarterly revenue[\s\S]*\[第 2 页\]\n\n\n\[第 3 页\]/);
});

test("Without OCR a text PDF reads as before and the scanned pages are reported", async () => {
  const pdf = await extractPdf(mixed());
  assert.equal(pdf.ocrRan, false);
  assert.deepEqual(pdf.scannedPages, [2]);
  assert.deepEqual(pdf.ocrPages, []);
  assert.match(pdf.content, /^\[第 1 页\]\nQuarterly revenue/);
});

test("A fully scanned PDF: the old message without OCR, its text with OCR, a clear message when OCR reads nothing", async () => {
  const scan = makePdf([{ image: "HELLO" }, { image: "WORLD" }]);
  await assert.rejects(extractPdf(scan), {
    message: "这是扫描版 PDF，没有可提取的文字。请先 OCR 或粘贴文字。",
  });
  await assert.rejects(extractPdf(scan, { ocr: async () => null }), {
    message: "这是扫描版 PDF，没有可提取的文字。请先 OCR 或粘贴文字。",
  });

  const { ocr, calls } = fakeOcr();
  const pdf = await extractPdf(scan, { ocr, langs: { meetingLang: "auto", targetLang: "zh" } });
  assert.deepEqual(calls[0].pages, [1, 2]);
  assert.deepEqual(calls[0].lang, ["zh", "en"], "no text to go by: the user's language, then English");
  assert.deepEqual(pdf.ocrPages, [1, 2]);

  await assert.rejects(extractPdf(scan, { ocr: fakeOcr(() => "").ocr }), /扫描版 PDF，本机文字识别也没有读出文字。/);
  await assert.rejects(
    extractPdf(scan, {
      ocr: async () => {
        throw new Error("文字识别失败：bad page");
      },
    }),
    /本机文字识别也没有读出文字（文字识别失败：bad page）/,
  );
});

test(`At most ${OCR_PAGE_LIMIT} scanned pages are read, the first ones`, async () => {
  const pages = [{ text: REPORT }, ...Array.from({ length: 45 }, () => null)];
  const { ocr, calls } = fakeOcr();
  const pdf = await extractPdf(makePdf(pages), { ocr });
  assert.equal(calls[0].pages.length, OCR_PAGE_LIMIT);
  assert.equal(calls[0].pages[0], 2);
  assert.equal(calls[0].pages.at(-1), OCR_PAGE_LIMIT + 1);
  assert.equal(pdf.scannedPages.length, 45);
  assert.equal(pdf.ocrPages.length, OCR_PAGE_LIMIT);
});

test("The OCR language follows the script of the text pages", () => {
  const page = (text) => [{ text }];
  assert.deepEqual(scanLanguages(page("我们在第三季度把预算上调了百分之十二，主要用于新加坡办公室。")), ["zh"]);
  assert.deepEqual(scanLanguages(page("第三四半期の予算は十二パーセント増えました。シンガポールに事務所を開きます。")), ["ja"]);
  assert.deepEqual(scanLanguages(page("3분기 예산이 12퍼센트 늘었습니다. 싱가포르 사무소를 엽니다. 엔지니어를 채용합니다.")), ["ko"]);
  assert.deepEqual(scanLanguages(page(REPORT), { meetingLang: "fr", targetLang: "zh" }), ["fr"]);
  assert.deepEqual(scanLanguages(page(REPORT), { meetingLang: "zh", targetLang: "ja" }), ["en"]);
  assert.deepEqual(scanLanguages(page(""), { meetingLang: "de", targetLang: "zh" }), ["de", "zh", "en"]);
  assert.deepEqual(scanLanguages(page(""), { meetingLang: "en", targetLang: "en" }), ["en"]);
});

// --- Upload route ---

test("Uploading a PDF reports its scanned pages and which ones OCR read", async (t) => {
  const { createApp } = await import("../server/app.mjs");
  const nativeFetch = globalThis.fetch;
  // No embedding service in tests: documents fall back to keyword search.
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("http://127.0.0.1")) return nativeFetch(url, options);
    throw new Error("offline");
  });
  const server = await new Promise((resolve) => {
    const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => server.close());
  const form = new FormData();
  form.append("file", new Blob([mixed()], { type: "application/pdf" }), "report.pdf");
  const res = await nativeFetch(`http://127.0.0.1:${server.address().port}/api/documents/upload`, {
    method: "POST",
    body: form,
  });
  const doc = await res.json();
  assert.equal(res.status, 200, doc.error);
  assert.equal(doc.name, "report.pdf");
  assert.match(doc.text, /Quarterly revenue[\s\S]*Singapore office/);
  assert.deepEqual(doc.scannedPages, [2]);
  assert.equal(doc.ocrRan, ocrSupported);
  if (!ocrSupported) assert.deepEqual(doc.ocrPages, []);
  else t.diagnostic(`Windows OCR read pages ${JSON.stringify(doc.ocrPages)}${doc.ocrError ? `, error: ${doc.ocrError}` : ""}`);
});

// --- The real engine ---

test("readPdfText has nothing to offer where Windows OCR is not available", { skip: ocrSupported }, async () => {
  assert.equal(await readPdfText(mixed()), null);
  await assert.rejects(recognizePdfPages("/nowhere.pdf"), /Windows/);
});

test("Windows OCR renders PDF pages and reads them", { skip: !ocrSupported && "Windows only", timeout: 120_000 }, async (t) => {
  const installed = await ocrLanguages();
  if (!installed.some((tag) => tag.toLowerCase().startsWith("en"))) {
    t.skip("no English OCR language installed");
    return;
  }
  const file = path.join(dir, "big.pdf");
  writeFileSync(
    file,
    makePdf([{ text: "GLOSS MEETING NOTES", size: 40 }, null, { text: "SECOND PAGE REVENUE", size: 40 }]),
  );
  const all = await recognizePdfPages(file, { lang: "en" });
  assert.equal(all.pageCount, 3);
  assert.deepEqual(all.pages.map((p) => p.page), [1, 2, 3]);
  assert.match(all.pages[0].text, /GLOSS/i);
  assert.match(all.pages[2].text, /REVENUE/i);
  assert.equal(all.pages[1].text, "", "an empty page reads as empty");
  assert.deepEqual(all.failed, [2]);

  const some = await recognizePdfPages(file, { lang: "en", pages: [3, 9], maxPages: 5 });
  assert.deepEqual(some.pages.map((p) => p.page), [3], "pages outside the document are left out");

  const fromMemory = await readPdfText(mixed(), { lang: "en", pages: [2] });
  t.diagnostic(`image page read as: ${JSON.stringify(fromMemory.pages[0]?.text)}`);
  assert.equal(fromMemory.pages.length, 1);
  assert.equal(fromMemory.pages[0].page, 2);
});
