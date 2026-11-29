// Widths of the right-hand columns, worked out again for every window size:
// a width the user dragged is kept where it fits, the answers never take more
// than half the window, and the transcript keeps at least 360px.
import test from "node:test";
import assert from "node:assert/strict";
import { columnWidths } from "../src/lib/columns.mjs";

test("A dragged answer column shrinks with the window and gives the transcript its room back", () => {
  assert.deepEqual(columnWidths({ width: 1600, right: 700 }), { right: 700, screens: 0 });
  assert.deepEqual(columnWidths({ width: 1000, right: 700 }), { right: 500, screens: 0 }, "half the window at most");
  assert.deepEqual(columnWidths({ width: 860, right: 700 }), { right: 430, screens: 0 });
  // Never under its own minimum, and never squeezing the transcript under 360px.
  assert.deepEqual(columnWidths({ width: 860, right: 100 }), { right: 340, screens: 0 });
  // From the narrowest two-column window up, whatever was dragged.
  for (const width of [860, 900, 1024, 1280]) {
    const { right } = columnWidths({ width, right: 5000 });
    assert.ok(width - right - 1 >= 360, `${width}: transcript ${width - right - 1}px`);
  }
});

test("Without a dragged width the answers follow the window", () => {
  assert.equal(columnWidths({ width: 1000, right: null }).right, 380);
  assert.equal(columnWidths({ width: 2000, right: null }).right, 600);
  assert.equal(columnWidths({ width: 860, right: null }).right, 340);
});

test("With the screens pinned as a third column, the transcript still keeps 360px", () => {
  for (const width of [1560, 1700, 1920]) {
    const { right, screens } = columnWidths({ width, right: 900, screens: 900, pinned: true });
    assert.ok(width - right - screens - 2 >= 360, `${width}: transcript ${width - right - screens - 2}px`);
    assert.ok(screens >= 300 && right >= 340, `${width}: ${screens} / ${right}`);
  }
  assert.deepEqual(columnWidths({ width: 1920, right: 500, screens: 400, pinned: true }), { right: 500, screens: 400 });
});
