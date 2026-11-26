import test from "node:test";
import assert from "node:assert/strict";
import { isQuestion } from "../src/lib/detect-question.ts";
import { isEcho } from "../src/lib/echo.mjs";
import {
  LiveTranscriptSegmenter,
  joinTokens,
  tokenize,
} from "../src/lib/live-transcript.mjs";
import { isRunawayTranslation } from "../src/lib/translation-guard.mjs";
import { sttLanguage, sttModelFor } from "../src/lib/languages.mjs";
import { translationPrompt, translationPromptFor } from "../server/prompts.mjs";

test("French and Chinese questions are detected without a question mark", () => {
  for (const q of [
    "Est-ce que vous pouvez livrer en mars",
    "Pouvez-vous nous donner le prix",
    "Combien de licences faut-il",
    "Qu'est-ce que vous proposez pour la sécurité",
  ])
    assert.ok(isQuestion(q, "fr"), q);
  assert.equal(isQuestion("Nous livrons en mars.", "fr"), false);
  for (const q of ["你们什么时候可以开始", "这个价格可以再谈吗", "是否支持本地部署", "预算有多少"])
    assert.ok(isQuestion(q, "zh"), q);
  for (const s of ["我不知道他是谁。", "没什么问题，我们继续。", "我们下周开始。"])
    assert.equal(isQuestion(s, "zh"), false, s);
  assert.ok(isQuestion("Combien ça coûte", "auto"));
  assert.ok(isQuestion("What does it cost", "auto"));
  assert.ok(isQuestion("这个多少钱？", "en"), "a question mark works in any language");
});

test("Chinese speech is split into characters and rebuilt without spaces", () => {
  assert.deepEqual(tokenize("我们开始，好吗？"), ["我", "们", "开", "始", "，", "好", "吗", "？"]);
  assert.equal(
    joinTokens(tokenize("我们用 Salesforce 同步。 Next step")),
    "我们用 Salesforce 同步。 Next step",
  );
  const out = [],
    segmenter = new LiveTranscriptSegmenter((s) => out.push(s));
  const text = "我们下周开始试点。预算大概是十五万美元左右，你们能接受吗";
  for (let i = 1; i <= text.length; i++) {
    segmenter.update([{ text: text.slice(0, i), final: false }], i * 200);
    segmenter.tick(i * 200 + 100);
  }
  segmenter.update([{ text, final: true }], 20_000);
  assert.deepEqual(out, ["我们下周开始试点。", "预算大概是十五万美元左右，你们能接受吗"]);
});

test("Echo matching works for Chinese, where there are no spaces", () => {
  assert.ok(isEcho("我们下周开始试点", "我们下周开始试点吧"));
  assert.equal(isEcho("我们下周开始", "他们明年才考虑预算"), false);
});

test("The runaway guard allows Chinese-to-English expansion", () => {
  const zh = "我们可以在合同签署后三个工作日内启动试点项目并完成首轮培训";
  const en =
    "We can start the pilot within three business days after the contract is signed and finish the first round of training.";
  assert.equal(isRunawayTranslation(zh, en, "en"), false);
  assert.equal(isRunawayTranslation(zh, en.repeat(4), "en"), true);
  // English into Chinese keeps the original bound.
  assert.equal(isRunawayTranslation("what is the d", "什么是 d", "zh"), false);
});

test("Speech recognition switches away from a model that cannot hear the language", () => {
  assert.equal(sttModelFor("fr", "nvidia/parakeet-tdt-0.6b-v3"), "nvidia/parakeet-tdt-0.6b-v3");
  assert.equal(sttModelFor("zh", "nvidia/parakeet-tdt-0.6b-v3"), "qwen/qwen3-asr-0.6b");
  assert.equal(sttModelFor("auto", "nvidia/parakeet-tdt-0.6b-v3"), "qwen/qwen3-asr-0.6b");
  assert.equal(sttModelFor("zh", "openai/gpt-4o-mini-transcribe"), "openai/gpt-4o-mini-transcribe");
  assert.equal(sttLanguage("fr"), "fr");
  assert.equal(sttLanguage("auto"), undefined);
});

test("Translation prompts name both languages; English to Chinese keeps the tuned prompt", () => {
  assert.equal(translationPromptFor("en", "zh"), translationPrompt);
  assert.match(translationPromptFor("fr", "zh"), /French speech-to-Simplified Chinese/);
  assert.match(translationPromptFor("zh", "en"), /into English/);
  assert.match(translationPromptFor("auto", "zh"), /already in Simplified Chinese, output it unchanged/);
});
