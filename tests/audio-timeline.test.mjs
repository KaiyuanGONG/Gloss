import test from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_FILE,
  MAX_AUDIO_FILES,
  audioBaseType,
  audioDuration,
  audioFileAt,
  audioFileName,
  audioSecondAt,
  audioSegments,
  cleanAudio,
  lineIndexAt,
  lineRecorded,
  lineSeekSecond,
  lineStart,
  lineStarts,
  meetingTimeAt,
  spokenMs,
} from "../src/lib/audio-timeline.mjs";

const T = Date.UTC(2026, 11, 6, 9, 0, 0);
const s = (n) => n * 1000;
// Recorded 0–60 s, paused 60–120 s, recorded again 120–150 s.
const segments = audioSegments([{ fromAt: T + s(120), toAt: T + s(150) }, { fromAt: T, toAt: T + s(60) }]);

test("recorded stretches become a timeline in order, with the pause left out", () => {
  assert.deepEqual(segments, [
    { fromAt: T, toAt: T + s(60), offsetSec: 0 },
    { fromAt: T + s(120), toAt: T + s(150), offsetSec: 60 },
  ]);
  assert.equal(audioDuration(segments), 90);
  assert.equal(audioDuration([]), 0);
});

test("overlapping, empty and broken stretches are cut or dropped", () => {
  const timeline = audioSegments([
    { fromAt: T, toAt: T + s(10) },
    { fromAt: T + s(5), toAt: T + s(20) },
    { fromAt: T + s(30), toAt: T + s(30) },
    { fromAt: T + s(40), toAt: T + s(35) },
    { fromAt: "x", toAt: T },
    null,
  ]);
  assert.deepEqual(timeline, [
    { fromAt: T, toAt: T + s(10), offsetSec: 0 },
    { fromAt: T + s(10), toAt: T + s(20), offsetSec: 10 },
  ]);
  assert.deepEqual(audioSegments(undefined), []);
});

test("meeting time maps to recording seconds and back; a pause maps to where recording resumed", () => {
  assert.equal(audioSecondAt(segments, T + s(30)), 30);
  assert.equal(audioSecondAt(segments, T + s(90)), 60, "paused: where it resumed");
  assert.equal(audioSecondAt(segments, T + s(135)), 75);
  assert.equal(audioSecondAt(segments, T - s(10)), 0, "before the start");
  assert.equal(audioSecondAt(segments, T + s(500)), 90, "after the end");
  assert.equal(audioSecondAt([], T), 0);
  assert.equal(meetingTimeAt(segments, 30), T + s(30));
  assert.equal(meetingTimeAt(segments, 75), T + s(135));
  assert.equal(meetingTimeAt(segments, 60), T + s(60), "the boundary belongs to the first stretch");
  assert.equal(meetingTimeAt(segments, 999), T + s(150));
  for (const sec of [0, 12.5, 59.9, 60.5, 89]) assert.equal(audioSecondAt(segments, meetingTimeAt(segments, sec)), sec);
});

test("a line starts where its audio segment began; without one it is estimated back from when it was heard", () => {
  assert.equal(lineStart({ at: T + s(9), spokenAt: T + s(4), heardAt: T + s(7), en: "Hello there" }), T + s(4));
  // Heard at 7 s; "Shall we start with the budget" is 6 words, about 2.3 s.
  assert.equal(lineStart({ at: T + s(9), heardAt: T + s(7), en: "Shall we start with the budget" }), T + s(7) - spokenMs("Shall we start with the budget"));
  assert.equal(lineStart({ at: T + s(9), en: "OK" }), T + s(9) - 1000, "at least a second");
  assert.equal(spokenMs("我们下周开始试点"), Math.round((8 / 4.5) * 1000));
  assert.equal(spokenMs("word ".repeat(200)), 8000, "at most eight seconds");
  assert.equal(lineStart(null), 0);
});

test("playing a line starts 0.25 s early, never before the start of the recording", () => {
  assert.equal(lineSeekSecond(segments, { at: T + s(40), spokenAt: T + s(31), en: "x" }), 30.75);
  assert.equal(lineSeekSecond(segments, { at: T + s(140), spokenAt: T + s(130), en: "x" }), 69.75);
  assert.equal(lineSeekSecond(segments, { at: T + s(2), spokenAt: T + 100, en: "x" }), 0);
  assert.equal(lineSeekSecond(segments, { at: T + s(40), spokenAt: T + s(31), en: "x" }, 1), 30);
});

test("only lines said while recording can be played", () => {
  assert.equal(lineRecorded(segments, { at: T + s(10), spokenAt: T + s(8), en: "x" }), true);
  // Transcribed after the pause began, but said before it.
  assert.equal(lineRecorded(segments, { at: T + s(63), spokenAt: T + s(59), en: "x" }), true);
  assert.equal(lineRecorded(segments, { at: T + s(95), spokenAt: T + s(90), en: "x" }), false, "said while paused");
  assert.equal(lineRecorded(segments, { at: T - s(30), en: "x" }), false, "before recording");
  assert.equal(lineRecorded([], { at: T, en: "x" }), false);
});

test("the line heard at a second is the last one that had started by then", () => {
  const lines = [
    { at: T + s(6), spokenAt: T + s(2), en: "a" },
    { at: T + s(12), spokenAt: T + s(8), en: "b" },
    // Out of order by a little: starts never go backwards.
    { at: T + s(13), spokenAt: T + s(7.5), en: "c" },
    { at: T + s(130), spokenAt: T + s(125), en: "d" },
  ];
  const starts = lineStarts(lines);
  assert.deepEqual(starts, [T + s(2), T + s(8), T + s(8), T + s(125)]);
  assert.equal(lineIndexAt(segments, starts, 1), -1);
  assert.equal(lineIndexAt(segments, starts, 5), 0);
  assert.equal(lineIndexAt(segments, starts, 8), 2);
  assert.equal(lineIndexAt(segments, starts, 64), 2, "after the pause, before the next line");
  assert.equal(lineIndexAt(segments, starts, 66), 3);
  assert.equal(lineIndexAt([], starts, 5), -1);
  assert.equal(lineIndexAt(segments, [], 5), -1);
});

test("file names and types: Opus in WebM, AAC in MP4, Opus in Ogg", () => {
  assert.equal(audioBaseType("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(audioBaseType("audio/mp4; codecs=\"mp4a.40.2\""), "audio/mp4");
  assert.equal(audioBaseType("video/webm"), "");
  assert.equal(audioBaseType("audio/webm;codecs=opus;x=<script>"), "");
  assert.equal(audioBaseType(42), "");
  assert.equal(audioFileName("audio/webm;codecs=opus"), "audio.webm");
  assert.equal(audioFileName("audio/mp4", 1), "audio-2.m4a");
  assert.equal(audioFileName("audio/ogg;codecs=opus", 7), "audio-8.ogg");
  assert.equal(audioFileName("audio/ogg", 8), "audio-9.ogg");
  assert.equal(MAX_AUDIO_FILES, 64);
  for (let i = 0; i < MAX_AUDIO_FILES; i++) assert.ok(AUDIO_FILE.test(audioFileName("audio/ogg", i)));
  assert.equal(audioFileName("audio/ogg", MAX_AUDIO_FILES), "");
  for (const n of ["1", "09", "65", "128"]) assert.ok(!AUDIO_FILE.test(`audio-${n}.ogg`));
  assert.equal(audioFileName("text/plain"), "");
});

test("a saved recording's description is checked and its offsets worked out again", () => {
  const audio = cleanAudio({
    mime: "audio/webm;codecs=opus",
    durationSec: 9999,
    bytes: -1,
    segments: [{ fromAt: T + s(120), toAt: T + s(150), offsetSec: 7 }, { fromAt: T, toAt: T + s(60), offsetSec: 99 }],
    files: [
      { name: "audio.webm", durationSec: 60, bytes: 1000, startSec: 50 },
      { name: "../meeting.json", durationSec: 1, bytes: 1 },
      { name: "audio-2.m4a", durationSec: 1, bytes: 1 },
      { name: "audio.webm", durationSec: 1, bytes: 1 },
      { name: "audio-2.webm", durationSec: 30, bytes: 500.5 },
    ],
  });
  assert.deepEqual(audio, {
    mime: "audio/webm;codecs=opus",
    durationSec: 90,
    bytes: 1000,
    segments,
    files: [
      { name: "audio.webm", startSec: 0, durationSec: 60, bytes: 1000 },
      { name: "audio-2.webm", startSec: 60, durationSec: 30, bytes: 0 },
    ],
  });
  // Older meetings have none; a broken one is left out.
  for (const value of [undefined, null, "audio.webm", [], { mime: "audio/webm" }, { mime: "text/html", files: [{ name: "audio.webm", durationSec: 1 }] },
    { mime: "audio/webm", files: [{ name: "audio.webm", durationSec: -1 }] }]) assert.equal(cleanAudio(value), undefined);
});

test("a second of the whole recording is found in the file that holds it", () => {
  const audio = cleanAudio({ mime: "audio/webm", segments: [], files: [{ name: "audio.webm", durationSec: 60 }, { name: "audio-2.webm", durationSec: 30 }] });
  assert.deepEqual(audioFileAt(audio, 10), { index: 0, local: 10 });
  assert.deepEqual(audioFileAt(audio, 60), { index: 1, local: 0 });
  assert.deepEqual(audioFileAt(audio, 75.5), { index: 1, local: 15.5 });
  assert.deepEqual(audioFileAt(audio, 500), { index: 1, local: 30 });
  assert.deepEqual(audioFileAt(audio, -3), { index: 0, local: 0 });
  assert.deepEqual(audioFileAt(undefined, 3), { index: -1, local: 0 });
});
