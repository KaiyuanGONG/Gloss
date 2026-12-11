import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isRunawayTranslation } from "../src/lib/translation-guard.mjs";

// Independent of this computer's .env and data/: a throwaway data folder and a
// placeholder key (every request below goes to a mocked fetch).
process.env.GLOSS_DATA_DIR = mkdtempSync(path.join(tmpdir(), "gloss-translation-test-"));
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";
const { translateStream } = await import("../server/translation.mjs");

function completion(chunks, finish = "stop") {
  const packets = chunks.map((content) => ({
    choices: [{ delta: { content } }],
  }));
  packets.push({ choices: [{ finish_reason: finish }] });
  return new Response(
    packets.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") +
      "data: [DONE]\n\n",
  );
}

test("Runaway detection rejects the screenshot but preserves normal short/technical translations", () => {
  assert.equal(
    isRunawayTranslation(
      "is the distance between what and what",
      "会议发言：各位同事，早上好！".repeat(30),
    ),
    true,
  );
  for (const [en, zh] of [
    ["what is the d", "什么是 d"],
    ["is the distance between what and what", "是什么和什么之间的距离"],
    [
      "The service credit is 10% if uptime is below 99.9% but at least 99%.",
      "如果正常运行时间低于 99.9%，但不低于 99%，服务费抵扣额为 10%。",
    ],
    ["LoRA adapts a low rank matrix.", "LoRA 通过调整低秩矩阵进行适配。"],
  ])
    assert.equal(isRunawayTranslation(en, zh), false);
});

test("Expansion aborts the first model, resets its prefix and streams exactly one clean fallback", async (t) => {
  const requests = [],
    packets = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    requests.push(options);
    return requests.length === 1
      ? completion([
          "会议发言：",
          "各位同事早上好，我们的项目进展顺利。".repeat(20),
        ])
      : completion(["是什么和什么", "之间的距离"]);
  });
  const result = await translateStream({
    input: "is the distance between what and what",
    model: "openrouter::google/gemini-2.5-flash-lite",
    signal: new AbortController().signal,
    send: (p) => packets.push(p),
  });
  let displayed = "";
  for (const p of packets)
    displayed = p.type === "reset" ? "" : displayed + p.delta;
  assert.equal(displayed, "是什么和什么之间的距离");
  assert.equal(result.text, displayed);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(packets.filter((p) => p.type === "reset").length, 1);
  assert.ok(packets.every((p) => !p.delta?.includes("项目进展")));
  const body = JSON.parse(requests[0].body);
  assert.deepEqual(JSON.parse(body.messages[1].content), {
    source_text: "is the distance between what and what",
  });
});

test("Truncated translations are reset; two failed attempts leave no bogus text", async (t) => {
  let calls = 0,
    displayed = "";
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return completion(["不完整的文字"], "length");
  });
  await assert.rejects(
    translateStream({
      input: "what is the d",
      model: "openrouter::test/model",
      signal: new AbortController().signal,
      send: (p) => {
        displayed = p.type === "reset" ? "" : displayed + p.delta;
      },
    }),
    /异常扩写/,
  );
  assert.equal(calls, 2);
  assert.equal(displayed, "");
});

test("Meeting context accompanies only the sentence as separate background data", async (t) => {
  let messages;
  t.mock.method(globalThis, "fetch", async (_, options) => {
    messages = JSON.parse(options.body).messages;
    return completion(["试点将于周一开始。"]);
  });
  await translateStream({ input: "The pilot starts on Monday.", context: "A product trial", model: "openrouter::test/model", send() {} });
  assert.deepEqual(JSON.parse(messages[1].content), { source_text: "The pilot starts on Monday.", meeting_context: "A product trial" });
  assert.doesNotMatch(messages[0].content, /A product trial/);
});

test("Drafts never enter the prompt or replace the first sentence, even for legacy callers", async (t) => {
  let messages;
  t.mock.method(globalThis, "fetch", async (_, options) => {
    messages = JSON.parse(options.body).messages;
    return completion(["陈琳没有批准 15,000 元。"]);
  });
  const input = "The pilot starts Monday. Chen Lin did not approve 15,000 yuan.";
  for (const previousTranslation of ["陈玲批准了 15,000 元。", "ancienne traduction", "旧".repeat(8000)]) {
    for (const preview of [true, false]) {
      await translateStream({ input, previousTranslation, previous_translation: previousTranslation, preview,
        model: "openrouter::test/model", send() {} });
      assert.deepEqual(JSON.parse(messages[1].content), { source_text: input });
      assert.doesNotMatch(JSON.stringify(messages), /previous_?translation/i);
      assert.ok(!JSON.stringify(messages).includes(previousTranslation));
    }
  }
});

test("Normal translations need one request and cancellation never starts a fallback", async (t) => {
  let calls = 0;
  const abort = new AbortController();
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return completion(["你好"]);
  });
  await translateStream({
    input: "Hello",
    model: "openrouter::test/model",
    signal: abort.signal,
    send() {},
  });
  assert.equal(calls, 1);
  abort.abort();
  await assert.rejects(
    translateStream({
      input: "Hello",
      model: "openrouter::test/model",
      signal: abort.signal,
      send() {},
    }),
    /abort/i,
  );
  assert.equal(calls, 1);
});
