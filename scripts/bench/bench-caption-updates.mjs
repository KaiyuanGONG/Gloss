// Run from the repository root with Node. Measures assembler updates only, not STT or rendering.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { TranscriptAssembler } from "../../src/lib/speech/assembler.mjs";

const baseline = process.argv[2] ?? "c97be5f";
if (!/^[0-9a-f]{7,40}$/i.test(baseline)) throw new Error("Specify a trusted local baseline commit SHA.");
const path = "src/lib/speech/assembler.mjs";
// Resolve the baseline's relative imports against the same dependencies as the working tree.
const code = execFileSync("git", ["show", baseline + ":" + path], { encoding: "utf8" })
  .replace(/from "([^"]+)"/g, (_, specifier) => 'from "' + new URL(specifier, pathToFileURL(path)) + '"');
const { TranscriptAssembler: Baseline } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

function measure(Assembler, history, updates) {
  const assembler = new Assembler({ bus: null, expectRefine: false });
  for (let i = 0; i < history; i++) {
    assembler.push({
      type: "final", source: "chunk", rev: 1, segmentId: "m:system:" + i,
      span: { start: i * 2000, end: i * 2000 + 1500 }, text: "Budget cycle " + i + ".",
    });
  }
  const start = history * 2000;
  const began = performance.now();
  for (let i = 0; i < updates; i++) {
    assembler.push({
      type: "partial", stableChars: 0, rev: i + 1, segmentId: "m:system:" + history,
      span: { start, end: start + i }, text: "The current estimate is " + i,
    });
  }
  const elapsed = performance.now() - began;
  const rows = assembler.getRows();
  assert.equal(rows.length, history + 1);
  assert.equal(rows.at(-1).text, "The current estimate is " + (updates - 1));
  return elapsed;
}

measure(Baseline, 100, 1000);
measure(TranscriptAssembler, 100, 1000);
for (const history of [3000, 6000]) {
  const samples = Array.from({ length: 5 }, () => [measure(Baseline, history, 2000), measure(TranscriptAssembler, history, 2000)]);
  const [beforeMs, afterMs] = [0, 1].map(k => samples.map(row => row[k]).sort((a, b) => a - b)[2]);
  console.log({ baseline, history, updates: 2000, rounds: samples.length, beforeMs, afterMs, speedup: beforeMs / afterMs });
}
