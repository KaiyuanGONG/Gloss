import test from "node:test";
import assert from "node:assert/strict";
import { MeetingSpeakers, SPEAKER_FEATURE_VERSION } from "../src/lib/meeting-speakers.mjs";

const feature = (value, seconds = 2.4) => ({
  vector: Array.from({ length: 25 }, () => value),
  seconds,
});

test("a brief returning voice needs a clear match and never creates or trains an identity", () => {
  const voices = new MeetingSpeakers();
  voices.observe(feature(0));
  voices.observe(feature(0));
  voices.observe(feature(8), "A");
  voices.observe(feature(8), "A");
  const before = voices.snapshot().map(s => s.count);
  const question = voices.observe(feature(0.1, 0.48), "B");
  assert.equal(question.id, "A");
  assert.equal(voices.observe(feature(4, 0.48), "A").id, "A");
  assert.equal(voices.observe(feature(8, 0.2), "A").id, "A");
  assert.deepEqual(voices.snapshot().map(s => s.count), before);
  voices.refine();
  assert.equal(question.id, "A");
});

test("one unusual turn stays provisional until another long enough turn supports a new voice", () => {
  const voices = new MeetingSpeakers();
  const a = voices.observe(feature(0));
  const b1 = voices.observe(feature(8), a.id);
  assert.equal(b1.id, "A");
  voices.attach(b1, "q1");
  const b2 = voices.observe(feature(8.1), b1.id);
  assert.equal(b1.id, "B");
  assert.equal(b2.id, "B");
  assert.deepEqual([...voices.drainChanges()], [["q1", "B"]]);
  assert.equal(voices.observe(null, "B").id, "B");
  assert.equal(voices.observe(feature(0), "B").id, "A");
  assert.equal(voices.observe(feature(8), "A").id, "B");
  assert.equal(voices.snapshot().length, 2);
});

test("interrupted or sub-two-second evidence does not spawn phantom people", () => {
  const voices = new MeetingSpeakers();
  voices.observe(feature(0));
  voices.observe(feature(10, 1));
  voices.observe(feature(10.1, 1.1));
  voices.observe(feature(0));
  voices.observe(feature(11));
  voices.observe(feature(0));
  voices.observe(feature(-10));
  assert.equal(voices.snapshot().length, 1);
});

test("the optional count cap prevents extra voices and doesn't contaminate a centre with mismatches", () => {
  const voices = new MeetingSpeakers({ max: 1 });
  voices.observe(feature(0));
  voices.observe(feature(8));
  voices.observe(feature(8));
  assert.deepEqual(voices.snapshot()[0].centroid, feature(0).vector);
});

test("a missing pitch can be learned later and unversioned compatible history can resume", () => {
  const first = new MeetingSpeakers();
  first.restore([{ id: "A", centroid: [...Array(24).fill(0), null], count: 10 }]);
  assert.equal(first.observe(feature(0)).id, "A");
  assert.equal(first.snapshot()[0].centroid.at(-1), 0);
  assert.equal(first.snapshot()[0].featureVersion, SPEAKER_FEATURE_VERSION);
  const old = new MeetingSpeakers();
  old.restore([{ id: "A", centroid: Array(192).fill(0), count: 1, featureVersion: "other" }]);
  assert.equal(old.observe(feature(0)).id, "B");
});

test("manual corrections, names and hand merges survive the pre-minutes pass", () => {
  const voices = new MeetingSpeakers();
  voices.observe(feature(0));
  const stray = voices.observe(feature(7), "A");
  voices.attach(stray, "changed");
  voices.lockRow("changed");
  voices.observe(feature(0), "A"); // no second piece of evidence
  const p = voices.observe(feature(8), "A");
  voices.attach(p, "b");
  voices.observe(feature(8.2), "A");
  voices.drainChanges();
  voices.refine();
  assert.ok(!voices.drainChanges().has("changed"));
  const named = voices.observe(feature(-8), "A");
  voices.attach(named, "named");
  voices.refine(["A"]);
  assert.ok(!voices.drainChanges().has("named"));
  voices.merge("B", "A");
  voices.refine();
  assert.equal(voices.snapshot().length, 1);
  assert.equal(p.id, "A");
  assert.equal(voices.drainChanges().size, 0);
});
