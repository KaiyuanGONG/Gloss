// From the repo root: node scripts/bench/bench-screen-scroll.mjs [trusted baseline SHA]
// Measures only the shared OCR comparison after both runtimes' 8,000-character limit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { shouldSkipAutoScreenText } from "../../src/lib/screen-content.mjs";

const baseline = process.argv[2] ?? "c97be5f";
if (!/^[0-9a-f]{7,40}$/i.test(baseline)) throw new Error("Specify a trusted local baseline commit SHA.");
const path = "src/lib/screen-content.mjs";
const code = execFileSync("git", ["show", baseline + ":" + path], { encoding: "utf8" })
  .replace(/from "([^"]+)"/g, (_, specifier) => 'from "' + new URL(specifier, pathToFileURL(path)) + '"');
const { shouldSkipAutoScreenText: original } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

const report = (rows, start) => Array.from({ length: rows }, (_, i) =>
  "Budget item " + (i + start) + " is under review").join("\n");
const distinct = start => Array.from({ length: 480 }, (_, i) => String.fromCodePoint(start + i).repeat(8)).join("\n");
const cases = [
  ["small scroll", report(24, 1), report(24, 3), { scrolled: true }],
  ["inferred scroll", report(36, 1), report(36, 9), { scrolled: false }],
  ["new page", report(40, 1), report(40, 100), { scrolled: true, recentTexts: [report(40, 200)] }],
  ["long document", report(235, 1), report(235, 70), { scrolled: true }],
  ["disjoint CJK lines", distinct(0x4e00), distinct(0x5e00), { scrolled: true, recentTexts: [distinct(0x6e00)] }],
];

function medianMs(compare, args) {
  const start = performance.now();
  compare(...args);
  const iterations = Math.max(1, Math.min(300, Math.ceil(20 / (performance.now() - start))));
  const samples = Array.from({ length: 3 }, () => {
    const began = performance.now();
    for (let i = 0; i < iterations; i++) compare(...args);
    return (performance.now() - began) / iterations;
  });
  return samples.sort((a, b) => a - b)[1];
}

for (const [scenario, previous, current, options] of cases) {
  for (const text of [previous, current, ...(options.recentTexts ?? [])]) assert.ok(text.length <= 8000);
  const args = [previous, current, options];
  assert.equal(shouldSkipAutoScreenText(...args), original(...args), scenario);
  const beforeMs = medianMs(original, args);
  const afterMs = medianMs(shouldSkipAutoScreenText, args);
  console.log({ baseline, scenario, chars: current.length, beforeMs, afterMs, speedup: beforeMs / afterMs });
}
