import assert from "node:assert/strict";
import test from "node:test";
import { scheduleProvider, waitForRetry, withRetryAfter } from "../server/provider-queue.mjs";

test("Long provider cooldowns return the original error and cancelling releases a retry wait", async () => {
  const busy = withRetryAfter(new Error("busy"), new Response(null, { headers: { "Retry-After": "60" } }));
  assert.equal(busy.retryAfterMs, 60_000);
  await assert.rejects(waitForRetry(busy, 800), (error) => error === busy);
  const abort = new AbortController();
  const pending = waitForRetry(new Error(), 3000, abort.signal);
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("A manual request starts while captions are full, pending previews yield and cancelled jobs stay cancelled", async () => {
  const slots = [];
  const started = [];
  const add = (name, priority, signal) => scheduleProvider("meeting", priority, signal, () => {
    started.push(name);
    return new Promise(resolve => slots.push(resolve));
  });
  const a = add("caption1", "caption");
  const b = add("caption2", "caption");
  const c = add("background1", "background");
  const pending = add("background2", "background");
  const cancelled = new AbortController();
  const discarded = add("stale", "background", cancelled.signal);
  const e = add("manual", "live");
  await Promise.resolve();
  assert.deepEqual(started, ["caption1", "caption2", "background1", "manual"]);
  cancelled.abort();
  await assert.rejects(discarded, { name: "AbortError" });
  slots.forEach(release => release());
  await Promise.all([a, b, c, e]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.at(-1), "background2");
  slots.at(-1)();
  await pending;
});

test("A waiting serial job leaves space for translation and can be cancelled", async () => {
  const hold = Promise.withResolvers();
  const started = [];
  const add = (name, priority, serial, signal) =>
    scheduleProvider("serial", priority, signal, () => {
      started.push(name);
      return name === "speech1" ? hold.promise : name;
    }, { serial });

  const first = add("speech1", "live", true);
  const second = add("speech2", "live", true);
  const controller = new AbortController();
  const cancelled = add("cancelled", "live", true, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await add("translation", "caption", false);
  assert.deepEqual(started, ["speech1", "translation"]);
  hold.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(started, ["speech1", "translation", "speech2"]);
});
