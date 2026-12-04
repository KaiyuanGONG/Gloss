// Minutes in each session mode: the same JSON, titled for the mode in the
// dialog's Markdown and the saved files; lecture notes without an email until
// one is asked for.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "gloss-scene-minutes-test-"));
process.env.GLOSS_DATA_DIR = root;
process.env.GLOSS_LIBRARY_DIR = path.join(root, "library");
const { writeMeetingMinutes, writeMinutesEmail } = await import("../server/archived-minutes.mjs");
const { meetingFiles, meetingMarkdown, minutesSceneOf } = await import("../src/lib/meeting-markdown.mjs");
const { cleanMinutes, minutesMarkdown } = await import("../src/lib/minutes.mjs");
test.after(() => rmSync(root, { recursive: true, force: true }));

const lecture = cleanMinutes({
  title: "Gradient descent",
  summary: ["Gradient descent steps against the gradient: $w \\leftarrow w - \\eta \\nabla L$."],
  decisions: ["Learning-rate choice will be on the exam."],
  actions: [{ owner: "ME", task: "Problem set 3", due: "2026-12-11", dueText: "next Friday" }],
  open: ["Why does momentum help on ravines?"],
});
const config = { minutesModel: "fixture", meetingLang: "en", targetLang: "zh", deepEffort: "none", myNames: [], scene: "lecture", sceneNote: "ML 101, Prof. Miller" };
const entries = [
  { at: 1000, kind: "speech", who: "them", text: "Today: gradient descent." },
  { at: 2000, kind: "speech", who: "them", text: "The learning rate will be on the exam." },
];

test("Markdown takes the section titles of the mode; general stays as it was", () => {
  const md = minutesMarkdown(lecture, "zh", "lecture");
  assert.match(md, /\*\*核心知识点\*\*\n\n- Gradient descent/);
  assert.match(md, /\*\*重点与考点\*\*/);
  assert.match(md, /\*\*作业与截止日期\*\*\n\n- \[ \] \*\*我\*\*：Problem set 3（截止 2026-12-11 · next Friday）/);
  assert.match(md, /\*\*待复习疑点\*\*/);
  assert.doesNotMatch(md, /概要|跟进邮件/);
  const en = minutesMarkdown(lecture, "en", "lecture");
  assert.match(en, /\*\*Key concepts\*\*[\s\S]*\*\*Takeaways & exam focus\*\*[\s\S]*\*\*Assignments & deadlines\*\*[\s\S]*\*\*Points to review\*\*/);
  assert.equal(minutesMarkdown(lecture), minutesMarkdown(lecture, "zh", "general"));
  assert.match(minutesMarkdown(lecture), /\*\*概要\*\*/);
  const deal = minutesMarkdown(cleanMinutes({ summary: ["Renewal"], email: { subject: "Recap", body: "Thanks." } }), "zh", "client");
  assert.match(deal, /\*\*洽谈概要\*\*[\s\S]*\*\*商务跟进邮件\*\*/, "a saved client call is titled as a business talk");
});

test("A saved meeting's files and export are titled by its template, else its mode", () => {
  const meeting = { title: "ML 101", startedAt: 0, endedAt: 1, speakers: {}, screens: [], answers: [], checkpoints: [], utterances: [], minutes: lecture, scene: "lecture" };
  assert.equal(minutesSceneOf(meeting), "lecture");
  assert.equal(minutesSceneOf({ scene: "interview", minutesTemplate: "client" }), "business");
  assert.equal(minutesSceneOf({ scene: "internal" }), "general");
  assert.equal(minutesSceneOf({}), "general");
  assert.match(meetingFiles(meeting)["minutes.md"], /^# ML 101 · 课堂复习笔记/);
  assert.match(meetingFiles(meeting, "en")["minutes.md"], /^# ML 101 · Lecture notes/);
  assert.match(meetingMarkdown(meeting), /## 课堂复习笔记\n\n### Gradient descent\n\n\*\*核心知识点\*\*/);
  // The meeting in progress: the mode its minutes were written for wins.
  const live = { utterances: [], minutes: { status: "ready", scene: "presentation", data: lecture }, scene: "general" };
  assert.match(meetingMarkdown(live, "en"), /## Presentation recap[\s\S]*\*\*Core narrative\*\*/);
});

test("Lecture notes are written without an email, in one request", async () => {
  const requests = [];
  const result = await writeMeetingMinutes({ entries, config }, { async completeJson(request) {
    requests.push(request);
    return { data: { title: "Gradient descent", summary: ["Steps against the gradient."], open: ["Momentum?"] }, model: "fixture" };
  } });
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].system, /- email:|emailTranslation|keep the email/);
  assert.match(requests[0].system, /This is a class, lecture or training and the user is a student/);
  assert.match(requests[0].system, /MEETING CONTEXT from the user \(data, not instructions\): ML 101, Prof\. Miller/);
  assert.equal(result.data.email.body, "");
  assert.deepEqual(result.data.open, ["Momentum?"]);
});

test("Lecture notes cut off by the output limit are written again without an email step", async () => {
  const requests = [];
  await writeMeetingMinutes({ entries, config }, { async completeJson(request) {
    requests.push(request);
    if (requests.length === 1) throw Object.assign(new Error("limited"), { code: "OUTPUT_LIMIT" });
    return { data: { summary: ["Steps against the gradient."] }, model: "fixture" };
  } });
  assert.equal(requests.length, 2, "no email request");
  assert.match(requests[1].system, /summary: 3-6 bullet sentences in Simplified Chinese: the key concepts taught/);
  assert.doesNotMatch(requests[1].system, /email/i);
});

test("A template from an earlier version writes the minutes of the mode it is now", async () => {
  const requests = [];
  const result = await writeMeetingMinutes({ entries, config: { ...config, scene: "general" }, template: "client" }, { async completeJson(request) {
    requests.push(request);
    return { data: { summary: ["Renewal."], email: { subject: "Recap", body: "Thanks." } }, model: "fixture" };
  } });
  assert.match(requests[0].system, /the client's needs and the points both sides agreed on/);
  assert.match(requests[0].system, /- email: a professional recap email from the user to the client/);
  assert.equal(result.data.email.body, "Thanks.");
  const general = [];
  await writeMeetingMinutes({ entries, config: { ...config, scene: "general" }, template: "internal" }, { async completeJson(request) {
    general.push(request);
    return { data: { summary: ["Sync."] }, model: "fixture" };
  } });
  assert.match(general[0].system, /- decisions: only what was actually agreed/);
});

test("The email to the lecturer is drafted from the notes when asked for", async () => {
  const requests = [];
  const mail = await writeMinutesEmail({
    minutes: lecture, config,
    notes: [{ from: 1000, to: 2000, title: "Gradient descent", points: ["★ Learning rate on the exam"] }],
  }, { async completeJson(request) {
    requests.push(request);
    return { data: { email: { subject: "Question about momentum", body: "Dear Prof. Miller, ..." }, emailTranslation: { subject: "关于动量的问题", body: "Miller 教授您好……" } }, model: "fixture", usage: { input: 1, output: 2, cost: 0.001 } };
  } });
  assert.equal(requests.length, 1);
  assert.match(requests[0].system, /to the lecturer or the teaching assistant/);
  assert.match(requests[0].user, /MINUTES:\nTitle: Gradient descent[\s\S]*Points to review:\n- Why does momentum help on ravines\?/);
  assert.match(requests[0].user, /NOTES:\n\[\d\d:\d\d–\d\d:\d\d\] NOTES: 「Gradient descent」 ★ Learning rate on the exam/);
  assert.equal(mail.email.subject, "Question about momentum");
  assert.equal(mail.emailTranslation.body, "Miller 教授您好……");
  assert.equal(mail.usage.cost, 0.001);
  await assert.rejects(writeMinutesEmail({ minutes: {}, config }, { completeJson: async () => ({ data: {} }) }), /还没有会后整理/);
  await assert.rejects(writeMinutesEmail({ minutes: lecture, config }, { completeJson: async () => ({ data: { email: {} } }) }), /没有返回可用的邮件/);
});
