// PowerPoint, Excel, web pages and plain text, read straight from their files;
// and the upload route that takes them.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { XLSX_LIMITS, decodeText, excelDate, htmlText, pptxText, xlsxText } from "../server/document-formats.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-document-formats-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const { SUPPORTED_MESSAGE, extractDocument } = await import("../server/document-text.mjs");

test.after(() => rmSync(dir, { recursive: true, force: true }));

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
    .join("")}</Relationships>`;
const para = (...runs) => `<a:p><a:pPr lvl="0"/>${runs.join("")}<a:endParaRPr lang="en-US"/></a:p>`;
const run = (text) => `<a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r>`;
const shape = (body, ph = "") => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>${body}</p:txBody></p:sp>`;

/** Two slides listed in the other order than their files, one hidden, a table and notes. */
async function makePptx() {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", rels([["rId1", "slideMaster", "slideMasters/slideMaster1.xml"], ["rId2", "slide", "slides/slide1.xml"], ["rId3", "slide", "slides/slide2.xml"]]));
  const table = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tblGrid/>${[["Region", "Growth"], ["APAC", "15%"]]
    .map((row) => `<a:tr h="1">${row.map((cell) => `<a:tc><a:txBody><a:bodyPr/>${para(run(cell))}</a:txBody></a:tc>`).join("")}</a:tr>`)
    .join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  zip.file(
    "ppt/slides/slide2.xml",
    `<p:sld ${NS}><p:cSld><p:spTree>${shape(para(run("Quarterly review")), '<p:ph type="title"/>')}${shape(
      para(run("Revenue grew 12% at R&amp;D"), "<a:br/>", run("next line")) + "<a:p><a:endParaRPr/></a:p>",
    )}${table}</p:spTree></p:cSld></p:sld>`,
  );
  zip.file("ppt/slides/_rels/slide2.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "notesSlide", "../notesSlides/notesSlide1.xml"]]));
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<p:notes ${NS}><p:cSld><p:spTree>${shape("", '<p:ph type="sldImg"/>')}${shape(para(run("Mention the Singapore office.")), '<p:ph type="body" idx="1"/>')}${shape(
      '<a:p><a:fld id="{X}" type="slidenum"><a:t>1</a:t></a:fld></a:p>',
      '<p:ph type="sldNum" idx="5"/>',
    )}</p:spTree></p:cSld></p:notes>`,
  );
  zip.file("ppt/slides/slide1.xml", `<p:sld ${NS} show="0"><p:cSld><p:spTree>${shape(para(run("预算：190,000 元")))}</p:spTree></p:cSld></p:sld>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

test("PowerPoint: slides in show order, tables as rows, speaker notes, hidden slides marked", async () => {
  const { content, slides } = await pptxText(await makePptx());
  assert.equal(slides, 2);
  assert.equal(
    content,
    [
      "[第 1 张幻灯片]",
      "Quarterly review",
      "Revenue grew 12% at R&D\nnext line",
      "Region\tGrowth",
      "APAC\t15%",
      "备注：Mention the Singapore office.",
      "",
      "[第 2 张幻灯片（隐藏）]",
      "预算：190,000 元",
    ].join("\n"),
  );
});

test("A file that is not a presentation says so", async () => {
  await assert.rejects(pptxText(Buffer.from("not a zip")), /这个 PPTX 文件打不开/);
  const empty = new JSZip();
  empty.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst/></p:presentation>`);
  await assert.rejects(pptxText(await empty.generateAsync({ type: "nodebuffer" })), /没有幻灯片/);
});

/** A workbook with shared and inline strings, dates, a formula, gaps and a hidden sheet. */
async function makeXlsx({ rows = null } = {}) {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook xmlns:r="${REL}"><workbookPr/><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", rels([["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "worksheet", "/xl/worksheets/sheet2.xml"], ["rId3", "styles", "styles.xml"]]));
  zip.file(
    "xl/sharedStrings.xml",
    '<sst><si><t>Item</t></si><si><r><t>Cost</t></r><r><t xml:space="preserve"> (&#8364;)</t></r></si><si><t>客服门户</t><rPh sb="0" eb="1"><t>ふりがな</t></rPh></si></sst>',
  );
  zip.file("xl/styles.xml", '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164"/></cellXfs></styleSheet>');
  const body =
    rows ??
    [
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Due</t></is></c></row>',
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>48000.000000000007</v></c><c r="D2" s="1"><v>46000</v></c></row>',
      '<row r="3"/>',
      '<row r="4"><c r="A4" t="b"><v>1</v></c><c r="B4" t="str"><f>SUM(B2)</f><v>48000</v></c><c r="C4" s="2"><v>46023.5</v></c><c r="E4"/></row>',
    ].join("");
  zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${body}</sheetData></worksheet>`);
  zip.file("xl/worksheets/sheet2.xml", '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden note</t></is></c></row></sheetData></worksheet>');
  return zip.generateAsync({ type: "nodebuffer" });
}

test("Excel: every sheet as tab-separated rows, dates as dates, no floating-point noise", async () => {
  const { content, sheets, cut } = await xlsxText(await makeXlsx());
  assert.equal(sheets, 2);
  assert.equal(cut, 0);
  assert.equal(
    content,
    [
      "[工作表：Budget]",
      "Item\tCost (€)\t\tDue",
      "客服门户\t48000\t\t2025-12-09",
      "TRUE\t48000\t2026-01-01 12:00",
      "",
      "[工作表：Secret（隐藏）]",
      "hidden note",
    ].join("\n"),
  );
  assert.equal(excelDate(1, true), "1904-01-02", "the 1904 date system");
});

test("A very long sheet is cut short and says how many rows were left out", async () => {
  const rows = Array.from({ length: XLSX_LIMITS.rows + 5 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`).join("");
  const { content, cut } = await xlsxText(await makeXlsx({ rows }));
  assert.equal(cut, 5);
  assert.ok(content.includes(`\n${XLSX_LIMITS.rows}\n`));
  assert.ok(!content.includes(`\n${XLSX_LIMITS.rows + 1}\n`));
  const found = await extractDocument("big.xlsx", await makeXlsx({ rows }));
  assert.match(found.notice, /每张工作表最多收入 2,000 行，有 5 行没有收入/);
});

test("Web pages: the title and visible text, without scripts, styles or markup", () => {
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Q4 &amp; plan</title><style>.x{color:red}</style>
    <script>var a = "<p>no</p>";</script></head><body><h1>Q4 &amp; plan</h1><p>Revenue grew&nbsp;12%<br>Next line</p>
    <!-- a comment --><table><tr><th>Item</th><th>Cost</th></tr><tr><td>Portal</td><td>&euro;48,000</td></tr></table>
    <ul><li>One</li><li>Two &#x2013; three</li></ul><noscript>Enable JS</noscript></body></html>`;
  assert.equal(htmlText(Buffer.from(page)), ["Q4 & plan", "Revenue grew 12%", "Next line", "Item\tCost", "Portal\t€48,000", "One", "Two – three"].join("\n"));
  // A title the page does not repeat goes first.
  assert.equal(htmlText(Buffer.from("<title>Notes</title><p>Body</p>")), "Notes\n\nBody");
});

test("A Chinese page in GB2312 and a GB18030 text file are decoded", () => {
  const meeting = Buffer.from([0xbb, 0xe1, 0xd2, 0xe9]); // 会议 in GB2312
  const page = Buffer.concat([Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=gb2312"></head><body><p>'), meeting, Buffer.from("</p></body></html>")]);
  assert.equal(htmlText(page), "会议");
  assert.equal(decodeText(meeting), "会议");
  assert.equal(decodeText(Buffer.from("﻿hello")), "hello");
});

test("Each kind of upload is read; anything else is named in the error", async () => {
  assert.match((await extractDocument("deck.pptx", await makePptx())).content, /Quarterly review/);
  assert.match((await extractDocument("plan.HTML", Buffer.from("<p>Hello &amp; welcome</p>"))).content, /^Hello & welcome$/);
  assert.equal((await extractDocument("notes.md", Buffer.from("# Notes"))).content, "# Notes");
  await assert.rejects(extractDocument("talk.key", Buffer.from("x")), (error) => error.message === SUPPORTED_MESSAGE);
});

test("The upload route takes a PowerPoint file", async (t) => {
  const { createApp } = await import("../server/app.mjs");
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("http://127.0.0.1")) return nativeFetch(url, options);
    throw new Error("offline");
  });
  const server = await new Promise((resolve) => {
    const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => server.close());
  const form = new FormData();
  form.append("file", new Blob([await makePptx()]), "deck.pptx");
  const res = await nativeFetch(`http://127.0.0.1:${server.address().port}/api/documents/upload`, { method: "POST", body: form });
  const doc = await res.json();
  assert.equal(res.status, 200, doc.error);
  assert.equal(doc.name, "deck.pptx");
  assert.match(doc.text, /\[第 1 张幻灯片\]\nQuarterly review[\s\S]*备注：Mention the Singapore office/);
});
