import test from "node:test";
import assert from "node:assert/strict";
import {
  ChangeTracker,
  SAMPLE_H,
  SAMPLE_W,
  detectVerticalScroll,
  lumaSample,
} from "../src/lib/frame-diff.mjs";

// A grayscale sample: white page, a few dark "text lines" that depend on the
// slide, an optional noisy webcam tile and a small cursor.
function sample({ slide = 0, scroll = 0, noise = false, cursor = -1 } = {}) {
  const px = new Uint8Array(SAMPLE_W * SAMPLE_H).fill(250);
  const set = (x, y, v) => {
    if (x >= 0 && y >= 0 && x < SAMPLE_W && y < SAMPLE_H) px[y * SAMPLE_W + x] = v;
  };
  for (let line = 0; line < 6; line++) {
    const y0 = 12 + line * 14 - scroll;
    // Each slide has its own word lengths, so the same layout still differs.
    for (let x = 10; x < 150; x++)
      if (((x * (slide + 3) + line * 7) % 11) < 7)
        for (let y = y0; y < y0 + 4; y++) set(x, y, 40);
  }
  if (noise)
    for (let y = 80; y < 104; y++)
      for (let x = 160; x < 188; x++) set(x, y, Math.floor(Math.random() * 256));
  if (cursor >= 0)
    for (let y = 95; y < 98; y++) for (let x = cursor; x < cursor + 3; x++) set(x, y, 0);
  return px;
}

/** Feeds samples one second apart; returns the times at which a screen settled. */
function run(tracker, frames, start = 0) {
  const settled = [];
  frames.forEach((f, i) => {
    const now = start + i * 1000;
    if (tracker.push(f, now) === "settled") {
      tracker.commit(now);
      settled.push(i);
    }
  });
  return settled;
}

test("The first screen is captured once it has been still for a moment", () => {
  const t = new ChangeTracker();
  assert.deepEqual(run(t, [sample(), sample(), sample(), sample()]), [1]);
});

test("A moving cursor and a webcam tile never count as a new screen", () => {
  const t = new ChangeTracker();
  const frames = Array.from({ length: 30 }, (_, i) =>
    sample({ noise: true, cursor: 20 + ((i * 17) % 120) }),
  );
  const settled = run(t, frames);
  assert.equal(settled.length, 1, `settled at ${settled}`);
  assert.ok(settled[0] <= 6, "the webcam is ignored within a few seconds");
});

test("A slide change is captured within about two seconds, despite the webcam", () => {
  const t = new ChangeTracker();
  const frames = [
    ...Array.from({ length: 10 }, (_, i) => sample({ noise: true, cursor: 30 + i * 9 })),
    ...Array.from({ length: 6 }, (_, i) => sample({ slide: 1, noise: true, cursor: 90 - i * 9 })),
  ];
  const settled = run(t, frames);
  assert.equal(settled.length, 2, `settled at ${settled}`);
  assert.ok(settled[1] - 10 <= 2, `second screen at sample ${settled[1]}`);
});

test("Scrolling is captured after it stops, not while it moves", () => {
  const t = new ChangeTracker();
  const frames = [
    ...Array.from({ length: 4 }, () => sample()),
    ...Array.from({ length: 5 }, (_, i) => sample({ scroll: (i + 1) * 5 })),
    ...Array.from({ length: 8 }, () => sample({ scroll: 25 })),
  ];
  const settled = run(t, frames);
  assert.equal(settled.length, 2, `settled at ${settled}`);
  // Sample 8 is the first one at the final position.
  assert.ok(settled[1] >= 8, "nothing while scrolling");
  assert.ok(settled[1] <= 12, `captured at sample ${settled[1]} after the scroll stopped`);
});

test("Rapid slide flipping waits for the minimum gap between captures", () => {
  const t = new ChangeTracker({ minGapMs: 3000 });
  const frames = [sample(), sample(), sample({ slide: 1 }), sample({ slide: 1 })];
  const settled = run(t, frames);
  assert.deepEqual(settled, [1], "slide 1 settles too soon after the first capture");
  assert.equal(t.ready(5000), true, "it becomes ready once the gap has passed");
});

test("Going back to an earlier slide is recognized; a different slide is not", () => {
  const t = new ChangeTracker();
  const earlier = [
    { key: "a", sample: sample({ slide: 0 }) },
    { key: "b", sample: sample({ slide: 1 }) },
  ];
  assert.equal(t.findSame(sample({ slide: 1, cursor: 50 }), earlier), "b");
  assert.equal(t.findSame(sample({ slide: 2 }), earlier), undefined);
});

test("RGBA pixels become a luma sample", () => {
  const rgba = new Uint8ClampedArray(SAMPLE_W * SAMPLE_H * 4).fill(255);
  rgba.set([0, 0, 0, 255], 0);
  const luma = lumaSample(rgba);
  assert.equal(luma.length, SAMPLE_W * SAMPLE_H);
  assert.equal(luma[0], 0);
  assert.ok(luma[1] >= 254);
});

function pptSample(bullets) {
  const px = new Uint8Array(SAMPLE_W * SAMPLE_H).fill(250);
  for (let line = 0; line < bullets; line++) {
    const y0 = 12 + line * 14;
    for (let x = 10; x < 150; x++) {
      if (((x * 3 + line * 7) % 11) < 7) {
        for (let y = y0; y < y0 + 4; y++) px[y * SAMPLE_W + x] = 40;
      }
    }
  }
  return px;
}

test("detectVerticalScroll separates document scroll from progressive PPT builds and slide changes", () => {
  const baseDoc = sample({ scroll: 0 });
  const scrolledDoc = sample({ scroll: 25 });
  const scrollInfo = detectVerticalScroll(baseDoc, scrolledDoc);
  assert.equal(scrollInfo.scrolled, true);
  assert.ok(Math.abs(scrollInfo.dy) >= 20);

  const slideDiff = detectVerticalScroll(sample({ slide: 0 }), sample({ slide: 1 }));
  assert.equal(slideDiff.scrolled, false);

  const pptDiff = detectVerticalScroll(pptSample(2), pptSample(3));
  assert.equal(pptDiff.scrolled, false);
});

test("Micro-scrolls under minScrollRatio are ignored; document scroll uses longer gap while progressive PPT settles quickly", () => {
  const microTracker = new ChangeTracker();
  const microFrames = [
    sample(),
    sample(),
    ...Array.from({ length: 10 }, () => sample({ scroll: 8 })),
  ];
  assert.deepEqual(run(microTracker, microFrames), [1]);

  // Progressive bullet reveals stay on fast settleMs / minGapMs (3s).
  const pptTracker = new ChangeTracker({ settleMs: 700, minGapMs: 3000, scrollMinGapMs: 6000 });
  pptTracker.push(pptSample(1), 0);
  assert.equal(pptTracker.push(pptSample(1), 1000), "settled");
  pptTracker.commit(1000);
  assert.equal(pptTracker.push(pptSample(2), 2000), "moving");
  assert.equal(pptTracker.push(pptSample(2), 4000), "settled");
  pptTracker.commit(4000);

  // Pure document scroll enforces scrollMinGapMs (6s) before accepting another scroll frame.
  const docTracker = new ChangeTracker({ settleMs: 700, minGapMs: 3000, scrollSettleMs: 2200, scrollMinGapMs: 6000 });
  docTracker.push(sample({ scroll: 0 }), 0);
  assert.equal(docTracker.push(sample({ scroll: 0 }), 1000), "settled");
  docTracker.commit(1000);
  docTracker.push(sample({ scroll: 20 }), 1500);
  assert.equal(docTracker.push(sample({ scroll: 20 }), 4000), "waiting", "2.5s elapsed is still inside 6s scroll gap");
  assert.equal(docTracker.push(sample({ scroll: 20 }), 7100), "settled");
});
