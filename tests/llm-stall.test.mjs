import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// A model call fails when the model stalls, not while a long answer is still
// arriving: no first words in time gets one fresh try, a stall mid-answer fails.
const dir = mkdtempSync(path.join(tmpdir(), "gloss-stall-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";
const { chat } = await import("../server/llm.mjs");
const { describeError } = await import("../server/errors.mjs");
test.after(() => rmSync(dir, { recursive: true, force: true }));

const model = "openrouter::google/gemini-2.5-flash-lite";
const encoder = new TextEncoder();
const packet = (text) => encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
/** A response that never comes, until the request is aborted. */
const hang = (options) => new Promise((_resolve, reject) =>
  options.signal?.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
/** A streamed answer: its pieces, then either the end or (with `stall`) silence. */
const stream = (pieces, { stall = false } = {}) => (options) => new Response(new ReadableStream({
  start(controller) {
    for (const piece of pieces) controller.enqueue(packet(piece));
    if (!stall) {
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    } else options.signal?.addEventListener("abort", () => controller.error(options.signal.reason), { once: true });
  },
}), { headers: { "Content-Type": "text/event-stream" } });

function provider(t, ...replies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    calls.push(String(url));
    const reply = replies[Math.min(calls.length, replies.length) - 1];
    return reply(options);
  });
  return calls;
}

test("no first words in time: one fresh try, which answers", async (t) => {
  const calls = provider(t, hang, stream(["Bonjour", " à tous."]));
  const deltas = [];
  const result = await chat({ model, system: "s", user: "u", effort: "none", firstTokenMs: 40, onDelta: (d) => deltas.push(d) });
  assert.equal(calls.length, 2);
  assert.equal(deltas.join(""), "Bonjour à tous.");
  assert.equal(result.text, "Bonjour à tous.");
});

test("omitted effort defaults to fastest mode: retries on first-token stall", async (t) => {
  const calls = provider(t, hang, stream(["Ça marche."]));
  const result = await chat({ model, system: "s", user: "u", firstTokenMs: 40 });
  assert.equal(calls.length, 2);
  assert.equal(result.text, "Ça marche.");
});

test("no first words twice: a timeout that says the model never started", async (t) => {
  const calls = provider(t, hang);
  const error = await chat({ model, system: "s", user: "u", effort: "none", firstTokenMs: 40 }).then(() => null, (e) => e);
  assert.equal(calls.length, 2);
  assert.equal(error?.name, "TimeoutError");
  assert.equal(error.stalled, "first");
  assert.match(describeError(error).body.error, /25 秒内没有开始回答/);
});

test("an answer that stops partway fails without a retry that would repeat it", async (t) => {
  const calls = provider(t, stream(["La réponse"], { stall: true }));
  const error = await chat({ model, system: "s", user: "u", effort: "none", firstTokenMs: 40, stallMs: 60 }).then(() => null, (e) => e);
  assert.equal(calls.length, 1);
  assert.equal(error?.name, "TimeoutError");
  assert.equal(error.stalled, "gap");
  assert.match(describeError(error).body.error, /回答到一半停住了/);
});

test("a slow but steady answer is not cut off by the old fixed limit", async (t) => {
  // Pieces keep arriving within the stall window, so the call completes.
  t.mock.method(globalThis, "fetch", async (_url, options = {}) => new Response(new ReadableStream({
    async start(controller) {
      for (const piece of ["Un", " deux", " trois."]) {
        await new Promise((r) => setTimeout(r, 30));
        controller.enqueue(packet(piece));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } }));
  const result = await chat({ model, system: "s", user: "u", effort: "none", firstTokenMs: 60, stallMs: 60 });
  assert.equal(result.text, "Un deux trois.");
});
