import test from "node:test";
import assert from "node:assert/strict";
import {
  checkpointLine,
  parseCheckpoint,
  planCheckpoint,
} from "../src/lib/checkpoints.mjs";
import { memoryChunks } from "../src/lib/memory.mjs";

const T = 1_700_000_000_000;
const lines = (...seconds) => seconds.map((s) => ({ at: T + s * 1000 }));
const base = { screens: [], checkpoints: [], intervalMs: 120_000 };

test("a note comes every interval once enough was said", () => {
  const speech = lines(0, 10, 20, 30, 40);
  assert.equal(planCheckpoint({ ...base, speech, now: T + 60_000 }), null);
  assert.deepEqual(planCheckpoint({ ...base, speech, now: T + 121_000 }), {
    from: T,
    to: T + 40_000,
    trigger: "time",
  });
  assert.equal(
    planCheckpoint({ ...base, speech: lines(0, 10), now: T + 300_000 }),
    null,
    "two sentences are not worth a note",
  );
});

test("the next note starts after the previous one", () => {
  const speech = lines(0, 10, 20, 30, 130, 140, 150, 160);
  const checkpoints = [{ to: T + 30_000, at: T + 125_000 }];
  assert.equal(planCheckpoint({ ...base, speech, checkpoints, now: T + 200_000 }), null);
  assert.deepEqual(planCheckpoint({ ...base, speech, checkpoints, now: T + 250_000 }), {
    from: T + 130_000,
    to: T + 160_000,
    trigger: "time",
  });
});

test("a new slide closes what was said over the previous one", () => {
  const speech = lines(0, 10, 20, 30, 50, 60);
  const screens = [{ at: T + 5_000 }, { at: T + 45_000 }];
  // The first slide had one sentence before it; the second had four.
  assert.deepEqual(planCheckpoint({ ...base, speech, screens, now: T + 70_000 }), {
    from: T,
    to: T + 30_000,
    trigger: "screen",
  });
  // Too soon after the last note: wait.
  const checkpoints = [{ to: T - 1, at: T + 40_000 }];
  assert.equal(planCheckpoint({ ...base, speech, screens, checkpoints, now: T + 70_000 }), null);
});

test("stopping or asking writes a note for what is left", () => {
  const speech = lines(0, 10);
  assert.deepEqual(planCheckpoint({ ...base, speech, now: T + 20_000, final: true }), {
    from: T,
    to: T + 10_000,
    trigger: "final",
  });
  assert.equal(planCheckpoint({ ...base, speech: lines(0), now: T, final: true }), null);
  assert.equal(planCheckpoint({ ...base, speech: lines(0), now: T, manual: true }).trigger, "manual");
  assert.equal(planCheckpoint({ ...base, speech: [], now: T, manual: true }), null);
});

test("notes parse while streaming and read as one memory line", () => {
  assert.deepEqual(parseCheckpoint("TITLE: 预算与时间\n- 预算 15 万美元\n- → 我方：周五前发报价"), {
    skip: false,
    title: "预算与时间",
    points: ["预算 15 万美元", "→ 我方：周五前发报价"],
  });
  assert.equal(parseCheckpoint("SKIP").skip, true);
  const line = checkpointLine({ from: T, to: T + 60_000, title: "预算", points: ["15 万美元"] });
  assert.match(line, /^\[\d\d:\d\d–\d\d:\d\d\] NOTES: 「预算」 15 万美元$/);
});

test("memory left out of the budget is replaced by the notes that cover it", () => {
  const speech = Array.from({ length: 200 }, (_, i) => ({
    at: T + i * 1000,
    kind: "speech",
    who: "them",
    text: `Sentence number ${i}.`,
  }));
  const notes = [
    { from: T, to: T + 59_000, title: "开场", points: ["介绍团队"] },
    { from: T + 60_000, to: T + 120_000, title: "预算", points: ["15 万美元"] },
    { from: T + 190_000, to: T + 199_000, title: "收尾", points: ["下周再谈"] },
  ];
  const { earlier, omitted } = memoryChunks(speech, 3000, notes);
  assert.ok(omitted > 0);
  assert.match(earlier, /NOTES: 「开场」 介绍团队/);
  assert.doesNotMatch(earlier, /收尾/, "notes about what is still in memory are not repeated");
});
