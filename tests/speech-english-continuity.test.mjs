import assert from "node:assert/strict";
import test from "node:test";
import {
  TranscriptAssembler,
  canReuseRowTranslation,
  splitSentences,
} from "../src/lib/speech/assembler.mjs";
import { translationMessages } from "../server/prompts.mjs";

function fragment(seq, text, gap = 200) {
  const start = seq * (1000 + gap);
  return { type: "final", segmentId: "m:mic:" + seq, rev: 1, source: "chunk", text, span: { start, end: start + 1000 } };
}

test("a breath before a verb shows the source immediately, then translates the completed thought once", async () => {
  for (const [first, next, expected] of [
    ["Imagine what you would.", "Do if this changed.", "Imagine what you would do if this changed."],
    ["I.", "Think the models agree.", "I think the models agree."],
    ["Then.", "We compare the results.", "Then we compare the results."],
    ["This.", "Is the main result.", "This is the main result."],
  ]) {
    const calls = [];
    const a = new TranscriptAssembler({ bus: null, onTranslate: req => calls.push(req.sentences[0]) });
    const [row] = a.push(fragment(0, first));
    assert.equal(row.text, first);
    assert.deepEqual(calls, []);
    a.push(fragment(1, next));
    await a.drainTranslations();
    assert.deepEqual(calls, [expected]);
    assert.deepEqual(a.getRows().map(r => [r.id, r.text]), [[row.id, expected]]);
  }
});

test("a different speaker, a long pause, or a full reply cannot be spliced onto a fragment", async () => {
  for (const [left, right, gap, changed] of [
    ["This.", "Is the main result.", 200, true],
    ["This.", "Is that clear?", 200, false],
    ["Imagine what you would.", "Do you agree?", 9000, false],
    ["I would.", "Do it tomorrow.", 100, false],
    ["Then.", "Okay.", 200, false],
    ["This.", "Thank you.", 200, false],
  ]) {
    const a = new TranscriptAssembler({ bus: null });
    a.push(fragment(0, left), { id: "A", confirmed: true });
    a.push(fragment(1, right, gap), { id: changed ? "B" : "A", confirmed: true });
    assert.deepEqual(a.getRows().map(r => r.text), [left, right]);
  }
});

test("a fragment eventually translates, while cancelled capture never launches a delayed translation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const a = new TranscriptAssembler({ bus: null, onTranslate: req => calls.push(req.sentences[0]) });
  a.push(fragment(0, "This."));
  t.mock.timers.tick(800);
  assert.deepEqual(calls, ["This."]);
  a.push(fragment(1, "Then."));
  a.cancelTranslations();
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["This."]);
  a.push(fragment(2, "Imagine what you would."));
  await a.drainTranslations();
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["This.", "Imagine what you would."]);
  const { system, user } = translationMessages(calls[1], "en", "zh", "", "", "");
  assert.match(system, /modal does not imply desire/);
  assert.deepEqual(JSON.parse(user), { source_text: calls[1] });
});

test("appending live words does not redraw preceding sentences on each timing estimate", () => {
  const script = "The first meeting has been cancelled. We should talk again about the next steps before making a decision. Can you please send it tomorrow? Thank you very much for your time.";
  for (const buffered of [false, true]) {
    const calls = [];
    const displayed = new Map();
    const assembler = new TranscriptAssembler({
      bus: null,
      onTranslate: request => calls.push(request.sentences[0]),
      onCaption: row => displayed.set(row.id, row),
    });
    const words = script.split(" ");
    const event = { segmentId: "m:mic:1", span: { start: 0, end: words.length * 300 } };
    let text = "";
    for (const [i, word] of words.entries()) {
      text = (text + " " + word).trim();
      const updates = assembler.push({
        ...event, type: "partial", rev: i + 1, text, stableChars: text.length,
        span: buffered ? event.span : { start: 0, end: (i + 1) * 300 },
      });
      assert.equal(updates.length, 1, "only the growing sentence should change");
    }
    assert.equal(calls.length, 4);
    const ids = [...displayed.keys()];
    // Both live-final and refined timings should still reach the UI.
    for (const source of ["stream", "refine"]) {
      assembler.push({ ...event, type: "final", text, rev: words.length + 1, source });
      assert.deepEqual([...displayed.values()], assembler.getRows());
      assert.deepEqual([...displayed.keys()], ids);
      assert.equal(calls.length, 4);
      const rows = [...displayed.values()];
      assert.equal(rows.at(-1).span.end, event.span.end);
      for (let i = 1; i < rows.length; i++) {
        assert.ok(rows[i - 1].span.end <= rows[i].span.start);
      }
    }
  }
});

test("No. closes an English reply but retains its numeric abbreviation", () => {
  const text = "No. We need ticket No. 42. The answer is no.";
  assert.deepEqual(splitSentences(text).sentences.map(s => s.text),
    ["No.", "We need ticket No. 42.", "The answer is no."]);
  const partial = "Check ticket No.";
  assert.equal(splitSentences(partial, { stableChars: partial.length, isFinal: false }).tail.text, partial);
  assert.equal(splitSentences(text, { stableChars: 4, isFinal: false }).sentences[0].text, "No.");
});

test("buffered deltas cannot move a growing sentence ahead of a short reply", () => {
  const displayed = new Map();
  const assembler = new TranscriptAssembler({
    bus: null,
    onCaption: row => displayed.set(row.id, row),
  });
  const script = "Yes. No. We should talk again about the next steps before making a decision.";
  let text = "";
  let rev = 0;
  for (const word of script.split(" ")) {
    text = (text + " " + word).trim();
    assembler.push({
      type: "partial", segmentId: "m:mic:1", rev: ++rev, text,
      stableChars: text.length, span: { start: 0, end: 16_000 },
    });
    const starts = [...displayed.values()].map(row => row.wall.start);
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
  }
  assembler.flush();
  assert.deepEqual([...displayed.values()], assembler.getRows());
});

test("late translation and speaker labels do not change another sentence's position", () => {
  const displayed = new Map();
  const assembler = new TranscriptAssembler({
    bus: null,
    onCaption: row => displayed.set(row.id, row),
  });
  const segmentId = "m:mic:1";
  for (const [text, end] of [["Yes. We all agree. Okay.", 2400], ["Yes. We all agree. Okay. Further", 16_000]]) {
    assembler.push({
      type: "partial", segmentId, rev: end, text,
      stableChars: text.length, span: { start: 0, end },
    });
  }
  const [, second] = [...displayed.values()];
  assembler.applyTranslation(second.id, { sourceText: second.text, text: "我们都同意。", status: "final", perSentence: [] });
  assert.deepEqual(displayed.get(second.id).span, second.span);
  assembler.relabelSpeaker({ from: "A", to: "A", segmentIds: [segmentId], reason: "merge" });
  assert.deepEqual(displayed.get(second.id).span, second.span);
  assembler.flush();
  assert.deepEqual([...displayed.values()], assembler.getRows());
  assert.equal(displayed.get(second.id).span.start, 2500);
});

test("successive pauses bound unpunctuated speech without retranslating an entire monologue", () => {
  const clips = Array.from({ length: 20 }, (_, i) => ({
    type: "final", segmentId: "m:mic:" + i, rev: 1,
    text: "our team will check the release before Friday",
    span: { start: i * 3500, end: i * 3500 + 3000 },
  }));
  for (const mode of ["chunk", "stream", "dual"]) {
    const calls = [];
    const assembler = new TranscriptAssembler({
      bus: null, expectRefine: mode === "dual",
      onTranslate: request => calls.push(request.sentences[0]),
    });
    for (const clip of clips) {
      if (mode !== "chunk") {
        assembler.push({ ...clip, type: "partial", stableChars: clip.text.length });
        assembler.push({ ...clip, source: "stream" });
      }
      if (mode !== "stream") assembler.push({ ...clip, source: mode === "dual" ? "refine" : "chunk" });
    }
    const rows = assembler.getRows();
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.flatMap(r => r.segmentIds), clips.map(c => c.segmentId));
    assert.equal(rows.map(r => r.text).join(" "), clips.map(c => c.text).join(" "));
    assert.ok(rows.every(r => r.status === "final"));
    assert.equal(calls.length, 20);
    assert.equal(calls.reduce((n, text) => n + text.split(" ").length, 0), 400);
  }
});

test("a small refinement cannot reuse a translation with the opposite meaning", () => {
  const original = "We can approve the revised budget for next year.";
  for (const negative of ["cannot", "can't", "can’t", "can never", "can not"]) {
    const correction = original.replace("can", negative);
    assert.equal(canReuseRowTranslation(original, correction), false);
    assert.equal(canReuseRowTranslation(correction, original), false);
  }
  assert.equal(canReuseRowTranslation(original, original.replace(".", "?")), false);
  assert.equal(canReuseRowTranslation(original, "Uh, " + original), true);

  const calls = [];
  const assembler = new TranscriptAssembler({ bus: null, onTranslate: req => calls.push(req.sentences[0]) });
  const event = { type: "final", segmentId: "m:mic:1", span: { start: 0, end: 3200 }, rev: 1 };
  const [live] = assembler.push({ ...event, text: original, source: "stream" });
  const corrected = original.replace("can", "cannot");
  const [final] = assembler.push({ ...event, text: corrected, source: "refine" });
  assert.equal(final.id, live.id);
  assert.deepEqual(calls, [original, corrected]);
  assert.equal(assembler.applyTranslation(live.id, { sourceText: original, text: "同意。" }), null);
});

test("a missed live clip can return between two drafts without moving a negation to the end", () => {
  const parts = ["The team has", "not", "approved the plan."];
  for (const channel of ["mic", "system"]) {
    for (const order of ["012", "021", "102", "120", "201", "210"]) {
      const assembler = new TranscriptAssembler({ bus: null });
      const clips = parts.map((text, i) => ({
        type: "final", segmentId: "capture:" + channel + ":" + (i + 8),
        text, rev: 1, source: "refine", span: { start: i * 900, end: i * 900 + 700 },
      }));
      // The middle segment has no live draft. Its batch result can arrive last.
      for (const i of [0, 2]) {
        const clip = clips[i];
        assembler.push({ ...clip, type: "partial", stableChars: clip.text.length });
        assembler.push({ ...clip, rev: 2, source: "stream" });
      }
      for (const i of order) assembler.push(clips[i]);
      const rows = assembler.getRows();
      assert.equal(rows.map(row => row.text).join(" "), parts.join(" "));
      assert.deepEqual(rows.flatMap(row => row.segmentIds), clips.map(clip => clip.segmentId));
      assert.ok(rows.every(row => row.status === "final"));
    }
  }
});
