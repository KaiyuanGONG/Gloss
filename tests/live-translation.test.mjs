import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { LiveTranslation, streamedTranslation } from "../src/lib/live-translation.ts";
import { finishesPriorQuestion, floatingQuestions } from "../src/lib/floating-questions.ts";

import { translationRevisionRate as revisionRate } from "../src/lib/translation-revisions.mjs";

test("Revision measurement counts a middle correction without charging the unchanged suffix", () => {
  assert.equal(revisionRate(["预算约五万", "预算约八万"]), 1 / 6);
  assert.equal(revisionRate(["USD 15,000", "USD 15,000 per month"]), 0);
});

test("A restarted final stream keeps all displayed words while the fallback catches up", () => {
  let visible = "已显示的预览";
  visible = streamedTranslation(visible, "已显示的预览和第一轮正式译文");
  assert.equal(streamedTranslation(visible, ""), visible);
  assert.equal(streamedTranslation(visible, "修正"), visible);
  assert.equal(streamedTranslation(visible, "修正后的完整正式译文，保留其余信息。"), "修正后的完整正式译文，保留其余信息。");
});

test("Successive ASR hypotheses with different endings confirm only whole words in their shared prefix", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [], output = [];
  const lane = new LiveTranslation(async part => { calls.push(part); return part; }, value => output.push(value));
  lane.observe("Our pilot with Alex starts in June", "en", "en");
  lane.observe("Our pilot with Alex starts in July", "en", "en");
  t.mock.timers.tick(650); await setImmediate();
  t.mock.timers.tick(140); await setImmediate();
  assert.deepEqual(calls, ["Our pilot with Alex starts in"]);
  lane.observe("Our pilot with Alex starts in July next year.", "en", "en");
  t.mock.timers.tick(650); await setImmediate();
  t.mock.timers.tick(140); await setImmediate();
  assert.deepEqual(calls, ["Our pilot with Alex starts in", "July next year."]);
  assert.equal(output.at(-1), "Our pilot with Alex starts in July next year.");
});

for (const fixture of [
  { source: "en", target: "zh", a: "The budget is 15,000,", b: "we cannot approve it.", x: "预算是一万五，", y: "我们不能批准。" },
  { source: "zh", target: "en", a: "新的预算为一万五，", b: "暂时不能批准。", x: "The budget is 15,000.", y: "We cannot approve it yet." },
  { source: "zh", target: "fr", a: "新的预算为一万五，", b: "暂时不能批准。", x: "Le budget est de 15 000.", y: "Nous ne pouvons pas encore l’approuver." },
]) {
  test(`Stable clauses in ${fixture.source} → ${fixture.target} remain in place through confirmation`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { source, target, a, b, x, y } = fixture;
    const history = [], requests = [];
    const lane = new LiveTranslation(async part => {
      requests.push(part);
      assert.ok(part === a || part === b);
      return part === a ? x : y;
    }, text => { if (text) history.push(text); });
    const advance = async ms => { t.mock.timers.tick(ms); await setImmediate(); };
    lane.observe(a, source, target);
    await advance(140);
    assert.deepEqual(history, [x]);
    lane.observe(a + " " + b.slice(0, 3), source, target);
    await advance(80);
    lane.observe(a + " " + b, source, target);
    await advance(650);
    await advance(650);
    assert.deepEqual(requests, [a, b]);
    const expected = x + (target === "zh" ? "" : " ") + y;
    assert.equal(lane.finalText(a + " " + b), expected);
    assert.equal(lane.finalText(a), x);
    for (const prefix of ["", expected.slice(0, 2), expected.slice(0, 5), expected])
      history.push(streamedTranslation(expected, prefix));
    assert.ok(history.every(s => s.startsWith(x)));
    assert.ok(revisionRate(history) < 0.1);
    lane.reset();
  });
}

test("Only distinct ASR updates can stabilize an unpunctuated clause; withdrawn results cannot overwrite a final", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const outputs = [], calls = [];
  const pending = Promise.withResolvers();
  const lane = new LiveTranslation(async text => {
    calls.push(text);
    if (text === "The final note has changed") return pending.promise;
    return text.toUpperCase();
  }, value => outputs.push(value));
  const a = "Marc has the signed report";
  lane.observe(a, "en", "fr");
  lane.observe(a, "en", "fr", false);
  t.mock.timers.tick(650); await setImmediate();
  lane.observe(a, "en", "fr", true);
  lane.observe(a + " and will file the report.", "en", "fr");
  t.mock.timers.tick(650); await setImmediate();
  assert.deepEqual(calls, [a, "and will file the report."]);
  lane.observe("The final note has changed", "en", "fr");
  t.mock.timers.tick(650); await setImmediate();
  lane.reset();
  pending.resolve("stale draft");
  await setImmediate();
  assert.ok(!outputs.includes("stale draft"));
});

test("Question labels stitch fragments only across the same channel and speaker", () => {
  const row = (id, en, at, isQuestion, spk = "A") => ({ id, en, at, spk, channel: "system", speaker: "them", isQuestion });
  const first = row("u1", "How would you", 100, true);
  const last = row("u2", "measure success?", 1800, true);
  const second = row("u3", "What did it cost?", 2300, true);
  const reply = { id: "a1", utteranceId: "u2", raw: "42%", status: "ready", mode: "reply" };
  assert.ok(finishesPriorQuestion(first, last));
  const cards = floatingQuestions([first, last, second], [reply], true);
  assert.deepEqual(cards.map(c => c.question), ["How would you measure success?", "What did it cost?"]);
  assert.equal(cards[0].answer.id, "a1");
  for (const changed of [{ spk: "B" }, { channel: "mic" }, { at: 8000 }])
    assert.equal(finishesPriorQuestion(first, { ...last, ...changed }), false);
});

// Draft changes and timings captured in the project's web-nativeAdaptive speech replay.
// The fake clock reproduces the recognizer pauses; the translator returns fixed, local text.
for (const replay of [
  { finalAt: 2385, closed: "How do you measure success?", final: "你们如何衡量成功？",
    frames: [[900, "how do"], [1033, "how do you"], [1183, "how do you measure"], [1500, "how do you measure success"]],
    translations: { "how do you measure": "你们如何衡量", "how do you measure success": "你们如何衡量成功" } },
  { finalAt: 3208, closed: "How do you handle a missed deadline?", final: "你们如何处理错过截止日期的情况？",
    frames: [[1024, "how do"], [1157, "how do you"], [1624, "how do you handle"], [1857, "how do you handle a"], [2307, "how do you handle a missed"], [2509, "how do you handle a missed deadline"]],
    translations: { "how do you handle": "你们如何处理", "a missed deadline": "错过截止日期的情况" } },
]) {
  test("Recorded recognizer updates retain visible words: " + replay.closed, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const history = [], requests = [];
    const lane = new LiveTranslation(async part => {
      requests.push(part);
      return replay.translations[part] ?? "";
    }, text => { if (text) history.push(text); });
    let at = 0;
    // Tick in small increments so a settled fetch can schedule its next clause before the next hypothesis.
    async function advance(to) {
      while (at < to) {
        const step = Math.min(20, to - at);
        t.mock.timers.tick(step); at += step; await setImmediate();
      }
    }
    for (const [ms, draft] of replay.frames) {
      await advance(ms);
      lane.observe(draft, "en", "zh");
    }
    await advance(replay.finalAt);
    assert.ok(lane.finalText(replay.closed), "a draft is readable before recognition closes");
    assert.equal(new Set(requests).size, requests.length);
    assert.ok(revisionRate([...history, replay.final]) < 0.1);
    lane.reset();
  });
}
