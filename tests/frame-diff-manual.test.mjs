import test from "node:test";
import assert from "node:assert/strict";
import { ChangeTracker, SAMPLE_W, SAMPLE_H } from "../src/lib/frame-diff.mjs";

test("manual B replaces both the last automatic sample A and the comparison baseline", () => {
  const tracker = new ChangeTracker();
  const a = new Uint8Array(SAMPLE_W * SAMPLE_H);
  const b = a.slice().fill(240);
  tracker.push(a, 100);
  tracker.candidate.scrolled = true;
  tracker.commit(200, b);
  assert.equal(tracker.reference, b);
  assert.equal(tracker.last, b);
  assert.equal(tracker.candidate, null);
  assert.equal(tracker.lastCommittedScrolled, false);
  assert.equal(tracker.push(b.slice(), 300), "same");
  assert.equal(tracker.push(a, 400), "moving");
});

test("automatic commit keeps the latest sample even when the candidate is older", () => {
  const tracker = new ChangeTracker();
  const a = new Uint8Array(SAMPLE_W * SAMPLE_H);
  const b = a.slice();
  b[0] = 1;
  tracker.push(a, 0);
  assert.equal(tracker.push(b, 1000), "settled");
  assert.equal(tracker.candidate.sample, a);
  tracker.commit(1000);
  assert.equal(tracker.reference, b);
});
