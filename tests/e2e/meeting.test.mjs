// The main paths of a meeting, driven through a real browser against the real
// local server. Models are a fake provider on this computer; the microphone
// plays a generated WAV. Run with `npm run test:e2e`.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const skip = browser ? false : "no browser could be started";
test.after(cleanup);

const CLOUD_MIC = { sttEngine: "cloud", checkpoints: false };

// Where things are on the page, in one place.
const ui = (page) => ({
  startStop: page.locator("header").getByRole("button", { name: /^(开始聆听|暂停聆听)$/ }),
  newMeeting: page.getByRole("heading", { name: "新会议" }),
  lines: page.locator("[data-utterance]"),
  answers: page.locator("[data-answer]"),
  screenMarkers: page.locator("[data-screen-marker]"),
  banner: page.getByRole("alert"),
  check: (id) => page.locator(`[data-check="${id}"]`),
  more: page.locator("header").getByRole("button", { name: "更多" }),
});

async function until(check, message, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function meeting(settings, run, options) {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, settings, options);
  const app = await openApp(browser, gloss.url, options?.window);
  try {
    await run({ provider, gloss, page: app.page, at: ui(app.page) });
  } finally {
    await app.close();
    await gloss.stop();
  }
}

test("Microphone with cloud recognition, Chinese to Chinese: lines appear, nothing is translated", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "zh", targetLang: "zh" }, async ({ provider, page, at }) => {
    provider.transcribe = (n) => ({ json: { text: `第 ${n} 句：我们下周开始试点。` } });
    await at.startStop.click();
    await at.lines.first().waitFor({ timeout: 30_000 });
    assert.match(await at.lines.first().innerText(), /我们下周开始试点/);
    const heard = provider.to("/audio/transcriptions")[0].body;
    assert.equal(heard.model, "qwen/qwen3-asr-0.6b");
    assert.equal(heard.language, "zh");
    await until(async () => (await at.lines.count()) >= 2, "a second line never appeared");
    await at.startStop.click();
    assert.equal(provider.to("/chat/completions").length, 0, "no translation request for a same-language meeting");
    // Nothing is translated, so there is nothing to choose between.
    assert.equal(await page.getByRole("radiogroup", { name: "字幕显示" }).count(), 0);
  });
});

test("English to Chinese: the original and its translation appear", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en", targetLang: "zh" }, async ({ provider, at }) => {
    provider.transcribe = (n) => ({ json: { text: `We can start the pilot next week, part ${n}.` } });
    await at.startStop.click();
    const first = at.lines.first();
    await first.waitFor({ timeout: 30_000 });
    await until(async () => /我们可以下周开始试点/.test(await first.innerText()), "the translation never appeared");
    assert.match(await first.innerText(), /We can start the pilot next week/);
    assert.equal(provider.to("/audio/transcriptions")[0].body.language, "en");
    await at.startStop.click();
  });
});

test("The demo meeting: screens, an automatic answer, minutes, saved to history", { skip, timeout: 180_000 }, async () => {
  await meeting({ checkpoints: false }, async ({ gloss, page, at }) => {
    // One document for every meeting, one for this meeting only.
    const add = (body) => fetch(`${gloss.url}/api/documents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await add({ name: "Company facts", text: "Northline has 140 support agents in London, Austin and Singapore." });
    await add({ name: "Notes for today: pricing?", text: "Budget ceiling for this deal: 190 thousand dollars a year.", scope: "meeting" });
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "示例会议" }).click();
    await page.getByRole("switch", { name: "读共享画面" }).first().click();
    await page.getByRole("radio", { name: "别人的每个问题都给回答" }).first().click();
    await at.startStop.click();
    await until(async () => (await at.screenMarkers.count()) === 5, "the five slides were not all read", 90_000);
    await until(async () => (await at.answers.filter({ hasText: "可以这样说" }).count()) >= 1, "no automatic answer", 30_000);
    // The demo stops by itself after its last line.
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 60_000 });

    // The full gallery stays in the middle after capture ends. Collapse it to see the last page strip.
    const column = page.locator("[data-screens-column]");
    await column.getByRole("heading", { name: "全部画面" }).waitFor();
    assert.equal(await column.locator("li[id^='screen-']").count(), 5);
    await column.getByRole("button", { name: "关闭", exact: true }).click();
    const strip = page.locator("[data-page-strip]");
    assert.match(await strip.innerText(), /画面 5 · 企业版方案/);
    await strip.getByRole("button", { name: /要点 2/ }).click();
    await strip.getByText("预算上限每年 19 万美元").waitFor();
    // A marker in the timeline opens the same card where the screen was shown.
    await at.screenMarkers.first().locator("button[aria-expanded]").click();
    await at.screenMarkers.first().getByRole("button", { name: "就这页提问" }).waitFor();
    // Explicit opening restores the middle gallery and leaves answers accessible.
    await strip.getByRole("button", { name: /全部画面 5/ }).click();
    const drawer = column;
    await drawer.getByRole("heading", { name: "全部画面" }).waitFor();
    assert.equal(await drawer.locator("li[id^='screen-']").count(), 5);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });

    await page.locator("header").getByRole("button", { name: "会后整理" }).click();
    await page.getByRole("button", { name: "生成会后整理" }).click();
    await page.getByRole("heading", { name: "Northline 企业版洽谈" }).waitFor({ timeout: 30_000 });
    await page.keyboard.press("Escape");

    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    // Screenshots are offered with their number and size, and are not kept unless ticked.
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/保存本场画面截图（\d+ 张，约 [\d.]+ (KB|MB)）/).waitFor();
    assert.equal(await end.locator("[data-save-screens]").isChecked(), false);
    await end.locator('[data-action="save-meeting"]').click();
    await at.newMeeting.waitFor({ timeout: 30_000 });
    const saved = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting was not saved to the history");
    assert.equal(saved[0].screens, 5);
    assert.ok(saved[0].hasMinutes);
    // One folder in the library, with the meeting and the files to read; no pictures.
    assert.deepEqual(readdirSync(gloss.library), [saved[0].folder]);
    assert.match(saved[0].folder, /^\d{4}-\d\d-\d\d \d{4} Northline 企业版洽谈$/);
    const folder = path.join(gloss.library, saved[0].folder);
    assert.deepEqual(readdirSync(folder).sort(), ["answers.md", "documents", "meeting.json", "minutes.md", "screens.md", "transcript.md"]);
    assert.equal(existsSync(path.join(folder, "screens")), false);
    assert.equal(saved[0].images, 0);
    // The document of this meeting went into its folder and is no longer used; the other one stays.
    assert.deepEqual(readdirSync(path.join(folder, "documents")), ["Notes for today pricing.md"]);
    assert.equal(readFileSync(path.join(folder, "documents", "Notes for today pricing.md"), "utf8"), "Budget ceiling for this deal: 190 thousand dollars a year.");
    await until(async () => (await gloss.api("/api/documents")).length === 1, "the meeting's document is still in use");
    assert.deepEqual((await gloss.api("/api/documents")).map((d) => d.name), ["Company facts"]);
  });
});

test("Speech recognition answers 401: the page says where to fix the key and stops listening", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en" }, async ({ provider, page, at }) => {
    provider.transcribe = () => ({ status: 401, json: { error: { message: "No auth credentials found" } } });
    await at.startStop.click();
    await at.banner.waitFor({ timeout: 40_000 });
    assert.match(await at.banner.innerText(), /API Key 无效.*设置/);
    // A rejected key fails every time: listening stops at the first failure.
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 10_000 });
    assert.equal(provider.to("/audio/transcriptions").length <= 2, true);
    await at.newMeeting.waitFor();
    assert.ok(await at.startStop.isEnabled());
    assert.equal(await at.lines.count(), 0);
    await at.banner.getByRole("button", { name: "打开设置" }).click();
    await page.getByRole("dialog").getByText("OpenRouter").first().waitFor();
  });
});

test("Questions before the meeting leave the start screen in place", { skip, timeout: 60_000 }, async () => {
  await meeting({}, async ({ page, at }) => {
    await at.newMeeting.waitFor();
    // Quick questions are about the meeting so far: not yet.
    const quick = page.getByRole("button", { name: "我该怎么说？" });
    assert.equal(await quick.getAttribute("aria-disabled"), "true");
    assert.equal(await quick.getAttribute("title"), "会议开始后可用");
    await quick.click({ force: true });
    await page.waitForTimeout(400);
    assert.equal(await at.answers.count(), 0);
    // A typed question is answered at any time.
    await page.getByRole("textbox", { name: "向 Gloss 提问" }).fill("标准 SLA 是多少？");
    await page.keyboard.press("Enter");
    await at.answers.filter({ hasText: "可以这样说" }).first().waitFor({ timeout: 20_000 });
    assert.ok(await at.newMeeting.isVisible());
  });
});

test("A busy provider offers a retry that starts listening again", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en" }, async ({ provider, page, at }) => {
    provider.transcribe = () => ({ status: 503, json: { error: { message: "overloaded" } } });
    await at.startStop.click();
    await at.banner.getByRole("button", { name: "重试" }).waitFor({ timeout: 40_000 });
    // Three failures in a row stop the capture.
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 40_000 });
    provider.transcribe = (n) => ({ json: { text: `Back again, part ${n}.` } });
    await at.banner.getByRole("button", { name: "重试" }).click();
    await at.lines.first().waitFor({ timeout: 30_000 });
    assert.equal(await at.banner.count(), 0);
    await at.startStop.click();
  });
});

test("Without a key the checks stop at speech recognition and say where to fix it", { skip, timeout: 60_000 }, async () => {
  await meeting(
    { ...CLOUD_MIC, meetingLang: "en" },
    async ({ provider, page, at }) => {
      await at.startStop.click();
      await page.locator('[data-check="stt"][data-status="failed"]').waitFor({ timeout: 20_000 });
      assert.equal(await at.check("audio").getAttribute("data-status"), "ok");
      assert.match(await at.check("stt").innerText(), /OpenRouter.*密钥/);
      // Listening never began and no audio was sent anywhere.
      await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor();
      assert.ok(await at.newMeeting.isVisible());
      assert.equal(provider.to("/audio/transcriptions").length, 0);
      assert.equal(provider.to("/chat/completions").length, 0);
      // Hovering the error toast pauses its dismissal while it covers the link.
      await page.mouse.move(0, 0);
      await page.locator('[data-sonner-toast][data-type="error"]').waitFor({ state: "hidden" });
      await at.check("stt").getByRole("button", { name: /打开设置/ }).click();
      await page.getByRole("dialog").getByText("OpenRouter").first().waitFor();
    },
    { key: false },
  );
});

test("Two columns: the screen drawer keeps the answers accessible and Escape closes it", { skip, timeout: 60_000 }, async () => {
  await meeting({}, async ({ page, at }) => {
    await page.locator("header").getByRole("button", { name: /麦克风/ }).click();
    assert.match(await page.locator("[data-usage]").innerText(), /0 句 · 0 个画面 · 0 次回答/);
    await page.keyboard.press("Escape");
    await at.more.click();
    await page.getByRole("menuitem", { name: /全部画面/ }).click();
    const drawer = page.locator("[data-screens-drawer]");
    await drawer.getByRole("heading", { name: "全部画面" }).waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    assert.ok(await page.getByRole("heading", { name: "回答" }).isVisible());
  }, { window: { width: 920, height: 900 } });
});

test("A narrow window shows the transcript, with the answers as a sheet that a new answer brings up", { skip, timeout: 60_000 }, async () => {
  await meeting(
    {},
    async ({ page, at }) => {
      const sheet = page.locator("[data-answer-sheet]");
      assert.equal(await sheet.getAttribute("data-answer-sheet"), "folded");
      assert.match(await sheet.innerText(), /回答\s*· 0/);
      assert.equal((await sheet.boundingBox()).height, 44);
      await sheet.getByRole("textbox", { name: "向 Gloss 提问" }).fill("标准 SLA 是多少？");
      await page.keyboard.press("Enter");
      await at.answers.filter({ hasText: "可以这样说" }).first().waitFor({ timeout: 20_000 });
      assert.equal(await sheet.getAttribute("data-answer-sheet"), "open");
      await page.waitForTimeout(500);
      const height = (await sheet.boundingBox()).height;
      const workspace = await sheet.evaluate((el) => el.parentElement.getBoundingClientRect().height);
      assert.ok(Math.abs(height - workspace * 0.55) < 3, `sheet is ${height}px of ${workspace}px`);
      await sheet.getByRole("button", { name: "收起回答" }).click();
      assert.equal(await sheet.getAttribute("data-answer-sheet"), "folded");
    },
    { window: { width: 760, height: 1000 } },
  );
});

test("A line the recognition missed can be typed in at any time during the meeting", { skip, timeout: 60_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en" }, async ({ provider, page, at }) => {
    provider.transcribe = () => ({ json: { text: "" } });
    await at.startStop.click();
    // The box is there without asking for it.
    const box = page.getByPlaceholder("补一句会上的原话…");
    await box.waitFor({ timeout: 20_000 });
    await box.fill("We can start the pilot next week.");
    await page.keyboard.press("Enter");
    await until(async () => /我们可以下周开始试点/.test(await at.lines.first().innerText().catch(() => "")), "the typed line was not translated");
    assert.equal(await box.inputValue(), "");
    // Three quick questions are in view; the others are under "More".
    for (const name of ["我该怎么说？", "我错过了什么？", "这页讲什么？"])
      assert.ok(await page.getByRole("button", { name }).isVisible(), name);
    assert.equal(await page.getByRole("button", { name: "解释术语" }).count(), 0);
    await page.getByRole("button", { name: "更多快捷问题" }).click();
    for (const name of ["解释术语", "可以追问什么？", "到目前为止"])
      assert.ok(await page.getByRole("menuitem", { name }).isVisible(), name);
    await page.getByRole("menuitem", { name: "到目前为止" }).click();
    await at.answers.filter({ hasText: "总结到目前为止的会议" }).first().waitFor({ timeout: 20_000 });
    await at.startStop.click();
  });
});

test("The new meeting page: translation, session mode, background and documents are set there", { skip, timeout: 90_000 }, async () => {
  await meeting({ meetingLang: "en", targetLang: "zh" }, async ({ gloss, page, at }) => {
    await at.newMeeting.waitFor();
    const config = () => gloss.api("/api/config");
    // Translation: three choices, with the user's language named in the first.
    await page.getByText("语言与翻译", { exact: true }).click();
    const translate = page.getByRole("radiogroup", { name: "翻译" });
    assert.equal(await translate.getByRole("radio", { name: /翻译成中文/ }).getAttribute("aria-checked"), "true");
    await translate.getByRole("radio", { name: /不翻译/ }).click();
    await until(async () => (await config()).translateMode === "off", "the translation choice was not saved");
    await translate.getByRole("radio", { name: /只标难词/ }).click();
    await until(async () => (await config()).translateMode === "gloss", "the gloss choice was not saved");

    // Five modes as cards. An interview turns automatic answers on, business turns them
    // off again; neither touches the translation, and the assistance stays editable.
    const modes = page.getByRole("radiogroup", { name: "这场是什么场景？" });
    assert.equal(await modes.getByRole("radio").count(), 5);
    assert.equal(await modes.getByRole("radio", { name: /通用会议/ }).getAttribute("aria-checked"), "true");
    const auto = page.getByRole("radio", { name: "别人的每个问题都给回答" });
    assert.equal(await auto.getAttribute("aria-checked"), "false");
    const generalBackground = page.getByRole("textbox", { name: /^会议背景/ });
    assert.match(await generalBackground.getAttribute("placeholder"), /角色、参会人和议题.*希望 Gloss 怎么帮你答/);
    await modes.getByRole("radio", { name: /求职面试/ }).click();
    await until(async () => (await config()).scene === "interview", "the mode was not saved");
    await until(async () => (await auto.getAttribute("aria-checked")) === "true", "an interview did not turn automatic answers on");
    await page.getByRole("textbox", { name: /^面试岗位与轮次/ }).waitFor();
    await modes.getByRole("radio", { name: /商务洽谈/ }).click();
    await until(async () => (await config()).scene === "business", "the business mode was not saved");
    await until(async () => (await auto.getAttribute("aria-checked")) === "false", "business did not leave automatic answers to the user");
    assert.equal((await config()).translateMode, "gloss", "a mode never changes the translation");
    await page.getByText(/资料中未写明的价格与承诺/).waitFor();
    assert.match(await page.locator("[data-documents-hint]").innerText(), /报价单与服务条款/);
    await auto.click();
    await until(async () => (await gloss.api("/api/session"))?.qaMode === true, "the assistance could not be changed after choosing a mode");
    const background = page.getByRole("textbox", { name: /^洽谈背景与底线/ });
    await background.fill("我代表 Northline 和 Acme 谈企业版报价。");
    await background.blur();
    await until(async () => (await config()).sceneNote.includes("Northline"), "the background was not saved");

    // Documents: a file is added through the drop zone's picker, listed, and removed.
    await page.getByLabel("上传资料").setInputFiles({
      name: "pricing.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Enterprise tier: 79 dollars per seat per month, 99.9 percent uptime."),
    });
    const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "删除 pricing.txt" }) });
    await row.waitFor({ timeout: 20_000 });
    // Added here, it is for this meeting only, until it is kept for every meeting.
    assert.equal(await row.getAttribute("data-document"), "meeting");
    assert.match(await row.innerText(), /本场/);
    assert.deepEqual((await gloss.api("/api/documents")).map((d) => d.scope), ["meeting"]);
    await row.locator('[data-action="keep-document"]').click();
    await until(async () => (await row.getAttribute("data-document")) === "library", "the document was not kept");
    assert.match(await row.innerText(), /常用/);
    assert.deepEqual((await gloss.api("/api/documents")).map((d) => d.scope), [undefined]);
    await row.getByRole("button", { name: "删除 pricing.txt" }).click();
    await row.waitFor({ state: "detached" });
    assert.equal((await gloss.api("/api/documents")).length, 0);

    // A web page goes in the same way; its visible text is what is kept.
    await page.getByLabel("上传资料").setInputFiles({
      name: "agenda.html",
      mimeType: "text/html",
      buffer: Buffer.from("<html><head><title>Agenda</title><script>alert(1)</script></head><body><h1>Pricing review</h1><p>Seats &amp; uptime</p></body></html>"),
    });
    const agenda = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "删除 agenda.html" }) });
    await agenda.waitFor({ timeout: 20_000 });
    const [html] = await gloss.api("/api/documents");
    assert.match(html.text, /Pricing review[\s\S]*Seats & uptime/);
    assert.doesNotMatch(html.text, /alert/);
    await agenda.getByRole("button", { name: "删除 agenda.html" }).click();
    await agenda.waitFor({ state: "detached" });

    // The meeting in the user's own language: nothing to translate.
    await page.getByRole("combobox", { name: "会议语言" }).selectOption("zh");
    await page.getByText("和你的语言相同，不需要翻译").waitFor();
    assert.ok(await translate.getByRole("radio", { name: /翻译成中文/ }).isDisabled());
  });
});

test("An upgraded setup preserves the mic choice and explicit assistance level; a new account starts with addressed replies", { skip, timeout: 60_000 }, async () => {
  await meeting({}, async ({ page }) => {
    await page.getByRole("radio", { name: "点到我时提醒，并给一句回应", checked: true }).waitFor();
    await page.getByRole("radio", { name: "线上会议" }).click();
    assert.ok(await page.getByRole("switch", { name: "也收我的麦克风" }).isChecked());
  });
  const session = { source: "tab", qaMode: false, utterances: [], screens: [], answers: [] };
  await meeting({ scene: "internal", alertOn: false }, async ({ gloss, page }) => {
    await page.getByRole("radio", { name: "只看字幕和翻译", checked: true }).waitFor();
    const mic = page.getByRole("switch", { name: "也收我的麦克风" });
    assert.equal(await mic.isChecked(), false);
    // An internal meeting from an earlier version reads as a general one.
    assert.equal(await page.getByRole("radio", { name: /通用会议/ }).getAttribute("aria-checked"), "true");
    await page.getByRole("radio", { name: "线下会议" }).click();
    await page.getByRole("radio", { name: "线上会议" }).click();
    assert.equal(await mic.isChecked(), false);
    const all = page.getByRole("radio", { name: "别人的每个问题都给回答" });
    await all.click();
    await until(async () => (await gloss.api("/api/session"))?.qaMode === true, "assistance did not persist");
    await page.reload();
    await all.waitFor();
    assert.ok(await all.isChecked());
  }, { extraFiles: { "session.json": session } });
});

test("The minutes template follows the scene, can be overridden and survives reload", { skip, timeout: 60_000 }, async () => {
  const session = { source: "mic", qaMode: false, utterances: ["The pilot starts Monday.", "Alex owns the test."].map((en, i) =>
    ({ id: "utt_template_" + i, at: Date.now() - 15000 + i * 1000, en, zh: "", status: "final" })), screens: [], answers: [] };
  await meeting({ scene: "interview" }, async ({ gloss, provider, page }) => {
    const open = () => page.locator("header").getByRole("button", { name: "会后整理" }).click();
    await open();
    const template = page.getByRole("combobox", { name: "纪要和邮件模板" });
    assert.equal(await template.inputValue(), "");
    assert.equal(await template.locator("option").count(), 6);
    await page.getByRole("heading", { name: "面试复盘记录" }).waitFor();
    await template.selectOption("business");
    await until(async () => (await gloss.api("/api/session"))?.minutesTemplate === "business", "template did not persist");
    await page.reload();
    await open();
    assert.equal(await template.inputValue(), "business");
    await page.getByRole("heading", { name: "商务洽谈纪要" }).waitFor();
    await page.getByRole("button", { name: "生成商务洽谈纪要" }).click();
    await page.getByRole("button", { name: "重新生成" }).waitFor();
    assert.match(provider.to("/chat/completions").at(-1).body.messages[0].content, /the client's needs and the points both sides agreed on/);
    assert.equal((await gloss.api("/api/config")).scene, "interview");
  }, { extraFiles: { "session.json": session } });
});

test("A minutes template from an earlier version reads as the mode it is now", { skip, timeout: 60_000 }, async () => {
  const session = { source: "mic", qaMode: false, minutesTemplate: "client", screens: [], answers: [], utterances: ["Can we renew at last year's price?", "I will check the price list."].map((en, i) =>
    ({ id: "utt_legacy_" + i, at: Date.now() - 15000 + i * 1000, en, zh: "", status: "final" })) };
  await meeting({ scene: "client" }, async ({ gloss, page }) => {
    assert.equal((await gloss.api("/api/config")).scene, "business");
    await page.locator("header").getByRole("button", { name: "会后整理" }).click();
    assert.equal(await page.getByRole("combobox", { name: "纪要和邮件模板" }).inputValue(), "business");
    await page.getByRole("heading", { name: "商务洽谈纪要" }).waitFor();
  }, { extraFiles: { "session.json": session } });
});

test("Only glossing hard words asks for glosses and never for a translation", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en", targetLang: "zh", translateMode: "gloss" }, async ({ provider, page, at }) => {
    provider.transcribe = (n) => ({ json: { text: `The indemnification clause is onerous, part ${n}.` } });
    await at.startStop.click();
    await at.lines.first().waitFor({ timeout: 30_000 });
    await until(() => provider.to("/chat/completions").length >= 1, "no gloss request was made");
    await at.startStop.click();
    const systems = provider.to("/chat/completions").map((r) => r.body.messages[0].content);
    assert.ok(systems.every((system) => /Output only JSON: \{"words"/.test(system)), "only gloss requests");
    assert.match(await page.locator("section[aria-label='实时转写'] header").innerText(), /只标难词/);
  });
});

test("No translation: the lines stay as they were said", { skip, timeout: 90_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "en", targetLang: "zh", translateMode: "off" }, async ({ provider, page, at }) => {
    provider.transcribe = (n) => ({ json: { text: `We can start the pilot next week, part ${n}.` } });
    await at.startStop.click();
    await until(async () => (await at.lines.count()) >= 2, "lines did not appear", 30_000);
    await at.startStop.click();
    assert.equal(provider.to("/chat/completions").length, 0);
    assert.equal(await page.getByRole("radiogroup", { name: "字幕显示" }).count(), 0);
  });
});

test("Settings keeps basic preferences, advanced controls and help easy to find", { skip, timeout: 60_000 }, async () => {
  await meeting({}, async ({ gloss, page }) => {
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    const nav = dialog.locator("aside");
    await nav.getByRole("button", { name: "语言", exact: true }).waitFor();
    assert.deepEqual(await nav.getByRole("button").allInnerTexts(), ["语言", "我的常用方案", "AI 服务", "保存位置", "隐私", "数据去向", "称呼与提醒", "外观", "高级", "使用帮助"]);

    // AI services: the connected services, then the four jobs; the deep model only on request.
    await nav.getByRole("button", { name: "AI 服务" }).click();
    await dialog.locator('[data-service="openrouter"][data-service-ok="true"]').waitFor();
    assert.deepEqual(await dialog.locator('[data-service="openrouter"] [data-cap]').allInnerTexts(), ["文字", "看图", "听写", "向量"]);
    for (const job of ["stt", "translate", "answer", "screen"]) await dialog.locator(`[data-job="${job}"][data-ready="true"]`).waitFor();
    // Each job says the service and the model it really uses; prices are in the list only.
    const translate = dialog.locator('[data-job="translate"]');
    assert.match(await translate.locator("[data-job-model]").innerText(), /^OpenRouter · google\/gemini-2\.5-flash-lite/);
    assert.ok(!/\$|上下文/.test(await translate.innerText()), await translate.innerText());
    assert.match(await dialog.locator('[data-job="stt"]').innerText(), /当前方式：云端模型/);
    await translate.getByRole("button", { name: "更改翻译用的模型" }).click();
    await translate.getByRole("option").filter({ hasText: "输入 $0.10 · 输出 $0.40 / 百万 token" }).first().waitFor();
    await page.keyboard.press("Escape");
    // The defaults use a stronger model for deep answers; without the tick, the answer model does both.
    const separate = dialog.getByRole("checkbox", { name: /深度思考时用另一个模型/ });
    assert.ok(await separate.isChecked());
    assert.match(await dialog.locator('[data-job="deep"] [data-job-model]').innerText(), /claude-sonnet-5\.5/);
    await separate.uncheck();
    assert.equal(await dialog.locator('[data-job="deep"]').count(), 0);

    // Privacy: three things it needs, each with a way to look again.
    await nav.getByRole("button", { name: "隐私" }).click();
    for (const what of ["语音识别", "翻译和回答", "读屏"]) await dialog.getByRole("button", { name: `检测${what}` }).waitFor();

    // Advanced: every group starts folded.
    await nav.getByRole("button", { name: "高级" }).click();
    const folds = dialog.locator("[data-fold] > button");
    assert.ok((await folds.count()) >= 7);
    for (const state of await folds.evaluateAll((list) => list.map((b) => b.getAttribute("aria-expanded")))) assert.equal(state, "false");
    await dialog.locator("[data-fold='screen'] > button").click();
    await dialog.getByRole("radio", { name: "较大变化" }).click();
    await dialog.locator("[data-fold='endpoints'] > button").click();
    await dialog.getByRole("switch", { name: "下载慢？用国内镜像" }).click();
    assert.equal(await dialog.getByRole("textbox", { name: "镜像地址" }).inputValue(), "https://hf-mirror.com");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const saved = await gloss.api("/api/config");
    assert.equal(saved.hfMirror, "https://hf-mirror.com");
    assert.equal(saved.screenSensitivity, "low");
    assert.equal(saved.roles.deep, undefined);
    assert.equal(saved.resolved.deep.ref, saved.resolved.answer.ref);
  });
});

test("Privacy mode switched on while the browser's recognizer listens: listening stops and never restarts", { skip, timeout: 60_000 }, async () => {
  await meeting({ sttEngine: "browser", checkpoints: false }, async ({ page, at }) => {
    // A recognizer that only counts: the real one would send audio to its maker.
    await page.addInitScript(() => {
      window.__recognizers = [];
      class CountingRecognition {
        constructor() {
          this.starts = 0;
          window.__recognizers.push(this);
        }
        start() {
          this.starts++;
        }
        stop() {
          setTimeout(() => this.onend?.(), 0);
        }
        abort() {
          this.stop();
        }
      }
      window.SpeechRecognition = CountingRecognition;
      window.webkitSpeechRecognition = CountingRecognition;
    });
    await page.reload({ waitUntil: "networkidle" });
    await at.startStop.click();
    await page.locator("header").getByRole("button", { name: "暂停聆听" }).waitFor();
    await until(() => page.evaluate(() => window.__recognizers[0]?.starts === 1), "the recognizer started");

    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("aside").getByRole("button", { name: "隐私" }).click();
    await dialog.getByRole("switch", { name: "本地隐私模式" }).click();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "detached" });

    await page.getByText("隐私模式已开启，请重新开始聆听").waitFor();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor();
    // Whatever the recognizer does next, nothing starts it again.
    await page.evaluate(() => window.__recognizers.forEach((r) => r.onend?.()));
    await page.waitForTimeout(1500);
    assert.deepEqual(await page.evaluate(() => window.__recognizers.map((r) => r.starts)), [1]);
  });
});

test("A dialog opened from More closes with Escape and gives the page back", { skip, timeout: 60_000 }, async () => {
  await meeting({}, async ({ page, at }) => {
    for (const item of ["术语表", "会议记忆"]) {
      await at.more.click();
      await page.getByRole("menuitem", { name: item }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    await page.getByRole("dialog").locator("aside").getByRole("button", { name: "使用帮助" }).click();
    await page.getByRole("button", { name: "查看快捷键" }).click();
    await page.getByRole("dialog", { name: "快捷键" }).getByRole("button", { name: "关闭" }).click();
    await page.getByRole("dialog", { name: "快捷键" }).waitFor({ state: "detached" });
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    // The page takes clicks again.
    assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "");
    await page.locator("header").getByRole("button", { name: "设置" }).click({ timeout: 5000 });
    await page.getByRole("dialog").locator("aside").waitFor();
  });
});

const WITH_A_SCREEN = (meetingId) => {
  const at = Date.now() - 120_000;
  return {
    utterances: [{ id: "utt_narrow_1", at, en: "Here is the plan for the pilot.", zh: "这是试点计划。", status: "final", speaker: "them", lang: "en", tl: "zh" }],
    answers: [{ id: "ans_narrow_1", at: at + 5000, question: "What is the plan?", raw: "- 先试点\n---REPLY---\nWe pilot first.", sources: [], status: "ready", mode: "reply", typed: true }],
    screens: [{ id: "scr_narrow_01", n: 1, at: at + 1000, status: "ready", raw: "", title: "Pilot plan for three regions", summary: "Singapore first, then London and Austin.", points: ["Singapore first"], source: "screen" }],
    checkpoints: [],
    minutes: null,
    speakers: {},
    meetingId,
  };
};

test("After stopping, the bar says Paused; the library has no Start or Share screen", { skip, timeout: 60_000 }, async () => {
  await meeting({ checkpoints: false }, async ({ page }) => {
    const status = page.locator("header [role=status]");
    await page.locator("[data-utterance]").first().waitFor();
    assert.equal(await status.getAttribute("data-status"), "paused");
    assert.match(await status.innerText(), /已暂停/);
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    await page.locator("[data-library]").waitFor();
    for (const name of ["开始聆听", "共享画面"]) assert.equal(await page.locator("header").getByRole("button", { name }).count(), 0, name);
    await page.locator("header").getByRole("radio", { name: "当前会议" }).click();
    assert.equal(await page.locator("header").getByRole("button", { name: "开始聆听" }).count(), 1);
  }, { extraFiles: { "session.json": WITH_A_SCREEN("mtg_paused_001") } });
});

test("A narrow window: privacy mode stays in sight, and opening the answers folds This page to one row", { skip, timeout: 60_000 }, async () => {
  await meeting({ checkpoints: false, privacy: true }, async ({ page }) => {
    const strip = page.locator("[data-page-strip]");
    await strip.waitFor();
    assert.ok(await page.locator("header [data-privacy-badge]").isVisible(), "the privacy badge is visible");
    assert.equal(await strip.getAttribute("data-slim"), null);
    await page.locator('[data-answer-sheet="folded"]').getByRole("button", { name: /^回答 ·/ }).click();
    await page.locator('[data-answer-sheet="open"]').waitFor();
    await until(async () => (await strip.getAttribute("data-slim")) === "true", "This page did not fold");
    const height = (await strip.boundingBox()).height;
    assert.ok(height <= 56, `one row: ${height}px`);
  }, { extraFiles: { "session.json": WITH_A_SCREEN("mtg_narrow_001") }, window: { width: 400, height: 760 } });
});

test("Small details: key endings in the list, whole stats, untruncated language, single-column wording", { skip, timeout: 90_000 }, async () => {
  await meeting({ checkpoints: false }, async ({ page }) => {
    // The new meeting page in one column says where replies appear.
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    assert.doesNotMatch(await page.locator("main, body").first().innerText(), /右侧给出回复建议/);
    assert.match(await page.locator("body").innerText(), /下方的「回答」里给出回复建议/);
    // Each service says which key it holds.
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-section="ai"]').click();
    assert.equal(await dialog.locator('[data-service="openrouter"] [data-key-hint]').innerText(), "密钥 …0000");
  }, { window: { width: 420, height: 760 } });
  await meeting({ checkpoints: false }, async ({ page }) => {
    await page.locator("header").getByRole("button", { name: "Settings" }).click();
    const select = page.getByRole("dialog").getByRole("combobox", { name: "My language" });
    await select.selectOption("zh");
    // Wide enough for "中文 · Simplified Chinese".
    const fits = await select.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.cssText = `font:${getComputedStyle(el).font};position:absolute;visibility:hidden;white-space:nowrap`;
      probe.textContent = el.selectedOptions[0].textContent;
      document.body.append(probe);
      const wide = probe.getBoundingClientRect().width;
      probe.remove();
      // The text, the left padding and room for the arrow.
      return wide + parseFloat(getComputedStyle(el).paddingLeft) + 18 <= el.getBoundingClientRect().width;
    });
    assert.ok(fits, "the chosen language is shown whole");
  }, { window: { width: 1280, height: 800, uiLang: "en" } });
  // An answer's figures do not break apart; a saved meeting's facts never start a line with a dot.
  const at = Date.now() - 60_000;
  const session = {
    utterances: [{ id: "utt_d_1", at, en: "Hello.", status: "final", speaker: "them" }],
    answers: [{ id: "ans_d_1", at: at + 1000, question: "What is the SLA?", raw: "- 99.9%", sources: [], status: "ready", mode: "reply", typed: true, firstTokenMs: 820, usage: { input: 900, output: 40, cached: 0, cost: 0.00021 } }],
    screens: [],
    checkpoints: [],
    minutes: null,
    speakers: {},
    meetingId: "mtg_details_01",
  };
  await meeting({ checkpoints: false }, async ({ page, gloss }) => {
    const stats = page.locator('[data-answer="ans_d_1"] footer .font-mono');
    await stats.waitFor({ state: "attached" });
    assert.equal(await stats.evaluate((el) => getComputedStyle(el).whiteSpace), "nowrap");
    await fetch(`${gloss.url}/api/meetings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "mtg_details_01", session }) });
    await page.locator("header").getByRole("button", { name: "会议库", exact: true }).click();
    const facts = page.locator('[data-library-row="mtg_details_01"] p').nth(1);
    await facts.waitFor();
    for (const item of await facts.locator(":scope > span").allInnerTexts()) assert.doesNotMatch(item, /^\s*·/, item);
  }, { extraFiles: { "session.json": session }, window: { width: 380, height: 700 } });
});

test("Interface size: chosen in Appearance, the whole page zooms, captions keep their own size, nothing overflows", { skip, timeout: 180_000 }, async () => {
  const session = WITH_A_SCREEN("mtg_scale_0001");
  await meeting({ checkpoints: false }, async ({ page }) => {
    const caption = page.locator("[data-utterance] .caption-target").first();
    await caption.waitFor();
    const before = await caption.evaluate((el) => getComputedStyle(el).fontSize);
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-section="look"]').click();
    await dialog.getByRole("radiogroup", { name: "界面大小" }).getByRole("radio", { name: "特大" }).click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).zoom), "1.25");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.uiScale), "125");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("gloss-appearance")).uiScale), 1.25);
    await page.keyboard.press("Escape");
    // The caption's own size is unchanged: the two multiply.
    assert.equal(await caption.evaluate((el) => getComputedStyle(el).fontSize), before);
    // Kept for the next visit, from the first paint.
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).zoom), "1.25");
  }, { extraFiles: { "session.json": session } });

  for (const scale of [0.9, 1, 1.1, 1.25])
    for (const [width, height] of [[1440, 900], [760, 1000]])
      await meeting({ checkpoints: false }, async ({ page }) => {
        await page.evaluate((scale) => {
          const saved = JSON.parse(localStorage.getItem("gloss-appearance") || "{}");
          localStorage.setItem("gloss-appearance", JSON.stringify({ ...saved, uiScale: scale }));
        }, scale);
        await page.reload({ waitUntil: "networkidle" });
        await page.locator("[data-utterance]").first().waitFor();
        const fit = await page.evaluate(() => ({
          wide: document.documentElement.scrollWidth,
          tall: document.documentElement.scrollHeight,
          w: document.documentElement.clientWidth,
          h: document.documentElement.clientHeight,
        }));
        assert.ok(fit.wide <= fit.w, `${scale} at ${width}×${height}: ${fit.wide} > ${fit.w} wide`);
        assert.ok(fit.tall <= fit.h + 1, `${scale} at ${width}×${height}: ${fit.tall} > ${fit.h} tall`);
        // Two columns only where the zoomed page is 860px wide.
        const columns = (await page.locator("[data-answer-sheet]").count()) ? 1 : 2;
        assert.equal(columns, width / scale >= 860 ? 2 : 1, `${scale} at ${width}×${height}`);
      }, { extraFiles: { "session.json": session }, window: { width, height } });
});

test("In English: a French meeting is heard and translated, a question answered, and the meeting saved and replayed", { skip, timeout: 120_000 }, async () => {
  await meeting({ ...CLOUD_MIC, meetingLang: "fr", targetLang: "en" }, async ({ provider, gloss, page }) => {
    provider.transcribe = (n) => ({ json: { text: `On peut lancer le pilote la semaine prochaine, partie ${n}.` } });
    const header = page.locator("header");
    await page.getByRole("heading", { name: "New meeting" }).waitFor();
    await header.getByRole("button", { name: "Start listening" }).click();
    const first = page.locator("[data-utterance]").first();
    await first.waitFor({ timeout: 30_000 });
    await until(async () => /We can start the pilot next week/.test(await first.innerText()), "the translation never appeared");
    assert.match(await first.innerText(), /On peut lancer le pilote/);
    assert.equal(provider.to("/audio/transcriptions")[0].body.language, "fr");
    await header.getByRole("button", { name: "Pause listening" }).click();
    await until(async () => /Paused/.test(await header.locator("[role=status]").innerText()), "the bar does not say Paused");

    await page.getByRole("textbox", { name: "Ask Gloss" }).fill("What is the standard SLA?");
    await page.keyboard.press("Enter");
    await page.locator("[data-answer]").filter({ hasText: "Our standard SLA is 99.9 percent" }).first().waitFor({ timeout: 20_000 });

    await header.getByRole("button", { name: "End meeting" }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByRole("heading", { name: "End this meeting?" }).waitFor();
    await end.locator('[data-action="save-meeting"]').click();
    await page.getByRole("heading", { name: "New meeting" }).waitFor({ timeout: 30_000 });
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting was not saved");
    assert.ok(saved.lines >= 1 && saved.answers === 1, JSON.stringify(saved));

    await header.getByRole("radio", { name: "Library" }).click();
    const row = page.locator(`[data-library-row="${saved.id}"]`);
    await row.waitFor();
    await row.getByRole("button").first().click();
    const replay = page.locator(`[data-replay="${saved.id}"]`);
    await replay.waitFor();
    assert.match(await replay.locator("[data-replay-line]").first().innerText(), /On peut lancer le pilote[\s\S]*We can start the pilot next week/);
    assert.match(await replay.locator("[data-replay-answer]").first().innerText(), /What is the standard SLA\?/);
  }, { window: { width: 1280, height: 800, uiLang: "en" } });
});

/** What does not fit the window: sideways scrolling, anything past its right edge, text under 12px. */
const misfits = () => {
  const width = document.documentElement.clientWidth;
  const found = new Set();
  if (document.documentElement.scrollWidth > width + 1) found.add(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  for (const el of document.querySelectorAll("body *")) {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!box.width || !box.height || style.visibility === "hidden" || el.closest("[aria-hidden=true], .sr-only, [inert]")) continue;
    if (box.right > width + 1) {
      // Inside something that clips or scrolls within the window, it does not stick out.
      let clipped = false;
      for (let parent = el.parentElement; parent && !clipped; parent = parent.parentElement)
        clipped = /(hidden|auto|scroll|clip)/.test(getComputedStyle(parent).overflowX) && parent.getBoundingClientRect().right <= width + 1;
      if (!clipped) found.add(`past the right edge by ${Math.round(box.right - width)}px: ${name(el)}`);
    }
    // Cut short with an ellipsis: only what says it in full on hover may be.
    if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && !el.closest("[title]")) found.add(`cut short: ${name(el)}`);
    // A hint in an empty field that is cut off mid-sentence.
    if (el.matches("input[placeholder]") && !el.value) {
      const canvas = document.createElement("canvas").getContext("2d");
      // The shorthand can read back empty for a field; the parts always do.
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (canvas.measureText(el.placeholder).width > room + 1) found.add(`hint cut off: input "${el.placeholder}"`);
    }
    const text = [...el.childNodes].find((node) => node.nodeType === 3 && node.textContent.trim());
    if (!text) continue;
    if (parseFloat(style.fontSize) < 11.95) found.add(`text ${style.fontSize}: ${name(el)}`);
    // A button or a label broken over two lines reads as two words.
    if (el.matches("button, [role=radio], [role=tab], [role=menuitem], .rounded-full") && text.textContent.trim().length <= 30) {
      const range = document.createRange();
      range.selectNodeContents(text);
      if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) found.add(`broken over two lines: ${name(el)}`);
    }
  }
  return [...found];
};

/** The meeting with a screen, and a question put to the user by name: the busiest line header. */
const withAQuestion = (meetingId) => {
  const session = WITH_A_SCREEN(meetingId);
  const at = session.utterances[0].at + 8000;
  session.utterances.push({ id: "utt_narrow_2", at, en: "Alex, what do you think: could we start with a pilot in Singapore?", zh: "Alex，你怎么看——我们能先在新加坡试点吗？", status: "final", speaker: "them", lang: "en", tl: "zh", isQuestion: true, addressed: true });
  return session;
};

test("Opening Settings at 380px while the saved configuration is loading keeps the dialog open", { skip, timeout: 60_000 }, async () => {
  await meeting({ checkpoints: false }, async ({ page }) => {
    let releaseConfig;
    const gate = new Promise(resolve => { releaseConfig = resolve; });
    await page.route("**/api/config", async route => {
      await gate;
      await route.continue();
    });
    const waiting = page.waitForRequest(r => new URL(r.url()).pathname === "/api/config");
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await waiting;
      await page.locator("header").getByRole("button", { name: "设置", exact: true }).click();
    } finally {
      releaseConfig();
    }
    const settings = page.getByRole("dialog");
    await settings.locator('[data-section="language"]').waitFor({ timeout: 6_000 });
    await settings.locator('[data-section="help"]').click();
    assert.deepEqual(await page.evaluate(misfits), [], "Help at 380px");
  }, { window: { width: 380, height: 700 } });
});

test("At 380 pixels wide, in both languages: nothing runs off the window and no text is under 12px", { skip, timeout: 240_000 }, async () => {
  for (const uiLang of ["zh", "en"]) {
    const tr = (zh, en) => (uiLang === "zh" ? zh : en);
    const fits = async (page, where) => assert.deepEqual(await page.evaluate(misfits), [], `${uiLang} ${where}`);
    const fromMore = async (page, name) => {
      await page.locator("header").getByRole("button", { name: tr("更多", "More") }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    // Before the meeting, and every part of Settings.
    await meeting({ checkpoints: false }, async ({ page }) => {
      await page.getByRole("heading", { name: tr("新会议", "New meeting") }).waitFor();
      await fits(page, "new meeting");
      const settings = page.locator("header").getByRole("button", { name: tr("设置", "Settings") });
      if (await settings.count()) await settings.click();
      else await fromMore(page, new RegExp(`^${tr("设置", "Settings")}`));
      const dialog = page.getByRole("dialog");
      for (const section of ["language", "ai", "library", "privacy", "me", "look", "advanced"]) {
        await dialog.locator(`[data-section="${section}"]`).click();
        await page.waitForTimeout(150);
        // Everything under Advanced unfolded.
        const folded = dialog.locator("[data-fold] > button[aria-expanded=false]");
        if (section === "advanced") while (await folded.count()) await folded.first().click();
        await fits(page, `settings ${section}`);
      }
      // The list of services to add, in two narrow columns.
      await dialog.locator('[data-section="ai"]').click();
      await dialog.getByRole("button", { name: tr("添加服务", "Add a service") }).first().click();
      await dialog.locator('[data-preset="other"]').waitFor();
      await fits(page, "settings, adding a service");
    }, { window: { width: 380, height: 700, uiLang } });
    // During a meeting, with the answers open; the library and a replay.
    const id = `mtg_380_${uiLang}_001`;
    await meeting({ checkpoints: false }, async ({ page, gloss }) => {
      await page.locator("[data-utterance]").first().waitFor();
      await fits(page, "meeting");
      await page.locator('[data-answer-sheet="folded"]').getByRole("button", { name: new RegExp(`^${tr("回答", "Answers")} ·`) }).click();
      await page.locator('[data-answer-sheet="open"]').waitFor();
      await page.waitForTimeout(400);
      await fits(page, "meeting with the answers open");
      await fetch(`${gloss.url}/api/meetings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, session: WITH_A_SCREEN(id) }) });
      await page.locator("header").getByRole("button", { name: tr("会议库", "Meeting library"), exact: true }).click();
      const row = page.locator(`[data-library-row="${id}"]`);
      await row.waitFor();
      await fits(page, "library");
      await row.getByRole("button").first().click();
      await page.locator(`[data-replay="${id}"]`).waitFor();
      await page.waitForTimeout(300);
      await fits(page, "replay");
    }, { extraFiles: { "session.json": withAQuestion(`mtg_380_${uiLang}_live`) }, window: { width: 380, height: 700, uiLang } });
  }
});

test("Small fixes: a screen without points still opens, the brief shows this meeting's, a replay's email names its own languages", { skip, timeout: 120_000 }, async () => {
  // A screen with a summary but no key points can be opened all the same.
  const plain = WITH_A_SCREEN("mtg_small_0001");
  plain.screens[0].points = [];
  plain.brief = { topic: "Pilot in Singapore", participants: "Marc", text: "- Pilot first", at: Date.now() - 60_000, status: "ready" };
  await meeting({ checkpoints: false }, async ({ page }) => {
    const expand = page.locator('[data-page-strip] [data-action="expand-page"]');
    await expand.waitFor();
    assert.equal(await expand.innerText(), "展开");
    await expand.click();
    await page.locator("[data-page-strip] .disclosure[data-open=true]").waitFor({ state: "attached" });
    assert.equal(await expand.getAttribute("aria-expanded"), "true");

    // The brief: what was typed and left is not kept; it shows this meeting's brief each time it opens.
    const openBrief = async () => {
      await page.locator("header").getByRole("button", { name: "更多" }).click();
      await page.getByRole("menuitem", { name: "会前简报" }).click();
      return page.locator("[data-brief]");
    };
    let brief = await openBrief();
    const topic = brief.getByRole("textbox", { name: "会议主题" });
    assert.equal(await topic.inputValue(), "Pilot in Singapore");
    await topic.fill("Something else");
    await page.keyboard.press("Escape");
    await brief.waitFor({ state: "detached" });
    brief = await openBrief();
    assert.equal(await brief.getByRole("textbox", { name: "会议主题" }).inputValue(), "Pilot in Singapore");
    assert.equal(await brief.getByRole("textbox", { name: "参会人" }).inputValue(), "Marc");
  }, { extraFiles: { "session.json": plain }, window: { width: 920, height: 900 } });

  // A meeting held in French and read in English, replayed with today's settings English → Chinese.
  const at = Date.now() - 3_600_000;
  const french = {
    utterances: [{ id: "utt_fr_1", at, en: "Bonjour à tous.", zh: "Hello everyone.", status: "final", speaker: "them", lang: "fr", tl: "en" }],
    answers: [],
    screens: [],
    checkpoints: [],
    minutes: { status: "ready", data: { title: "Point", summary: ["Résumé."], decisions: [], actions: [], open: [], email: { subject: "Suivi", body: "Merci." }, emailTranslation: { subject: "Follow-up", body: "Thank you." } } },
    speakers: {},
    meetingId: "mtg_small_fr01",
  };
  await meeting({ checkpoints: false, meetingLang: "en", targetLang: "zh" }, async ({ page, gloss }) => {
    await fetch(`${gloss.url}/api/meetings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "mtg_small_fr01", session: french }) });
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const row = page.locator('[data-library-row="mtg_small_fr01"]');
    await row.waitFor();
    await row.getByRole("button").first().click();
    await page.locator('[data-replay="mtg_small_fr01"]').waitFor();
    await page.getByRole("tab", { name: /会后整理/ }).click();
    const email = page.getByRole("radiogroup", { name: "邮件语言" });
    await email.waitFor();
    assert.deepEqual(await email.getByRole("radio").allInnerTexts(), ["发送用（法语）", "对照（英语）"]);
  });
});
