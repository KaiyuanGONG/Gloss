import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

test("An automatic question never evicts the user's three pending replies", options, async () => {
  const provider = await fakeProvider();
  const automatic = "When should we sign the contract?";
  provider.transcribe = n => ({ json: { text: n === 1 ? automatic : "The next agenda item is ready." } });
  const gloss = await startGloss(provider, {
    sttEngine: "cloud", meetingLang: "en", targetLang: "en", checkpoints: false, autoMinutes: false,
  }, { extraFiles: { "session.json": { utterances: [], answers: [], source: "mic", qaMode: true } } });
  const { page, close } = await openApp(browser, gloss.url);
  const release = Promise.withResolvers();
  const questions = [];
  await page.route("**/api/ask", async route => {
    questions.push(route.request().postDataJSON().question);
    await release.promise;
    await route.fulfill({ contentType: "text/event-stream", body: [
      { type: "delta", delta: "---REPLY---\nI will check.\n---NOTES---\n- 查看原文。" },
      { type: "done", model: "test-model", totalMs: 1 },
    ].map(packet => "data: " + JSON.stringify(packet) + "\n\n").join("") }).catch(() => {});
  });
  try {
    for (const text of ["First question", "Second question", "Third question"]) {
      await page.getByRole("textbox", { name: "向 Gloss 提问" }).fill(text);
      await page.keyboard.press("Enter");
    }
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.locator("[data-utterance]").filter({ hasText: automatic }).waitFor();
    // The next line is delivered after the automatic reply timer has fired.
    await page.locator("[data-utterance]").filter({ hasText: "next agenda item" }).waitFor();
    release.resolve();
    for (const text of ["First question", "Second question", "Third question"]) {
      await page.locator("[data-answer]").filter({ hasText: text }).getByText("可以这样说").waitFor();
    }
    assert.deepEqual(questions, ["First question", "Second question", "Third question"]);
  } finally {
    release.resolve();
    await close();
    await gloss.stop();
  }
});

test("Enabling on-device mode ends an already running browser recognizer", options, async () => {
  const gloss = await startGloss(await fakeProvider(), {
    sttEngine: "browser", meetingLang: "en", targetLang: "en", checkpoints: false, autoMinutes: false,
  });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    await page.addInitScript(() => {
      window.speechEvents = [];
      window.SpeechRecognition = class {
        start() { window.speechEvents.push("start"); }
        abort() { window.speechEvents.push("abort"); this.onend?.(); }
      };
    });
    await page.reload({ waitUntil: "networkidle" });
    const header = page.locator("header");
    await header.getByRole("button", { name: "开始聆听" }).click();
    await header.getByRole("button", { name: "停止聆听" }).waitFor();
    await header.getByRole("button", { name: "设置" }).click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: "隐私", exact: true }).click();
    await settings.getByRole("switch", { name: "本地隐私模式" }).click();
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await header.getByRole("button", { name: "开始聆听" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.speechEvents), ["start", "abort"]);
  } finally {
    await close();
    await gloss.stop();
  }
});
