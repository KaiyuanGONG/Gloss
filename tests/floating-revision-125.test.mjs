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
import * as format from "../src/lib/answer-format.mjs";
import { floatingQuestions } from "../src/lib/floating-questions.ts";
import { reconcileTranscript, sourceKey } from "../src/lib/transcript-revision.mjs";

// Render the actual shared compact/full queue in memory. Capture the React
// button handlers before rendering to HTML so re-asking needs no audio or API.
const file = "../src/components/app/floating-question-queue.tsx";
const init = compileFunction(ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  fileName: file,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, ["exports", "require", "localStorage"]);

function queue(state, language = "en") {
  const calls = [], buttons = new Map(), components = {};
  const elements = render => (tag, props, key) => {
    if (tag === "button" && typeof props.children === "string") buttons.set(props.children, props.onClick);
    return render(tag, props, key);
  };
  const modules = {
    react: React, "react/jsx-runtime": { ...jsx, jsx: elements(jsx.jsx), jsxs: elements(jsx.jsxs) },
    zustand: { create }, "lucide-react": icons, "@/lib/answer-format.mjs": format,
    "@/lib/floating-questions": { floatingQuestions }, "@/lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
    "@/lib/i18n": { useTr: () => ({ tr: (zh, en) => language === "en" ? en : zh }) },
    "@/lib/store": { useGlossStore: read => read(state) },
    "@/hooks/meeting-context": { useActions: () => ({ answerNow: id => calls.push(id) }) },
  };
  init(components, key => modules[key], { getItem: () => null });
  const html = renderToStaticMarkup(React.createElement(components.FloatingQuestionState, null,
    React.createElement(components.FloatingQuestionQueue)));
  return { html, calls, buttons };
}

function fixture(original, corrected, reply) {
  const at = Date.now() - 1500;
  const source = { id:"u1", at, en:original, speaker:"them", isQuestion:true, captionStatus:"final", segmentIds:["s"] };
  const card = { id:"a1", at:at + 500, completedAt:at + 1000, question:original, raw:"---REPLY---\n" + reply,
    utteranceId:source.id, sourceKey:sourceKey(source), sourceSegments:source.segmentIds, status:"ready", mode:"reply" };
  const state = { utterances:[{...source, en:corrected}], answers:[card], speakers:{}, qaMode:false };
  Object.assign(state, reconcileTranscript(state));
  return state;
}

for (const [lang, original, corrected, stale, fresh, label, action] of [
  ["en","Can we meet on Tuesday?","Can we meet on Thursday?","Tuesday works.","Thursday works.","Source revised","Ask with revised text"],
  ["zh","我们周二见面吗？","我们周四见面吗？","周二可以。","周四可以。","原句已修订","按最新原文重问"],
]) {
  test("Floating reply follows the corrected source only after an explicit re-ask · " + lang, () => {
    const state = fixture(original, corrected, stale);
    assert.ok(state.answers[0].sourceRevised);
    const [prompt] = floatingQuestions(state.utterances, state.answers, false);
    assert.equal(prompt.answer, undefined);
    assert.equal(prompt.question, corrected);
    const view = queue(state, lang);
    assert.ok(view.html.includes(corrected) && view.html.includes(label));
    assert.ok(!view.html.includes(stale) && !view.html.includes(original));
    assert.doesNotMatch(view.html, /data-compact-reply|Waiting for a reply|等待开场句/);
    assert.deepEqual(view.calls, []);
    view.buttons.get(action)();
    assert.deepEqual(view.calls, ["u1"]);

    // A re-ask supersedes the earlier response immediately, even before its first token.
    const replacement = { ...state.answers[0], id:"a2", question:corrected, raw:"", status:"pending",
      sourceRevised:false, sourceKey:sourceKey(state.utterances[0]), completedAt:undefined };
    state.answers.unshift(replacement);
    const waiting = queue(state, lang).html;
    assert.ok(!waiting.includes(label) && !waiting.includes(stale));
    assert.match(waiting, /Waiting for a reply|等待开场句/);
    Object.assign(replacement, {raw:"---REPLY---\n" + fresh, status:"ready", completedAt:Date.now()});
    const next = queue(state, lang).html;
    assert.ok(next.includes(fresh) && !next.includes(stale) && !next.includes(label));
  });
}

test("A revised answer expires on its original clock, including cancelled and superseded streams", () => {
  const state = fixture("Can we ship?", "We cannot ship.", "Yes.");
  const old = Date.now() - 60_000;
  for (const status of ["ready", "cancelled", "pending"]) {
    Object.assign(state.answers[0], {at:old, completedAt:status === "pending" ? undefined : old, status});
    assert.equal(queue(state).html, "");
  }
  Object.assign(state.answers[0], {status:"ready", completedAt:Date.now()});
  assert.match(queue(state).html, /Source revised/);
});

test("Withdrawal removes a stale card and only a unique merged successor can be re-asked", () => {
  const state = fixture("Is that Tuesday?", "Is that Thursday?", "Tuesday.");
  const current = state.utterances[0];
  state.utterances = [];
  state.withdrawnUtteranceIds = [current.id];
  Object.assign(state, reconcileTranscript(state));
  assert.equal(queue(state).html, "");
  state.utterances = [{...current, id:"new1"}, {...current, id:"new2"}];
  Object.assign(state, reconcileTranscript(state));
  assert.equal(queue(state).html, "");
  state.utterances.pop();
  Object.assign(state, reconcileTranscript(state));
  const view = queue(state);
  view.buttons.get("Ask with revised text")();
  assert.deepEqual(view.calls, ["new1"]);
  assert.doesNotMatch(view.html, /Tuesday/);
});

test("A restored revision cannot leak through a missing flag; punctuation and typed questions remain valid", () => {
  const state = fixture("Is it 3.5?", "Is it 35?", "It is 3.5.");
  delete state.answers[0].sourceRevised;
  assert.match(queue(state).html, /Source revised/);
  delete state.answers[0].sourceKey;
  assert.doesNotMatch(queue(state).html, /It is 3\.5/);
  state.utterances[0].en = "Is it 3.5!";
  assert.match(queue(state).html, /It is 3\.5/);
  state.answers.push({id:"typed", typed:true, at:Date.now(), question:"Another question?", raw:"---REPLY---\nAnother reply.", status:"ready"});
  assert.match(queue(state).html, /Another reply/);
});

test("A stitched label re-asks its actual source, not a neighbouring fragment", () => {
  const state = fixture("How could you", "How would you", "Old reply.");
  const source = state.utterances[0];
  state.utterances.push({...source, id:"tail", en:"measure this?", at:source.at + 500, segmentIds:["s2"]});
  const view = queue(state);
  assert.match(view.html, /How would you measure this\?/);
  assert.doesNotMatch(view.html, /Old reply/);
  view.buttons.get("Ask with revised text")();
  assert.deepEqual(view.calls, ["u1"]);
});
