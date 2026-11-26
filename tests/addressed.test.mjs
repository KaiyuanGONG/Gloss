import test from "node:test";
import assert from "node:assert/strict";
import {
  addressedTo,
  asksForView,
  cleanNames,
  mentionedName,
} from "../src/lib/addressed.mjs";

const names = ["Kaiyuan", "Gong", "开元", "Hélène"];

test("the user's name is found in different spellings", () => {
  assert.equal(mentionedName("Kaiyuan, can you take this one?", names), "Kaiyuan");
  assert.equal(mentionedName("so kai yuan what's the timeline", names), "Kaiyuan");
  assert.equal(mentionedName("Kai-Yuan, une question pour toi", names), "Kaiyuan");
  // One wrong letter from speech recognition.
  assert.equal(mentionedName("Kaiyan, do you agree", names), "Kaiyuan");
  assert.equal(mentionedName("Merci Helene pour la présentation", names), "Hélène");
  assert.equal(mentionedName("开元你来说一下预算", names), "开元");
  assert.equal(mentionedName("Gong, ready?", names), "Gong");
});

test("names inside other words or other names do not match", () => {
  assert.equal(mentionedName("We are going to ship on Monday", names), null);
  assert.equal(mentionedName("The gongs were loud", names), null);
  assert.equal(mentionedName("Ask Kaiser about it", names), null);
  assert.equal(mentionedName("开始吧", names), null);
});

test("direct requests for the user's view are recognized in three languages", () => {
  for (const s of [
    "What do you think?",
    "Any thoughts on the pricing?",
    "Over to you.",
    "Would you agree with that approach",
    "Qu'en pensez-vous ?",
    "Et vous, vous en pensez quoi",
    "Êtes-vous d'accord avec ce calendrier ?",
    "你怎么看？",
    "这个方案你觉得呢",
  ])
    assert.ok(asksForView(s), s);
  for (const s of [
    "I think we should start in March.",
    "They want to know what we think about it later.",
    "Let me check with finance and come back to you tomorrow.",
    "我觉得可以。",
  ])
    assert.equal(asksForView(s), false, s);
  assert.ok(asksForView("That's all from me. Back to you."));
});

test("a question for another named participant is not for the user", () => {
  assert.deepEqual(addressedTo("What do you think?", { names }), { by: "view" });
  assert.equal(
    addressedTo("What do you think, Marc?", { names, others: ["Marc"] }),
    null,
  );
  assert.deepEqual(
    addressedTo("Kaiyuan, what do you think?", { names, others: ["Marc"] }),
    { by: "name", name: "Kaiyuan" },
  );
  assert.equal(addressedTo("What do you think?", { names, scope: "name" }), null);
  assert.equal(addressedTo("", { names }), null);
});

test("names from settings are cleaned", () => {
  assert.deepEqual(cleanNames(["  Kai  Yuan ", "kai yuan", "", "x", 3, "开元"]), [
    "Kai Yuan",
    "开元",
  ]);
  assert.deepEqual(cleanNames("Kaiyuan"), []);
});
