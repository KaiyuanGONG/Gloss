import test from "node:test";
import assert from "node:assert/strict";
import { LiveTranscriptSegmenter } from "../src/lib/live-transcript.mjs";

test("Continuous speech is published before isFinal, with no duplicate final prefix", () => {
  const emitted = [],
    segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
  const words =
    "meet base forty four prompt it foundation set structures good to go now build it up from there plug in your integrations get exactly what you need the moment you need it want to write your own code push and pull from github as you go on your workflows and environment when you want that visual impact drop in any npm library and watch it come alive with security built in".split(
      " ",
    );
  for (let i = 1; i <= words.length; i++) {
    segmenter.update(
      [{ text: words.slice(0, i).join(" "), final: false }],
      i * 250,
    );
    segmenter.tick(i * 250 + 100);
    if (i === 24) assert.ok(emitted.length, "must not wait for a final result");
  }
  assert.ok(emitted.length >= 3);
  assert.ok(emitted.every((s) => s.split(" ").length <= 22));
  segmenter.update([{ text: words.join(" "), final: true }], 20000);
  segmenter.update([{ text: words.join(" "), final: true }], 21000);
  assert.equal(emitted.join(" "), words.join(" "));
  assert.equal(segmenter.interim(), "");
});

test("A pause submits a short phrase without needing another browser event", () => {
  const emitted = [],
    segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
  segmenter.update([{ text: "What is the distance", final: false }], 0);
  assert.equal(segmenter.tick(1100), "What is the distance");
  assert.equal(segmenter.tick(1200), "");
  assert.deepEqual(emitted, ["What is the distance"]);
  segmenter.update([{ text: "What is the distance", final: true }], 1500);
  assert.equal(emitted.length, 1);
});

test("Earlier recognizer insertions/deletions do not replay the committed prefix or lose the new tail", () => {
  for (const revised of [
    "The small model uses context",
    "The model uses context",
    "A model uses context",
  ]) {
    const emitted = [],
      segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
    segmenter.update(
      [{ text: "The small model uses context", final: false }],
      0,
    );
    segmenter.tick(1200);
    segmenter.update(
      [{ text: revised + " during inference", final: true }],
      2000,
    );
    assert.deepEqual(emitted, [
      "The small model uses context",
      "during inference",
    ]);
  }
});

test("Stop/restart flushes the tail once, and separate result indices remain separate", () => {
  const emitted = [],
    segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
  segmenter.update(
    [
      { text: "First sentence.", final: true },
      { text: "the last words", final: false },
    ],
    0,
  );
  segmenter.flush();
  segmenter.flush();
  segmenter.update([{ text: "A new session", final: true }], 2000);
  assert.deepEqual(emitted, [
    "First sentence.",
    "the last words",
    "A new session",
  ]);
});

test("Stable punctuation splits sentences while the speaker keeps talking", () => {
  const emitted = [],
    segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
  segmenter.update(
    [{ text: "This is the first sentence. Here is another", final: false }],
    0,
  );
  segmenter.update(
    [
      {
        text: "This is the first sentence. Here is another thought",
        final: false,
      },
    ],
    700,
  );
  assert.deepEqual(emitted, ["This is the first sentence."]);
  assert.equal(segmenter.interim(), "Here is another thought");
});

test("Even a single very long final sentence is split into bounded chunks", () => {
  const emitted = [],
    segmenter = new LiveTranscriptSegmenter((s) => emitted.push(s));
  const words =
    Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ") + ".";
  segmenter.update([{ text: words, final: true }], 0);
  assert.ok(emitted.every((s) => s.split(" ").length <= 22));
  assert.equal(emitted.join(" "), words);
});
