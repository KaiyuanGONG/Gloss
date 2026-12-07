// Saved meetings in the browser: where they are kept, what a meeting leaves
// in its folder, the library that lists them, and reading one again.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { fakeFileManager } from "../fake-file-manager.mjs";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss, tempDir } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const skip = browser ? false : "no browser could be started";
test.after(cleanup);

async function until(check, message, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function withApp(settings, options, run) {
  const gloss = await startGloss(await fakeProvider(), settings, options);
  const app = await openApp(browser, gloss.url, options?.window);
  try {
    await run({ gloss, page: app.page });
  } finally {
    await app.close();
    await gloss.stop();
  }
}

test("A library read error can be retried without showing an empty library", { skip }, async () => {
  await withApp({}, {}, async ({ page }) => {
    await page.route("**/api/meetings", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const library = page.locator("[data-library]");
    await library.getByRole("alert").waitFor();
    assert.equal(await library.locator("[data-library-empty]").count(), 0);
    await page.unroute("**/api/meetings");
    await library.getByRole("button", { name: "重试" }).click();
    await library.locator("[data-library-empty]").waitFor();
    assert.ok((await library.locator("[data-library-empty]").innerText()).includes("顶栏"));
  });
});

/** Runs the demo meeting to its end, with screens read and questions answered. */
async function demoMeeting(page) {
  await page.getByRole("button", { name: "示例会议" }).click();
  await page.getByRole("switch", { name: "读共享画面" }).first().click();
  await page.getByRole("radio", { name: "别人的每个问题都给回答" }).first().click();
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await until(async () => (await page.locator("[data-screen-marker]").count()) === 5, "the five slides were not all read", 90_000);
  await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 60_000 });
}

test("Settings → Save location: the folder is shown, opened, and changed by typing a path", { skip, timeout: 60_000 }, async () => {
  // No fixed location here: the default is under a Documents folder of the test's own.
  const documents = tempDir("documents");
  const manager = fakeFileManager(tempDir("opened"));
  await withApp({}, { env: { GLOSS_LIBRARY_DIR: "", GLOSS_DOCUMENTS_DIR: documents, ...manager.env } }, async ({ gloss, page }) => {
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("aside").getByRole("button", { name: "保存位置" }).click();
    const where = dialog.locator("[data-library-dir]");
    await where.waitFor();
    assert.equal(await where.innerText(), path.join(documents, "Gloss"));
    assert.equal(await dialog.locator("[data-library-synced]").count(), 0);

    await dialog.locator('[data-action="open-library"]').click();
    await until(() => manager.opened().length > 0, "the file manager was not started");
    assert.deepEqual(manager.opened(), [`1|${realpathSync(path.join(documents, "Gloss"))}`]);

    // A path that is not complete is refused and nothing changes.
    await dialog.locator('[data-action="change-library"]').click();
    const field = dialog.locator('[data-field="library-path"]');
    assert.equal(await field.inputValue(), path.join(documents, "Gloss"));
    await field.fill("meetings");
    await dialog.locator('[data-action="use-folder"]').click();
    await page.getByText("请填写完整的文件夹路径（从盘符或 / 开始）。").waitFor();
    assert.equal(await where.innerText(), path.join(documents, "Gloss"));

    // A folder of a sync service: taken, created, and pointed out.
    const synced = path.join(documents, "OneDrive", "会议");
    await field.fill(synced);
    await dialog.locator('[data-action="use-folder"]').click();
    await dialog.locator("[data-library-synced]").waitFor();
    assert.equal(await where.innerText(), synced);
    assert.equal(await dialog.locator("[data-library-synced]").innerText(), "这个文件夹可能会被同步到云端。");
    assert.equal(existsSync(synced), true);
    assert.deepEqual((await gloss.api("/api/library")).dir, synced);
    assert.equal((await gloss.api("/api/config")).libraryDir, synced);

    await dialog.getByRole("button", { name: "恢复默认位置" }).click();
    await until(async () => (await where.innerText()) === path.join(documents, "Gloss"), "the default location did not come back");
    assert.equal(await dialog.locator("[data-library-synced]").count(), 0);
  });
});

test("Ending a meeting with its screenshots: the folder has the pictures, and the choice is remembered", { skip, timeout: 240_000 }, async () => {
  await withApp({ checkpoints: false }, {}, async ({ gloss, page }) => {
    await demoMeeting(page);
    await until(async () => (await page.locator("[data-answer]").filter({ hasText: "可以这样说" }).count()) >= 1, "no automatic answer", 30_000);
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    const label = await end.getByText(/保存本场画面截图（\d+ 张，约 [\d.]+ (KB|MB)）/).innerText();
    const count = Number(label.match(/（(\d+) 张/)[1]);
    assert.ok(count >= 1 && count <= 5, label);
    // Where it will be saved is said before saving.
    assert.equal(await end.getByText(gloss.library, { exact: true }).count(), 1);
    await end.locator("[data-save-screens]").check();
    await end.locator("[data-remember]").check();
    await end.getByRole("checkbox", { name: "保存后在后台生成会后整理" }).uncheck();
    await end.locator('[data-action="save-meeting"]').click();
    await page.getByRole("heading", { name: "新会议" }).waitFor({ timeout: 30_000 });
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting was not saved");
    assert.deepEqual([saved.screens, saved.images], [5, count]);

    const folder = path.join(gloss.library, saved.folder);
    assert.deepEqual(readdirSync(folder).sort(), ["answers.md", "meeting.json", "screens", "screens.md", "transcript.md"]);
    const pictures = readdirSync(path.join(folder, "screens")).sort();
    assert.equal(pictures.length, count);
    for (const name of pictures) {
      assert.match(name, /^\d{3}\.jpg$/);
      // A JPEG as it was captured.
      assert.deepEqual([...readFileSync(path.join(folder, "screens", name)).subarray(0, 3)], [0xff, 0xd8, 0xff]);
    }
    // meeting.json says which screen has which picture; every screen has one or points to one.
    const meeting = JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8"));
    assert.equal(meeting.format, 2);
    assert.deepEqual(meeting.screens.filter((s) => s.image).map((s) => s.image).sort(), pictures.map((name) => `screens/${name}`));
    for (const screen of meeting.screens) assert.ok(screen.image || meeting.screens.some((other) => other.n === screen.imageOf && other.image), JSON.stringify(screen));
    const markdown = readFileSync(path.join(folder, "screens.md"), "utf8");
    for (const name of pictures) assert.ok(markdown.includes(`](screens/${name})`), name);
    assert.match(readFileSync(path.join(folder, "transcript.md"), "utf8"), /^# /);
    const image = await fetch(`${gloss.url}/api/meetings/${saved.id}/screens/${pictures[0]}`);
    assert.deepEqual([image.status, image.headers.get("content-type")], [200, "image/jpeg"]);
    // Remembered for the next meeting.
    assert.equal((await gloss.api("/api/config")).saveScreens, true);

    // The library lists it, with what it holds.
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const row = page.locator(`[data-library-row="${saved.id}"]`);
    await row.waitFor();
    assert.equal(await page.locator("[data-library-row]").count(), 1);
    assert.equal(await page.locator("[data-library] [data-library-dir]").innerText(), gloss.library);
    const facts = await row.innerText();
    assert.ok(facts.includes(saved.title), facts);
    assert.match(facts, new RegExp(`\\d+ 分钟[\\s\\S]*\\d+ 句[\\s\\S]*5 个画面（存了 ${count} 张图）[\\s\\S]*无会后整理`));
    // The new-meeting page is still there underneath, out of reach.
    assert.equal(await page.getByRole("heading", { name: "新会议" }).isVisible(), false);

    // Reading it again: the same two columns, nothing live in them.
    await row.locator('[data-action="open-meeting"]').click();
    const replay = page.locator(`[data-replay="${saved.id}"]`);
    await replay.waitFor();
    assert.equal(await replay.locator("h1").innerText(), saved.title);
    const lines = replay.locator("[data-replay-line]");
    assert.equal(await lines.count(), meeting.utterances.length);
    assert.equal(await replay.locator("[data-replay-marker]").count(), 5);
    assert.equal(await replay.locator("[data-replay-answer]").count(), meeting.answers.length);
    assert.ok(meeting.answers.length >= 1);
    for (const name of ["开始聆听", "暂停聆听", "生成回复", "就这页提问", "立即识别"]) assert.equal(await replay.getByRole("button", { name }).count(), 0, name);
    assert.equal(await replay.getByRole("switch").count(), 0);
    // "This page" starts on the first screen, with its picture.
    const strip = replay.locator("[data-replay-strip]");
    assert.equal(await strip.getAttribute("data-screen"), "1");
    assert.equal(await strip.getAttribute("data-picture"), "true");
    await until(() => strip.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0), "the saved picture did not load");
    // Clicking a late line shows the screen that was up then, and the answer closest to it.
    const last = lines.nth((await lines.count()) - 1);
    await last.click();
    await until(async () => (await strip.getAttribute("data-screen")) === "5", "the strip did not follow the line");
    assert.equal(await last.getAttribute("aria-current"), "true");
    assert.match(await strip.innerText(), /画面 5 · 企业版方案/);
    assert.equal(await replay.locator("[data-replay-answer][data-nearest]").count(), 1);
    await until(() => replay.locator("[data-replay-answer][data-nearest]").evaluate((el) => {
      const box = el.getBoundingClientRect(), pane = el.closest(".overflow-y-auto").getBoundingClientRect();
      return box.bottom > pane.top && box.top < pane.bottom;
    }), "the closest answer was not scrolled into view");
    // A screen marker does the same.
    await replay.locator('[data-replay-marker="2"] button').click();
    await until(async () => (await strip.getAttribute("data-screen")) === "2", "the strip did not follow the marker");
    // The first line was said before any screen was up... or with the first one.
    await lines.first().click();
    const firstScreen = await strip.getAttribute("data-screen");
    assert.ok(firstScreen === "" || firstScreen === "1", firstScreen);

    // A question about this meeting only.
    const before = (await gloss.api("/api/meetings")).length;
    await replay.locator('[data-field="replay-question"]').fill("Singapore pilot budget?");
    await replay.locator('[data-field="replay-question"]').press("Enter");
    const asked = replay.locator("[data-replay-asked]");
    await asked.waitFor();
    assert.match(await asked.innerText(), /现在问的[\s\S]*Singapore pilot budget\?/);
    assert.equal((await gloss.api("/api/meetings")).length, before);

    // Back to the meeting under it, and to the list again.
    await replay.locator('[data-action="back-to-meeting"]').click();
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    await row.waitFor();
    assert.equal(await page.locator("[data-replay]").count(), 0);

    // Deleting says that the whole folder goes, and it does.
    await row.locator('[data-action="delete-meeting"]').click();
    const confirm = page.getByRole("dialog");
    assert.ok((await confirm.innerText()).includes(`整个文件夹「${saved.folder}」`));
    assert.ok(await confirm.getByRole("button", { name: "取消" }).evaluate((el) => el === document.activeElement));
    await confirm.getByRole("button", { name: "删除整个文件夹" }).click();
    const empty = page.locator("[data-library-empty]");
    await empty.waitFor();
    assert.match(await empty.innerText(), /还没有保存过会议[\s\S]*顶栏点「结束」并保存[\s\S]*保存位置：/);
    assert.ok((await empty.innerText()).includes(gloss.library));
    assert.equal(existsSync(folder), false);
  });
});

// A meeting as an earlier version kept it: one JSON file in the data folder.
const T = new Date(2026, 9, 12, 14, 30).getTime();
const OLD = {
  id: "mtg_old_format1",
  title: "Pilot kickoff",
  startedAt: T,
  endedAt: T + 20 * 60_000,
  utterances: [
    { at: T, en: "We should start the pilot in Singapore.", zh: "我们应该先在新加坡试点。", speaker: "them", spk: "A" },
    { at: T + 60_000, en: "How long would the pilot run?", zh: "试点要跑多久？", speaker: "me", isQuestion: true },
    { at: T + 20 * 60_000, en: "Two weeks, then we review the numbers.", zh: "两周，然后看数据。", speaker: "them", spk: "A" },
  ],
  screens: [
    { at: T + 30_000, n: 1, title: "Pilot plan", summary: "Three regions", points: ["Singapore first"], ocr: "Pilot plan\nSingapore" },
    { at: T + 10 * 60_000, n: 2, title: "Timeline", summary: "Two weeks", points: ["Review after two weeks"] },
  ],
  checkpoints: [{ from: T, to: T + 60_000, title: "试点安排", points: ["先在新加坡"] }],
  minutes: { title: "Pilot kickoff", summary: ["先在新加坡试点"], decisions: ["试点两周"], actions: [{ owner: "me", task: "准备试点名单", due: "", dueText: "", at: "" }], open: [], email: { subject: "", body: "" }, emailTranslation: { subject: "", body: "" } },
  answers: [{ at: T + 70_000, question: "How long would the pilot run?", raw: "- 两周\n---REPLY---\nTwo weeks.", mode: "reply" }],
  speakers: { A: { name: "Sophie" } },
};

test("A meeting from an earlier version is in the library after the first start, and opens from a search", { skip, timeout: 90_000 }, async () => {
  await withApp({}, { extraFiles: { "meetings/mtg_old_format1.json": OLD } }, async ({ gloss, page }) => {
    // Converted when the server started; the old file is kept aside.
    assert.deepEqual(readdirSync(gloss.library), ["2026-10-12 1430 Pilot kickoff"]);
    assert.deepEqual(readdirSync(path.join(gloss.dir, "meetings.migrated")), ["mtg_old_format1.json"]);
    assert.equal(existsSync(path.join(gloss.dir, "meetings")), false);

    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const row = page.locator('[data-library-row="mtg_old_format1"]');
    await row.waitFor();
    const facts = await row.innerText();
    assert.match(facts, /Pilot kickoff[\s\S]*2026年10月12日[\s\S]*14:30[\s\S]*20 分钟[\s\S]*3 句[\s\S]*2 个画面[\s\S]*有会后整理[\s\S]*参会人：Sophie/);

    // Searching every meeting; a result opens the meeting at that sentence.
    const search = page.locator("[data-library-search]");
    await search.getByRole("textbox").fill("review the numbers");
    await search.getByRole("button", { name: "搜索原话" }).click();
    await search.locator("[data-search-hit]").first().click();
    const replay = page.locator('[data-replay="mtg_old_format1"]');
    await replay.waitFor();
    assert.equal(await replay.locator('[data-replay-line="2"]').getAttribute("aria-current"), "true");
    // No pictures were kept then: the strip shows what the screen said.
    const strip = replay.locator("[data-replay-strip]");
    assert.deepEqual([await strip.getAttribute("data-screen"), await strip.getAttribute("data-picture")], ["2", "false"]);
    assert.match(await strip.innerText(), /画面 2 · Timeline[\s\S]*Two weeks/);
    assert.equal(await strip.locator("img").count(), 0);
    await replay.locator('[data-replay-line="0"]').click();
    assert.equal(await strip.getAttribute("data-screen"), "", "nothing was on screen yet");
    await replay.locator('[data-replay-line="1"]').click();
    assert.equal(await strip.getAttribute("data-screen"), "1");
    assert.match(await replay.locator('[data-replay-line="0"]').innerText(), /Sophie/);
    // The note of the meeting sits in the transcript; the minutes are on their own tab.
    await replay.getByText("试点安排").waitFor();
    assert.match(await replay.locator("[data-replay-answer]").innerText(), /两周[\s\S]*可以这样说[\s\S]*Two weeks\./);
    await replay.getByRole("tab", { name: "会后整理" }).click();
    await replay.getByText("准备试点名单").waitFor();

    // What was on its screens becomes a document for later meetings.
    await replay.getByRole("button", { name: "这场会议的更多操作" }).click();
    await page.getByRole("menuitem", { name: "把画面加入资料库" }).click();
    await page.getByText("已加入资料库：Pilot kickoff · 画面").waitFor();
    const docs = await gloss.api("/api/documents");
    assert.deepEqual(docs.map((d) => d.name), ["Pilot kickoff · 画面"]);

    // Back to the list: the search results are still there.
    await replay.locator('[data-action="back-to-library"]').click();
    await search.locator("[data-search-hit]").first().waitFor();
  });
});

test("a legacy archive without minutes waits for an explicit request in replay", { skip, timeout: 60_000 }, async () => {
  const record = { ...OLD, id: "mtg_old_nominutes", minutes: null };
  await withApp({ autoMinutes: true }, { extraFiles: { "meetings/mtg_old_nominutes.json": record } }, async ({ gloss, page }) => {
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    await page.locator('[data-library-row="mtg_old_nominutes"] [data-action="open-meeting"]').click();
    await page.getByRole("tab", { name: "会后整理" }).click();
    const generate = page.locator("[data-generate-archived-minutes]");
    await generate.waitFor();
    assert.equal((await gloss.api("/api/meetings/" + record.id + "/minutes")).state, "idle");
    await generate.click();
    await page.getByText("对方有 140 名坐席，预算上限每年 19 万美元。").first().waitFor();
    assert.equal((await gloss.api("/api/meetings/" + record.id)).utterances.length, record.utterances.length);
  });
});

test("A narrow window reaches the library from the toolbar; the brief is on the new-meeting page", { skip, timeout: 90_000 }, async () => {
  await withApp({}, { extraFiles: { "meetings/mtg_old_format1.json": OLD }, window: { width: 760, height: 1000 } }, async ({ page }) => {
    assert.equal(await page.locator("header").getByRole("radio", { name: "会议库" }).isVisible(), false);
    // The brief keeps its form, behind the link on the new-meeting page.
    await page.locator('[data-action="open-brief"]').click();
    const brief = page.locator("[data-brief]");
    await brief.getByRole("textbox", { name: "会议主题" }).waitFor();
    await brief.getByRole("button", { name: "生成会前简报" }).waitFor();
    await page.keyboard.press("Escape");

    await page.locator("header").getByRole("button", { name: "会议库", exact: true }).click();
    const row = page.locator('[data-library-row="mtg_old_format1"]');
    await row.waitFor();
    // Every action of a row is also in its menu.
    await row.getByRole("button", { name: "Pilot kickoff 的更多操作" }).click();
    for (const name of ["打开文件夹", "导出 Markdown", "把画面加入资料库", "删除…"]) await page.getByRole("menuitem", { name }).waitFor();
    await page.keyboard.press("Escape");
    await row.locator('[data-action="open-meeting"]').click();
    // The answers and the minutes are a sheet under the transcript.
    const sheet = page.locator("[data-replay-sheet]");
    await sheet.waitFor();
    assert.equal(await sheet.getAttribute("data-replay-sheet"), "folded");
    await sheet.locator("button[aria-expanded]").click();
    await page.locator("[data-replay-answer]").waitFor();
    assert.equal(await sheet.getAttribute("data-replay-sheet"), "open");
    // Back to the meeting in progress.
    await page.locator("header").getByRole("button", { name: "回到当前会议", exact: true }).click();
    await page.getByRole("heading", { name: "新会议" }).waitFor();
  });
});

test("A meeting with only a question and its answer is saved; one with nothing to keep says so", { skip, timeout: 90_000 }, async () => {
  await withApp({ checkpoints: false }, {}, async ({ gloss, page }) => {
    await until(
      () => page.getByRole("button", { name: "开始聆听" }).first().isEnabled().catch(() => false),
      "the app did not finish loading",
    );
    const box = page.getByRole("textbox", { name: "向 Gloss 提问" });
    await box.fill("标准 SLA 是多少？");
    assert.equal(await box.inputValue(), "标准 SLA 是多少？");
    await box.press("Enter");
    await page.locator("[data-answer]").filter({ hasText: "可以这样说" }).first().waitFor({ timeout: 20_000 });
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    await page.locator('[data-end-meeting] [data-action="save-meeting"]').click();
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting with only an answer was not saved");
    assert.deepEqual([saved.lines, saved.answers], [0, 1]);
    // Cleared only once it was saved.
    await until(async () => (await page.locator("[data-answer]").count()) === 0, "the meeting was not cleared");
  });
  // A question that was stopped before it was answered is all there is.
  const at = Date.now() - 60_000;
  const session = { utterances: [], answers: [{ id: "ans_cancel_01", at, question: "Hello?", raw: "", sources: [], status: "cancelled", mode: "reply", typed: true }], screens: [], checkpoints: [], minutes: null, speakers: {}, meetingId: "mtg_nothing_01" };
  await withApp({ checkpoints: false }, { extraFiles: { "session.json": session } }, async ({ gloss, page }) => {
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/没有可保存的内容/).waitFor();
    assert.equal(await end.locator('[data-action="save-meeting"]').count(), 0, "nothing to save, so no Save");
    await end.getByRole("button", { name: "清空", exact: true }).click();
    await until(async () => (await gloss.api("/api/session"))?.answers?.length === 0, "the meeting was not cleared");
    assert.deepEqual(await gloss.api("/api/meetings"), []);
  });
});

test("A screenshot that cannot be copied keeps the meeting open, and trying again saves it", { skip, timeout: 90_000 }, async () => {
  const at = Date.now() - 120_000;
  const session = {
    title: "Copy test",
    utterances: [{ id: "utt_copy_01", at, en: "Here is the plan.", zh: "这是计划。", status: "final", speaker: "them" }],
    answers: [],
    screens: [{ id: "scr_copy_e2e01", n: 1, at: at + 1000, status: "ready", raw: "", title: "Plan", summary: "The plan", points: ["Step one"], source: "screen" }],
    checkpoints: [],
    minutes: null,
    speakers: {},
    meetingId: "mtg_copy_e2e_01",
  };
  await withApp({ checkpoints: false, autoMinutes: false }, { extraFiles: { "session.json": session, "screens/scr_copy_e2e01.jpg": "jpeg bytes" } }, async ({ gloss, page }) => {
    // Saved once without pictures (its folder is there), then something in
    // the way where the picture would go: its copy fails.
    const first = await fetch(`${gloss.url}/api/meetings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: session.meetingId, session }) });
    const blocker = path.join(gloss.library, (await first.json()).folder, "screens", "001.jpg.tmp");
    mkdirSync(blocker, { recursive: true });
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/保存本场画面截图（1 张/).waitFor();
    await end.locator("[data-save-screens]").check();
    await end.locator('[data-action="save-meeting"]').click();
    await page.getByText("有 1 张截图没能存进会议文件夹。会议和截图都还在这里。").waitFor();
    assert.equal((await gloss.api("/api/session")).utterances.length, 1, "the meeting is still here");
    rmSync(blocker, { recursive: true });
    await page.getByRole("button", { name: "重试" }).click();
    await until(async () => (await gloss.api("/api/session"))?.utterances?.length === 0, "the meeting was not cleared after it was saved");
    const [saved] = await gloss.api("/api/meetings");
    assert.deepEqual([saved.screens, saved.images], [1, 1]);
  });
});

test("A search hit in the meeting in progress is marked and leads back to that sentence", { skip, timeout: 90_000 }, async () => {
  const at = Date.now() - 120_000;
  const session = {
    utterances: [
      { id: "utt_cur_01", at, en: "Welcome, everyone.", status: "final", speaker: "them" },
      { id: "utt_cur_02", at: at + 30_000, en: "The quarterly budget is still open.", status: "final", speaker: "them" },
    ],
    answers: [],
    screens: [],
    checkpoints: [],
    minutes: null,
    speakers: {},
    meetingId: "mtg_in_progress1",
  };
  await withApp({ checkpoints: false }, { extraFiles: { "session.json": session } }, async ({ page }) => {
    await page.locator("[data-utterance]").first().waitFor();
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const search = page.locator("[data-library-search]");
    await search.getByRole("textbox").fill("quarterly budget");
    await search.getByRole("button", { name: "搜索原话" }).click();
    const hit = search.locator('[data-search-hit][data-current="true"]');
    await hit.waitFor();
    assert.match(await hit.innerText(), /本场/);
    await hit.click();
    await page.locator('[data-utterance="utt_cur_02"][data-focused="true"]').waitFor();
    assert.equal(await page.getByText("这场会议不存在").count(), 0);
  });
});

test("A search hit on a screen opens the replay at that screen, with or without a transcript", { skip, timeout: 90_000 }, async () => {
  const silent = { ...OLD, id: "mtg_silent_001", title: "Slides only", utterances: [], answers: [], checkpoints: [], minutes: null, speakers: {} };
  await withApp({}, { extraFiles: { "meetings/mtg_old_format1.json": OLD, "meetings/mtg_silent_001.json": silent } }, async ({ page }) => {
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const search = page.locator("[data-library-search]");
    for (const id of ["mtg_old_format1", "mtg_silent_001"]) {
      await search.getByRole("textbox").fill("Three regions");
      await search.getByRole("button", { name: "搜索原话" }).click();
      await search.locator(`[data-search-hit][data-meeting="${id}"]`).first().click();
      const replay = page.locator(`[data-replay="${id}"]`);
      await replay.waitFor();
      await until(async () => (await replay.locator("[data-replay-strip]").getAttribute("data-screen")) === "1", `${id}: not at screen 1`);
      await replay.locator('[data-action="back-to-library"]').click();
    }
  });
});

test("Changing the save location from the library shows the new folder, its meetings and fresh search results", { skip, timeout: 90_000 }, async () => {
  const documents = tempDir("documents-move");
  const elsewhere = path.join(tempDir("elsewhere"), "Meetings");
  await withApp({}, { env: { GLOSS_LIBRARY_DIR: "", GLOSS_DOCUMENTS_DIR: documents }, extraFiles: { "meetings/mtg_old_format1.json": OLD } }, async ({ page }) => {
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    await page.locator('[data-library-row="mtg_old_format1"]').waitFor();
    const search = page.locator("[data-library-search]");
    await search.getByRole("textbox").fill("review the numbers");
    await search.getByRole("button", { name: "搜索原话" }).click();
    await search.locator("[data-search-hit]").first().waitFor();

    await page.locator("[data-library-list]").getByRole("button", { name: "更改", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-action="change-library"]').click();
    await dialog.locator('[data-field="library-path"]').fill(elsewhere);
    await dialog.locator('[data-action="use-folder"]').click();
    await until(async () => (await dialog.locator("[data-library-dir]").innerText()) === elsewhere, "the folder did not change");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    await until(async () => (await page.locator("[data-library-list] [data-library-dir]").innerText()) === elsewhere, "the library page still shows the old folder");
    await page.locator("[data-library-empty]").waitFor();
    assert.equal(await page.locator("[data-library-row]").count(), 0);
    await until(async () => (await search.locator("[data-search-hit]").count()) === 0, "the old folder's search results are still shown");
  });
});

test("In English, search results name the speaker and the screen in English", { skip, timeout: 90_000 }, async () => {
  const gloss = await startGloss(await fakeProvider(), {}, { extraFiles: { "meetings/mtg_old_format1.json": OLD } });
  const app = await openApp(browser, gloss.url, { uiLang: "en" });
  try {
    const { page } = app;
    await page.locator("header").getByRole("radio", { name: "Library" }).click();
    const search = page.locator("[data-library-search]");
    await search.getByRole("textbox").fill("pilot Singapore");
    await search.getByRole("button", { name: "Find quotes" }).click();
    const hits = search.locator("[data-search-hit]");
    await hits.first().waitFor();
    const labels = await hits.locator("p:first-child").allInnerTexts();
    assert.ok(labels.length >= 2, labels.join(" | "));
    for (const label of labels) assert.doesNotMatch(label, /[一-鿿]/, label);
    assert.ok(labels.some((l) => /· Sophie$/.test(l)), labels.join(" | "));
    assert.ok(labels.some((l) => /· Screen 1$/.test(l)), labels.join(" | "));
  } finally {
    await app.close();
    await gloss.stop();
  }
});
