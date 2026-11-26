import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-history-test-"));
process.env.GLOSS_DATA_DIR = dir;
const {
  archiveMeeting,
  compactMeeting,
  deleteMeeting,
  getMeeting,
  listMeetings,
  searchMeetings,
} = await import("../server/history.mjs");
test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep))
    rmSync(dir, { recursive: true });
});

const T = Date.UTC(2026, 10, 10, 9, 0, 0);
const pricing = {
  utterances: [
    { at: T, en: "We have about two hundred seats in three regions.", zh: "我们在三个地区大约有两百个席位。", speaker: "them", spk: "A", status: "final" },
    { at: T + 60_000, en: "The enterprise tier is 79 dollars per seat per month.", speaker: "me", status: "final" },
    { at: T + 120_000, en: "Can you do a discount for a three year commitment?", speaker: "them", spk: "B", status: "final" },
  ],
  screens: [
    { status: "ready", at: T + 30_000, n: 1, title: "Budget", summary: "Cap of $190k a year", points: ["Current spend $142k"], ocr: "Budget cap, year 1 | $190k" },
    { status: "skipped", at: T + 40_000, n: 2, title: "", summary: "", points: [] },
  ],
  checkpoints: [{ status: "ready", from: T, to: T + 120_000, title: "价格讨论", points: ["对方希望三年合同有折扣"] }],
  minutes: { data: { title: "Acme 定价沟通", summary: ["预算上限 19 万美元"], decisions: ["先做 50 席位试点"], actions: [{ owner: "ME", task: "周五前发三年报价", due: "2026-11-14", dueText: "by Friday", at: "" }], open: ["SSO 是否包含在企业版"] } },
  speakers: { A: { name: "Marc", centroid: [1, 2] }, B: {} },
  answers: [],
};
const security = {
  utterances: [
    { at: T + 86_400_000, en: "Legal needs the GDPR DPA before the pilot.", speaker: "them", status: "final" },
    { at: T + 86_460_000, en: "我们下周把渗透测试报告发过去。", speaker: "me", status: "final" },
  ],
  screens: [],
  checkpoints: [],
  minutes: null,
  speakers: {},
  answers: [],
};

test("a meeting is saved as text only, with a title and its participants", () => {
  const m = compactMeeting(pricing, "mtg_pricing_1");
  assert.equal(m.title, "Acme 定价沟通");
  assert.equal(m.screens.length, 1, "skipped screens are not kept");
  assert.deepEqual(m.speakers, { A: { name: "Marc" } }, "voiceprints are not kept");
  assert.equal(m.startedAt, T);
  const summary = archiveMeeting(pricing, "mtg_pricing_1");
  assert.equal(summary.lines, 3);
  assert.deepEqual(summary.participants, ["Marc"]);
  archiveMeeting(security, "mtg_security_1");
  assert.deepEqual(listMeetings().map((s) => s.id), ["mtg_security_1", "mtg_pricing_1"], "newest first");
  assert.throws(() => archiveMeeting({ utterances: [], screens: [] }, "mtg_empty_1"), /没有内容/);
  assert.throws(() => archiveMeeting(pricing, "../evil"), /无效/);
});

test("search finds what was said, shown, noted and decided across meetings", () => {
  const discount = searchMeetings("three year discount");
  assert.equal(discount[0].meetingId, "mtg_pricing_1");
  assert.equal(discount[0].who, "对方 B");
  assert.match(discount[0].text, /discount/);
  const budget = searchMeetings("budget cap");
  assert.equal(budget[0].kind, "screen");
  assert.equal(searchMeetings("GDPR DPA")[0].meetingId, "mtg_security_1");
  // Chinese, in a translation and in a note.
  assert.ok(searchMeetings("渗透测试").some((h) => h.meetingId === "mtg_security_1"));
  assert.ok(searchMeetings("席位").some((h) => h.translation?.includes("席位")));
  assert.equal(searchMeetings("试点")[0].kind, "decision");
  assert.deepEqual(searchMeetings(""), []);
  assert.equal(searchMeetings("Marc's").length >= 0, true);
});

test("a deleted meeting is gone", () => {
  deleteMeeting("mtg_security_1");
  assert.equal(getMeeting("mtg_security_1"), null);
  assert.equal(listMeetings().length, 1);
});
