import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import ts from "typescript";
import * as baseline from "../src/lib/answer-format.mjs";
import * as languages from "../src/lib/languages.mjs";

// The real answer card, rendered in memory. Button handlers are captured
// before the HTML is written, so a click needs no browser.
const file = "../src/components/app/answer-card.tsx";
const init = compileFunction(ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  fileName: file,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, ["exports", "require"]);

// What splitAnswer returns once answers carry code, steps and follow-ups.
const layered = {
  ...baseline,
  splitAnswer(raw) {
    const [body, follow = ""] = raw.split("---FOLLOWUPS---");
    const [head, detail = ""] = body.split("---DETAIL---");
    const followups = follow.split("\n").map((line) => line.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean);
    const format = raw.includes("---DETAIL---") || followups.length ? "solve" : "reply";
    return { ...baseline.splitAnswer(head), ...(detail.trim() ? { detail: detail.trim() } : {}), followups, format };
  },
};

const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";

function load({ format = layered, language = "en", layer = "reply", config = { meetingLang: "en" } } = {}) {
  const asked = [], buttons = new Map(), card = {};
  const record = (render) => (tag, props, key) => {
    if (tag === "button" && props.onClick) buttons.set(props["aria-label"] ?? text(props.children), props.onClick);
    return render(tag, props, key);
  };
  const state = { config, alert: null, utterances: [] };
  const modules = {
    react: React, "react/jsx-runtime": { ...jsx, jsx: record(jsx.jsx), jsxs: record(jsx.jsxs) },
    "lucide-react": icons,
    sonner: { toast: Object.assign(() => {}, { error() {}, message() {} }) },
    "@/components/ui/button": {
      Button: ({ variant, size, asChild, ...props }) => modules["react/jsx-runtime"].jsx("button", { type: "button", ...props }),
    },
    "./answer-markdown": {
      AnswerMarkdown: ({ text: source, pending }) => jsx.jsx("div", { "data-md": pending ? "pending" : "ready", children: source }),
    },
    "./transcript-panel": { focusScreen() {} },
    "@/hooks/meeting-context": { useActions: () => ({ ask: (input) => { asked.push(input); }, stopAnswer() {}, answerNow() {} }) },
    "@/lib/ai": { formatCost: () => "" },
    "@/lib/answer-format.mjs": format,
    "@/lib/floating": { useFloating: (read) => read({ activeLayer: layer }) },
    "@/lib/i18n": {
      tr: (zh, en) => language === "en" ? en : zh,
      useTr: () => ({ lang: language, tr: (zh, en) => language === "en" ? en : zh }),
    },
    "@/lib/languages.mjs": languages,
    "@/lib/store": { useGlossStore: Object.assign((read) => read(state), { getState: () => state }) },
    "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" "), formatClock: () => "10:00:00" },
  };
  init(card, (name) => {
    if (!(name in modules)) throw new Error("answer-card imports an unexpected module: " + name);
    return modules[name];
  });
  const render = (answer, props = {}) => {
    buttons.clear();
    return renderToStaticMarkup(React.createElement(card.AnswerCard, {
      card: { id: "a1", at: 0, sources: [], status: "ready", mode: "reply", question: "Two sum?", ...answer }, ...props,
    }));
  };
  return { card, render, asked, buttons };
}

const code = "def best(a, dp):\n    return a[0] + dp[1][2]";
const solved = [
  "---REPLY---", "I would use a hash map [1].", "---NOTES---", "- 先讲思路 [1]",
  "---DETAIL---", "1. Build the table.", "", "```python", code, "```", "",
  "---FOLLOWUPS---", "- What is the complexity?", "- Can a[0] be negative?", "- How would you test it?", "- And in place?",
].join("\n");

const clipboard = () => {
  const written = [];
  return {
    written,
    event: { currentTarget: { ownerDocument: { defaultView: { navigator: { clipboard: { writeText: async (value) => { written.push(value); } } } } } } },
  };
};

test("fencedCode returns each block exactly as written between its fences", () => {
  const { fencedCode } = load().card;
  assert.deepEqual(fencedCode("Steps:\n```python\n" + code + "\n```\nDone."), [code]);
  assert.deepEqual(fencedCode("~~~\nx = `a`\n~~~\n\n```js\nlet y = a[0];\t// tab kept \n```"), ["x = `a`", "let y = a[0];\t// tab kept "]);
  // A longer fence may hold shorter ones; a block inside a list keeps its own indentation only.
  assert.deepEqual(fencedCode("````md\n```js\n1\n```\n````"), ["```js\n1\n```"]);
  assert.deepEqual(fencedCode("1. Run:\n   ```sh\n   npm test\n     --watch\n   ```"), ["npm test\n  --watch"]);
  assert.deepEqual(fencedCode("Windows:\r\n```\r\ndir\r\n```\r\n"), ["dir"]);
  // Still arriving: what there is of the last block.
  assert.deepEqual(fencedCode("```py\nreturn a[0]"), ["return a[0]"]);
  assert.deepEqual(fencedCode("No code here, only `inline` and a[0]."), []);
  assert.deepEqual(fencedCode("```\n```"), []);
});

test("codeToCopy gives the code alone, or the whole text when nothing is fenced", () => {
  const { codeToCopy } = load().card;
  assert.equal(codeToCopy("1. Build the table.\n\n```python\n" + code + "\n```"), code);
  assert.equal(codeToCopy("```\na\n```\ntext\n```\nb\n```"), "a\n\nb");
  assert.equal(codeToCopy("  1. Sort the array [1].\n  2. Scan it.  \n"), "1. Sort the array [1].\n  2. Scan it.");
});

test("Code is copied from the untouched answer even if the layer text lost its indices on the way", () => {
  const { codeToCopy, readAnswer } = load({ format: baseline }).card;
  const raw = "---REPLY---\nUse dp.\n---DETAIL---\n```python\n" + code + "\n```";
  // Even if a naive filter turned `a[0] + dp[1][2]` into `a + dp`, copy uses `raw`.
  const damaged = ("```python\n" + code + "\n```").replace(/\s?\[\d+\]/g, "");
  assert.doesNotMatch(damaged, /a\[0\]/);
  assert.equal(codeToCopy(damaged, raw), code);
  assert.equal(codeToCopy("```python\n" + code + "\n```", raw), code);
  // Real `splitAnswer` sets `chineseText: notes || detail`; `readAnswer` must not duplicate `detail` into `chineseText`.
  const parts = readAnswer(raw);
  assert.equal(parts.chineseText, "");
  assert.match(parts.detail, /return a\[0\] \+ dp\[1\]\[2\]/);
});

test("readAnswer never passes the code layer or the follow-ups through the citation filter", () => {
  const { readAnswer } = load().card;
  const parts = readAnswer(solved);
  assert.equal(parts.englishReply, "I would use a hash map.");
  assert.equal(parts.chineseText, "- 先讲思路");
  assert.match(parts.detail, /return a\[0\] \+ dp\[1\]\[2\]/);
  assert.deepEqual(parts.followups, ["What is the complexity?", "Can a[0] be negative?", "How would you test it?"]);
  assert.equal(parts.format, "solve");
  // With documents to cite, the markers stay everywhere, as before.
  assert.equal(readAnswer(solved, { citations: true }).englishReply, "I would use a hash map [1].");
  // An explanation is one text.
  assert.deepEqual(readAnswer("解释 [1]\n---DETAIL---\nx", { explain: true }), { chineseText: "解释\n---DETAIL---\nx", englishReply: "", detail: "", followups: [], format: undefined });
});

test("readAnswer on today's answer format finds a reply and notes, and no further layers", () => {
  const legacyTwoField = {
    ...baseline,
    splitAnswer: (raw) => {
      const { chineseText, englishReply } = baseline.splitAnswer(raw);
      return { chineseText, englishReply };
    },
  };
  const { readAnswer } = load({ format: legacyTwoField }).card;
  assert.deepEqual(readAnswer("---REPLY---\nTuesday works [2].\n---NOTES---\n- 周二"), {
    chineseText: "- 周二", englishReply: "Tuesday works.", detail: "", followups: [], format: undefined,
  });
  // With the real v2 parser merged, format is 'reply' and layers remain empty.
  assert.deepEqual(load({ format: baseline }).card.readAnswer("---REPLY---\nTuesday works [2].\n---NOTES---\n- 周二"), {
    chineseText: "- 周二", englishReply: "Tuesday works.", detail: "", followups: [], format: "reply",
  });
});

test("Follow-ups that are not questions in a list are ignored rather than shown", () => {
  const odd = { ...baseline, splitAnswer: (raw) => ({ ...baseline.splitAnswer(raw), detail: 7, followups: ["  Why?  ", "", null, "Why?", { q: 1 }, "How?"] }) };
  const { readAnswer } = load({ format: odd }).card;
  const parts = readAnswer("---REPLY---\nOk.");
  assert.equal(parts.detail, "");
  assert.deepEqual(parts.followups, ["Why?", "How?"]);
  const none = { ...baseline, splitAnswer: (raw) => ({ ...baseline.splitAnswer(raw), followups: "Why?" }) };
  assert.deepEqual(load({ format: none }).card.readAnswer("---REPLY---\nOk.").followups, []);
});

test("detailSegments splits a text that is still arriving into prose and code", () => {
  const { detailSegments } = load().card;
  assert.deepEqual(detailSegments("1. Build.\n\n```py\nx = a[0]\n```\n\n2. Scan.\n```py\ny ="), [
    { code: false, text: "1. Build." },
    { code: true, text: "x = a[0]" },
    { code: false, text: "2. Scan." },
    { code: true, text: "y =" },
  ]);
  assert.deepEqual(detailSegments("  \n"), []);
});

test("An answer without code or follow-ups is drawn as before: notes, then the reply, nothing else", () => {
  for (const format of [baseline, layered]) {
    const html = load({ format }).render({ raw: "---REPLY---\nTuesday works.\n---NOTES---\n- 周二可以" });
    assert.doesNotMatch(html, /data-answer-detail|data-answer-followups|Copy code|Likely follow-ups/);
    assert.ok(html.indexOf("周二可以") < html.indexOf("You could say"), "notes stay above the reply");
    assert.match(html, /Tuesday works\./);
  }
});

test("A solved answer leads with what to say from its first words, before any code has arrived", () => {
  const html = load().render({ raw: "---REPLY---\nI would use a hash map.\n---NOTES---\n- 先讲思路\n---DETAIL---\n", status: "pending" });
  assert.doesNotMatch(html, /data-answer-detail/);
  assert.ok(html.indexOf("You could say") < html.indexOf("先讲思路"), "the reply does not move once the code starts");
});

test("A finished layered answer reads top to bottom: what to say, code and steps, likely follow-ups", () => {
  const { render } = load();
  const html = render({ raw: solved });
  const order = ["You could say", "先讲思路", "Code &amp; steps", "Likely follow-ups"].map((part) => html.indexOf(part));
  assert.ok(order.every((at) => at >= 0), html);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(html, /data-answer-detail/);
  assert.match(html, /data-detail-render="markdown"/);
  // The code layer keeps its indices although this answer had no documents to cite.
  assert.match(html, /return a\[0\] \+ dp\[1\]\[2\]/);
  assert.match(html, /I would use a hash map\./);
  assert.equal((html.match(/data-followup/g) ?? []).length, 3);
  assert.doesNotMatch(html, /And in place\?/);
});

test("While the answer streams, code is plain preformatted text and follow-ups wait", () => {
  const { render } = load();
  const html = render({ raw: solved, status: "pending" });
  assert.match(html, /data-detail-render="stream"/);
  assert.match(html, /<pre[^>]*><code>def best\(a, dp\):\n {4}return a\[0\] \+ dp\[1\]\[2\]<\/code><\/pre>/);
  // The steps around it are still Markdown, one small piece each.
  assert.match(html, /<div data-md="pending">1\. Build the table\.<\/div>/);
  assert.doesNotMatch(html, /data-followup|Likely follow-ups/);
});

test("Copy code writes the code alone, through the window the button is in", async () => {
  const { render, buttons } = load();
  render({ raw: solved });
  const { written, event } = clipboard();
  await buttons.get("Copy code")(event);
  assert.deepEqual(written, [code]);
});

test("Copy code is labelled in the interface language", () => {
  const zh = load({ language: "zh" });
  const html = zh.render({ raw: solved });
  assert.match(html, /代码与步骤/);
  assert.match(html, /可能的追问/);
  assert.ok(zh.buttons.has("复制代码"));
});

test("The code layer can be folded, and starts open on a full card", () => {
  const { render, buttons } = load();
  const html = render({ raw: solved });
  assert.match(html, /<button[^>]*aria-expanded="true"[^>]*>(?:(?!<\/button>).)*Code &amp; steps/s);
  assert.ok([...buttons.keys()].some((name) => name.includes("Code & steps")));
});

test("In the floating window the code layer opens when that layer is on show", () => {
  const folded = load({ layer: "reply" }).render({ raw: solved }, { compact: true });
  assert.match(folded, /data-answer-detail/);
  assert.match(folded, /aria-expanded="false"/);
  assert.doesNotMatch(folded, /data-detail-render/);
  const open = load({ layer: "detail" }).render({ raw: solved }, { compact: true });
  assert.match(open, /data-detail-render="markdown"/);
});

test("A follow-up asks about the screen this answer was about, with the same image choice", () => {
  for (const [imageAttached, attach] of [[true, true], [false, false], [undefined, false]]) {
    const { render, buttons, asked } = load();
    render({ raw: solved, screenId: "scr_7", screenN: 7, imageAttached });
    buttons.get("Can a[0] be negative?")();
    assert.deepEqual(asked, [{ question: "Can a[0] be negative?", mode: "reply", screenId: "scr_7", attach, asker: "typed" }]);
  }
});

test("Follow-ups are not offered for an answer whose source sentence was revised", () => {
  const html = load().render({ raw: solved, sourceRevised: true, utteranceId: "u1" });
  assert.doesNotMatch(html, /data-followup/);
});

test("Retrying a failed answer never sends a screenshot the first attempt did not", () => {
  const retry = (answer) => {
    const { render, buttons, asked } = load();
    render({ raw: "", status: "error", error: "Timed out", screenId: "scr_2", screenN: 2, ...answer });
    buttons.get("Try again")();
    return asked[0];
  };
  // An automatic answer that failed before the server reported anything.
  assert.equal(retry({ utteranceId: "u1" }).attach, false);
  assert.equal(retry({ imageAttached: false }).attach, false);
  assert.equal(retry({ imageAttached: true }).attach, true);
  // Once the card records what was asked for, that decides.
  assert.equal(retry({ imageRequested: true }).attach, true);
  assert.equal(retry({ imageRequested: false, imageAttached: true }).attach, false);
  assert.equal(retry({ typed: true, deep: true }).screenId, "scr_2");
  assert.equal(retry({ status: "cancelled" }).attach, false);
});
