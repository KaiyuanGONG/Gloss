import test from "node:test";
import assert from "node:assert/strict";
import { detectLang } from "../src/lib/detect-lang.mjs";
import { placeNotes } from "../src/lib/hard-words.mjs";

test("sentences are told apart by script and common words", () => {
  const cases = {
    en: "What is the timeline for the integration with your team?",
    fr: "Est-ce que vous pouvez nous envoyer le devis avant vendredi ?",
    de: "Wir können das Projekt nicht vor dem Sommer starten.",
    es: "Necesitamos el presupuesto para la reunión del lunes.",
    it: "Non è possibile iniziare il progetto questa settimana.",
    pt: "Não é possível começar o projeto esta semana, mas talvez na próxima.",
    nl: "We kunnen het project niet voor de zomer starten.",
    zh: "我们下周可以开始试点吗？",
    ja: "来週から始められますか？",
    ko: "다음 주에 시작할 수 있나요?",
    ru: "Мы можем начать проект на следующей неделе.",
  };
  for (const [lang, text] of Object.entries(cases))
    assert.equal(detectLang(text), lang, text);
});

test("short or mixed fragments stay unknown", () => {
  assert.equal(detectLang("OK"), null);
  assert.equal(detectLang("Salesforce API"), null);
  assert.equal(detectLang(""), null);
  assert.equal(detectLang("我们用 Salesforce 做 CRM"), "zh");
});

test("glossed words are placed at their first unclaimed match", () => {
  const text = "We need to leverage the backlog, and leverage it fast.";
  assert.deepEqual(
    placeNotes(text, [
      { w: "leverage", t: "利用" },
      { w: "backlog", t: "积压工作" },
      { w: "missing", t: "不存在" },
    ]),
    [
      { start: 11, end: 19, t: "利用" },
      { start: 24, end: 31, t: "积压工作" },
    ],
  );
  // Case and surrounding punctuation do not matter; overlaps are dropped.
  assert.deepEqual(placeNotes("Due diligence first.", [
    { w: "due diligence", t: "尽职调查" },
    { w: "diligence", t: "勤勉" },
  ]), [{ start: 0, end: 13, t: "尽职调查" }]);
});
