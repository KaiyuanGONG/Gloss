import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import ts from "typescript";
import { create } from "zustand";
import * as baseline from "../src/lib/answer-format.mjs";
import * as languages from "../src/lib/languages.mjs";

// The compact floating window, the answer card it borrows from and the
// floating store are the real ones, rendered in memory.
function compile(file, jsxSource = true) {
  return compileFunction(ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      ...(jsxSource ? { jsx: ts.JsxEmit.ReactJSX } : {}),
    },
  }).outputText, ["exports", "require"]);
}
const sources = {
  floating: compile("../src/lib/floating.ts", false),
  card: compile("../src/components/app/answer-card.tsx"),
  compact: compile("../src/components/app/compact-floating-view.tsx"),
};

// What splitAnswer returns once answers carry a "code & steps" part.
const layered = {
  ...baseline,
  splitAnswer(raw) {
    const [head, detail = ""] = raw.split("---DETAIL---");
    return { ...baseline.splitAnswer(head), ...(detail.trim() ? { detail: detail.trim() } : {}) };
  },
};

const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";

function load({ format = layered, language = "en", session = {} } = {}) {
  const buttons = new Map();
  const record = (render) => (tag, props, key) => {
    if (tag === "button" && props.onClick) buttons.set(props["aria-label"] ?? text(props.children), props.onClick);
    return render(tag, props, key);
  };
  const runtime = { ...jsx, jsx: record(jsx.jsx), jsxs: record(jsx.jsxs) };
  const gloss = create(() => ({
    answers: [], utterances: [], screens: [], screenOn: false, listening: true, interim: "", interimZh: "",
    cloudDraft: "", cloudDraftZh: "", config: { meetingLang: "en", targetLang: "zh", translateMode: "full" },
    alert: null, ...session,
  }));
  const tr = (zh, en) => language === "en" ? en : zh;
  const i18n = { tr, useTr: () => ({ lang: language, tr }) };
  const cn = (...parts) => parts.filter(Boolean).join(" ");
  const use = (store) => Object.assign((read) => read(store.getState()), store);
  const plain = (attribute) => () => jsx.jsx("div", { [attribute]: "" });

  const floating = {};
  sources.floating(floating, (name) => ({
    zustand: { create },
    sonner: { toast: Object.assign(() => {}, { error() {}, message() {}, dismiss() {} }) },
    "./i18n": i18n, "./platform": { isElectron: false, native: undefined },
    "./store": { useGlossStore: gloss }, "./answer-format.mjs": format,
  })[name]);
  // Hooks read the store as it is at render time.
  const floatingModule = { ...floating, useFloating: use(floating.useFloating) };

  const card = {};
  const cardModules = {
    react: React, "react/jsx-runtime": runtime, "lucide-react": icons,
    sonner: { toast: Object.assign(() => {}, { error() {}, message() {} }) },
    "@/components/ui/button": { Button: ({ variant, size, asChild, ...props }) => runtime.jsx("button", { type: "button", ...props }) },
    "./answer-markdown": { AnswerMarkdown: ({ text: source, pending }) => jsx.jsx("div", { "data-md": pending ? "pending" : "ready", children: source }) },
    "./transcript-panel": { focusScreen() {} },
    "@/hooks/meeting-context": { useActions: () => ({ ask() {}, stopAnswer() {}, answerNow() {} }) },
    "@/lib/ai": { formatCost: () => "" }, "@/lib/answer-format.mjs": format, "@/lib/floating": floatingModule,
    "@/lib/i18n": i18n, "@/lib/languages.mjs": languages,
    "@/lib/store": { useGlossStore: use(gloss) }, "@/lib/utils": { cn, formatClock: () => "10:00:00" },
  };
  sources.card(card, (name) => cardModules[name]);

  const compact = {};
  const compactModules = {
    react: React, "react/jsx-runtime": runtime, "lucide-react": icons,
    "./answer-card": card, "./answer-markdown": cardModules["./answer-markdown"],
    "./screen-panel": { useThumb: () => "" },
    "./term-text": { TermText: ({ text: source }) => source },
    "./floating-question-queue": { FloatingQuestionQueue: plain("data-queue") },
    "./slide-cues": { SlideCueCard: () => null },
    "@/lib/appearance": { useAppearance: (read) => read({ display: "both" }) },
    "@/lib/floating": floatingModule, "@/lib/i18n": i18n,
    "@/lib/store": { useGlossStore: use(gloss), describedScreen: (_, screen) => screen },
    "@/lib/utils": cardModules["@/lib/utils"],
  };
  sources.compact(compact, (name) => {
    if (!(name in compactModules)) throw new Error("compact-floating-view imports an unexpected module: " + name);
    return compactModules[name];
  });

  const render = () => {
    buttons.clear();
    return renderToStaticMarkup(React.createElement(compact.CompactFloatingView, {
      header: React.createElement("header", null, React.createElement(compact.FloatingLayerBadge)),
    }));
  };
  const answer = (fields) => gloss.setState((s) => ({
    answers: [{ at: 0, sources: [], status: "ready", mode: "reply", question: "Q", raw: "", ...fields }, ...s.answers],
  }));
  return { render, answer, buttons, gloss, floating, set: (state) => floating.useFloating.setState(state) };
}

const code = "def best(a, dp):\n    return a[0] + dp[1][2]";
const talk = "---REPLY---\nI would measure the completion rate. Then I would check the details [1].\n---NOTES---\n- A private outline.";
const solved = "---REPLY---\nI would use a hash map.\n---DETAIL---\n1. Build the table.\n\n```python\n" + code + "\n```";
const layer = (html) => /data-compact-layer="([a-z]+)"/.exec(html)?.[1];
const badge = (html) => /<button[^>]*data-floating-layer="([a-z]+)"[^>]*>(?:<[^>]+>)*([^<]*)/.exec(html)?.slice(1);

test("With no answer the compact window is as before: captions only, and no layer badge", () => {
  const html = load().render();
  assert.match(html, /data-floating-layout="compact"/);
  assert.match(html, /data-compact-caption/);
  assert.match(html, /data-queue/);
  assert.equal(layer(html), undefined);
  assert.equal(badge(html), undefined);
});

test("The reply layer shows all of what to say, without the private notes, above the caption", () => {
  const { render, answer } = load();
  answer({ id: "a1", raw: talk });
  const html = render();
  assert.equal(layer(html), "reply");
  assert.match(html, /I would measure the completion rate\. Then I would check the details\./);
  assert.doesNotMatch(html, /private outline|---|\[1\]/);
  assert.ok(html.indexOf("data-queue") < html.indexOf("data-compact-layer"));
  assert.ok(html.indexOf("data-compact-layer") < html.indexOf("data-compact-caption"));
  assert.equal(badge(html), undefined);
  // Nothing here reuses the attributes the question cards are found by.
  assert.doesNotMatch(html, /data-compact-reply|data-compact-question|data-floating-question/);
});

test("An explanation, which has no spoken reply, is read on the reply layer too", () => {
  const { render, answer } = load();
  answer({ id: "a1", mode: "explain", raw: "这是在讲回归系数。" });
  const html = render();
  assert.equal(layer(html), "reply");
  assert.match(html, /这是在讲回归系数。/);
});

test("The code layer shows code and steps with Copy code, and the badge names it", () => {
  const { render, answer, set, buttons } = load({ language: "zh" });
  answer({ id: "a1", raw: solved });
  set({ activeLayer: "detail" });
  const html = render();
  assert.equal(layer(html), "detail");
  assert.match(html, /return a\[0\] \+ dp\[1\]\[2\]/);
  assert.match(html, /data-detail-render="markdown"/);
  assert.doesNotMatch(html, /I would use a hash map/);
  assert.deepEqual(badge(html), ["detail", "代码"]);
  assert.ok(buttons.has("复制代码"));
  assert.match(html, /data-compact-caption/);
});

test("Code that is still arriving is plain preformatted text in the compact window too", () => {
  const { render, answer, set } = load();
  answer({ id: "a1", raw: solved, status: "pending" });
  set({ activeLayer: "detail" });
  const html = render();
  assert.match(html, /data-detail-render="stream"/);
  assert.match(html, /<pre[^>]*><code>def best\(a, dp\):/);
});

test("The captions layer leaves only captions, and the badge says so", () => {
  const { render, answer, set } = load();
  answer({ id: "a1", raw: solved });
  set({ activeLayer: "captions" });
  const html = render();
  assert.equal(layer(html), undefined);
  assert.match(html, /data-compact-caption/);
  assert.deepEqual(badge(html), ["captions", "Captions"]);
});

test("An answer without code shows its reply when the code layer was chosen", () => {
  const { render, answer, set } = load();
  answer({ id: "a1", raw: talk });
  set({ activeLayer: "detail" });
  const html = render();
  assert.equal(layer(html), "reply");
  assert.equal(badge(html), undefined);
});

test("On today's answer format the reply layer works and there is no code layer", () => {
  const legacyTwoField = {
    ...baseline,
    splitAnswer: (raw) => {
      const { chineseText, englishReply } = baseline.splitAnswer(raw);
      return { chineseText, englishReply };
    },
  };
  const { render, answer, set } = load({ format: legacyTwoField });
  answer({ id: "a1", raw: solved });
  set({ activeLayer: "detail" });
  const html = render();
  assert.equal(layer(html), "reply");
  assert.match(html, /I would use a hash map\./);
});

test("Before the first words of an answer arrive, the layer adds nothing to the window", () => {
  const { render, answer } = load();
  answer({ id: "a1", raw: "", status: "pending" });
  const html = render();
  assert.equal(layer(html), undefined);
  assert.equal(badge(html), undefined);
});

test("The badge steps through the layers on click, in both interface languages", () => {
  for (const [language, name] of [["en", /Floating content: Approach\. Click to switch/], ["zh", /悬浮窗内容：思路。点击切换/]]) {
    const { render, answer, buttons, floating } = load({ language });
    answer({ id: "a1", raw: solved });
    assert.match(render(), /data-floating-layer="reply"/);
    const label = [...buttons.keys()].find((key) => name.test(key));
    assert.ok(label, [...buttons.keys()].join(" | "));
    buttons.get(label)();
    assert.equal(floating.useFloating.getState().activeLayer, "detail");
    assert.match(render(), /data-floating-layer="detail"/);
  }
});

test("An earlier answer kept on screen offers a way to the new one", () => {
  const { render, answer, set, buttons, floating } = load();
  answer({ id: "a1", raw: solved });
  answer({ id: "a2", raw: talk });
  set({ activeAnswerId: "a1", activeLayer: "detail" });
  const html = render();
  assert.match(html, /data-compact-answer="a1"/);
  assert.match(html, /return a\[0\]/);
  buttons.get("Show new answer")();
  assert.deepEqual([floating.useFloating.getState().activeAnswerId, floating.useFloating.getState().activeLayer], [undefined, "reply"]);
  const next = render();
  assert.match(next, /data-compact-answer="a2"/);
  assert.equal(buttons.has("Show new answer"), false);
});

test("With a height set by hand the whole body scrolls and the layer is not clipped", () => {
  const { render, answer, set } = load();
  answer({ id: "a1", raw: solved });
  set({ compactHeightLocked: true, activeLayer: "detail" });
  const html = render();
  assert.match(html, /data-compact-height-locked/);
  const body = html.slice(html.indexOf("data-compact-body"));
  assert.match(body, /data-compact-layer="detail"/);
  assert.doesNotMatch(/<section[^>]*data-compact-layer[^>]*>.*?<\/section>/s.exec(body)[0], /max-h-|overflow-y-auto/);
});
