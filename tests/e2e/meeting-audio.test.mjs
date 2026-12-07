// The meeting's own recording, through a real browser: recorded beside
// transcription while listening (the paused stretch left out), offered with
// its size when the meeting ends, kept only when ticked, played line by line
// in the replay, and deleted from this browser either way once the meeting is
// cleared. The microphone plays a generated WAV; models are a fake provider.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";
import { connectInvitePwa, startInvitePwa, webappUrl } from "./invite-pwa.mjs";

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

/** What this browser still holds of meeting recordings: [chunks, takes]. */
const temporary = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const request = indexedDB.open("gloss-recordings");
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains("chunks")) { db.close(); resolve([0, 0]); return; }
    const tx = db.transaction(["chunks", "takes"]);
    const chunks = tx.objectStore("chunks").count(), takes = tx.objectStore("takes").count();
    tx.oncomplete = () => { db.close(); resolve([chunks.result, takes.result]); };
  };
}));

test("A paused meeting records one file, keeps it only when ticked, and the replay plays each line", { skip, timeout: 180_000 }, async () => {
  const provider = await fakeProvider();
  provider.transcribe = (n) => ({ json: { text: `We can start the pilot next week, part ${n}.` } });
  const gloss = await startGloss(provider, { sttEngine: "cloud", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "en" });
  const { page, close } = await openApp(browser, gloss.url);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const startStop = page.locator("header").getByRole("button", { name: /^(开始聆听|暂停聆听)$/ });
    const lines = page.locator("[data-utterance]");
    // Listen, pause for a moment, listen again: two stretches of one recording.
    await startStop.click();
    await until(async () => (await lines.count()) >= 2, "no lines while listening", 40_000);
    await page.waitForTimeout(1500);
    await startStop.click();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 30_000 });
    const before = await lines.count();
    await page.waitForTimeout(2500);
    await startStop.click();
    await until(async () => (await lines.count()) >= before + 2, "no lines after resuming", 40_000);
    await page.waitForTimeout(1500);
    await startStop.click();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 30_000 });
    const [chunks] = await temporary(page);
    assert.ok(chunks >= 1, "the recording is kept in this browser while the meeting is open");

    // Offered with its size; not kept unless ticked (the default).
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/保存本场录音（约 [\d.]+ (KB|MB)）/).waitFor();
    const keep = end.locator("[data-save-audio]");
    assert.equal(await keep.isChecked(), false);
    await keep.check();
    await end.locator("[data-remember]").check();
    await end.locator('[data-action="save-meeting"]').click();
    await end.waitFor({ state: "detached", timeout: 60_000 });
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 && meetings[0].audioSec ? meetings : null;
    }, "the meeting was not saved with its recording", 30_000);
    assert.equal((await gloss.api("/api/config")).saveAudio, true, "remembered");
    await until(async () => (await temporary(page)).every((n) => n === 0), "the temporary recording was not deleted after saving");

    // In the meeting's folder: one WebM file (EBML header) and the timeline of both stretches.
    const folder = path.join(gloss.library, saved.folder);
    assert.ok(readdirSync(folder).includes("audio.webm"), readdirSync(folder).join(", "));
    assert.deepEqual([...readFileSync(path.join(folder, "audio.webm")).subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
    const meeting = JSON.parse(readFileSync(path.join(folder, "meeting.json"), "utf8"));
    assert.match(meeting.audio.mime, /^audio\/webm/);
    assert.equal(meeting.audio.files.length, 1);
    assert.equal(meeting.audio.segments.length, 2, JSON.stringify(meeting.audio.segments));
    const [first, second] = meeting.audio.segments;
    assert.ok(second.fromAt - first.toAt >= 2000, "the pause is not in the recording");
    assert.ok(meeting.audio.durationSec > 3 && meeting.audio.durationSec < 60, String(meeting.audio.durationSec));
    assert.ok(meeting.utterances.every((u) => Number.isFinite(u.spokenAt) && u.spokenAt < u.at), "every line knows where it starts");

    // The replay: a bar under the transcript and "listen" beside the lines.
    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const row = page.locator(`[data-library-row="${saved.id}"]`);
    await row.getByText("有录音").waitFor();
    // The player asks for the file as the replay opens (its length and first seconds).
    const streamed = page.waitForResponse((r) => r.url().includes(`/api/meetings/${saved.id}/audio/audio.webm`));
    await row.locator('[data-action="open-meeting"]').click();
    const replay = page.locator(`[data-replay="${saved.id}"]`);
    const bar = replay.locator("[data-replay-audio]");
    await bar.waitFor();
    assert.match(await bar.locator("[data-audio-total]").innerText(), /^\d+:\d\d$/);
    const listen = replay.locator('[data-action="listen-line"]');
    assert.ok((await listen.count()) >= 2);
    assert.equal((await streamed).status(), 206, "the local server answers Range requests");
    // A line after the pause: playing starts just before it, past the first stretch.
    const target = meeting.utterances.findIndex((u) => u.spokenAt >= second.fromAt);
    assert.ok(target > 0, "a line was said after the pause");
    await replay.locator(`[data-replay-line="${target}"] [data-action="listen-line"]`).click();
    const expected = (first.toAt - first.fromAt) / 1000 + Math.max(0, meeting.utterances[target].spokenAt - second.fromAt) / 1000 - 0.25;
    const audio = replay.locator("audio");
    const started = await until(async () => {
      const state = await audio.evaluate((el) => ({ time: el.currentTime, paused: el.paused }));
      return state.time > 0 ? state : null;
    }, "the recording did not start at the line");
    assert.ok(Math.abs(started.time - expected) < 1.5, `started at ${started.time}, expected about ${expected}`);
    // The line being heard shows a pause icon, which pauses the recording; its play icon then resumes it.
    const sounding = replay.locator('[data-action="listen-line"][data-sounding]');
    await sounding.waitFor();
    assert.equal(await sounding.count(), 1, "only the line being heard shows the pause icon");
    assert.equal(await sounding.getAttribute("aria-label"), "暂停录音");
    await sounding.click();
    await until(async () => (await audio.evaluate((el) => el.paused)) || null, "the line's icon did not pause the recording");
    await sounding.waitFor({ state: "detached" });
    const resumeAt = await audio.evaluate((el) => el.currentTime);
    const current = replay.locator('[data-replay-line][data-playing] [data-action="listen-line"]');
    assert.equal(await current.getAttribute("aria-label"), "继续播放录音");
    await current.click();
    await until(async () => (await audio.evaluate((el, at) => !el.paused && el.currentTime >= at, resumeAt)) || null,
      "the line's icon did not resume where the recording paused");
    await replay.locator(`[data-replay-line][data-playing]`).first().waitFor();
    await bar.getByRole("radio", { name: "1.5x" }).click();
    assert.equal(await audio.evaluate((el) => el.playbackRate), 1.5);
    await bar.getByRole("button", { name: /^(暂停录音|播放录音)$/ }).click();

    // Deleting only the recording: the meeting stays, the bar goes.
    await replay.getByRole("button", { name: "这场会议的更多操作" }).click();
    await page.locator('[data-action="delete-recording"]').click();
    await page.getByRole("button", { name: "删除录音" }).click();
    await bar.waitFor({ state: "detached" });
    assert.equal(existsSync(path.join(folder, "audio.webm")), false);
    assert.equal(await replay.locator("[data-replay-line]").count(), meeting.utterances.length);
    assert.deepEqual(errors, []);
  } finally {
    await close();
    await gloss.stop();
  }
});

test("Unticked, the recording is not saved and is deleted from this browser", { skip, timeout: 120_000 }, async () => {
  const provider = await fakeProvider();
  provider.transcribe = (n) => ({ json: { text: `Budget line ${n}.` } });
  const gloss = await startGloss(provider, { sttEngine: "cloud", checkpoints: false, autoMinutes: false, meetingLang: "en", targetLang: "en" });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const startStop = page.locator("header").getByRole("button", { name: /^(开始聆听|暂停聆听)$/ });
    await startStop.click();
    await until(async () => (await page.locator("[data-utterance]").count()) >= 1, "no lines while listening", 40_000);
    await page.waitForTimeout(5500);
    // Ending while still listening: the dialog stops it and offers what was recorded.
    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/保存本场录音（约 [\d.]+ (KB|MB)）/).waitFor();
    assert.equal(await end.locator("[data-save-audio]").isChecked(), false);
    await end.locator('[data-action="save-meeting"]').click();
    await end.waitFor({ state: "detached", timeout: 60_000 });
    const [saved] = await until(async () => {
      const meetings = await gloss.api("/api/meetings");
      return meetings.length === 1 ? meetings : null;
    }, "the meeting was not saved");
    assert.equal(saved.audioSec, undefined);
    assert.equal(readdirSync(path.join(gloss.library, saved.folder)).some((name) => name.startsWith("audio")), false);
    assert.equal((await gloss.api("/api/config")).saveAudio, false);
    await until(async () => (await temporary(page)).every((n) => n === 0), "the temporary recording was not deleted");
  } finally {
    await close();
    await gloss.stop();
  }
});

test("Web App (PWA): saves the recording in IndexedDB, plays from a Blob URL in replay, and deletes it", { skip, timeout: 120_000 }, async (t) => {
  const pwa = await startInvitePwa(t);
  const store = openInviteStore(":memory:");
  const upstream = await fakeProvider();
  upstream.transcribe = (n) => ({ json: { text: `PWA audio check line ${n}.` } });
  const issued = store.issue("PWA audio replay");
  const app = createInviteGateway({
    store,
    webappUrl,
    webOrigins: pwa,
    upstreamKey: "operator-test-key",
    upstreamFetch: (url, options) => {
      const route = new URL(url).pathname.replace(/^\/api\/v1/, "");
      return fetch(upstream.url + route, options);
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const gatewayOrigin = "http://127.0.0.1:" + server.address().port;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    permissions: ["microphone"],
  });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ theme: "light", uiLang: "zh" }));
  });
  await connectInvitePwa(context, gatewayOrigin, pwa);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`${pwa}/#invite=${issued.code}`, { waitUntil: "networkidle" });
    const startStop = page.locator("header").getByRole("button", { name: /^(开始聆听|暂停聆听)$/ });
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 30_000 });
    await startStop.click();
    const lines = page.locator("[data-utterance]");
    await until(async () => (await lines.count()) >= 1, "no lines while listening in PWA", 40_000);
    await page.waitForTimeout(2000);
    await startStop.click();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).waitFor({ timeout: 30_000 });
    const [chunks] = await temporary(page);
    assert.ok(chunks >= 1, "the recording is kept temporarily in IndexedDB");

    await page.locator("header").getByRole("button", { name: "结束", exact: true }).click();
    const end = page.locator("[data-end-meeting]");
    await end.getByText(/保存本场录音（约 [\d.]+ (KB|MB)）/).waitFor();
    await end.getByRole("checkbox", { name: "保存后在后台生成会后整理" }).uncheck();
    await end.locator("[data-save-audio]").check();
    await end.locator('[data-action="save-meeting"]').click();
    await end.waitFor({ state: "detached", timeout: 60_000 });
    await until(async () => (await temporary(page)).every((n) => n === 0), "the temporary recording was not deleted in PWA");

    await page.locator("header").getByRole("radio", { name: "会议库" }).click();
    const row = page.locator("[data-library-row]").first();
    await row.getByText("有录音").waitFor();
    await row.locator('[data-action="open-meeting"]').click();
    const replay = page.locator("[data-replay]");
    const bar = replay.locator("[data-replay-audio]");
    await bar.waitFor();
    await replay.locator('[data-action="listen-line"]').first().click();
    const audio = replay.locator("audio");
    await until(async () => await audio.evaluate((el) => el.src.startsWith("blob:") && el.currentTime > 0), "the PWA blob recording did not start playing");

    await replay.getByRole("button", { name: "这场会议的更多操作" }).click();
    await page.locator('[data-action="delete-recording"]').click();
    await page.getByRole("button", { name: "删除录音" }).click();
    await bar.waitFor({ state: "detached" });
    assert.ok((await replay.locator("[data-replay-line]").count()) >= 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
  }
});
