import test from "node:test";
import assert from "node:assert/strict";
import { findEcho, isEcho } from "../src/lib/echo.mjs";

const row = (en, channel, at) => ({ id: en, en, channel, at });

test("The other channel's copy of a remote sentence is an echo, despite punctuation and segmentation", () => {
  assert.ok(
    isEcho("When can we start the pilot?", "when can we start the pilot"),
  );
  // The microphone merged two system-audio segments into one.
  const merged = "when can we start the pilot and what does it cost";
  assert.ok(isEcho("When can we start the pilot?", merged));
  assert.ok(isEcho("What does it cost?", merged));
  assert.ok(isEcho("Okay.", "okay"));
});

test("Own speech that only quotes or extends the remote side is kept", () => {
  assert.equal(
    isEcho(
      "you said three business days",
      "We can start within three business days.",
    ),
    false,
  );
  assert.equal(
    isEcho(
      "when can we start the pilot we can start next week on monday",
      "When can we start the pilot?",
    ),
    false,
  );
  assert.equal(isEcho("yes", "Yes, we can start next week."), false);
  assert.equal(isEcho("", "anything"), false);
});

test("Echoes are matched only across channels and within the time window", () => {
  const now = 100_000;
  const rows = [
    row("When can we start the pilot", "mic", now - 12_000),
    row("Thanks for joining today everyone", "mic", now - 3_000),
  ];
  assert.equal(
    findEcho(rows, "Thanks for joining today, everyone.", "system", now),
    rows[1],
  );
  assert.equal(
    findEcho(rows, "Thanks for joining today, everyone.", "mic", now),
    undefined,
    "the same channel never counts as an echo",
  );
  assert.equal(
    findEcho(rows, "When can we start the pilot?", "system", now),
    undefined,
    "older than the window",
  );
  assert.equal(
    findEcho(
      [row("Thanks for joining today", undefined, now)],
      "Thanks for joining today",
      "system",
      now,
    ),
    undefined,
    "single-channel rows are never echoes",
  );
});
