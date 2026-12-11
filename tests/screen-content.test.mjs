import test from "node:test";
import assert from "node:assert/strict";
import {
  sameScreenText,
  shouldSkipAutoScreenText,
  stableTextBoxes,
  textCrop,
} from "../src/lib/screen-content.mjs";
import { ChangeTracker, SAMPLE_W, SAMPLE_H, GRID_W } from "../src/lib/frame-diff.mjs";
import { previewOf, screenInspector } from "../server/screen-inspection.mjs";

test("small harmless OCR edits stay on the page but a changed number or negation makes a new page", () => {
  const first = "The research proposal requests a budget of 50,000 dollars and has received approval.";
  assert.ok(sameScreenText(first, first.replace("research", "researcl")));
  assert.ok(!sameScreenText(first, first.replace("50,000", "15,000")));
  assert.ok(!sameScreenText(first, first.replace("received", "not received")));
  assert.ok(!sameScreenText("团队已经批准明年的试点项目和所有初步支出", "团队还未批准明年的试点项目和所有初步支出"));
  assert.ok(!sameScreenText("", ""));
});

test("moving webcam text is omitted from the suggested region; stable slide lines stay inside", () => {
  const first = new Uint8Array(SAMPLE_W * SAMPLE_H);
  const later = first.slice();
  for (let y = 0; y < SAMPLE_H; y++) later.fill(150, y * SAMPLE_W + Math.floor(0.8 * SAMPLE_W), (y + 1) * SAMPLE_W);
  const slide = [{ x: 0.1, y: 0.12, w: 0.36, h: 0.08 }, { x: 0.11, y: 0.27, w: 0.55, h: 0.08 }];
  const webcam = { x: 0.84, y: 0.5, w: 0.12, h: 0.04 };
  assert.deepEqual(stableTextBoxes([...slide, webcam], first, later), slide);
  const crop = textCrop(slide);
  assert.ok(crop.x < 0.1 && crop.x + crop.w > 0.65 && crop.x + crop.w < 0.8);
  assert.equal(textCrop([]), null);
});

test("a frequently moving non-text tile stays ignored across a pause, while later text restores it", () => {
  const tracker = new ChangeTracker();
  tracker.markText([{ x: 0, y: 0, w: 0.1, h: 0.1 }]);
  function frame(on) {
    const s = new Uint8Array(SAMPLE_W * SAMPLE_H);
    if (on) for (let y = 42; y < 90; y++) s.fill(170, y * SAMPLE_W + 132, y * SAMPLE_W + 180);
    return s;
  }
  for (let i = 0; i < 28; i++) tracker.push(frame(i % 2 === 0), i * 750);
  for (let i = 28; i < 36; i++) tracker.push(frame(false), i * 750);
  const tile = 10 * GRID_W + 24;
  assert.ok(tracker.volatileMask()[tile]);
  tracker.markText([{ x: 0.7, y: 0.4, w: 0.2, h: 0.4 }]);
  assert.equal(tracker.volatileMask()[tile], 0);
});

test("the stored screenshot reuses its candidate OCR; cache entries respect languages and retry after failure", async () => {
  let calls = 0;
  const inspect = screenInspector(async (bytes) => {
    calls++;
    if (bytes[0] === 0) throw Error("fixture");
    return { width: 100, height: 50, lines: [{ x: 10, y: 5, w: 30, h: 8, t: "Budget 15" }] };
  });
  const config = { meetingLang: "en", targetLang: "zh" };
  const [a, b] = await Promise.all([inspect(Buffer.from([1]), config), inspect(Buffer.from([1]), config, "saved.jpg")]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  assert.deepEqual(previewOf(a), { text: "Budget 15", boxes: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.16 }] });
  await inspect(Buffer.from([1]), { ...config, targetLang: "fr" });
  await assert.rejects(inspect(Buffer.from([0]), config));
  await assert.rejects(inspect(Buffer.from([0]), config));
  assert.equal(calls, 4);
});

test("shouldSkipAutoScreenText suppresses small or backward doc scrolls while accepting major scrolls and progressive PPT builds", () => {
  const docPage1 = [
    "Section 1 Architecture overview and transport choices",
    "Silero VAD gates speech frames on 20 ms boundaries",
    "Streaming captions update in place when finalized",
    "Chunked refinement runs MAI on far-field French and English",
    "Speaker clustering hides unconfirmed letters until named",
    "Privacy mode blocks all external network requests",
  ].join("\n");
  const docSmallScroll = [
    "Silero VAD gates speech frames on 20 ms boundaries",
    "Streaming captions update in place when finalized",
    "Chunked refinement runs MAI on far-field French and English",
    "Speaker clustering hides unconfirmed letters until named",
    "Privacy mode blocks all external network requests",
    "Section 14 Budget ceiling check after 30 minutes",
  ].join("\n");
  const docLargeScroll = [
    "Privacy mode blocks all external network requests",
    "Appendix A Release gate verification metrics",
    "1B English clean conversation WER at or below 6%",
    "Sentence-end to translation median under 2.0 seconds",
    "1A Far-field bilingual WER at or below 40%",
    "No unconfirmed speaker tokens in downstream prompts",
  ].join("\n");

  // Small scroll (5/6 shared lines, even with new section number "14") is suppressed.
  assert.equal(shouldSkipAutoScreenText(docPage1, docSmallScroll, { scrolled: true }), true);
  // Half-page+ scroll (only 1/6 shared lines) is accepted.
  assert.equal(shouldSkipAutoScreenText(docPage1, docLargeScroll, { scrolled: true }), false);
  // Scrolling back up to page 1 stored in recentTexts is suppressed.
  assert.equal(
    shouldSkipAutoScreenText(docLargeScroll, docPage1, { recentTexts: [docLargeScroll, docPage1], scrolled: true }),
    true,
  );

  // Progressive PPT bullet reveal (not scrolled, previous lines retained + bullet with number added) is captured promptly.
  const pptStep1 = ["Q4 Launch Plan", "Phase one pilot completes next Friday"].join("\n");
  const pptStep2 = [
    "Q4 Launch Plan",
    "Phase one pilot completes next Friday",
    "Target uptime reaches 99.9% with SLA credits",
  ].join("\n");
  assert.equal(shouldSkipAutoScreenText(pptStep1, pptStep2, { scrolled: false }), false);

  // Editing a single critical number on a static slide is captured promptly.
  assert.equal(
    shouldSkipAutoScreenText("Annual budget cap is 50,000 dollars", "Annual budget cap is 15,000 dollars", {
      scrolled: false,
    }),
    false,
  );
});

test("appended slide points survive whole-page similarity, including short CJK points", () => {
  const title = "Planning agenda for the upcoming release and its documentation";
  for (const newline of ["\n", "\r\n"]) {
    const lines = [title, "Review recently updated translations", "Approve final design and artwork"];
    const previous = lines.join(newline);
    for (const point of ["• Sign off", "下一步", "• 部署", "Prévoir la suite"]) {
      const current = previous + newline + point;
      assert.equal(sameScreenText(previous, current), true, point);
      assert.equal(shouldSkipAutoScreenText(previous, current), false, point);
      assert.equal(shouldSkipAutoScreenText(previous, current, { scrolled: true }), true, point);
    }
    const updated = [title.replace("agenda", "agenca"), ...lines.slice(1), "Send the report"].join(newline);
    assert.equal(sameScreenText(previous, updated), true);
    assert.equal(shouldSkipAutoScreenText(previous, updated), false);
    assert.equal(shouldSkipAutoScreenText(previous, previous.replace("agenda", newline + "agenda")), true);
  }
});

test("malformed history and empty OCR never invent duplicate screens", () => {
  for (const empty of [null, undefined, "", "  \r\n "]) {
    assert.equal(sameScreenText(empty, empty), false);
    assert.equal(shouldSkipAutoScreenText(empty, empty), false);
    assert.equal(shouldSkipAutoScreenText(empty, "undefined"), false);
    assert.equal(shouldSkipAutoScreenText("null", empty), false);
  }
  for (const recentTexts of [null, undefined, 7, {}, "a new page", [null, {}, false]]) {
    assert.equal(shouldSkipAutoScreenText("page 12\nreport", "a new page", { scrolled: true, recentTexts }), false);
  }
  assert.equal(shouldSkipAutoScreenText("a title", "a title", null), true);
});

// Original exhaustive comparison, restricted to generated substantive lines.
// The generated viewports never grow, so intentional slide-build fixes are excluded.
function exhaustiveSkip(previous, current, recent, scrolled) {
  const same = (a, b) => sameScreenText(a.join("\n"), b.join("\n"));
  if (same(previous, current)) return true;
  if (!scrolled) {
    if (previous.length < 5 || current.length < 5) return false;
    let last = -1, ordered = 0, shifted = 0;
    for (const [i, line] of previous.entries()) {
      const j = current.findIndex(candidate => sameScreenText(line, candidate));
      if (j < 0) continue;
      if (j > last) { last = j; ordered++; }
      if (j !== i) shifted++;
    }
    if (ordered < 3 || shifted < 3) return false;
  }
  const coverage = lines => current.filter(line =>
    lines.some(candidate => sameScreenText(line, candidate))).length / current.length;
  return coverage(previous) >= 0.55 || same(recent, current) || coverage(recent) >= 0.8;
}

test("indexed scroll detection agrees with exhaustive fuzzy matching across mixed viewports", () => {
  let seed = 0x5ca1e;
  const pick = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const pool = [
    "Review budget and milestones", "Review bucget and milestones", "Review budget and milestones 13",
    "Review budget and milestones 31", "Do not approve the release", "Do approve the release",
    "主要项目预算已通过审核", "主要项目预算未通过审核", "测试重复文字文字文字", "测试重复文字文字文宇",
    "Résumé des échéances", "résumé des échéances", "Confirm the new date", "Review budget and milestones!",
  ];
  for (let trial = 0; trial < 240; trial++) {
    const n = 5 + pick(8);
    const viewport = () => Array.from({ length: n }, () => pool[pick(pool.length)]);
    const previous = viewport(), recent = viewport();
    const shift = pick(n);
    const current = [...previous.slice(shift), ...viewport().slice(0, shift)].slice(0, n - pick(3));
    const scrolled = trial % 2 === 0;
    const expected = exhaustiveSkip(previous, current, recent, scrolled);
    const actual = shouldSkipAutoScreenText(previous.join("\n"), current.join("\n"), {
      scrolled, recentTexts: [previous.join("\n"), recent.join("\n")],
    });
    assert.equal(actual, expected, "trial " + trial);
  }
});
