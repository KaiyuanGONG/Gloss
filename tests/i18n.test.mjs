// Labels shared by the server and the browser in both interface languages.
// Chinese stays the default, so callers written before English existed are
// unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { AUTO, LANGUAGES, langLabel } from "../src/lib/languages.mjs";
import { SCENES, SCENE_IDS, sceneHint, sceneLabel } from "../src/lib/scenes.mjs";
import { cleanMinutes, minutesMarkdown, ownerLabel } from "../src/lib/minutes.mjs";

test("langLabel: Chinese by default, English on request", () => {
  assert.equal(langLabel("en"), "英语");
  assert.equal(langLabel("en", "zh"), "英语");
  assert.equal(langLabel("en", "en"), "English");
  assert.equal(langLabel("fr"), "法语");
  assert.equal(langLabel("fr", "en"), "French");
  assert.equal(langLabel("zh"), "中文");
  assert.equal(langLabel("zh", "en"), "Simplified Chinese");
  assert.equal(langLabel(AUTO), "自动识别");
  assert.equal(langLabel(AUTO, "en"), "Auto-detect");
});

test("langLabel: unknown codes come back as they are; unknown interface languages fall back to Chinese", () => {
  assert.equal(langLabel("xx"), "xx");
  assert.equal(langLabel("xx", "en"), "xx");
  assert.equal(langLabel("ja", "fr"), langLabel("ja"));
});

test("Every language has a label in both interface languages", () => {
  for (const [code, lang] of Object.entries(LANGUAGES)) {
    assert.ok(langLabel(code).trim() && langLabel(code) !== code, `zh label for ${code}`);
    assert.ok(langLabel(code, "en").trim() && langLabel(code, "en") !== code, `en label for ${code}`);
    assert.equal(langLabel(code, "en"), lang.name);
  }
});

test("sceneLabel and sceneHint: both languages, Chinese by default", () => {
  assert.equal(sceneLabel("general"), "通用会议");
  assert.equal(sceneLabel("general", "zh"), "通用会议");
  assert.equal(sceneLabel("general", "en"), "General");
  assert.equal(sceneLabel("interview", "en"), "Interview");
  assert.equal(sceneLabel("presentation"), "汇报演讲");
  assert.equal(sceneLabel("lecture", "en"), "Lecture");
  assert.equal(sceneHint("general"), "默认只在点到你时提醒；需要回答或解释时随时提问。");
  assert.equal(sceneHint("general", "en"), "Alerts you when addressed; ask for a reply or explanation anytime.");
  // A saved "client" call reads as a business talk.
  assert.equal(sceneLabel("client"), "商务洽谈");
  assert.match(sceneHint("client"), /价格、排期与条款只按资料作答/);
  assert.match(sceneHint("client", "en"), /Quotes only documented prices, dates and terms/);
});

test("Every scene has a label and a hint in both languages; unknown scenes degrade safely", () => {
  for (const id of SCENE_IDS) {
    for (const ui of ["zh", "en"]) {
      assert.ok(sceneLabel(id, ui).trim() && sceneLabel(id, ui) !== id, `${ui} label for ${id}`);
      assert.ok(sceneHint(id, ui).trim(), `${ui} hint for ${id}`);
    }
    assert.notEqual(SCENES[id].label, SCENES[id].labelEn);
  }
  assert.equal(sceneLabel("podcast"), "podcast");
  assert.equal(sceneLabel("podcast", "en"), "podcast");
  assert.equal(sceneHint("podcast"), "");
  assert.equal(sceneHint("podcast", "en"), "");
});

test("ownerLabel: ME and THEM in the user's words, names kept, nobody is TBD", () => {
  const cases = [
    ["ME", "我", "Me"],
    ["me", "我", "Me"],
    ["THEM", "对方", "Other"],
    ["Them", "对方", "Other"],
    ["", "未定", "TBD"],
    [undefined, "未定", "TBD"],
    ["Marc", "Marc", "Marc"],
    ["王经理", "王经理", "王经理"],
  ];
  for (const [owner, zh, en] of cases) {
    assert.equal(ownerLabel(owner), zh, `default for ${owner}`);
    assert.equal(ownerLabel(owner, "zh"), zh);
    assert.equal(ownerLabel(owner, "en"), en);
  }
});

const minutes = cleanMinutes({
  title: "Northline pilot",
  summary: ["Pilot starts in January."],
  decisions: ["Start with 200 seats."],
  actions: [
    { owner: "ME", task: "Send the deck", due: "2026-12-04", dueText: "next Friday", at: "12:30" },
    { owner: "THEM", task: "Confirm the budget", due: "", dueText: "" },
    { owner: "", task: "Book the kickoff" },
  ],
  open: ["Who signs the contract?"],
  email: { subject: "Pilot next steps", body: "Hi Marc,\nThanks for today." },
  emailTranslation: { subject: "试点的下一步", body: "Marc 你好，\n谢谢今天的时间。" },
});

test("minutesMarkdown: the Chinese layout is the default and unchanged", () => {
  const md = minutesMarkdown(minutes);
  assert.equal(md, minutesMarkdown(minutes, "zh"));
  assert.equal(
    md,
    [
      "### Northline pilot",
      "**概要**\n\n- Pilot starts in January.",
      "**决定**\n\n- Start with 200 seats.",
      "**行动项**\n\n- [ ] **我**：Send the deck（截止 2026-12-04 · next Friday）\n- [ ] **对方**：Confirm the budget\n- [ ] **未定**：Book the kickoff",
      "**待解决**\n\n- Who signs the contract?",
      "**跟进邮件**\n\n主题：Pilot next steps\n\nHi Marc,\nThanks for today.",
      "**邮件对照**\n\n主题：试点的下一步\n\nMarc 你好，\n谢谢今天的时间。",
    ].join("\n\n"),
  );
});

test("minutesMarkdown: English headings, owners and punctuation", () => {
  const md = minutesMarkdown(minutes, "en");
  assert.equal(
    md,
    [
      "### Northline pilot",
      "**Summary**\n\n- Pilot starts in January.",
      "**Decisions**\n\n- Start with 200 seats.",
      "**Action items**\n\n- [ ] **Me**: Send the deck (due 2026-12-04 · next Friday)\n- [ ] **Other**: Confirm the budget\n- [ ] **TBD**: Book the kickoff",
      "**Open questions**\n\n- Who signs the contract?",
      "**Follow-up email**\n\nSubject: Pilot next steps\n\nHi Marc,\nThanks for today.",
      "**Email translation**\n\nSubject: 试点的下一步\n\nMarc 你好，\n谢谢今天的时间。",
    ].join("\n\n"),
  );
  assert.doesNotMatch(md, /[：（）]|概要|主题/, "no Chinese punctuation or headings");
});

test("minutesMarkdown: empty sections and an identical translation are left out in both languages", () => {
  const sparse = cleanMinutes({
    summary: ["Short call."],
    email: { subject: "Thanks", body: "Thank you." },
    emailTranslation: { subject: "Thanks", body: "Thank you." },
  });
  assert.equal(minutesMarkdown(sparse), "**概要**\n\n- Short call.\n\n**跟进邮件**\n\n主题：Thanks\n\nThank you.");
  assert.equal(minutesMarkdown(sparse, "en"), "**Summary**\n\n- Short call.\n\n**Follow-up email**\n\nSubject: Thanks\n\nThank you.");
  assert.equal(minutesMarkdown(cleanMinutes({})), "");
  assert.equal(minutesMarkdown(cleanMinutes({}), "en"), "");
});

test("English counts: one line, two lines; one screen; one model", async () => {
  const { enCount } = await import("../src/lib/count.mjs");
  assert.equal(enCount(1, "line"), "1 line");
  assert.equal(enCount(2, "line"), "2 lines");
  assert.equal(enCount(0, "screen"), "0 screens");
  assert.equal(enCount(1, "model"), "1 model");
  assert.equal(enCount(1, "match", "matches"), "1 match");
  assert.equal(enCount(3, "match", "matches"), "3 matches");
});
