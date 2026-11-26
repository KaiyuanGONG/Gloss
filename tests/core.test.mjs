import test from "node:test";
import assert from "node:assert/strict";
import { readSSE } from "../src/lib/stream-events.mjs";
import { splitAnswer } from "../src/lib/answer-format.mjs";
import { AudioSegmenter, encodeWav, trimSeamRepeat } from "../src/lib/audio-segmenter.mjs";
import { chunkText, lexicalHits } from "../server/knowledge.mjs";

test("SSE survives every-byte UTF-8 fragmentation, CRLF, comments and a final event without newline", async () => {
  const encoded = new TextEncoder().encode(
    ': ping\r\ndata: {"delta":"中文"}\r\n\r\ndata: [DONE]',
  );
  const stream = new ReadableStream({
    start(c) {
      for (const byte of encoded) c.enqueue(new Uint8Array([byte]));
      c.close();
    },
  });
  assert.deepEqual(await Array.fromAsync(readSSE(stream)), [
    '{"delta":"中文"}',
    "[DONE]",
  ]);
});
test("Chinese answer is visible before the English separator arrives", () => {
  assert.deepEqual(splitAnswer("- 三个工作日启动 [1]\n---E"), {
    chineseText: "- 三个工作日启动 [1]",
    englishReply: "",
  });
  assert.equal(
    splitAnswer("- 三个工作日\n---EN---\nWe can start.").englishReply,
    "We can start.",
  );
});
test("Long single-paragraph documents remain searchable in the middle and at the end", () => {
  const text =
    "General office procedures. ".repeat(300) +
    "Aster project deployment uses the orbit-violet protocol and takes exactly 17 business days. " +
    "General office procedures. ".repeat(300) +
    "The final contact is Morgan.";
  const chunks = chunkText(text);
  assert.ok(chunks.every((c) => c.excerpt.length <= 1000));
  assert.ok(chunks.some((c) => c.excerpt.includes("final contact")));
  assert.match(
    lexicalHits(
      [{ id: "a", name: "Aster", text }],
      "What protocol does the Aster project deployment use?",
    )[0].excerpt,
    /orbit-violet/,
  );
});
test("Chinese bigrams and bilingual terms retrieve a Chinese price paragraph", () => {
  const docs = [
    {
      id: "a",
      name: "产品说明",
      text:
        "部署在本地执行。".repeat(200) +
        "\n\n价格：企业报价为每月 12345 元。\n\n" +
        "界面背景设置。".repeat(200),
    },
  ];
  assert.match(
    lexicalHits(docs, "What is the enterprise price?")[0].excerpt,
    /12345/,
  );
});
test("Each speech segment is an independent mono PCM WAV, silence costs no request", () => {
  const chunks = [],
    rate = 16000;
  const segmenter = new AudioSegmenter(rate, (wav) => chunks.push(wav));
  const quiet = new Float32Array(1600),
    voice = new Float32Array(1600).fill(0.1);
  for (let i = 0; i < 30; i++) segmenter.push(quiet);
  assert.equal(chunks.length, 0);
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 12; i++) segmenter.push(voice);
    for (let i = 0; i < 7; i++) segmenter.push(quiet);
  }
  assert.equal(chunks.length, 2);
  for (const wav of chunks) {
    const v = new DataView(wav);
    assert.equal(new TextDecoder().decode(wav.slice(0, 4)), "RIFF");
    assert.equal(v.getUint32(24, true), rate);
    assert.equal(v.getUint32(40, true), wav.byteLength - 44);
    assert.equal(v.getUint16(22, true), 1);
  }
  segmenter.push(voice);
  segmenter.push(voice);
  segmenter.push(voice);
  segmenter.flush();
  assert.equal(
    chunks.length,
    3,
    "stop preserves the last short spoken segment",
  );
});
test("PCM conversion clips samples and marks a valid empty file", () => {
  const wav = encodeWav(new Float32Array([-2, 0, 2]), 16000),
    v = new DataView(wav);
  assert.equal(v.getInt16(44, true), -32768);
  assert.equal(v.getInt16(48, true), 32767);
  assert.equal(encodeWav(new Float32Array(), 16000).byteLength, 44);
});

test("Stopping capture from a segment callback does not re-emit or recurse", () => {
  let calls = 0;
  const segmenter = new AudioSegmenter(16000, () => {
    calls++;
    segmenter.flush();
  });
  segmenter.push(new Float32Array(16000).fill(0.1));
  segmenter.flush();
  assert.equal(calls, 1);
});

// --- Segmenter: adaptive noise floor, short bursts, soft and hard cuts ---

const RATE = 16000;
/** Frames of `seconds` audio, 2048 samples each like the capture worklet. */
function* frames(seconds, sample) {
  const total = Math.round(seconds * RATE);
  for (let at = 0; at < total; at += 2048) {
    const frame = new Float32Array(Math.min(2048, total - at));
    for (let i = 0; i < frame.length; i++) frame[i] = sample((at + i) / RATE);
    yield frame;
  }
}
/** Deterministic noise in [-1, 1]. */
function noise(seed = 7) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;
}
function record() {
  const out = [];
  const segmenter = new AudioSegmenter(RATE, (wav, info) => out.push({ wav, info }));
  const feed = (seconds, sample) => {
    for (const frame of frames(seconds, sample)) segmenter.push(frame);
  };
  return { out, segmenter, feed };
}
const seconds = (wav) => (wav.byteLength - 44) / 2 / RATE;
const pcm = (wav) => new Int16Array(wav.slice(44));
const silence = () => 0;

test("Steady background noise above the old fixed threshold sends nothing; speech over it still does", () => {
  const { out, segmenter, feed } = record();
  const fan = noise();
  // RMS ≈ 0.015: the old 0.006 threshold took this for nonstop speech.
  const room = () => fan() * 0.026;
  feed(5, room);
  assert.equal(out.length, 0, "a running fan is not speech");
  feed(1.2, (t) => room(t) + 0.1);
  feed(0.6, room);
  assert.equal(out.length, 1, "a voice over the fan is still heard");
  feed(3, room);
  segmenter.flush();
  assert.equal(out.length, 1, "the room after the voice is not speech");
});

test("A slowly rising noise floor is followed; a quiet room keeps the original sensitivity", () => {
  const { out, feed } = record();
  const hiss = noise(3);
  feed(10, (t) => hiss() * (0.003 + 0.0032 * t)); // RMS 0.002 → 0.02 over 10 s
  assert.equal(out.length, 0);

  const quiet = record();
  quiet.feed(1, silence);
  quiet.feed(0.8, () => 0.008); // just above 0.006
  quiet.feed(0.6, silence);
  assert.equal(quiet.out.length, 1);
});

test("Bursts under 180 ms (keys, clicks) are dropped; a short word is kept", () => {
  const { out, segmenter, feed } = record();
  feed(1, silence);
  for (let i = 0; i < 4; i++) {
    feed(0.06, () => 0.3); // a key press
    feed(0.5, silence);
  }
  feed(0.12, () => 0.3);
  feed(1, silence);
  assert.equal(out.length, 0, "clicks are not sent");
  feed(0.12, () => 0.3);
  segmenter.flush();
  assert.equal(out.length, 0, "a click pending at stop is not sent either");
  feed(0.3, () => 0.1); // "Yes."
  feed(0.6, silence);
  assert.equal(out.length, 1);
});

test("Between 3.5 s and 6 s a 140 ms pause ends a segment; before 3.5 s it does not", () => {
  const early = record();
  early.feed(1, silence);
  early.feed(2, () => 0.1);
  early.feed(0.2, silence);
  early.feed(1, () => 0.1);
  early.feed(0.6, silence);
  assert.equal(early.out.length, 1, "a short pause at 2 s is part of the sentence");

  const late = record();
  late.feed(1, silence);
  late.feed(4, () => 0.1);
  late.feed(0.2, silence);
  late.feed(1, () => 0.1);
  late.feed(0.6, silence);
  assert.equal(late.out.length, 2);
  const first = seconds(late.out[0].wav);
  assert.ok(first > 4 && first < 4.5, `cut at the pause, not later (${first.toFixed(2)} s)`);
  assert.equal(late.out[1].info.overlap, 0, "a cut at a pause repeats nothing");
});

test("At 6 s a segment is cut at the quietest moment; a silent dip needs no overlap", () => {
  const { out, feed } = record();
  feed(1, silence);
  feed(5.2, () => 0.1);
  feed(0.06, silence); // a gap between two words, too short for a soft cut
  feed(2, () => 0.1);
  feed(0.6, silence);
  assert.equal(out.length, 2);
  const first = seconds(out[0].wav);
  assert.ok(first > 5.3 && first <= 6, `cut in the gap (${first.toFixed(2)} s)`);
  assert.equal(out[1].info.overlap, 0);
});

test("Speech with no gap at all is cut at 6 s and the next segment repeats the last 180 ms", () => {
  const { out, feed } = record();
  feed(1, silence);
  // Voiced throughout, its loudness rising and falling like syllables.
  const voice = (t) => 0.1 * (1 + 0.5 * Math.sin(2 * Math.PI * 3 * t)) * (Math.floor(t * 800) % 2 ? 1 : -1);
  feed(7.5, voice);
  feed(0.6, silence);
  assert.equal(out.length, 2);
  const [a, b] = out;
  assert.ok(seconds(a.wav) >= 5 && seconds(a.wav) <= 6.001, "never longer than 6 s");
  assert.equal(a.info.overlap, 0);
  assert.ok(Math.abs(b.info.overlap - 0.18) < 0.001, "the next segment says what it repeats");
  const overlap = Math.round(0.18 * RATE);
  assert.deepEqual(
    [...pcm(b.wav).subarray(0, overlap)],
    [...pcm(a.wav).subarray(-overlap)],
    "it starts with the end of the previous one",
  );
});

test("Text repeated across a cut inside a word is removed once", () => {
  assert.equal(trimSeamRepeat("we start in London and", "and Austin next."), "Austin next.");
  assert.equal(trimSeamRepeat("roll out to Austin", "tin. Then Singapore"), "Then Singapore");
  assert.equal(trimSeamRepeat("我们讨论人工智", "智能的应用"), "能的应用");
  assert.equal(trimSeamRepeat("the price is fine", "We can start"), "We can start");
  assert.equal(trimSeamRepeat("", "Hello"), "Hello");
});
