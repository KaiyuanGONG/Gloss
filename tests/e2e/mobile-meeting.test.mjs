import assert from "node:assert/strict";
import { listenSafe } from "../fixtures/loopback.mjs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { loadImage } from "@napi-rs/canvas";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, speechWav, startGloss } from "./helpers.mjs";

import { connectInvitePwa, startInvitePwa, webappUrl } from "./invite-pwa.mjs";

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
    locale: "zh-CN", permissions: ["microphone"]
  });
  t.after(async () => {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
  });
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
  const pwa = await startInvitePwa(t);
  const store = openInviteStore(":memory:");
  const budgets = ["15,000", "8,500"];
  const uploaded = [];
  let transcript = 0, answerPrompt = "";
  const app = createInviteGateway({
    store, webappUrl, webOrigins: pwa, upstreamKey: "test-only", upstreamFetch: async (url, init) => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "What do we need for this launch? Clip " + ++transcript + "." });
      const messages = JSON.parse(init.body).messages;
      const content = messages.at(-1).content;
      const prompt = Array.isArray(content) ? content.map(p => p.text ?? "").join("\n") : content;
      if (prompt.includes("两张照片里的预算")) {
        answerPrompt = prompt;
        return stream("第一张是 15,000 美元，第二张是 8,500 美元，登机口是 B31。");
      }
      if (Array.isArray(content)) {
        const jpeg = content.find(part => part.image_url)?.image_url.url;
        assert.match(jpeg, /^data:image\/jpeg;base64,/);
        const photo = await loadImage(Buffer.from(jpeg.split(",")[1], "base64"));
        uploaded.push([photo.width, photo.height]);
        const amount = photo.width > photo.height ? budgets[0] : budgets[1];
        return stream("TITLE: 航线计划\nSUMMARY: 新增晨间航班\n- Gate B31\n- USD " + amount);
      }
      return stream("这次发布需要什么？");
    }
  });
  const server = await listenSafe(app);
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
  const origin = "http://127.0.0.1:" + server.address().port;
  await connectInvitePwa(context, origin, pwa);
  await page.goto(origin + "/v1#invite=" + store.issue().code);
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    await accessible(page.locator("#open-webapp"));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(redemptions, 0);
  await page.locator("#open-webapp").tap();
  const header = page.locator("header").first();
  const start = header.getByRole("button", { name: "开始聆听", exact: true });
  const pause = header.getByRole("button", { name: "暂停聆听", exact: true });
  await start.tap();
  const rows = page.locator("[data-utterance]");
  await rows.nth(1).waitFor({ timeout: 30_000 }).catch(async error => {
    throw new Error("Microphone transcript count " + transcript + ". " + (await page.locator("body").innerText()).slice(-1800), { cause: error });
  });
  await pause.tap();
  for (const [index, [width, height]] of [[360, 240], [240, 360]].entries()) {
    await header.getByLabel(index ? "添加单张图片" : "拍照", { exact: true }).setInputFiles(await meetingPhoto(page, width, height, budgets[index]));
    await page.locator("[data-screen-marker]").nth(index).getByText("航线计划", { exact: false }).first().waitFor();
  }
  assert.deepEqual(uploaded, [[360, 240], [240, 360]]);
  await page.setViewportSize({ width: 390, height: 410 });
  const input = page.getByRole("textbox", { name: "向 Gloss 提问" });
  await input.fill("两张照片里的预算依次是多少，登机口在哪？");
  await input.press("Enter");
  await page.locator("[data-answer]").getByText(/第一张是 15,000 美元/).first().waitFor();
  for (const expected of ["航线计划", "新增晨间航班", "Gate B31", "USD 15,000", "USD 8,500"])
    assert.ok(answerPrompt.includes(expected), "Missing " + expected + " in " + answerPrompt);
  assert.doesNotMatch((await rows.allTextContents()).join(" "), /15,000|8,500/);
  await page.setViewportSize({ width: 390, height: 844 });
  const collapse = page.getByRole("button", { name: /收起回答|收起|Collapse/ }).first();
  if (await collapse.isVisible()) await collapse.tap();
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await fits(page);
    await accessible(start);
    await accessible(header.getByRole("button", { name: "更多", exact: true }));
    await shot(page, "invite-" + viewport.width + "x" + viewport.height);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await start.tap();
  await header.locator('[data-status="live"]').waitFor({ state: "attached" });
  await page.evaluate(() => window.currentMeetingMic.dispatchEvent(new Event("ended")));
  await page.getByText(/麦克风已断开/).first().waitFor();
  assert.equal(await page.evaluate(() => window.currentMeetingMic.readyState), "ended");
  const before = await rows.count();
  await start.tap();
  await rows.nth(before).waitFor({ timeout: 30_000 });
  await context.setOffline(true);
  await page.getByText(/网络已断开，云端听写已暂停/).first().waitFor();
  assert.equal(await page.evaluate(() => window.currentMeetingMic.readyState), "ended");
  const download = page.waitForEvent("download");
  await header.getByRole("button", { name: "更多", exact: true }).tap();
  await page.getByRole("menuitem", { name: "导出 Markdown" }).tap();
  const content = await readFile(await (await download).path(), "utf8");
  for (const expected of ["航线计划", "Gate B31", "第一张是 15,000 美元", "第二张是 8,500 美元", "Clip "])
    assert.ok(content.includes(expected), expected);
  await shot(page, "invite-offline");
  const offlineRows = await rows.count();
  await context.setOffline(false);
  await start.tap();
  await rows.nth(offlineRows).waitFor({ timeout: 30_000 });
  await header.getByRole("button", { name: "结束", exact: true }).tap();
  await page.locator('[data-end-meeting] [data-save-screens]').check();
  await page.locator('[data-end-meeting] [data-action="save-meeting"]').tap();
  await page.getByRole("heading", { name: "新会议", exact: true }).first().waitFor();
  await header.locator('[data-action="toggle-library"]').tap();
  const saved = page.locator("[data-library-row]");
  await saved.waitFor();
  assert.equal(await saved.count(), 1);
  await saved.locator('[data-action="open-meeting"]').tap();
  const replay = page.locator("[data-replay]").filter({ has: page.locator("[data-replay-line]") });
  await replay.locator("[data-replay-line]").first().waitFor();
  const replayText = (await replay.locator("[data-replay-line]").allInnerTexts()).join("\n");
  assert.match(replayText, /What do we need for this launch\?/);
  assert.match(replayText, /Clip 1\./);
  assert.ok(await replay.locator("[data-replay-line]").count() > offlineRows);
  assert.equal(await replay.locator("[data-replay-marker]").count(), 2);
  const pictures = replay.locator("[data-replay-marker] img");
  await pictures.nth(1).waitFor({ state: "attached" });
  const sizesOnDisk = await pictures.evaluateAll(images => Promise.all(images.map(async image => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })));
  assert.deepEqual(sizesOnDisk, uploaded);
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
