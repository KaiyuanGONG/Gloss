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
