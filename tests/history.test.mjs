import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-history-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
const library = path.join(dir, "library");
const {
  archiveMeeting,
  compactMeeting,
  deleteMeeting,
  folderName,
  getMeeting,
  listMeetings,
  searchMeetings,
} = await import("../server/history.mjs");
const { screensToKeep, supersedes } = await import("../src/lib/screen-keep.mjs");
test.after(() => {
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep))
    rmSync(dir, { recursive: true });
});

const T = Date.UTC(2026, 10, 10, 9, 0, 0);

test("an older retry with the same meeting ID preserves later rows and screens while updating a corrected line", () => {
  const id = "mtg_older_retry";
  const lines = [{id:"line1",at:T,en:"first",status:"final"}, {id:"line2",at:T+1,en:"second",status:"final"}];
  const screen = {id:"scr_retry_1",at:T+2,n:1,title:"Existing page",points:[],status:"ready"};
  try {
    archiveMeeting({utterances:lines,screens:[screen]},id);
    archiveMeeting({utterances:[{...lines[0],en:"corrected"}]},id);
    const saved=getMeeting(id);
    assert.deepEqual(saved.utterances.map(u=>u.en),["corrected","second"]);
    assert.equal(saved.screens[0].title,"Existing page");
  } finally { deleteMeeting(id); }
});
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

test("a saved meeting is a folder with meeting.json and Markdown files to read", () => {
  const summary = archiveMeeting({ ...pricing, answers: [{ status: "ready", at: T + 130_000, question: "Can we discount?", raw: "- 可以谈\n---REPLY---\nWe can discuss it.", mode: "reply" }] }, "mtg_files_1");
  // The first meeting of this file has the plain name; this one starts in the same minute.
  assert.equal(listMeetings().find((m) => m.id === "mtg_pricing_1").folder, folderName({ startedAt: T, title: "Acme 定价沟通" }));
  assert.match(summary.folder, /^2026-11-10 \d{4} Acme 定价沟通 \(2\)$/);
  const folder = path.join(library, summary.folder);
  assert.deepEqual(readdirSync(folder).sort(), ["answers.md", "meeting.json", "minutes.md", "screens.md", "transcript.md"]);
  const saved = JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8"));
  assert.equal(saved.format, 2);
  assert.equal(saved.id, "mtg_files_1");
  assert.equal(saved.screens[0].image, undefined, "no pictures unless asked for");
  const transcript = readFileSync(path.join(folder, "transcript.md"), "utf8");
  assert.match(transcript, /^# Acme 定价沟通 · 转写/);
  assert.match(transcript, /\*\*\d\d:\d\d:\d\d · Marc\*\*  \nWe have about two hundred seats/);
  assert.match(transcript, /## 小结\n\n### \d\d:\d\d–\d\d:\d\d · 价格讨论/);
  assert.match(readFileSync(path.join(folder, "minutes.md"), "utf8"), /\*\*决定\*\*\n\n- 先做 50 席位试点/);
  assert.match(readFileSync(path.join(folder, "answers.md"), "utf8"), /### Can we discount\?[\s\S]*\*\*可以这样说：\*\*\n\nWe can discuss it\./);
  const screens = readFileSync(path.join(folder, "screens.md"), "utf8");
  assert.match(screens, /## 画面 1 · Budget\n\n\d\d:\d\d:\d\d\n\nCap of \$190k a year\n\n- Current spend \$142k/);
  assert.match(screens, /<details>\n<summary>识别出的文字<\/summary>\n\n```text\nBudget cap, year 1 \| \$190k\n```/);
  assert.doesNotMatch(screens, /!\[/, "no picture links without pictures");
  // English files when the English interface saved it.
  archiveMeeting(pricing, "mtg_files_en", { ui: "en" });
  const english = path.join(library, listMeetings().find((m) => m.id === "mtg_files_en").folder);
  assert.match(readFileSync(path.join(english, "transcript.md"), "utf8"), /· Transcript[\s\S]*## Notes[\s\S]*## Transcript/);
  // No temporary files are left behind.
  assert.deepEqual(readdirSync(folder).filter((f) => f.endsWith(".tmp")), []);
});

test("folder names are valid on Windows, at most 80 characters, and unique", () => {
  const at = new Date(2026, 10, 28, 9, 5).getTime();
  assert.equal(folderName({ startedAt: at, title: 'Q4: pricing / "draft" <v2>? *final*|' }), "2026-11-28 0905 Q4 pricing draft v2 final");
  assert.equal(folderName({ startedAt: at, title: "ends with dots... " }), "2026-11-28 0905 ends with dots");
  assert.equal(folderName({ startedAt: at, title: "CON" }), "2026-11-28 0905");
  assert.equal(folderName({ startedAt: at, title: "" }), "2026-11-28 0905");
  const long = folderName({ startedAt: at, title: "很长的标题".repeat(40) });
  assert.equal(long.length, 80);
  assert.doesNotMatch(long, /[. ]$/);
  // Two meetings that start in the same minute with the same title.
  const first = archiveMeeting({ ...security, title: "Same" }, "mtg_same_1").folder;
  const second = archiveMeeting({ ...security, title: "Same" }, "mtg_same_2").folder;
  assert.equal(second, `${first} (2)`);
  assert.equal(archiveMeeting({ ...security, title: "Same" }, "mtg_same_3").folder, `${first} (3)`);
  for (const id of ["mtg_same_1", "mtg_same_2", "mtg_same_3"]) deleteMeeting(id);
});

test("saving again keeps the folder; its name does not follow the title", () => {
  const before = archiveMeeting({ ...security, title: "First title" }, "mtg_again_1").folder;
  const after = archiveMeeting({ ...security, title: "A better title" }, "mtg_again_1");
  assert.equal(after.folder, before);
  assert.equal(after.title, "A better title");
  assert.equal(listMeetings().filter((m) => m.id === "mtg_again_1").length, 1);
  assert.equal(getMeeting("mtg_again_1").title, "A better title");
});

test("folders the user renames, deletes or adds do not break the library", () => {
  const folder = listMeetings().find((m) => m.id === "mtg_again_1").folder;
  renameSync(path.join(library, folder), path.join(library, "Renamed by hand"));
  assert.equal(listMeetings().find((m) => m.id === "mtg_again_1").folder, "Renamed by hand");
  assert.equal(getMeeting("mtg_again_1").title, "A better title");
  assert.ok(searchMeetings("GDPR DPA").some((h) => h.meetingId === "mtg_again_1"));
  // Saving it again writes into the renamed folder, not a new one.
  assert.equal(archiveMeeting({ ...security, title: "A better title" }, "mtg_again_1").folder, "Renamed by hand");
  // Things that are not meetings: an empty folder, a broken file, a stray file.
  mkdirSync(path.join(library, "Holiday photos"));
  mkdirSync(path.join(library, "Broken"));
  writeFileSync(path.join(library, "Broken", "meeting.json"), "{ not json");
  mkdirSync(path.join(library, "Wrong shape"));
  writeFileSync(path.join(library, "Wrong shape", "meeting.json"), JSON.stringify({ id: "../evil", utterances: "none" }));
  writeFileSync(path.join(library, "notes.txt"), "mine");
  const ids = listMeetings().map((m) => m.id);
  assert.ok(ids.includes("mtg_again_1") && ids.includes("mtg_pricing_1"));
  assert.equal(ids.length, new Set(ids).size);
  // A hand-written meeting.json with only the essentials is still a meeting.
  mkdirSync(path.join(library, "By hand"));
  writeFileSync(path.join(library, "By hand", "meeting.json"), JSON.stringify({ id: "mtg_by_hand", utterances: [{ at: T, en: "Hello." }] }));
  const sparse = listMeetings().find((m) => m.id === "mtg_by_hand");
  assert.deepEqual([sparse.title, sparse.lines, sparse.screens, sparse.hasMinutes], ["会议", 1, 0, false]);
  assert.deepEqual(searchMeetings("hello").map((h) => h.meetingId), ["mtg_by_hand"]);
  // A folder deleted in the file manager is simply gone.
  rmSync(path.join(library, "Renamed by hand"), { recursive: true });
  assert.equal(getMeeting("mtg_again_1"), null);
  assert.equal(listMeetings().some((m) => m.id === "mtg_again_1"), false);
});

test("deleting a meeting deletes its whole folder, and only that", () => {
  const folder = path.join(library, listMeetings().find((m) => m.id === "mtg_files_1").folder);
  writeFileSync(path.join(folder, "my-notes.md"), "kept beside the meeting");
  deleteMeeting("mtg_files_1");
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(path.join(library, "Holiday photos")), true);
  assert.equal(existsSync(path.join(library, "notes.txt")), true);
  assert.throws(() => deleteMeeting("../Holiday photos"), /无效/);
});

test("screenshots are kept only when asked for, and a page that filled in step by step once", () => {
  mkdirSync(path.join(dir, "screens"), { recursive: true });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  for (const id of ["scr_step_1", "scr_step_2", "scr_step_3", "scr_other_4", "scr_back_5"]) writeFileSync(path.join(dir, "screens", `${id}.jpg`), Buffer.concat([jpeg, Buffer.from(id)]));
  const card = (id, n, ocr, extra = {}) => ({ id, n, status: "ready", at: T + n * 10_000, title: `Slide ${n}`, summary: "", points: [], ocr, ...extra });
  const session = {
    ...security,
    title: "Build-up",
    screens: [
      card("scr_step_1", 1, "Agenda\nPricing"),
      card("scr_step_2", 2, "Agenda\nPricing\nSecurity"),
      card("scr_step_3", 3, "Agenda\nPricing\nSecurity\nNext steps"),
      card("scr_other_4", 4, "Budget\n$190k"),
      card("scr_back_5", 5, "", { repeatOf: "scr_step_3", title: "" }),
      card("scr_lost_6", 6, "A chart", { title: "No file for this one" }),
      card("scr_fail_7", 7, "", { status: "error" }),
    ],
  };
  const without = archiveMeeting(session, "mtg_shots_1");
  const folder = path.join(library, without.folder);
  assert.equal(existsSync(path.join(folder, "screens")), false);
  assert.equal(without.images, 0);
  const saved = archiveMeeting(session, "mtg_shots_1", { saveScreens: true });
  assert.deepEqual(readdirSync(path.join(folder, "screens")).sort(), ["003.jpg", "004.jpg"]);
  assert.equal(saved.images, 2);
  // The picture is the file made at capture, byte for byte.
  assert.deepEqual(readFileSync(path.join(folder, "screens", "003.jpg")), readFileSync(path.join(dir, "screens", "scr_step_3.jpg")));
  const meeting = getMeeting("mtg_shots_1");
  assert.deepEqual(
    meeting.screens.map((s) => [s.n, s.image, s.imageOf]),
    [
      [1, undefined, 3],
      [2, undefined, 3],
      [3, "screens/003.jpg", undefined],
      [4, "screens/004.jpg", undefined],
      [6, undefined, undefined],
    ],
  );
  assert.deepEqual(meeting.returns, [{ at: T + 50_000, n: 3 }], "going back to a screen is remembered without a picture");
  const text = readFileSync(path.join(folder, "screens.md"), "utf8");
  assert.match(text, /## 画面 3 · Slide 3[\s\S]*!\[画面 3\]\(screens\/003\.jpg\)/);
  assert.match(text, /## 画面 1 · Slide 1[\s\S]*!\[画面 1\]\(screens\/003\.jpg\)/, "a superseded step shows the page's last state");
  assert.doesNotMatch(text.split("## 画面 6")[1], /!\[/);
  // Saving once more without the pictures keeps the ones already there.
  archiveMeeting(session, "mtg_shots_1");
  assert.equal(getMeeting("mtg_shots_1").screens[2].image, "screens/003.jpg");
  assert.equal(existsSync(path.join(folder, "screens", "003.jpg")), true);
});

test("which screenshots to keep", () => {
  const card = (id, ocr, extra = {}) => ({ id, status: "ready", ocr, ...extra });
  const ten = Array.from({ length: 10 }, (_, i) => `line ${i}`);
  // 9 of 10 lines are still there and there are more lines: superseded.
  assert.equal(supersedes(card("a", ten.join("\n")), card("b", [...ten.slice(1), "new 1", "new 2"].join("\n"))), true);
  // 8 of 10 is not enough; the same number of lines is not "more".
  assert.equal(supersedes(card("a", ten.join("\n")), card("b", [...ten.slice(2), "x", "y", "z"].join("\n"))), false);
  assert.equal(supersedes(card("a", ten.join("\n")), card("b", ten.join("\n"))), false);
  // Blank lines do not count; a screen without recognized text is never superseded.
  assert.equal(supersedes(card("a", "A\n\n  \nB"), card("b", "A\nB\nC")), true);
  assert.equal(supersedes(card("a", ""), card("b", "A\nB")), false);
  assert.equal(supersedes(card("a", "A"), card("b", undefined)), false);
  const kept = screensToKeep([
    card("s1", "A"),
    card("s2", "A\nB"),
    // Something else was shown in between: s3 is not next to s5.
    card("s3", "X"),
    card("s4", "", { status: "skipped" }),
    card("s5", "X\nY"),
    card("s6", "", { repeatOf: "s1" }),
    card("s7", undefined),
    card("s8", "pending", { status: "pending" }),
  ]);
  assert.deepEqual(kept.keep, ["s2", "s3", "s5", "s7"]);
  assert.deepEqual(kept.replacedBy, { s1: "s2" });
  assert.deepEqual(screensToKeep([card("a", "1"), card("b", "1\n2"), card("c", "1\n2\n3")]), { keep: ["c"], replacedBy: { a: "c", b: "c" } });
  assert.deepEqual(screensToKeep(), { keep: [], replacedBy: {} });
});

test("Every test that starts the server keeps saved meetings out of the real Documents folder", () => {
  const tests = path.join(import.meta.dirname);
  for (const file of readdirSync(tests).filter((f) => f.endsWith(".test.mjs"))) {
    const source = readFileSync(path.join(tests, file), "utf8");
    if (/GLOSS_DATA_DIR\s*=/.test(source) && /server\/(app|history|library)\.mjs/.test(source))
      assert.match(source, /GLOSS_LIBRARY_DIR\s*=/, `${file} sets GLOSS_DATA_DIR but not GLOSS_LIBRARY_DIR`);
  }
  assert.match(readFileSync(path.join(tests, "e2e", "helpers.mjs"), "utf8"), /GLOSS_LIBRARY_DIR: library/);
});

test("a meeting with only questions and answers is saved, titled by its first question", () => {
  const session = {
    utterances: [],
    screens: [],
    answers: [
      { at: T + 5_000, status: "ready", question: "What is our standard SLA?", raw: "- 99.9%", mode: "reply" },
      { at: T + 9_000, status: "error", question: "Never answered", raw: "" },
    ],
  };
  const summary = archiveMeeting(session, "mtg_qa_only_1");
  assert.equal(summary.answers, 1);
  const saved = getMeeting("mtg_qa_only_1");
  assert.equal(saved.title, "What is our standard SLA?");
  assert.deepEqual([saved.startedAt, saved.endedAt], [T + 5_000, T + 5_000]);
  assert.throws(() => archiveMeeting({ utterances: [], screens: [], answers: [session.answers[1]] }, "mtg_qa_none_1"), /没有内容/);
});

test("a screenshot that cannot be copied is counted as failed; one with no file any more is passed over", () => {
  mkdirSync(path.join(dir, "screens"), { recursive: true });
  writeFileSync(path.join(dir, "screens", "scr_copy_01.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const card = (id, n) => ({ id, n, status: "ready", at: T + n * 1000, title: `Slide ${n}`, summary: "", points: [], ocr: `Slide ${n} text ${id}` });
  const session = { ...security, title: "Copies", screens: [card("scr_copy_01", 1), card("scr_gone_02", 2)] };
  const first = archiveMeeting(session, "mtg_copy_fail_1");
  const folder = path.join(library, first.folder);
  // Something in the way of the picture's file: the copy fails.
  mkdirSync(path.join(folder, "screens", "001.jpg.tmp"), { recursive: true });
  const result = archiveMeeting(session, "mtg_copy_fail_1", { saveScreens: true });
  assert.equal(result.failedScreens, 1, "the copy that failed");
  assert.equal(result.images, 0);
  rmSync(path.join(folder, "screens", "001.jpg.tmp"), { recursive: true });
  const retried = archiveMeeting(session, "mtg_copy_fail_1", { saveScreens: true });
  assert.deepEqual([retried.failedScreens, retried.images], [0, 1], "the missing screen 2 is not a failure");
});

test("screen ids and numbers from the page are checked before any file is read or written", () => {
  mkdirSync(path.join(dir, "screens"), { recursive: true });
  writeFileSync(path.join(dir, "outside_the_screens.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  writeFileSync(path.join(dir, "screens", "scr_fine_01.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  writeFileSync(path.join(dir, "screens", "scr_fine_02.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const card = (id, n) => ({ id, n, status: "ready", at: T + 1000, title: `Slide ${String(n)}`, summary: "", points: [], ocr: `text ${id}` });
  const session = {
    ...security,
    title: "Odd ids",
    screens: [card("../outside_the_screens", 1), card("scr_fine_01", "../../escaped"), card("scr_fine_02", 10_000), card("scr_fine_03", 2.5)],
  };
  const summary = archiveMeeting(session, "mtg_odd_ids_1", { saveScreens: true });
  const folder = path.join(library, summary.folder);
  assert.equal(existsSync(path.join(library, "escaped.jpg")), false, "nothing written outside the meeting's folder");
  assert.equal(existsSync(path.join(folder, "screens", "001.jpg")), false, "nothing read outside the screenshots");
  assert.deepEqual(getMeeting("mtg_odd_ids_1").screens.map((s) => s.n), [1], "only whole numbers from 1 to 9999");
});
