import test from "node:test";
import assert from "node:assert/strict";
import { cleanMinutes, minutesMarkdown, ownerLabel } from "../src/lib/minutes.mjs";
import { minutesSystem } from "../server/prompts.mjs";

test("the model's minutes are cleaned into a complete shape", () => {
  const m = cleanMinutes({
    title: " 试点讨论 ",
    summary: ["预算 19 万美元", "", 3],
    actions: [
      { owner: "ME", task: "发送报价", due: "2026-11-20", dueText: "next Friday", at: "10:42:07" },
      { owner: "Marc", task: "确认法务流程", due: "soon", at: "yesterday" },
      { owner: "THEM", task: "" },
    ],
    email: { subject: "Follow-up", body: "Hi all," },
  });
  assert.equal(m.title, "试点讨论");
  assert.deepEqual(m.summary, ["预算 19 万美元"]);
  assert.deepEqual(m.decisions, []);
  assert.equal(m.actions.length, 2, "an action without a task is dropped");
  assert.equal(m.actions[1].due, "", "a due date must be YYYY-MM-DD");
  assert.equal(m.actions[1].at, "");
  assert.deepEqual(m.emailTranslation, { subject: "", body: "" });
  assert.deepEqual(cleanMinutes(null).actions, []);
});

test("minutes read as Markdown with owners in the user's words", () => {
  const md = minutesMarkdown(
    cleanMinutes({
      title: "试点",
      summary: ["预算 19 万"],
      actions: [{ owner: "ME", task: "发报价", due: "2026-11-20", dueText: "next Friday" }],
      email: { subject: "Next steps", body: "Thanks for today." },
      emailTranslation: { subject: "下一步", body: "感谢今天的时间。" },
    }),
  );
  assert.match(md, /- \[ \] \*\*我\*\*：发报价（截止 2026-11-20 · next Friday）/);
  assert.match(md, /主题：Next steps/);
  assert.match(md, /主题：下一步/);
  assert.equal(ownerLabel("THEM"), "对方");
  assert.equal(ownerLabel(""), "未定");
});

test("the minutes prompt carries the meeting date for relative deadlines", () => {
  const prompt = minutesSystem({
    userLang: "zh",
    meetingLang: "fr",
    names: ["Kaiyuan"],
    date: new Date(2026, 10, 13, 10, 0).getTime(),
  });
  assert.match(prompt, /2026-11-13, a Friday/);
  assert.match(prompt, /held in French/);
  assert.match(prompt, /"Kaiyuan"/);
});
