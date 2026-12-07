import test from "node:test";
import assert from "node:assert/strict";
import { nextSpeechChunk, TranslationSpeechCursor } from "../src/lib/interpreter-segments.mjs";

test("the first confirmed clause starts before done, while the unfinished tail waits", () => {
  const cursor = new TranslationSpeechCursor();
  const played = [];
  function push(at, text, final = false) {
    for (const phrase of cursor.take(text, final)) played.push([at, phrase]);
  }
  push(10, "你好");
  push(25, "你好。我们");
  push(40, "你好。我们可以开始了");
  push(90, "你好。我们可以开始了", true);
  push(100, "你好。我们可以开始了", true);
  assert.deepEqual(played, [[25, "你好。"], [90, "我们可以开始了"]]);
});

test("a restarted translation never repeats the spoken clause or reads a superseded amount", () => {
  const cursor = new TranslationSpeechCursor();
  assert.deepEqual(cursor.take("欢迎大家。预算是 50,000。"), ["欢迎大家。"]);
  assert.deepEqual(cursor.take("欢迎"), []);
  assert.deepEqual(cursor.take("欢迎大家。预算是 15,"), []);
  assert.deepEqual(cursor.take("欢迎大家。预算是 15,000。尚未批准。"), []);
  assert.deepEqual(cursor.take("欢迎大家。预算是 15,000。尚未批准。", true), ["预算是 15,000。", "尚未批准。"]);
});

test("a rephrased retry resumes after previously read material once the text is final", () => {
  const cursor = new TranslationSpeechCursor();
  assert.deepEqual(cursor.take("大家好。"), ["大家好。"]);
  assert.deepEqual(cursor.take("各位好。我们可以开始了。"), []);
  assert.deepEqual(cursor.take("各位好。我们可以开始了。", true), ["我们可以开始了。"]);
});

test("abbreviations and decimal points are preserved across split tokens", () => {
  const cursor = new TranslationSpeechCursor();
  assert.deepEqual(cursor.take("Dr."), []);
  assert.deepEqual(cursor.take("Dr. Lee is ready. T"), ["Dr. Lee is ready."]);
  assert.deepEqual(cursor.take("Dr. Lee is ready. Total is 15."), []);
  assert.deepEqual(cursor.take("Dr. Lee is ready. Total is 15.75.", true), ["Total is 15.75."]);
});

test("the playback API receives at most 480 UTF-16 units without clipping the rest of a long utterance", () => {
  const phrase = "会议进行得很顺利。".repeat(34);
  const text = phrase + "中".repeat(210);
  const chunk = nextSpeechChunk(text);
  assert.equal(chunk.first, phrase);
  assert.equal(chunk.first + chunk.rest, text);
  const unbroken = "中".repeat(479) + "🔊" + "字".repeat(300);
  const { first, rest } = nextSpeechChunk(unbroken);
  assert.equal(first.length, 479);
  assert.ok(rest.startsWith("🔊"));
  assert.equal(first + rest, unbroken);
});

test("a passage retranslated with its continuation speaks only what was not yet said", () => {
  const first = new TranslationSpeechCursor();
  assert.deepEqual(first.take("我们把结果与基线比较。", true), ["我们把结果与基线比较。"]);
  // What the interpreter hands over when the next line joins this one.
  const next = new TranslationSpeechCursor();
  next.prefix = first.prefix;
  next.count = first.count;
  first.finished = true;
  assert.deepEqual(first.take("我们把结果与基线比较。还有", false), []);
  assert.deepEqual(next.take("我们把结果与基线比较。然后看"), []);
  assert.deepEqual(next.take("我们把结果与基线比较。然后看误差。", true), ["然后看误差。"]);
  // A rephrased passage waits for the final text and resumes after the phrases already heard.
  const rephrased = new TranslationSpeechCursor();
  rephrased.prefix = first.prefix;
  rephrased.count = first.count;
  assert.deepEqual(rephrased.take("我们将结果与基线作比较。"), []);
  assert.deepEqual(rephrased.take("我们将结果与基线作比较。然后看误差。", true), ["然后看误差。"]);
});
