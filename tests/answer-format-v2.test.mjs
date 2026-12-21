import test from "node:test";
import assert from "node:assert/strict";
import { continueAnswerText, joinContinuation, splitAnswer, stripCitations } from "../src/lib/answer-format.mjs";

const code = [
  "```python",
  "def f(a, dp):",
  "    # [1]  ",
  "    return a[0] + dp[1][2]",
  "---REPLY---",
  "```",
].join("\r\n");

test("unsupported citations leave array indices, inline code, fenced blocks and math intact", () => {
  const cases = [
    "return a[0] + dp[1][2]",
    "return 数组[1] + 数据[2]",
    "[1, 2].map(n => n * 2)",
    "matrix[i][0] fn()[1] x2[3] _tmp[5] Δ[6] $var[7]",
    "data = [1, 2]",
    "Use `return [1, 2]` and ``x ` [2]``.",
    "$x = [1, 2]$ and $$\nA = [3]\n$$",
    "$x +\n[1]\n+ y$",
    code,
    "~~~js\nconst a = [1, 2]\n// [1]\n~~~",
  ];
  for (const literal of cases) {
    const mixed = "数据[1]，见文献 [1, 2]。\n" + literal + "\nSupported. [2，3、4]";
    assert.equal(stripCitations(mixed), "数据，见文献。\n" + literal + "\nSupported.");
  }
  assert.equal(stripCitations("See [1](url) and \\$5. [2]"), "See [1](url) and \\$5.");
  assert.equal(stripCitations("- 数据[1]\nPrice $15. [2]"), "- 数据\nPrice $15.");
  assert.equal(stripCitations("Price $15. [2] Then $x [1]$. [1]"), "Price $15. Then $x [1]$.");
  assert.equal(stripCitations("~~~\n[1]\n---DETAIL---"), "~~~\n[1]\n---DETAIL---");
});

test("plain text follow-ups retain comparisons, multiplication and Python identifiers", () => {
  const raw = "---FOLLOWUPS---\n- Why x<y and y>z?\n- What is 2 * 3?\n- Why `__init__`?";
  assert.deepEqual(splitAnswer(raw).followups, ["Why x<y and y>z?", "What is 2 * 3?", "Why __init__?"]);
});

test("solve keeps the original detail and limits follow-ups to three plain-text items", () => {
  const raw = ["  ---REPLY--- ", "I track each state.", "\t---DETAIL---", code,
    "---FOLLOWUPS---", "- **Why?**  ", "ignored", "* `How` fast?", "1. " + "长".repeat(150), "2. Extra?"].join("\r\n");
  assert.deepEqual(splitAnswer(raw), {
    reply: "I track each state.", notes: "", detail: code,
    followups: ["Why?", "How fast?", "长".repeat(120)],
    format: "solve", incomplete: false, englishReply: "I track each state.", chineseText: code,
  });
});

test("old formats retain the two enumerable aliases and expose all new properties", () => {
  for (const [raw, format] of [
    ["Notes\n---EN---\nReply", "legacy"],
    ["Notes\n---REPLY---\nReply", "legacy"],
    ["\n---REPLY---\nReply\n---NOTES---\nNotes", "reply"],
  ]) {
    const result = splitAnswer(raw);
    assert.deepEqual(result, { chineseText: "Notes", englishReply: "Reply" });
    assert.equal(result.format, format);
    assert.equal(result.reply, result.englishReply);
    assert.equal(result.notes, result.chineseText);
    assert.equal(result.detail, "");
    assert.deepEqual(result.followups, []);
    assert.equal(result.incomplete, false);
  }
});

test("each streaming prefix hides just the unfinished delimiter, including after reset", () => {
  for (const raw of [
    "Evidence\n---EN---\nReply",
    "---REPLY---\nReply\n---NOTES---\nNotes",
    "---REPLY---\nReply\n---DETAIL---\n    step\n---FOLLOWUPS---\n- Why?",
  ]) {
    for (let i = 0; i <= raw.length; i++) {
      const prefix = raw.slice(0, i);
      const result = splitAnswer(prefix);
      const last = prefix.split("\n").at(-1);
      const partial = last !== "" && ["---REPLY---", "---EN---", "---DETAIL---", "---NOTES---", "---FOLLOWUPS---"]
        .some(marker => marker !== last && marker.startsWith(last));
      assert.equal(result.incomplete, partial, prefix);
      for (const text of [result.reply, result.notes, result.detail, ...result.followups])
        assert.doesNotMatch(text, /^-/m, prefix);
      assert.equal(joinContinuation(prefix, raw.slice(i)), raw);
    }
  }
  assert.equal(splitAnswer("---DETAIL---\n~~~\n---FOLL").incomplete, true);
  assert.equal(splitAnswer("---R").incomplete, true);
  assert.equal(splitAnswer("Fresh start").incomplete, false);
  assert.equal(splitAnswer("Fresh start").notes, "Fresh start");
  assert.equal(splitAnswer("---REPLY---\n---DETOUR").reply, "---DETOUR");
  assert.equal(splitAnswer("---R\n").notes, "---R");
});

test("only complete standalone markers outside a matching fence change layers", () => {
  const literal = ["before ---REPLY--- after", "---EN--- extra", "````js", "```", "---DETAIL---", "~~~", "---REPLY---", "````"].join("\n");
  const parsed = splitAnswer(literal + "\n ---EN--- \nSpoken");
  assert.equal(parsed.notes, literal);
  assert.equal(parsed.reply, "Spoken");
  assert.equal(parsed.format, "legacy");
  const open = "~~~python\n---NOTES---\n---R";
  assert.equal(splitAnswer(open).notes, open);
  assert.equal(splitAnswer(open).incomplete, true);
  assert.equal(splitAnswer(open + "\n~~~~").incomplete, false);
});

test("duplicate, missing and out-of-order layers preserve readable content", () => {
  const raw = "---DETAIL---\n    first\n---REPLY---\nOne\n---REPLY---\nTwo\n---NOTES---\nN\n---DETAIL---\n    second";
  const parsed = splitAnswer(raw);
  assert.equal(parsed.reply, "One\nTwo");
  assert.equal(parsed.notes, "N");
  assert.equal(parsed.detail, "    first\n    second");
  assert.equal(parsed.chineseText, "N");
  assert.equal(splitAnswer("---FOLLOWUPS---\n* Next?").followups[0], "Next?");
  assert.equal(splitAnswer(null).reply, "");
});

test("continuation preserves partial fences, indentation, line endings and marker fragments", () => {
  const raw = "---REPLY---\nThink.\n---DETAIL---\n" + code + "\n---FOLLOWUPS---\n- Why?";
  for (let i = 0; i <= raw.length; i++) {
    const joined = joinContinuation(raw.slice(0, i), raw.slice(i));
    assert.equal(joined, raw);
    assert.equal(splitAnswer(joined).detail, code);
  }
  assert.equal(splitAnswer("---DETAIL---\n    if n:\n        ").detail, "    if n:\n        ");
  assert.equal(continueAnswerText("---DETAIL---\n```py\nif x:\n    ", "return x"), "---DETAIL---\n```py\nif x:\n    return x");
  assert.equal(continueAnswerText("---REPLY---\nThink.\n---DET", "AIL---\ncode"), "---REPLY---\nThink.\n---DETAIL---\ncode");
  assert.equal(continueAnswerText("The complexity is logarith", "mic in n."), "The complexity is logarithmic in n.");
  assert.equal(continueAnswerText("第一部分给出了合同期限。", "第二部分补充了续约条款。"), "第一部分给出了合同期限。\n\n第二部分补充了续约条款。");
  assert.equal(continueAnswerText("First", "Second"), "First\n\nSecond");
});
