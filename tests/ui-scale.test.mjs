// The interface size: four steps, the whole page zoomed, and layout
// breakpoints taken at the width the zoomed page really has.
import test from "node:test";
import assert from "node:assert/strict";
import { UI_SCALES, cleanScale, effectiveWidth, scaleAttribute, scaledQuery } from "../src/lib/ui-scale.mjs";

test("Four sizes, standard by default; anything else is standard", () => {
  assert.deepEqual(UI_SCALES, [0.9, 1, 1.1, 1.25]);
  for (const s of UI_SCALES) assert.equal(cleanScale(s), s);
  for (const bad of [undefined, null, 0, 2, "1.25", Number.NaN]) assert.equal(cleanScale(bad), 1, String(bad));
  assert.deepEqual(UI_SCALES.map(scaleAttribute), ["90", null, "110", "125"]);
});

test("A breakpoint is where the zoomed page is that wide", () => {
  assert.equal(scaledQuery("(min-width: 860px)", 1), "(min-width: 860px)");
  assert.equal(scaledQuery("(min-width: 860px)", 1.25), "(min-width: 1075px)");
  assert.equal(scaledQuery("(max-width: 859px)", 1.1), "(max-width: 944.9px)");
  assert.equal(scaledQuery("(prefers-reduced-motion: reduce)", 1.25), "(prefers-reduced-motion: reduce)");
  assert.equal(effectiveWidth(1440, 1.25), 1152);
  assert.equal(effectiveWidth(760, 0.9), 844.4);
});
