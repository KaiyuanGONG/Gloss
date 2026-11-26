import test from "node:test";
import assert from "node:assert/strict";
import { CHUNK, memoryChunks, memoryLine } from "../src/lib/memory.mjs";
import { parseScreen, screenMemoryText } from "../src/lib/screen-format.mjs";
import { splitAnswer, stripCitations } from "../src/lib/answer-format.mjs";
import { normalizeMathMarkdown } from "../src/lib/math-markdown.mjs";

const speech = (i) => ({ at: 1_700_000_000_000 + i * 1000, kind: "speech", who: "them", text: `Sentence number ${i}.` });

test("Appending to the memory never changes the chunks before it", () => {
  const first = memoryChunks(Array.from({ length: 45 }, (_, i) => speech(i)), 1e6);
  const later = memoryChunks(Array.from({ length: 70 }, (_, i) => speech(i)), 1e6);
  assert.equal(first.chunks.length, 3);
  assert.deepEqual(later.chunks.slice(0, 2), first.chunks.slice(0, 2));
  assert.equal(later.chunks[0].split("\n").length, CHUNK);
});

test("Over budget, whole old chunks are left out and their screens are kept", () => {
  const entries = Array.from({ length: 200 }, (_, i) => speech(i));
  entries.splice(5, 0, { at: entries[4].at, kind: "screen", n: 1, text: "「Q3 revenue」 $5.6M" });
  const { earlier, chunks, omitted } = memoryChunks(entries, 3000);
  assert.ok(omitted > 0 && omitted % CHUNK === 0);
  assert.ok(chunks.join("\n").length <= 3000);
  assert.match(earlier, /SCREEN #1: 「Q3 revenue」/);
  assert.match(chunks.at(-1), /Sentence number 199/);
});

test("Memory lines say who spoke and which screen was shown", () => {
  assert.match(memoryLine({ at: 0, kind: "speech", who: "me", text: "Hi" }), /ME \(the user\): Hi$/);
  assert.match(memoryLine({ at: 0, kind: "speech", text: "Hi" }), /SPEAKER: Hi$/);
  assert.match(memoryLine({ at: 0, kind: "screen", n: 3, text: "Pricing" }), /SCREEN #3: Pricing$/);
});

test("The screen format is parsed while it streams; SKIP hides a screen", () => {
  assert.deepEqual(parseScreen("SKI"), { skip: false, title: "", summary: "", points: [] });
  assert.equal(parseScreen("SKIP").skip, true);
  const partial = parseScreen("TITLE: 季度营收\nSUMMARY: 三个季度持续增长");
  assert.equal(partial.title, "季度营收");
  assert.equal(partial.summary, "三个季度持续增长");
  const full = parseScreen(
    "**TITLE:** 季度营收\nSUMMARY: 三个季度持续增长，\nQ3 最高。\n- Q1: $4.2M\n- Q2: $4.9M\n  (+12%)\n1. Q3: $5.6M",
  );
  assert.equal(full.title, "季度营收");
  assert.equal(full.summary, "三个季度持续增长， Q3 最高。");
  assert.deepEqual(full.points, ["Q1: $4.2M", "Q2: $4.9M (+12%)", "Q3: $5.6M"]);
  assert.equal(screenMemoryText(full), "「季度营收」 三个季度持续增长， Q3 最高。 Q1: $4.2M；Q2: $4.9M (+12%)；Q3: $5.6M");
});

test("Replies split at the new separator and the old one", () => {
  assert.deepEqual(splitAnswer("- 要点\n---REPLY---\nNous pouvons commencer."), {
    chineseText: "- 要点",
    englishReply: "Nous pouvons commencer.",
  });
  assert.equal(splitAnswer("- 要点\n---EN---\nWe can start.").englishReply, "We can start.");
  assert.equal(splitAnswer("- 要点\n---REP").chineseText, "- 要点");
  assert.equal(stripCitations("三个工作日 [1]，报价 [2, 3]。"), "三个工作日，报价。");
});

test("A price wrapped in math delimiters stays plain text", () => {
  assert.equal(
    normalizeMathMarkdown(String.raw`标价 $\$189,600$，预算 $\$190k$；公式 $x^2$`),
    String.raw`标价 \$189,600，预算 \$190k；公式 $x^2$`,
  );
});
