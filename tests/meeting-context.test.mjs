import test from "node:test";
import assert from "node:assert/strict";
import { questionScreen } from "../src/lib/question-screen.mjs";
import { captionContext, formatPreceding, speakerTag } from "../src/lib/caption-context.mjs";
import { captionLanguage } from "../src/lib/detect-lang.mjs";
import { isMeetingLang, isLang } from "../src/lib/languages.mjs";
import { pickSttEngine } from "../src/lib/providers.mjs";

test("visual questions use the screen at the time of speech; plain questions stay conversational", () => {
  const screens = [{ id: "one", at: 1, status: "ready" }, { id: "two", at: 5, status: "ready" }];
  const pick = (question, options) => questionScreen(screens, { question, ...options })?.id;
  assert.equal(pick("When do we ship?"), undefined);
  assert.equal(pick("左边的蓝线代表什么？", { at: 3 }), "one");
  assert.equal(pick("两张照片里的预算依次是多少？"), "two");
  assert.equal(pick("How do the two pictures compare?"), "two");
  assert.equal(pick("Que voit-on à l’écran ?", { at: 3 }), "one");
  assert.equal(pick("What did the previous slide show?"), "one");
  assert.equal(pick("Explain why", { screenId: "one" }), "one");
  assert.equal(pick("What's on the screen?", { excludeScreen: true }), undefined);
});

test("only join a self-correction or unfinished clause for the same identified voice within five seconds", () => {
  const a = { id: "a", en: "We can ship on Thursday.", at: 100, spk: "B", channel: "system", tl: "zh" };
  const b = { ...a, id: "b", en: "Sorry, Friday.", at: 3800 };
  assert.equal(captionContext([a,b], "b").joinedFrom, "a");
  for (const patch of [{ spk: "C" }, { spk: undefined }, { at: 10_000 }, { channel: "mic" }, { en: "What do you think?" }])
    assert.equal(captionContext([a, { ...b, ...patch }], "b").joinedFrom, undefined);
  assert.equal(captionContext([{ ...a, en: "The deadline depends on the…" }, { ...b, en: "client meeting." }], "b").joinedFrom, "a");
  assert.equal(captionContext([a, { ...b, at: 20_000 }], "b").preceding, undefined);
  assert.equal(captionContext([a, { ...b, at: 20_000, heardAt: 3800 }], "b").joinedFrom, "a");

  // Uncertain short-clip speaker assignment must block caption joins even if inherited spk matches.
  assert.equal(captionContext([a, { ...b, speakerUncertain: true }], "b").joinedFrom, undefined);
  assert.equal(captionContext([{ ...a, speakerUncertain: true }, b], "b").joinedFrom, undefined);
});

test("a line joining a passage covers every line whose translation the passage already shares", () => {
  const a = { id: "a", en: "Then we compare the results with the", at: 100, spk: "B", channel: "system", tl: "zh" };
  const b = { ...a, id: "b", en: "baseline, together with", at: 2000 };
  assert.deepEqual(captionContext([a, b], "b"), { preceding: a.en, joinedFrom: "a", lead: a.en });
  const joinedB = { ...b, joinedFrom: "a", translationLead: a.en };
  const c = { ...a, id: "c", en: "the error bars.", at: 3500 };
  assert.deepEqual(captionContext([a, joinedB, c], "c"), { preceding: b.en, joinedFrom: "b", lead: `${a.en} ${b.en}` });
  // A passage past 320 characters is not extended; its last line is context only.
  const long = { ...joinedB, translationLead: "x".repeat(300) };
  assert.deepEqual(captionContext([a, long, c], "c"), { preceding: b.en });
});

test("an English-French meeting stays multilingual, and cannot use a single-language browser recognizer", () => {
  assert.equal(isMeetingLang("en-fr"), true);
  assert.equal(isLang("en-fr"), false);
  assert.equal(captionLanguage("We can envoyer le devis demain.", "auto"), "auto");
  assert.equal(captionLanguage("We can envoyer le devis demain.", "en-fr"), "en-fr");
  assert.equal(pickSttEngine({ cloud: true, browser: true, lang: "en-fr" }).mic, "cloud");
});

test("speakerTag and formatPreceding label speakers cleanly and respect the 400-character budget", () => {
  const speakers = { A: { name: "Marc" }, B: {} };
  assert.equal(speakerTag({ speaker: "me", channel: "mic" }, speakers), "[Me]");
  assert.equal(speakerTag({ channel: "mic" }, speakers), "[Me]");
  assert.equal(speakerTag({ speaker: "them", channel: "system", spk: "A" }, speakers), "[Marc]");
  assert.equal(speakerTag({ speaker: "them", channel: "system", spk: "B" }, speakers), "[Speaker B]");
  assert.equal(speakerTag({ speaker: "them", channel: "system", spk: "A", speakerUncertain: true }, speakers), "[Speaker ?]");
  assert.equal(speakerTag({ speaker: "them", channel: "system" }, speakers), "[Other]");
  assert.equal(speakerTag({ channel: "system" }, speakers), "[Other]");
  assert.equal(speakerTag({ en: "Hello" }, speakers), "");

  // When neither row has speaker or channel metadata, preceding stays untagged.
  assert.equal(formatPreceding("Earlier sentence.", { en: "Earlier sentence." }, { en: "Next." }, speakers), "Earlier sentence.");

  // Tagged preceding formats both prior and current speakers and fits within 400 chars.
  const tagged = formatPreceding(
    "We ship Friday.",
    { speaker: "them", channel: "system", spk: "A" },
    { speaker: "me", channel: "mic" },
    speakers,
  );
  assert.equal(tagged, "[Marc] We ship Friday.\nCurrent speaker: [Me]");

  const long = formatPreceding(
    "word ".repeat(120),
    { speaker: "them", channel: "system", spk: "B" },
    { speaker: "them", channel: "system", spk: "A", speakerUncertain: true },
    speakers,
  );
  assert.ok(long && long.length <= 400);
  assert.ok(long.startsWith("[Speaker B] "));
  assert.ok(long.endsWith("\nCurrent speaker: [Speaker ?]"));
});
