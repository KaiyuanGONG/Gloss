// Presenting: cues for every slide from the deck or an outline, following the
// slide on screen, ticking off what was said, and the quiet notice when the
// talk moves on with key points unsaid or slides skipped.
import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { pptxText } from "../server/document-formats.mjs";
import {
  cleanPresentation,
  cleanSlide,
  coverKey,
  cuePoint,
  cueTokens,
  deckFromDocs,
  deckFromText,
  formatOutline,
  matchSlide,
  newlyCovered,
  noticeLines,
  parseOutline,
  pointCovered,
  slideTransition,
} from "../src/lib/slide-cues.mjs";

// As server/document-formats.mjs and pdf-text.mjs write a deck's text.
const PPTX = [
  "[第 1 张幻灯片]\nQuarterly results\nRevenue grew 20%\nChurn fell to 3.1%\n备注：Open with the headline: revenue grew 20 percent.\nThen explain the churn.",
  "[第 2 张幻灯片（隐藏）]\nBackup numbers",
  "[第 3 张幻灯片]\nRoadmap\nLaunch in 3 regions\nHire 12 engineers",
  "[第 4 张幻灯片]\nThank you\n备注：* Invite questions",
].join("\n\n");

test("A PowerPoint deck: speaker notes become the cues, hidden slides are left out, figures are key", () => {
  const deck = deckFromText(PPTX);
  assert.deepEqual(deck.map((s) => s.n), [1, 3, 4]);
  assert.deepEqual(deck[0], {
    n: 1,
    title: "Quarterly results",
    points: [{ text: "Open with the headline: revenue grew 20 percent.", key: true }, { text: "Then explain the churn." }],
    match: "Quarterly results\nRevenue grew 20%\nChurn fell to 3.1%",
  });
  // Without notes, the slide's own lines are the cues.
  assert.deepEqual(deck[1].points, [{ text: "Launch in 3 regions", key: true }, { text: "Hire 12 engineers", key: true }]);
  // A star in the notes is the presenter's choice: only starred points are key there.
  assert.deepEqual(deck[2].points, [{ text: "Invite questions", key: true }]);
});

test("A real .pptx read by Gloss gives the same cues, notes included", async () => {
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const rels = (items) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const shape = (texts, ph = "") => `<p:sp>${ph}<p:txBody>${texts.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", rels([["rId2", "slide", "slides/slide1.xml"]]));
  zip.file("ppt/slides/slide1.xml", `<p:sld ${NS}><p:cSld><p:spTree>${shape(["Method", "Three modules"])}</p:spTree></p:cSld></p:sld>`);
  zip.file("ppt/slides/_rels/slide1.xml.rels", rels([["rId1", "notesSlide", "../notesSlides/notesSlide1.xml"]]));
  zip.file("ppt/notesSlides/notesSlide1.xml", `<p:notes ${NS}><p:cSld><p:spTree>${shape(["Explain the encoder first.", "Then the 2 adapters."], '<p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>')}</p:spTree></p:cSld></p:notes>`);
  const { content } = await pptxText(await zip.generateAsync({ type: "nodebuffer" }));
  assert.deepEqual(deckFromText(content), [{
    n: 1, title: "Method",
    points: [{ text: "Explain the encoder first." }, { text: "Then the 2 adapters.", key: true }],
    match: "Method\nThree modules",
  }]);
});

test("A PDF deck has a slide per page; other documents have none; a PowerPoint wins over a PDF", () => {
  const pdf = "[第 1 页]\nBackground\nFew-shot accuracy is 71%\n\n[第 2 页]\n\n[第 3 页]\nMethod\nEncoder and adapter";
  assert.deepEqual(deckFromText(pdf).map((s) => [s.n, s.title, s.points.length]), [[1, "Background", 1], [2, "", 0], [3, "Method", 1]]);
  assert.deepEqual(deckFromText("# Pricing\nEnterprise: 79 per seat"), []);
  const docs = [
    { name: "cv.pdf", text: pdf, addedAt: 3 },
    { name: "talk.pptx", text: PPTX, addedAt: 2 },
    { name: "notes.md", text: "plain", addedAt: 4 },
  ];
  assert.equal(deckFromDocs(docs).source, "talk.pptx");
  assert.equal(deckFromDocs(docs.filter((d) => d.name !== "talk.pptx")).source, "cv.pdf");
  assert.deepEqual(deckFromDocs([{ name: "notes.md", text: "plain" }]), { source: "", slides: [] });
});

test("An outline: slides headed by a number, or separated by blank lines; * marks a key point", () => {
  const headed = parseOutline("# 1 Intro\n* Thank the committee\n- Agenda\n-5% margin\n\n第 3 页：方法\n1. 数据集\nSlide 5 - Results\nP2P is a point, not slide 2\n## Wrap-up");
  assert.deepEqual(headed, [
    { n: 1, title: "Intro", points: [{ text: "Thank the committee", key: true }, { text: "Agenda" }, { text: "-5% margin" }] },
    { n: 3, title: "方法", points: [{ text: "数据集" }] },
    { n: 5, title: "Results", points: [{ text: "P2P is a point, not slide 2" }] },
    { n: 6, title: "Wrap-up", points: [] },
  ]);
  const blocks = parseOutline("Intro\nThank the committee\n\n\nMethods\n★ 12k samples");
  assert.deepEqual(blocks, [
    { n: 1, title: "Intro", points: [{ text: "Thank the committee" }] },
    { n: 2, title: "Methods", points: [{ text: "12k samples", key: true }] },
  ]);
  assert.deepEqual(parseOutline("# 2 A\n# 2 B").map((s) => s.n), [2, 3], "a number used twice moves on");
  assert.deepEqual(parseOutline(""), []);
  // What the editor shows reads back the same.
  const deck = deckFromText(PPTX).map(({ match, ...cue }) => cue);
  assert.deepEqual(parseOutline(formatOutline(deck)), deck);
  assert.deepEqual(cuePoint("  • ★ Key figure 42%"), { text: "Key figure 42%", key: true });
  assert.equal(cuePoint("   "), null);
});

test("The slide on screen is the one most of whose words are there", () => {
  const deck = deckFromText(PPTX);
  assert.deepEqual(matchSlide(deck, "Roadmap\nLaunch in 3 regions\nHire 12 engineers\nSlide 3 of 4", 1)?.n, 3);
  assert.equal(matchSlide(deck, "Gallery view: Marc, Sophie, Lin", 1), null, "a camera picture is no slide");
  assert.equal(matchSlide(deck, "Roadmap", 1), null, "too little text to tell");
  // A presenter view shows the next slide too: the current one wins, else the earlier one.
  const view = "Quarterly results Revenue grew 20% Churn fell to 3.1% Next: Roadmap Launch in 3 regions Hire 12 engineers";
  assert.equal(matchSlide(deck, view, 1)?.n, 1);
  assert.equal(matchSlide(deck, view, 3)?.n, 3);
  assert.equal(matchSlide(deck, view, undefined)?.n, 1);
  // Builds: the page that shows the most of the screen.
  const builds = parseOutline("# 4 Results\n- Accuracy 93%\n\n# 5 Results\n- Accuracy 93%\n- Ablation removes 4 points\n\n# 6 Results\n- Accuracy 93%\n- Ablation removes 4 points\n- Latency 120 ms");
  assert.equal(matchSlide(builds, "Results Accuracy 93% Ablation removes 4 points Latency 120 ms")?.n, 6);
  // Chinese slides match by pairs of characters.
  const zh = parseOutline("# 1 研究背景\n- 小样本准确率只有 71%\n\n# 2 方法\n- 编码器与适配器");
  assert.equal(matchSlide(zh, "研究背景 小样本准确率只有 71%")?.n, 1);
});

test("What the presenter says ticks off a cue: most of its words, and its figure when it has one", () => {
  assert.deepEqual([...cueTokens("Revenue grew 20%, the 1,200 customers")].sort(), ["1200", "20", "customer", "grew", "revenue"]);
  const said = cueTokens("so this quarter our revenue grew by twenty percent, 20 percent in fact");
  assert.ok(pointCovered({ text: "Revenue grew 20%" }, said));
  assert.ok(!pointCovered({ text: "Revenue grew 25%" }, said), "a different figure is not covered");
  assert.ok(!pointCovered({ text: "Hire 12 engineers" }, said));
  assert.ok(!pointCovered({ text: "the of and" }, said), "stop words alone say nothing");
  const deck = deckFromText(PPTX);
  assert.deepEqual(newlyCovered(deck[0], "Let me open with the headline: revenue grew 20 percent."), [coverKey(1, deck[0].points[0])]);
  assert.deepEqual(newlyCovered(deck[0], "Let me open with the headline: revenue grew 20 percent.", new Set([coverKey(1, deck[0].points[0])])), []);
  assert.deepEqual(newlyCovered(deck[0], ""), []);
  assert.equal(coverKey(3, { text: "Launch in 3 regions" }), "3|Launch in 3 regions");
});

test("Moving on: key points left unsaid and skipped slides are pointed out; going back is not", () => {
  const deck = deckFromText(PPTX);
  const none = new Set();
  assert.deepEqual(slideTransition(deck, 1, 3, none), { missed: { n: 1, count: 1, point: "Open with the headline: revenue grew 20 percent." } }, "slide 2 is hidden, so nothing was skipped");
  assert.deepEqual(slideTransition(deck, 1, 4, new Set([coverKey(1, deck[0].points[0])])), { jump: { to: 4, from: 3, until: 3 } });
  assert.equal(slideTransition(deck, 4, 1, none), null);
  assert.equal(slideTransition(deck, 3, 3, none), null);
  assert.equal(slideTransition(deck, undefined, 3, none), null);
  const both = slideTransition(parseOutline("# 1 A\n* Key 1\n* Key 2\n# 2 B\n# 3 C\n# 4 D"), 1, 4, none);
  assert.deepEqual(noticeLines(both), ["已跳至第 4 页（略过第 2–3 页）", "第 1 页还有 2 个重点未提：Key 1"]);
  assert.deepEqual(noticeLines(both, "en"), ["Jumped to slide 4 (skipped 2–3)", "2 key points left on slide 1: Key 1"]);
  assert.deepEqual(noticeLines({ jump: { to: 3, from: 2, until: 2 } }), ["已跳至第 3 页（略过第 2 页）"]);
  assert.deepEqual(noticeLines({ missed: { n: 2, count: 1, point: "ROI" } }, "en"), ["1 key point left on slide 2: ROI"]);
  assert.deepEqual(noticeLines(null), []);
});

test("The session file and questions keep a safe shape of the presentation", () => {
  const cleaned = cleanPresentation({
    cues: [{ n: 3, title: " Roadmap ", points: ["* Launch", { text: "Hire", key: true }, { text: "" }, 7] }, { n: 3, title: "Dup" }, { title: "No number" }, null],
    source: "talk.pptx",
    slide: 3,
    since: 1700,
    covered: ["3|Launch", "3|Launch", 9],
    junk: true,
  });
  assert.deepEqual(cleaned, {
    cues: [
      { n: 3, title: "Roadmap", points: [{ text: "Launch", key: true }, { text: "Hire", key: true }] },
      { n: 4, title: "Dup", points: [] },
      { n: 5, title: "No number", points: [] },
    ],
    source: "talk.pptx",
    slide: 3,
    since: 1700,
    covered: ["3|Launch"],
  });
  assert.equal(cleanPresentation(null), undefined);
  assert.equal(cleanPresentation({ slide: -1 }), undefined);
  assert.deepEqual(cleanSlide({ n: 2, total: 9, title: "Method", points: [{ text: "Encoder", key: true }] }), { n: 2, total: 9, title: "Method", points: [{ text: "Encoder", key: true }] });
  assert.equal(cleanSlide({ title: "No number" }), null);
  assert.equal(cleanSlide("slide 2"), null);
});
