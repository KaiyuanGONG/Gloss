import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import * as baseline from "../src/lib/answer-format.mjs";

// The floating module runs here as it does in the renderer, with the meeting
// store and the browser pieces replaced by small stand-ins.
const file = "../src/lib/floating.ts";
const init = compileFunction(ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  fileName: file,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, ["exports", "require"]);

// What splitAnswer returns once answers carry a "code & steps" part.
const layered = {
  ...baseline,
  splitAnswer(raw) {
    const [head, detail] = raw.split("---DETAIL---");
    return { ...baseline.splitAnswer(head), ...(detail?.trim() ? { detail: detail.trim() } : {}) };
  },
};

function load(format = layered) {
  const gloss = create(() => ({ answers: [] }));
  const floating = {};
  const modules = {
    zustand: { create },
    sonner: { toast: Object.assign(() => {}, { error() {}, message() {}, dismiss() {} }) },
    "./i18n": { tr: (zh) => zh },
    "./platform": { isElectron: false, native: undefined },
    "./store": { useGlossStore: gloss },
    "./answer-format.mjs": format,
  };
  init(floating, (name) => modules[name]);
  const ask = (card) => gloss.setState((s) => ({ answers: [{ status: "pending", raw: "", mode: "reply", ...card }, ...s.answers] }));
  return { floating, gloss, ask, state: () => floating.useFloating.getState() };
}

/** A scroll container: `scrollBy` moves it and fires "scroll", as a browser does. */
function scroller({ clientHeight = 200, scrollHeight = 1000, scrollTop = 0 } = {}) {
  const listeners = new Set();
  const el = {
    clientHeight, scrollHeight, scrollTop, isConnected: true, calls: [],
    addEventListener(type, handler) { if (type === "scroll") listeners.add(handler); },
    removeEventListener(type, handler) { if (type === "scroll") listeners.delete(handler); },
    scrollBy(options) {
      el.calls.push(options);
      el.moveTo(el.scrollTop + options.top);
    },
    moveTo(top) {
      el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, top));
      for (const handler of [...listeners]) handler();
    },
    get watched() { return listeners.size; },
  };
  return el;
}

const withDetail = "---REPLY---\nUse a hash map.\n---DETAIL---\n```py\nreturn a[0] + dp[1][2]\n```";
const plain = "---REPLY---\nTuesday works.";

test("The layers on offer depend on whether there is an answer and whether it has code and steps", () => {
  const { floatingLayers, shownFloatingLayer, nextFloatingLayer } = load().floating;
  assert.deepEqual(floatingLayers(false, false), ["captions"]);
  assert.deepEqual(floatingLayers(true, false), ["reply", "captions"]);
  assert.deepEqual(floatingLayers(true, true), ["reply", "detail", "captions"]);
  // The choice is kept, and shown as the nearest layer that exists.
  assert.equal(shownFloatingLayer("reply", false, false), "captions");
  assert.equal(shownFloatingLayer("detail", true, false), "reply");
  assert.equal(shownFloatingLayer("detail", true, true), "detail");
  assert.equal(nextFloatingLayer("reply", true, true), "detail");
  assert.equal(nextFloatingLayer("detail", true, true), "captions");
  assert.equal(nextFloatingLayer("captions", true, true), "reply");
  assert.equal(nextFloatingLayer("reply", true, false), "captions");
  assert.equal(nextFloatingLayer("detail", true, false), "captions");
  assert.equal(nextFloatingLayer("captions", true, false), "reply");
});

test("The floating window starts on the reply layer and follows the latest answer", () => {
  const { floating, state, ask } = load();
  assert.equal(state().activeLayer, "reply");
  assert.equal(state().activeAnswerId, undefined);
  assert.equal(state().readingPaused, false);
  assert.equal(floating.floatingAnswer([], undefined), undefined);
  ask({ id: "a1", raw: plain });
  ask({ id: "a2", raw: plain });
  const answers = [{ id: "a2" }, { id: "a1" }];
  assert.equal(floating.floatingAnswer(answers, undefined).id, "a2");
  assert.equal(floating.floatingAnswer(answers, "a1").id, "a1");
  assert.equal(floating.floatingAnswer(answers, "gone").id, "a2");
});

test("Cycling goes reply → code → captions for an answer with code, through the store method too", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: withDetail });
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "detail");
  state().cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "reply");
});

test("Cycling skips the code layer for an answer without one, and for explanations", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "reply");
  ask({ id: "a2", raw: withDetail, mode: "explain" });
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
});

test("On today's answer format, before answers carry code and steps, cycling is reply ↔ captions", () => {
  const legacyTwoField = {
    ...baseline,
    splitAnswer: (raw) => {
      const { chineseText, englishReply } = baseline.splitAnswer(raw);
      return { chineseText, englishReply };
    },
  };
  const { floating, state, ask } = load(legacyTwoField);
  ask({ id: "a1", raw: withDetail });
  assert.equal(floating.answerHasDetail({ raw: withDetail, mode: "reply" }), false);
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
});

test("With no answer yet, cycling keeps the chosen layer for when one arrives", () => {
  const { floating, state } = load();
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "reply");
});

test("Cycling follows the answer chosen for the floating window, not a newer one", () => {
  const { floating, state, ask } = load();
  ask({ id: "code", raw: withDetail });
  ask({ id: "talk", raw: plain });
  floating.showFloatingAnswer("code");
  assert.equal(state().activeAnswerId, "code");
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "detail");
  floating.showFloatingAnswer(undefined, "reply");
  assert.equal(state().activeAnswerId, undefined);
  assert.equal(state().activeLayer, "reply");
});

test("Paging scrolls the registered container by a share of its height, smoothly", () => {
  const { floating, state } = load();
  floating.scrollFloatingBy(0.7); // nothing registered: nothing happens
  const el = scroller({ clientHeight: 201, scrollTop: 400 });
  floating.registerFloatingScroller(el);
  floating.scrollFloatingBy(-0.7);
  assert.deepEqual(el.calls.at(-1), { top: -141, behavior: "smooth" });
  state().scrollFloatingBy(0.7);
  assert.deepEqual(el.calls.at(-1), { top: 141, behavior: "smooth" });
  floating.scrollFloatingBy();
  assert.deepEqual(el.calls.at(-1), { top: 141, behavior: "smooth" });
  assert.equal(floating.FLOATING_PAGE_RATIO, 0.7);
  const before = el.calls.length;
  for (const junk of [0, NaN, Infinity]) floating.scrollFloatingBy(junk);
  assert.equal(el.calls.length, before);
  el.isConnected = false;
  floating.scrollFloatingBy(0.7);
  assert.equal(el.calls.length, before);
});

test("Scrolling more than 24px above the end pauses following; returning to the end resumes it", () => {
  const { floating, state } = load();
  const el = scroller({ clientHeight: 200, scrollHeight: 1000, scrollTop: 800 });
  state().registerFloatingScroller(el);
  assert.equal(state().readingPaused, false);
  el.moveTo(776); // 24px above the end: still following
  assert.equal(state().readingPaused, false);
  el.moveTo(775);
  assert.equal(state().readingPaused, true);
  floating.scrollFloatingBy(-0.7);
  assert.equal(state().readingPaused, true);
  el.moveTo(790);
  assert.equal(state().readingPaused, false);
  assert.equal(floating.readingAway({ scrollTop: 0, clientHeight: 200, scrollHeight: 224 }), false);
  assert.equal(floating.readingAway({ scrollTop: 0, clientHeight: 200, scrollHeight: 225 }), true);
});

test("Registering another container, or none, starts from following and stops watching the old one", () => {
  const { floating, state } = load();
  const first = scroller(), second = scroller();
  floating.registerFloatingScroller(first);
  first.moveTo(300);
  assert.equal(state().readingPaused, true);
  floating.registerFloatingScroller(second);
  assert.equal(state().readingPaused, false);
  assert.equal(first.watched, 0);
  first.moveTo(100);
  assert.equal(state().readingPaused, false);
  second.moveTo(100);
  assert.equal(state().readingPaused, true);
  floating.registerFloatingScroller(null);
  assert.equal(state().readingPaused, false);
  assert.equal(second.watched, 0);
  floating.scrollFloatingBy(0.7);
  assert.equal(second.calls.length, 0);
});

test("A question the user asks brings its answer forward from the first line, and following back", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: withDetail });
  const el = scroller();
  floating.registerFloatingScroller(el);
  floating.cycleFloatingLayer();
  floating.showFloatingAnswer("a1");
  el.moveTo(300);
  assert.deepEqual([state().activeLayer, state().activeAnswerId, state().readingPaused], ["detail", "a1", true]);
  // The code on show belonged to the previous answer; the new one starts with what to say.
  ask({ id: "a2", typed: true });
  assert.deepEqual([state().activeLayer, state().activeAnswerId, state().readingPaused], ["reply", undefined, false]);
});

test("Captions only is a choice that a new question does not undo", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
  ask({ id: "a2", typed: true });
  assert.equal(state().activeLayer, "captions");
});

test("While the reader is mid-text, an answer to something heard does not replace what is on screen", () => {
  const { floating, state, ask, gloss } = load();
  ask({ id: "a1", raw: withDetail });
  const el = scroller();
  floating.registerFloatingScroller(el);
  floating.cycleFloatingLayer();
  el.moveTo(300);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, "a1");
  assert.equal(state().activeLayer, "detail");
  assert.equal(floating.floatingAnswer(gloss.getState().answers, state().activeAnswerId).id, "a1");
  ask({ id: "a3", raw: plain, utteranceId: "u3" });
  assert.equal(state().activeAnswerId, "a1");
  // Back at the end: the newest answer may come forward again.
  el.moveTo(800);
  assert.equal(state().readingPaused, false);
  assert.equal(state().activeAnswerId, undefined);
});

test("Stepping from the held answer's reply to its code keeps that answer; captions lets it go", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: withDetail });
  const reply = scroller(), code = scroller();
  floating.registerFloatingScroller(reply);
  reply.moveTo(300);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, "a1");
  // The code layer is another container; the reader is still on the same answer.
  floating.cycleFloatingLayer();
  floating.registerFloatingScroller(code);
  assert.deepEqual([state().activeLayer, state().activeAnswerId, state().readingPaused], ["detail", "a1", false]);
  floating.cycleFloatingLayer();
  assert.deepEqual([state().activeLayer, state().activeAnswerId], ["captions", undefined]);
});

test("A held answer survives a redraw of its container and goes when the floating window closes", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  const el = scroller();
  floating.registerFloatingScroller(el);
  el.moveTo(300);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, "a1");
  // React detaches a container before attaching its replacement.
  floating.registerFloatingScroller(null);
  assert.deepEqual([state().activeAnswerId, state().readingPaused], ["a1", false]);
  floating.closeFloating();
  assert.equal(state().activeAnswerId, undefined);
  // The layer is a preference and stays.
  floating.showFloatingAnswer("a1", "detail");
  floating.closeFloating();
  assert.deepEqual([state().activeAnswerId, state().activeLayer], [undefined, "detail"]);
});

test("Scrolling back through captions holds no answer: only text of the answer itself does", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  const captions = scroller();
  floating.registerFloatingScroller(captions, "captions");
  captions.moveTo(300);
  assert.equal(state().readingPaused, true);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, undefined);
  // The same container can come to show the answer (the full window's page turns).
  floating.registerFloatingScroller(captions, "answer");
  captions.moveTo(200);
  ask({ id: "a3", raw: plain, utteranceId: "u3" });
  assert.equal(state().activeAnswerId, "a2");
});

test("On the captions layer nothing of an answer is on screen, so none is held", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  const body = scroller();
  floating.registerFloatingScroller(body);
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
  body.moveTo(300);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, undefined);
});

test("An answer heard while the reader follows along comes forward as before", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  floating.registerFloatingScroller(scroller());
  floating.cycleFloatingLayer();
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, undefined);
  assert.equal(state().activeLayer, "captions");
});

test("An answer chosen by hand stays chosen when the reader returns to the end", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: plain });
  ask({ id: "a2", raw: plain });
  const el = scroller();
  floating.registerFloatingScroller(el);
  floating.showFloatingAnswer("a1");
  el.moveTo(300);
  ask({ id: "a3", raw: plain, utteranceId: "u3" });
  el.moveTo(800);
  assert.equal(state().activeAnswerId, "a1");
});

test("Answers restored with a saved session change nothing in the floating window", () => {
  const { floating, state, gloss } = load();
  floating.registerFloatingScroller(scroller());
  floating.cycleFloatingLayer();
  gloss.setState({ answers: [{ id: "old", typed: true, status: "ready", raw: plain, mode: "reply" }] });
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "captions");
  gloss.setState({ answers: [{ id: "old2", typed: true, status: "ready", raw: plain, mode: "reply" }, ...gloss.getState().answers] });
  assert.equal(state().activeLayer, "captions");
});

test("Layer names for the badge come in both interface languages", () => {
  const { FLOATING_LAYER_LABELS } = load().floating;
  assert.deepEqual(FLOATING_LAYER_LABELS, {
    reply: ["思路", "Approach"],
    detail: ["代码", "Code"],
    captions: ["字幕", "Captions"],
  });
});

test("Reading on the code layer holds that answer against overheard speech even without scrolling", () => {
  const { floating, state, ask } = load();
  ask({ id: "a1", raw: "---REPLY---\nUse DP.\n---DETAIL---\n```py\nreturn dp[0]\n```" });
  floating.registerFloatingScroller(scroller());
  floating.cycleFloatingLayer();
  assert.equal(state().activeLayer, "detail");
  assert.equal(state().readingPaused, false);
  ask({ id: "a2", raw: plain, utteranceId: "u2" });
  assert.equal(state().activeAnswerId, "a1");
});
