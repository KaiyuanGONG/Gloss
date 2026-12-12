import assert from "node:assert/strict";
import test from "node:test";
import { monitorCapture } from "../src/lib/capture-health.ts";

function capture(t) {
  const page = new EventTarget();
  const host = new EventTarget();
  const track = new EventTarget();
  const context = new EventTarget();
  let now = 0, losses = 0, resumes = 0, restored = 0;
  for (const [key, value] of [["document", page], ["window", host]]) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]);
  }
  t.mock.timers.enable({ apis: ["setInterval"] });
  context.state = "running";
  context.resume = async () => { resumes++; context.state = "running"; };
  const warnings = [];
  const monitor = monitorCapture(context, { getAudioTracks: () => [track] }, () => losses++, () => now, () => restored++, value => warnings.push(value));
  t.after(() => monitor.dispose());
  return {
    ...monitor, context, track, host, warnings, get losses() { return losses; }, get resumes() { return resumes; },
    get restored() { return restored; },
    wait(ms) { now += ms; t.mock.timers.tick(ms); },
    hide(hidden) { page.hidden = hidden; page.dispatchEvent(new Event("visibilitychange")); },
  };
}

test("warn on missing and sparse PCM without pausing a slow but active input", t => {
  const c = capture(t);
  c.wait(2000);
  assert.deepEqual(c.warnings, ["stalled"]);
  for (let n = 0; n < 5; n++) { c.frame(12000, 16000); c.wait(1000); }
  assert.deepEqual(c.warnings, ["stalled", null, "slow"]);
  for (let n = 0; n < 5; n++) { c.frame(48000, 48000); c.wait(1000); }
  assert.deepEqual(c.warnings, ["stalled", null, "slow", null]);
  assert.equal(c.losses, 0);
  c.hide(true);
  c.wait(50000);
  c.hide(false);
  for (let n = 0; n < 5; n++) { c.frame(16000, 16000); c.wait(1000); }
  assert.equal(c.warnings.length, 4);
});

test("background time is ignored, interrupted audio wakes on return and stopped audio never wakes", t => {
  const c = capture(t);
  c.hide(true);
  c.context.state = "interrupted";
  c.context.dispatchEvent(new Event("statechange"));
  c.wait(90_000);
  assert.equal(c.resumes, 0);
  c.hide(false);
  assert.equal(c.resumes, 1);
  c.wait(5000);
  assert.equal(c.losses, 0);
  c.frame();
  c.wait(6000);
  c.wait(6000);
  assert.equal(c.losses, 1);
  c.dispose();
  c.context.state = "suspended";
  c.host.dispatchEvent(new Event("pointerdown"));
  c.hide(false);
  assert.equal(c.resumes, 1);
});

test("quiet PCM still counts, while prolonged track mute inside a running context reports one interruption", t => {
  const c = capture(t);
  for (let n = 0; n < 60; n++) { c.frame(); c.wait(1000); }
  assert.equal(c.losses, 0);
  c.track.dispatchEvent(new Event("mute"));
  for (let n = 0; n < 15; n++) { c.frame(); c.wait(1000); }
  assert.equal(c.losses, 1);
  c.track.dispatchEvent(new Event("unmute"));
  assert.equal(c.restored, 0);
  c.frame();
  c.frame();
  assert.equal(c.restored, 1);
  c.wait(5000);
  assert.equal(c.losses, 1);
  c.track.readyState = "ended";
  c.wait(5000);
  c.frame();
  assert.equal(c.losses, 2);
  assert.equal(c.restored, 1, "late silent frames on an ended track never signal recovery");
});
