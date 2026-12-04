// The session modes through the local server: settings from earlier versions,
// the slide that goes with a question, notes and minutes for the mode, the
// email a lecture's notes leave out, and the presentation in the session file.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-scenes-api-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
process.env.OPENROUTER_API_KEY = "sk-or-test-0000000000000000abcd";
const { createApp } = await import("../server/app.mjs");
const { meetingFolder } = await import("../server/history.mjs");
const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const local = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true });
});

const seen = [];
let reply = "- 要点\n---REPLY---\nWe can start next week.";
test.beforeEach((t) => {
  seen.length = 0;
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith(local)) return nativeFetch(url, options);
    seen.push({ url: u, body: options.body ? JSON.parse(options.body) : undefined });
    if (u.startsWith("https://openrouter.ai/"))
      return new Response(
        [
          { model: "fixture", choices: [{ delta: { content: reply } }] },
          { choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0001 } },
        ].map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      );
    throw new Error(`unexpected fetch ${u}`);
  });
});

const send = (method, url, body) =>
  nativeFetch(local + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (method, url, body) => (await send(method, url, body)).json();
async function stream(url, body) {
  const text = await (await send("POST", url, body)).text();
  return text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
}
const upstream = () => seen.filter((s) => s.url.includes("/chat/completions")).at(-1).body;
const memory = [
  { at: 1, kind: "speech", who: "them", text: "Why did accuracy improve?" },
  { at: 2, kind: "speech", who: "me", text: "Because of the adapter." },
];

test("Settings take the five modes and read the earlier ones", async () => {
  assert.equal((await json("PUT", "/api/config", { scene: "client" })).scene, "business");
  assert.equal((await json("PUT", "/api/config", { scene: "internal" })).scene, "general");
  assert.equal((await json("PUT", "/api/config", { scene: "lecture" })).scene, "lecture");
  assert.equal((await json("PUT", "/api/config", { scene: "podcast" })).scene, "lecture", "an unknown mode changes nothing");
});

test("Presenting: the slide on screen goes with the question; other modes leave it out", async () => {
  await send("PUT", "/api/config", { scene: "presentation" });
  const slide = { n: 2, total: 3, title: "Method", points: [{ text: "Adapter adds 4 points", key: true }] };
  const packets = await stream("/api/ask", { question: "Why did accuracy improve?", mode: "reply", asker: "them", memory, slide });
  assert.equal(packets.at(-1).type, "done");
  const body = upstream();
  assert.match(body.messages[0].content, /CURRENT SLIDE \(the user's own cues for the slide being presented\)/);
  assert.match(body.messages[0].content, /The user is presenting/);
  const texts = body.messages[1].content.map((p) => p.text ?? "");
  assert.ok(texts.includes("CURRENT SLIDE (slide 2 of 3 in the user's deck):\nTitle: Method\n- (key) Adapter adds 4 points"));
  await send("PUT", "/api/config", { scene: "general" });
  await stream("/api/ask", { question: "Why did accuracy improve?", mode: "reply", asker: "them", memory, slide });
  assert.doesNotMatch(JSON.stringify(upstream().messages), /CURRENT SLIDE/);
});

test("Running notes and the brief follow the mode", async () => {
  await send("PUT", "/api/config", { scene: "lecture" });
  reply = "TITLE: Gradient descent\n- ★ Learning rate on the exam";
  const packets = await stream("/api/checkpoint", { entries: memory });
  assert.equal(packets.at(-1).type, "done");
  assert.match(upstream().messages[0].content, /These are class notes/);
  reply = "## 本课导览\n- 梯度下降";
  await stream("/api/brief", { topic: "Gradient descent" });
  assert.match(upstream().messages[0].content, /What this class covers/);
});

test("Lecture notes come without an email; the email is drafted when asked for", async () => {
  await send("PUT", "/api/config", { scene: "lecture" });
  reply = JSON.stringify({ title: "Gradient descent", summary: ["Steps against the gradient."], open: ["Why momentum?"] });
  const minutes = await json("POST", "/api/minutes", { memory });
  assert.equal(minutes.data.email.body, "");
  assert.deepEqual(minutes.data.open, ["Why momentum?"]);
  assert.doesNotMatch(upstream().messages[0].content, /emailTranslation/);
  reply = JSON.stringify({ email: { subject: "Question", body: "Dear Professor," }, emailTranslation: { subject: "请教", body: "老师您好，" } });
  const mail = await json("POST", "/api/minutes/email", { minutes: minutes.data });
  assert.equal(mail.email.body, "Dear Professor,");
  assert.equal(mail.emailTranslation.body, "老师您好，");
  assert.match(upstream().messages[0].content, /lecturer or the teaching assistant/);
  const missing = await send("POST", "/api/minutes/email", { minutes: {} });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /还没有会后整理/);
});

test("A saved lecture gets its email afterwards, written into meeting.json and minutes.md", async () => {
  const at = Date.now() - 60_000;
  const session = {
    utterances: [{ id: "u1", at, en: "Today: gradient descent.", status: "final" }, { id: "u2", at: at + 1000, en: "The learning rate is on the exam.", status: "final" }],
    screens: [], answers: [], checkpoints: [], speakers: {}, scene: "lecture", meetingLang: "en", targetLang: "zh",
    minutes: { status: "ready", at, coveredTo: at + 1000, data: { title: "Gradient descent", summary: ["Steps against the gradient."], open: ["Why momentum?"] } },
  };
  const saved = await send("POST", "/api/meetings", { id: "mtg_lecture_1", session });
  assert.equal(saved.status, 200);
  reply = JSON.stringify({ email: { subject: "Question about momentum", body: "Dear Professor," }, emailTranslation: { subject: "关于动量", body: "老师您好，" } });
  const result = await json("POST", "/api/meetings/mtg_lecture_1/minutes/email", {});
  assert.equal(result.minutes.email.subject, "Question about momentum");
  const meeting = await json("GET", "/api/meetings/mtg_lecture_1");
  assert.equal(meeting.minutes.email.body, "Dear Professor,");
  assert.deepEqual(meeting.minutes.summary, ["Steps against the gradient."]);
  const file = readFileSync(path.join(meetingFolder("mtg_lecture_1"), "minutes.md"), "utf8");
  assert.match(file, /课堂复习笔记/);
  assert.match(file, /\*\*核心知识点\*\*[\s\S]*\*\*给老师／助教的请教邮件\*\*\n\n主题：Question about momentum/);
  assert.equal((await send("POST", "/api/meetings/mtg_missing_1/minutes/email", {})).status, 404);
});

test("The session file keeps the presentation and reads an earlier minutes template as its mode", async () => {
  const put = await send("PUT", "/api/session", {
    utterances: [], answers: [], minutesTemplate: "client",
    presentation: { cues: [{ n: 2, title: "Method", points: ["* Adapter"] }, { n: 1, title: "Intro", points: [] }], slide: 2, since: 5, covered: ["2|Adapter", "2|Adapter"], extra: 1 },
  });
  assert.equal(put.status, 200);
  const session = await json("GET", "/api/session");
  assert.equal(session.minutesTemplate, "business");
  assert.deepEqual(session.presentation, {
    cues: [{ n: 1, title: "Intro", points: [] }, { n: 2, title: "Method", points: [{ text: "Adapter", key: true }] }],
    slide: 2,
    since: 5,
    covered: ["2|Adapter"],
  });
  await send("PUT", "/api/session", { utterances: [], answers: [], minutesTemplate: "internal" });
  const later = await json("GET", "/api/session");
  assert.equal(later.minutesTemplate, "general");
  assert.equal(later.presentation, undefined);
});
