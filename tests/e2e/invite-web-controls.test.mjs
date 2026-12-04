import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

function translation(source) {
  return "现场翻译：" + source;
}

async function invitePage(t, viewport, beforeTranslation) {
  const store = openInviteStore(":memory:");
  let clips = 0;
  const app = createInviteGateway({
    store, upstreamKey: "local-fixture",
    upstreamFetch: async (url, request) => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "Meeting line " + ++clips + "." });
      assert.ok(url.endsWith("/chat/completions"));
      const content = JSON.parse(request.body).messages.at(-1).content;
      const source = content.startsWith("{") ? JSON.parse(content).source_text : content;
      assert.equal(typeof source, "string", "the translator must receive the current utterance");
      await beforeTranslation?.(source);
      const delta = JSON.stringify({ choices: [{ delta: { content: translation(source) } }] });
      return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext({ viewport, permissions: ["microphone"] });
  t.after(async () => {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const url = "http://127.0.0.1:" + server.address().port + "/v1#invite=" + store.issue().code;
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return { page, url, clipCount: () => clips };
}

// For the scroll tests only, pace short WAV segments from the test, so a
// delayed translation can land at a known point in a long transcript.
// The gateway, meeting queues, translation stream and UI use production code.
const pacedMicrophone = `
  import { encodeWav } from "./audio-segmenter.mjs";
  export async function prepareMicrophone(onSegment) {
    const clip = encodeWav(new Float32Array(320), 16000);
    return {
      start() { window.sayLines = count => { for (let i = 0; i < count; i++) onSegment(clip, { overlap: 0 }); }; },
      stop() { delete window.sayLines; },
    };
  }
`;

function latestIsInView() {
  const list = document.getElementById("rows");
  const last = list.lastElementChild.getBoundingClientRect();
  const bounds = list.getBoundingClientRect();
  return last.top >= Math.max(0, bounds.top) - 2 && last.bottom <= Math.min(innerHeight, bounds.bottom) + 2;
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test(`Live captions follow, allow reading earlier lines and return to the latest at ${viewport.width}px`, options, async t => {
    const lateTranslation = Promise.withResolvers();
    const earlierTranslation = Promise.withResolvers();
    const { page, url } = await invitePage(t, viewport, source => {
      if (source === "Meeting line 36.") return lateTranslation.promise;
      if (source === "Meeting line 39.") return earlierTranslation.promise;
    });
    try {
      await page.route("**/v1/web/capture.mjs", route => route.fulfill({
        contentType: "text/javascript", body: pacedMicrophone,
      }));
      await page.goto(url);
      await page.locator("#start").click();
      await page.locator("#meeting").waitFor();
      const rows = page.locator("#rows");
      const latest = page.locator("#latest-btn");
      for (let last = 7; last <= 35; last += 7) {
        await page.evaluate(() => window.sayLines(7));
        await rows.getByText(translation("Meeting line " + last + "."), { exact: true }).waitFor();
        await page.waitForFunction(latestIsInView);
      }
      assert.doesNotMatch(await page.locator("#state").innerText(), /等待现场发言/);
      assert.ok(await latest.isHidden());
      await rows.hover();
      await page.mouse.wheel(0, -1800);
      await latest.waitFor();
      const position = await rows.evaluate(list => list.scrollTop);
      assert.ok(!await page.evaluate(latestIsInView));
      await page.evaluate(() => window.sayLines(2));
      await rows.getByText("Meeting line 37.", { exact: true }).waitFor();
      assert.ok(Math.abs(await rows.evaluate(list => list.scrollTop) - position) < 2, "new captions moved the reader");
      lateTranslation.resolve();
      await rows.getByText(translation("Meeting line 37."), { exact: true }).waitFor();
      assert.ok(Math.abs(await rows.evaluate(list => list.scrollTop) - position) < 2, "late translation moved the reader");
      await latest.click();
      await page.waitForFunction(latestIsInView);
      assert.ok(await latest.isHidden());
      await page.evaluate(() => window.sayLines(1));
      await rows.getByText(translation("Meeting line 38."), { exact: true }).waitFor();
      await page.waitForFunction(latestIsInView);

      // When the older translation is ABOVE the reader, preserving scrollTop
      // alone would shift the visible sentence. Measure the sentence itself.
      await page.evaluate(() => window.sayLines(17));
      await page.waitForFunction(() => document.getElementById("rows").childElementCount === 55);
      const anchor = rows.locator("article").nth(43);
      await anchor.evaluate(node => {
        const list = node.parentElement;
        list.scrollTop += node.getBoundingClientRect().top - list.getBoundingClientRect().top + 2;
      });
      await latest.waitFor();
      const before = await anchor.evaluate(node => node.getBoundingClientRect().top);
      earlierTranslation.resolve();
      await rows.getByText(translation("Meeting line 55."), { exact: true }).waitFor();
      const after = await anchor.evaluate(node => node.getBoundingClientRect().top);
      assert.ok(Math.abs(after - before) < 2, "a translation above the reader shifted the visible sentence");
    } finally {
      lateTranslation.resolve();
      earlierTranslation.resolve();
    }
  });
}

test("A paused microphone sends no new speech; continuing and ending while paused exports the same meeting", options, async t => {
  const lateTranslation = Promise.withResolvers();
  let holdTranslations = false;
  const { page, url, clipCount } = await invitePage(t, { width: 1366, height: 768 },
    () => holdTranslations ? lateTranslation.promise : undefined);
  const posts = [];
  page.on("request", r => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname); });
  const speechPosts = () => posts.filter(path => path.endsWith("/audio/transcriptions")).length;
  await page.addInitScript(() => {
    const media = navigator.mediaDevices, get = media.getUserMedia.bind(media);
    window.meetingTracks = [];
    media.getUserMedia = async constraints => {
      const stream = await get(constraints);
      window.meetingTracks.push(...stream.getAudioTracks());
      return stream;
    };
  });
  try {
    await page.goto(url);
    await page.locator("#start").click();
    const rows = page.locator("#rows"), pause = page.locator("#pause-btn");
    await rows.getByText(translation("Meeting line 1."), { exact: true }).waitFor();
    await pause.click();
    await page.waitForFunction(() => {
      const control = document.getElementById("pause-btn");
      return /继续|恢复/.test(control.textContent) && !control.disabled;
    });
    assert.ok(await page.evaluate(() => window.meetingTracks.length > 0 &&
      window.meetingTracks.every(track => track.readyState === "ended" || !track.enabled)));
    // Let any pre-pause tail reach the local service. The WAV keeps playing a
    // voiced stretch every 1.8 s, so a live microphone would submit again.
    await rows.getByText(translation("Meeting line " + clipCount() + "."), { exact: true }).waitFor();
    const atPause = speechPosts();
    await new Promise(resolve => setTimeout(resolve, 2450));
    assert.equal(speechPosts(), atPause);
    assert.match(await page.locator("#state").textContent(), /暂停/);
    holdTranslations = true;
    const nextSpeech = page.waitForRequest(r => r.url().endsWith("/audio/transcriptions"));
    await pause.click();
    await nextSpeech;
    await rows.getByText("Meeting line " + (atPause + 1) + ".", { exact: true }).waitFor();
    await pause.click();
    await page.waitForFunction(() => {
      const control = document.getElementById("pause-btn");
      return /继续|恢复/.test(control.textContent) && !control.disabled;
    });
    await page.locator("#stop").click();
    await page.getByText("正在整理最后一句…", { exact: true }).waitFor();
    const exportButton = page.locator("#export");
    assert.ok(await exportButton.isHidden());
    lateTranslation.resolve();
    await exportButton.waitFor();
    assert.ok(await exportButton.evaluate(button => button.classList.contains("primary")));
    assert.ok(!await page.locator("#again").evaluate(button => button.classList.contains("primary")));
    assert.ok(await pause.isHidden());
    assert.equal(posts.filter(path => path.endsWith("/invites/redeem")).length, 1);
    const ready = page.waitForEvent("download");
    await exportButton.click();
    const file = await ready;
    assert.ok(file.suggestedFilename().endsWith(".txt"));
    const saved = await readFile(await file.path(), "utf8");
    const expected = [];
    for (let i = 1; i <= clipCount(); i++) {
      const source = "Meeting line " + i + ".";
      expected.push(source, translation(source));
    }
    assert.deepEqual(saved.split(/\r?\n/).filter(Boolean).slice(1), expected);
  } finally { lateTranslation.resolve(); }
});
