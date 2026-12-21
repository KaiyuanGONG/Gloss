import test from "node:test";
import assert from "node:assert/strict";
import { compactAnswer, preserveReferencedScreens, answerForMinutes } from "../src/lib/answer-projection.mjs";
import { answersMarkdown, meetingFiles, meetingMarkdown } from "../src/lib/meeting-markdown.mjs";

const code = "```python\ndef f(a, dp):\n    return a[0] + dp[1][2]\n```";
const solve = {
  id: "a1", at: 123, question: "How do you solve this?", mode: "reply", deep: false,
  raw: ["---REPLY---", "I reuse previous results.", "---DETAIL---", code,
    "---FOLLOWUPS---", "- Can you reduce memory?", "- Ship tomorrow?"].join("\n"),
  intent: "solve", screenId: "s1", screenN: 7, screenLabel: "Editor",
  imageRequested: true, imageAttached: false, status: "done",
};
const saved = {
  id: "a0", at: 110, question: "When?", raw: "- 下周 [1]\n---EN---\nNext week.",
  sources: [{ docId: "d", title: "Plan", offset: 0, excerpt: "Next week" }],
  retrievalMode: "keyword",
  web: { service: "Search", query: "Deadline", results: [{ title: "Calendar", url: "https://example.org", snippet: "Dates" }] },
};

test("archive whitelist keeps one answer body and preserves both old and new metadata", () => {
  assert.deepEqual(compactAnswer(saved), saved);
  const live = Object.freeze({ ...solve, detail: code, followups: ["Draft?"], reply: "copy", notes: "copy",
    image: "pixels", screen: { ocr: "raw" }, debug: "ignored", controller: {} });
  assert.deepEqual(compactAnswer(live), solve);
  const nested = { ...saved, sources: [{ ...saved.sources[0], image: "bytes" }],
    web: { ...saved.web, results: [{ ...saved.web.results[0], body: "page" }] } };
  assert.deepEqual(compactAnswer(nested), saved);
  assert.deepEqual(compactAnswer(compactAnswer(solve)), solve);
  assert.equal(compactAnswer({ ...solve, intent: "mixed", sourceRevised: true }).sourceRevised, true);
});

test("only the referenced pending ID survives next to ready and previously archived screens", () => {
  const ready = { id: "s0", n: 1, at: 1, status: "ready", title: "Intro", points: [], summary: "" };
  const pending = Object.freeze({ id: "s1", n: 7, at: 2, status: "pending", stored: true, ocr: "do not archive", image: "pixels" });
  const archived = { id: "s2", n: 8, at: 3, title: "End", points: [], summary: "" };
  const rows = [ready, pending, { ...pending, id: "unrelated" }, { ...pending, id: "failed" }, archived];
  const kept = preserveReferencedScreens(rows, [solve, solve, { ...solve, screenId: "failed", status: "error" }]);
  assert.deepEqual(kept, [ready, {
    id: "s1", n: 7, at: 2, title: "", points: [], summary: "", summaryPending: true,
  }, archived]);
  assert.deepEqual(preserveReferencedScreens(kept, [solve]), kept);
  assert.deepEqual(preserveReferencedScreens(rows, [{ ...solve, raw: " " }]), [ready, archived]);
  assert.deepEqual(preserveReferencedScreens([{ ...pending, status: "skipped" }], [solve]), []);
  const [partial] = preserveReferencedScreens([{ ...pending, title: "Task", summary: "Preview", points: ["n"] }], [solve]);
  assert.deepEqual(partial, { ...kept[1], title: "Task", summary: "Preview", points: ["n"] });
});

test("minutes label the assistant draft and exclude implementation, predictions and duplicate bodies", () => {
  const draft = answerForMinutes(compactAnswer(solve));
  assert.match(draft, /助手建议回答.*Assistant suggested reply.*I reuse previous results/);
  assert.doesNotMatch(draft, /---|return|python|reduce memory|Ship tomorrow|How do you solve/);
  assert.match(answerForMinutes(saved), /Next week/);
  assert.match(answerForMinutes({ raw: "Just notes." }), /Just notes/);
  assert.match(answerForMinutes({ raw: "---REPLY---\n---NOTES---\nKey point" }), /Key point/);
  assert.equal(answerForMinutes({ raw: "---DETAIL---\n" + code + "\n---FOLLOWUPS---\n- Who?" }), "");
  assert.doesNotMatch(answerForMinutes({ raw: "Notes.\n" + code + "\nMore." }), /return|python|\n/);
});

test("revised, unfinished, failed and malformed drafts never re-enter minutes after compaction", () => {
  for (const extra of [
    { status: "streaming" }, { status: "pending" }, { status: "error" }, { status: "cancelled" },
    { sourceRevised: true }, { truncated: true }, { error: "timeout" }, { incomplete: true },
    { streaming: true }, { done: false }, { raw: "  " }, { raw: "Broken\n---DET" }, { raw: "Open\n~~~" },
  ]) {
    const row = { ...solve, ...extra };
    assert.equal(answerForMinutes(row), "", JSON.stringify(extra));
    assert.equal(answerForMinutes(compactAnswer(row)), "", JSON.stringify(extra));
  }
  assert.equal(answerForMinutes(null), "");
});

test("bilingual Markdown keeps code exactly once and separates predicted questions from the reply", () => {
  for (const [ui, headings] of [
    ["zh", ["口语思路", "代码与推演", "预测追问"]],
    ["en", ["Suggested reply", "Code and reasoning", "Predicted follow-up questions"]],
  ]) {
    const md = answersMarkdown([solve], ui);
    const [reply, detail, followups] = headings.map(s => md.indexOf(s));
    assert.ok(reply > 0 && reply < detail && detail < followups);
    assert.ok(md.includes(code));
    assert.equal(md.split(code).length, 2);
    assert.match(md, /- Can you reduce memory\?\n- Ship tomorrow\?/);
    assert.doesNotMatch(md, /---(REPLY|DETAIL|FOLLOWUPS)---/);
  }
  const both = answersMarkdown([solve, saved], "en");
  assert.ok(both.indexOf("Next week.") < both.indexOf("I reuse previous results."));
  assert.match(both, /下周 \[1\][\s\S]*Sources: Plan[\s\S]*Calendar/);
});

test("meeting files and combined Markdown use the same numbered pending screen and answer", () => {
  const screens = preserveReferencedScreens([{ id: "s1", n: 7, at: 100, status: "pending" }], [solve]);
  const meeting = { title: "Demo", startedAt: 0, endedAt: 200, screens, answers: [solve], utterances: [] };
  const files = meetingFiles(meeting, "en");
  assert.match(files["screens.md"], /Screen 7 · Summary pending/);
  assert.ok(files["answers.md"].includes(code));
  const md = meetingMarkdown(meeting);
  assert.match(md, /画面 7 · 摘要未完成/);
  assert.ok(md.includes(code));
  assert.doesNotMatch(md, /undefined/);
});
