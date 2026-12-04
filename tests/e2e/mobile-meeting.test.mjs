import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "No browser available", timeout: 95_000 };
test.after(cleanup);
const portrait = [[360, 800], [390, 844], [430, 932]];
const sizes = portrait.flatMap(([width, height]) => [{ width, height }, { width: height, height: width }]);
const shot = async (page, name) => {
  const folder = process.env.GLOSS_MOBILE_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, name + ".png"), animations: "disabled" });
};
async function phone(t, viewport) {
  const context = await browser.newContext({
    viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 1.5,
    locale: "zh-CN", permissions: ["microphone"], serviceWorkers: "block"
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(13_000);
  return { context, page };
}
async function fits(page) {
  assert.equal(await page.evaluate(() => navigator.maxTouchPoints > 0 &&
    document.documentElement.scrollWidth <= innerWidth + 1 &&
    Math.abs(innerWidth - visualViewport.width) < 2), true, "touch viewport fits without horizontal scrolling or shrinking");
}
async function closeSheet(dialog) {
  // The dialog moves while its entry animation plays. Touch the same close
  // button a user sees, and wait for the sheet to leave before tapping behind it.
  await dialog.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
  });
  await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  await dialog.waitFor({ state: "detached" });
}
async function accessible(button) {
  await button.tap({ trial: true });
  const hit = await button.evaluate(el => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const target = document.elementFromPoint(x, y);
    return {
      ok: x >= 0 && x < innerWidth && y >= 0 && y < innerHeight && el.contains(target),
      viewport: [innerWidth, innerHeight], center: [x, y], target: target?.outerHTML.slice(0, 200)
    };
  });
  assert.ok(hit.ok, (await button.getAttribute("aria-label") || await button.textContent()) + " " + JSON.stringify(hit));
}
function stream(text) {
  const packet = JSON.stringify({ choices: [{ delta: { content: text } }] });
  return new Response("data: " + packet + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

async function meetingPhoto(page, width, height, budget = "") {
  const raw = await page.evaluate(([w, h, budget]) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ink = canvas.getContext("2d");
    ink.fillStyle = "#fff";
    ink.fillRect(0, 0, w, h);
    ink.fillStyle = "#333";
    ink.font = "30px sans-serif";
    ink.fillText("Gate B31", 20, 60);
    if (budget) ink.fillText("USD " + budget, 20, 110);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, [width, height, budget]);
  return { name: "gate.jpg", mimeType: "image/jpeg", buffer: Buffer.from(raw, "base64") };
}

test("A phone invitation works in six touch viewports and preserves the same meeting across microphone loss and offline export", options, async t => {
  const store = openInviteStore(":memory:");
  const budgets = ["15,000", "8,500"];
  let transcript = 0, answerPrompt = "", photoNumber = 0;
  const app = createInviteGateway({
    store, upstreamKey: "test-only", upstreamFetch: async (url, init) => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "What do we need for this launch? Clip " + ++transcript + "." });
      const content = JSON.parse(init.body).messages.at(-1).content;
      if (Array.isArray(content)) {
        assert.ok(content.some(part => part.image_url?.url.startsWith("data:image/jpeg;base64,")));
        const amount = budgets[photoNumber++];
        return stream("TITLE: 航线计划\nPOINTS:\n- 新增晨间航班\nTEXT:\nGate B31\nUSD " + amount);
      }
      if (content.includes("Question:\n")) {
        answerPrompt = content;
        return stream("第一张是 15,000 美元，第二张是 8,500 美元，登机口是 B31。");
      }
      return stream("这次发布需要什么？");
    }
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close(); });
  const { context, page } = await phone(t, { width: 390, height: 844 });
  let redemptions = 0;
  page.on("request", r => { if (r.url().endsWith("/invites/redeem")) redemptions++; });
  await context.addInitScript(() => {
    window.createImageBitmap = undefined;
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const source = await open(constraints);
      window.currentMeetingMic = source.getAudioTracks()[0];
      return source;
    };
  });
  // Only the optional decoder fails. The AudioWorklet, mic track, gateway and
  // transcript continue via the normal production path and a synthetic upstream.
  await context.route("**/asr-preview/draft-worker.js", route => route.fulfill({
    contentType: "text/javascript",
    body: "onmessage = ({ data }) => { if (data.action === 'load') postMessage({event:'load', result:false}); }"
  }));
  await page.goto("http://127.0.0.1:" + server.address().port + "/v1#invite=" + store.issue().code);
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    await accessible(page.locator("#start"));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#start").tap();
  await page.locator("#rows").getByText("这次发布需要什么？").first().waitFor();
  await page.getByText("英语即时草稿暂不可用，正式听写继续。", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll("#rows article").length >= 2);
  await page.locator("#pause-btn").tap();
  await page.locator("#state").filter({ hasText: "麦克风已暂停" }).waitFor();
  for (const [index, [width, height]] of [[360, 240], [240, 360]].entries()) {
    const file = await meetingPhoto(page, width, height, budgets[index]);
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#photo-btn").tap();
    await (await chooser).setFiles(file);
    const picture = page.locator(".photo-row img").last();
    await page.waitForFunction(([w, h]) => {
      const last = [...document.querySelectorAll(".photo-row img")].at(-1);
      return last?.naturalWidth === w && last?.naturalHeight === h;
    }, [width, height]);
    await picture.locator("..").getByText("航线计划", { exact: true }).waitFor();
  }
  // Reduce the space available for the composer, as with a visible keyboard.
  await page.setViewportSize({ width: 390, height: 410 });
  await page.locator("#question").fill("两张照片里的预算依次是多少，登机口在哪？");
  await fits(page);
  await page.getByRole("button", { name: "提问", exact: true }).tap();
  await page.locator("#answer").getByText("第一张是 15,000 美元，第二张是 8,500 美元，登机口是 B31。").waitFor();
  for (const expected of ["航线计划", "新增晨间航班", "Gate B31", "USD 15,000", "USD 8,500"])
    assert.ok(answerPrompt.includes(expected));
  const spoken = await page.locator("#rows article:not(.photo-row)").allTextContents();
  assert.doesNotMatch(spoken.join(" "), /15,000|8,500/);
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    for (const selector of ["#pause-btn", "#photo-btn", "#stop", "#question", "#ask-form button"]) await accessible(page.locator(selector));
    await page.locator("#meeting-title").scrollIntoViewIfNeeded();
    await shot(page, "invite-" + viewport.width + "x" + viewport.height);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#pause-btn").tap();
  await page.locator("#state").filter({ hasText: "正在听麦克风" }).waitFor();
  await page.evaluate(() => window.currentMeetingMic.dispatchEvent(new Event("ended")));
  await page.locator("#state").filter({ hasText: "麦克风已断开" }).waitFor();
  const before = transcript;
  await page.locator("#pause-btn").tap();
  await page.locator("#rows").getByText("What do we need for this launch? Clip " + (before + 1) + ".", { exact: true }).waitFor();
  await context.setOffline(true);
  await page.locator("#network-status").filter({ hasText: "网络已断开" }).waitFor();
  assert.equal(await page.locator("#pause-btn").isEnabled(), false);
  assert.equal(await page.evaluate(() => window.currentMeetingMic.readyState), "ended");
  const download = page.waitForEvent("download");
  await page.locator("#export").tap();
  const content = await readFile(await (await download).path(), "utf8");
  for (const expected of ["航线计划", "Gate B31", "第一张是 15,000 美元", "第二张是 8,500 美元", "Clip 1."])
    assert.ok(content.includes(expected));
  await shot(page, "invite-offline");
  await context.setOffline(false);
  await page.locator("#pause-btn").tap();
  await page.locator("#state").filter({ hasText: "正在听麦克风" }).waitFor();
  await page.locator("#stop").tap();
  await page.locator("#state").filter({ hasText: "会议已结束" }).waitFor();
  assert.equal(redemptions, 1);
});

test("The full WebApp exposes meeting, answer and settings controls in six touch viewports", options, async t => {
  const provider = await fakeProvider();
  provider.transcribe = () => ({ json: { text: "我们周一复核预算。" } });
  const gloss = await startGloss(provider, { sttEngine: "cloud", checkpoints: false, meetingLang: "zh", targetLang: "zh", screenMode: "image" });
  t.after(() => gloss.stop());
  const { page } = await phone(t, { width: 390, height: 844 });
  await page.goto(gloss.url);
  const header = page.locator("header").first();
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    for (const name of ["开始聆听", "设置", "更多"]) await accessible(header.getByRole("button", { name, exact: true }));
    await page.getByRole("heading", { name: "新会议", exact: true }).first().waitFor();
    await shot(page, "full-" + viewport.width + "x" + viewport.height);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  const settings = header.getByRole("button", { name: "设置", exact: true });
  await settings.tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "语言", exact: true }).waitFor();
  await fits(page);
  await closeSheet(dialog);
  await header.getByRole("button", { name: "更多", exact: true }).tap();
  await page.getByRole("menuitem", { name: /资料库/ }).tap();
  await dialog.getByText("资料库", { exact: true }).first().waitFor();
  await fits(page);
  await closeSheet(dialog);
  await header.getByRole("button", { name: "开始聆听", exact: true }).tap();
  await page.locator("[data-utterance]").first().waitFor({ timeout: 25_000 });
  const capture = page.waitForResponse(r => r.url().endsWith("/api/screens") && r.request().method() === "POST");
  await header.getByLabel("添加单张图片").setInputFiles(await meetingPhoto(page, 240, 360));
  assert.ok((await capture).ok());
  await page.locator("[data-screen-marker]").first().waitFor();
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    for (const name of ["暂停聆听", "结束", "会后整理", "更多", "设置"])
      await accessible(header.getByRole("button", { name, exact: true }));
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await shot(page, "full-mobile-live");
  await page.getByRole("button", { name: /^回答\s*·/ }).tap();
  await page.getByRole("button", { name: /收起回答|收起|Collapse/ }).first().tap();
  await header.getByRole("button", { name: "结束", exact: true }).tap();
  await page.locator('[data-end-meeting] [data-action="save-meeting"]').tap();
  await page.getByRole("heading", { name: "新会议", exact: true }).first().waitFor({ timeout: 25_000 });
  await header.locator('[data-action="toggle-library"]').tap();
  const saved = page.locator("[data-library-row]");
  await saved.waitFor();
  assert.equal(await saved.count(), 1);
  const id = await saved.getAttribute("data-library-row");
  await saved.locator('[data-action="open-meeting"]').tap();
  const replay = page.locator('[data-replay="' + id + '"]');
  await replay.locator("[data-replay-line]").filter({ hasText: "我们周一复核预算。" }).first().waitFor();
  await fits(page);
  await shot(page, "full-mobile-saved");
});
