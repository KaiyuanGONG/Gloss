// Reading a saved meeting again: which screen was up at a moment, which
// picture stands for it, and the timeline the replay shows.
import test from "node:test";
import assert from "node:assert/strict";
import { nearestIndex, pictureOf, screenAt, screenEvents, timeline } from "../src/lib/replay.mjs";

const meeting = {
  utterances: [
    { at: 1000, en: "Before any screen.", speaker: "them", spk: "A" },
    { at: 2500, en: "On the first slide.", speaker: "them", spk: "A" },
    { at: 4000, en: "What about pricing?", speaker: "them", spk: "A", isQuestion: true },
    { at: 7000, en: "Back on the overview.", speaker: "me" },
  ],
  screens: [
    { at: 2000, n: 1, title: "Overview", imageOf: 2 },
    { at: 3000, n: 2, title: "Overview, filled in", image: "screens/002.jpg" },
    { at: 5000, n: 4, title: "Pricing", image: "screens/004.jpg" },
  ],
  // Screen 5 was a return to screen 2; a return to a screen that was not kept is ignored.
  returns: [
    { at: 6000, n: 2 },
    { at: 6500, n: 9 },
  ],
  checkpoints: [{ from: 1000, to: 4000, title: "So far", points: [] }],
};

test("the screen in effect is the last one shown no later than the moment", () => {
  assert.equal(screenAt(meeting, 1000), null, "nothing was shared yet");
  assert.equal(screenAt(meeting, 2000).n, 1);
  assert.equal(screenAt(meeting, 2999).n, 1);
  assert.equal(screenAt(meeting, 4000).n, 2);
  assert.equal(screenAt(meeting, 5500).n, 4);
  assert.equal(screenAt(meeting, 7000).n, 2, "after going back to an earlier screen");
  assert.deepEqual(screenEvents(meeting).map((e) => [e.at, e.screen.n, !!e.back]), [[2000, 1, false], [3000, 2, false], [5000, 4, false], [6000, 2, true]]);
  assert.equal(screenAt({ screens: [] }, 5000), null);
});

test("a screen's picture is its own, or that of the screen that stands for it", () => {
  assert.equal(pictureOf(meeting, meeting.screens[1]), "screens/002.jpg");
  assert.equal(pictureOf(meeting, meeting.screens[0]), "screens/002.jpg", "a page that filled in step by step");
  assert.equal(pictureOf({ screens: [{ n: 1 }] }, { n: 1 }), null, "saved without pictures");
  assert.equal(pictureOf(meeting, null), null);
});

test("the closest item in time", () => {
  const answers = [{ at: 4100 }, { at: 6900 }];
  assert.equal(nearestIndex(answers, 1000), 0);
  assert.equal(nearestIndex(answers, 5400), 0);
  assert.equal(nearestIndex(answers, 5600), 1);
  assert.equal(nearestIndex([], 5000), -1);
});

test("the timeline puts speech, screens and notes in order", () => {
  const rows = timeline(meeting);
  assert.deepEqual(
    rows.map((r) => (r.kind === "speech" ? `line ${r.i}` : r.kind === "screen" ? `${r.back ? "back to" : "screen"} ${r.screen.n}` : `note ${r.n}`)),
    ["line 0", "screen 1", "line 1", "screen 2", "line 2", "note 1", "screen 4", "back to 2", "line 3"],
  );
  // The same voice goes on under one name, unless a question starts or something came between.
  assert.deepEqual(rows.filter((r) => r.kind === "speech").map((r) => r.follows), [false, false, false, false]);
  const talk = timeline({ utterances: [{ at: 1, en: "a", spk: "A" }, { at: 2, en: "b", spk: "A" }, { at: 3, en: "c", spk: "B" }, { at: 200_000, en: "d", spk: "B" }], screens: [], checkpoints: [] });
  assert.deepEqual(talk.map((r) => r.follows), [false, true, false, false]);
});
