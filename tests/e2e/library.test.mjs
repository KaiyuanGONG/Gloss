// Saved meetings in the browser: where they are kept, and what a meeting
// leaves in its folder when its screenshots are kept.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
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

/** Runs the demo meeting to its end, with screens read. */
async function demoMeeting(page) {
  await page.getByRole("radio", { name: "演示" }).click();
  await page.getByRole("switch", { name: "读共享画面" }).first().click();
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await until(async () => (await page.locator("[data-screen-marker]").count()) === 5, "the five slides were not all read", 90_000);
  await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 60_000 });
}

test("Settings → Save location: the folder is shown, opened, and changed by typing a path", { skip: skip || (process.platform === "win32" && "needs a shell script"), timeout: 60_000 }, async () => {
  // No fixed location here: the default is under a Documents folder of the test's own.
  const documents = tempDir("documents");
  const opened = path.join(tempDir("opened"), "log");
  const opener = path.join(path.dirname(opened), "opener.sh");
  writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n`);
  chmodSync(opener, 0o755);
  await withApp({}, { env: { GLOSS_LIBRARY_DIR: "", GLOSS_DOCUMENTS_DIR: documents, GLOSS_FILE_MANAGER: opener } }, async ({ gloss, page }) => {
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("aside").getByRole("button", { name: "保存位置" }).click();
    const where = dialog.locator("[data-library-dir]");
    await where.waitFor();
    assert.equal(await where.innerText(), path.join(documents, "Gloss"));
    assert.equal(await dialog.locator("[data-library-synced]").count(), 0);

    await dialog.locator('[data-action="open-library"]').click();
    await until(() => existsSync(opened), "the file manager was not started");
    assert.equal(readFileSync(opened, "utf8").trim(), path.join(documents, "Gloss"));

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
    await page.locator("header").getByRole("button", { name: "更多" }).click();
    await page.getByRole("menuitem", { name: /结束并保存/ }).click();
    const end = page.locator("[data-end-meeting]");
    const label = await end.getByText(/保存本场画面截图（\d+ 张，约 [\d.]+ (KB|MB)）/).innerText();
    const count = Number(label.match(/（(\d+) 张/)[1]);
    assert.ok(count >= 1 && count <= 5, label);
    // Where it will be saved is said before saving.
    assert.equal(await end.getByText(gloss.library, { exact: true }).count(), 1);
    await end.locator("[data-save-screens]").check();
    await end.locator("[data-remember]").check();
    await end.locator('[data-action="save-meeting"]').click();
    await page.getByRole("heading", { name: "新会议" }).waitFor({ timeout: 30_000 });
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting was not saved");
    assert.deepEqual([saved.screens, saved.images], [5, count]);

    const folder = path.join(gloss.library, saved.folder);
    assert.deepEqual(readdirSync(folder).sort(), ["meeting.json", "screens", "screens.md", "transcript.md"]);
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
  });
});
