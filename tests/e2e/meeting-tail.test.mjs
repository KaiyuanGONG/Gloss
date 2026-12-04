import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);
const first = "The team finished the opening agenda.";
const tail = "The owner will send the final contract tomorrow.";
const settings = { sttEngine: "cloud", meetingLang: "en", targetLang: "en", checkpoints: false, autoMinutes: false };

async function clickSave(page) {
  await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
  await page.locator('[data-action="save-meeting"]').click();
}

async function archive(gloss) {
  const list = await gloss.api("/api/meetings");
  assert.equal(list.length, 1);
  const folder = path.join(gloss.library, list[0].folder);
  return {
    meeting: JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8")),
    transcript: readFileSync(path.join(folder, "transcript.md"), "utf8"),
  };
}

test("Ending a meeting drains its final capture, retries an unavailable segment, then generates minutes", options, async () => {
  const provider = await fakeProvider();
  const start = Date.now() - 150_000;
  const utterances = Array.from({ length: 6 }, (_, i) => ({
    id: `line${i}`, at: start + i * 5000, status: "final", en: `Earlier agenda item ${i}.`,
  }));
  const gloss = await startGloss(provider, { ...settings, autoMinutes: true }, {
    extraFiles: { "session.json": { utterances, answers: [], source: "mic" } },
  });
  const { page, close } = await openApp(browser, gloss.url);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  let count = 0, unavailable = true;
  const failedAudio = new Set();
  await page.route("**/api/transcribe", async (route) => {
    const audio = route.request().postDataJSON().audioBase64;
    count++;
    if (count > 1 && unavailable) {
      // The service stays offline through the end-of-meeting flush. A partial
      // may fail first, then the longer final recording gets its own request.
      failedAudio.add(audio);
      held.resolve();
      await release.promise;
      await route.fulfill({ status: 503, json: { error: "temporarily unavailable" } });
    } else {
      if (count > 1) assert.ok(failedAudio.has(audio), "retry uploads a recording that actually failed");
      const text = count === 1 ? first : tail;
      await route.fulfill({ json: { text, ...(count === 1 ? { cost: 0.012, seconds: 1.3 } : {}) } });
    }
  });
  const minutesCalls = () => provider.to("/chat/completions").filter(r => /minutes of a meeting/.test(JSON.stringify(r.body.messages)));
  try {
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.locator("[data-utterance]").filter({ hasText: first }).waitFor();
    await held.promise;
    const stored = page.waitForResponse(r => r.url().endsWith("/api/meetings") && r.request().postDataJSON()?.checkpointOnly === true);
    await clickSave(page);
    await stored;
    assert.equal(await page.locator('[data-action="save-meeting"]').isDisabled(), true);
    assert.ok((await archive(gloss)).transcript.includes(first));
    assert.equal(minutesCalls().length, 0);
    release.resolve();
    await page.getByRole("button", { name: "重试保存" }).waitFor();
    assert.equal((await gloss.api("/api/meetings")).length, 1);
    assert.equal(minutesCalls().length, 0);
    unavailable = false;
    await page.getByRole("button", { name: "重试保存" }).click();
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    const { meeting, transcript } = await archive(gloss);
    assert.deepEqual(meeting.utterances.slice(-2).map((row) => row.en), [first, tail]);
    assert.equal(meeting.utterances.length, 8);
    assert.ok(transcript.includes(tail));
    await page.waitForFunction(async id => (await (await fetch("/api/meetings/" + id + "/minutes")).json()).state === "ready", meeting.id);
    assert.equal(minutesCalls().length, 1);
    assert.ok(JSON.stringify(minutesCalls()[0].body.messages).includes(tail));
    assert.equal((await archive(gloss)).meeting.minutes.title, "Northline 企业版洽谈");
    assert.ok(meeting.speechUsage.requests >= 2);
    assert.equal(meeting.speechUsage.cost, 0.012);
    assert.equal(meeting.speechUsage.unpriced, meeting.speechUsage.requests - 1);
    assert.ok(meeting.speechUsage.seconds > 1.3);
    assert.equal(await page.locator("[data-utterance]").count(), 0);
  } finally {
    release.resolve();
    await close();
    await gloss.stop();
  }
});

test("Browser speech recognition can send a corrected final sentence after stop()", options, async () => {
  const gloss = await startGloss(await fakeProvider(), { ...settings, sttEngine: "browser" });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    await page.addInitScript(([first, tail]) => {
      const result = (transcript, isFinal) => ({ 0: { transcript }, isFinal });
      window.SpeechRecognition = class {
        start() { this.onresult({ results: [result(first, true)] }); }
        stop() {
          this.onresult({ results: [result(first, true), result("The owner", false)] });
          setTimeout(() => {
            this.onresult({ results: [result(first, true), result(tail, true)] });
            this.onend();
          }, 100);
        }
      };
    }, [first, tail]);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.locator("[data-utterance]").filter({ hasText: first }).waitFor();
    await clickSave(page);
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    const { meeting } = await archive(gloss);
    assert.deepEqual(meeting.utterances.map((u) => u.en), [first, tail]);
  } finally {
    await close();
    await gloss.stop();
  }
});

test("A question-only meeting is saved in one request, and its documents leave with it", options, async () => {
  const gloss = await startGloss(await fakeProvider(), settings);
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const doc = await fetch(gloss.url + "/api/documents", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Meeting notes", text: "The contract is ready.", scope: "meeting" }),
    });
    assert.ok(doc.ok);
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("textbox", { name: "向 Gloss 提问" }).fill("When is the contract due?");
    await page.keyboard.press("Enter");
    await page.locator("[data-answer]").filter({ hasText: "可以这样说" }).waitFor();
    let saves = 0, cleanups = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url() === gloss.url + "/api/meetings") saves++;
      if (req.url().endsWith("/api/documents?scope=meeting")) cleanups++;
    });
    await clickSave(page);
    await page.locator("[data-end-meeting]").waitFor({ state: "detached" });
    const [saved] = await gloss.api("/api/meetings");
    assert.equal(saved.answers, 1);
    // Filed with the meeting by the save itself: no later request that could fail.
    assert.deepEqual(await gloss.api("/api/documents"), []);
    assert.equal(saves, 1);
    assert.equal(cleanups, 0);
  } finally {
    await close();
    await gloss.stop();
  }
});
