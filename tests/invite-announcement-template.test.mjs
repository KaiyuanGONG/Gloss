import assert from "node:assert/strict";
import test from "node:test";
import { isAdjustment, renderMail, templateDefaults, templateKinds, validateTemplate } from "../server/invite-mail-templates.mjs";

const kind = "announcement";
const body = [
  "各位用户大家好，Gloss 现已升级至 v1.2 版本！",
  "本次更新对整体使用体验进行了大幅优化，并修复了此前 v1.1 版本中存在的 Bug。非常抱歉上一版本给大家带来的不便，衷心感谢大家一直以来的包容、理解与反馈。",
  "为表歉意与感谢，我们已为所有前期支持 Gloss 的用户统一延长 20 天使用时间（已自动发放至您的账户）。",
  "欢迎大家更新体验，有任何问题请随时反馈。",
  "Enjoy!",
].join("\n\n");
const input = { subject: "Gloss v1.2 更新 & 20 天体验延期", body };

test("Free notifications accept version numbers, dates and paragraphs without adjustment variables", () => {
  assert.ok(templateKinds.includes(kind));
  assert.equal(isAdjustment(kind), false);
  const fields = validateTemplate(kind, "zh", input);
  assert.deepEqual(fields, { ...input, intro: "", footer: "", button: "" });
  const message = renderMail({ language: "zh", kind, fields }, {
    link: "https://example.test/secret", details: "private details", suffix: "internal",
    daysAdded: 1, benefits: ["answers"], douyinUrl: "https://example.test/private",
  });
  assert.equal(message.subject, input.subject);
  assert.equal(message.text, body);
  assert.ok(message.html.includes(body.replaceAll("\n", "<br>")));
  assert.doesNotMatch(message.html, /<a |example|private|internal|80%/);
  const en = { ...input, body: "Version 1.2.5 arrives on 12/13/2026.\n\nNew: Q&A, captions & more! 🎉", button: "Try Gloss v1.2.5" };
  const shown = renderMail({ language: "en", kind, fields: en }, { link: "https://example.test/" });
  assert.equal(shown.text, en.body + "\n\n" + en.button + "\nhttps://app.meetgloss.com/");
  assert.match(shown.html, /Q&amp;A, captions &amp; more!/);
  assert.match(shown.html, /href="https:\/\/app\.meetgloss\.com\/"/);
  assert.doesNotMatch(shown.html, /example/);
});

test("Both default announcements preview without claiming a grant or exposing examples", () => {
  for (const language of ["zh", "en"]) {
    const fields = templateDefaults(kind, language);
    const { subject, text } = renderMail({ language, kind, fields });
    assert.match(subject, /v1\.2\.5/);
    assert.match(text, /Enjoy!/);
    assert.doesNotMatch(text, /延期|延长|已发放|extended|bonus|80%|\{\{|glinv_/i);
  }
});

test("Free notification fields remain inert and automatic adjustment templates stay restricted", () => {
  assert.doesNotThrow(() => validateTemplate(kind, "zh", { subject: "", body: "" }, true));
  for (const overrides of [
    { subject: " " }, { body: "" }, { subject: "Hello\nBcc: other" }, { button: "\nOpen" },
    { body: "Hello <img src=x>" }, { intro: "Visit https://example.test" }, { body: "example.com" },
    { footer: "{{daysAdded}} 天" }, { body: "{{benefits}}" }, { email: "hello" }, { intro: null },
    { body: "延长【填写天数】天" }, { body: "Extended by [Enter days] days" }, { intro: "[Enter benefits]" },
  ]) {
    assert.throws(() => renderMail({ kind, language: "zh", fields: { ...input, ...overrides } }), { status: 400 });
  }
  assert.throws(() => validateTemplate("extend", "zh", { ...templateDefaults("extend", "zh"), body }), /变量/);
});

test("Automatic notices allow release notes, dates and general numbers around a verified grant", () => {
  for (const language of ["en", "zh"]) {
    const zh = language === "zh";
    const fields = {
      ...templateDefaults("extend", language),
      subject: zh ? "Gloss v1.2.5 上线 | 2026 年 12 月 13 日" : "Gloss v1.2.5 — 2026-12-13",
      intro: zh ? "大家好。Gloss 有 3 项改进，感谢 100 位早期用户！欢迎再试一次。" : "3 improvements. Thank you to our first 100 users!",
      body: zh ? body.replace("20 天", "{{daysAdded}} 天") :
        "We’ve fixed 12 bugs since v1.1. Sorry for the inconvenience.\n\nYour trial is extended by {{daysAdded}} days.",
    };
    const message = renderMail({ language, kind: "extend", fields }, { daysAdded: 20 });
    assert.match(message.subject, /v1\.2\.5/);
    assert.ok(message.text.includes(fields.intro));
    assert.ok(message.text.includes(fields.body.replace("{{daysAdded}}", "20")));
  }
});

test("Automatic notices reject private account quantities while accepting ordinary prose", () => {
  const fields = templateDefaults("extendBenefits", "zh");
  for (const intro of [
    "增加 ６０ 分鐘", "新增貳拾次", "还有 50 次深度问答", "服务预算 200", "余额 23.45", "100 个回答",
    "10 extra questions", "two hours", "200 API requests", "budget of USD 120", "DeepSeek", "GPT-4o",
    "100 {{benefits}}", "{{benefits}}：100", "1000 tokens", "100 more deep answers", "twenty queries & twenty questions",
  ]) {
    assert.throws(() => validateTemplate("extendBenefits", "zh", { ...fields, intro }), /只能透露/, intro);
  }
});
