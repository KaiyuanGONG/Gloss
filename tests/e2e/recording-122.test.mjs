import test from "node:test";
import assert from "node:assert/strict";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";
import { connectInvitePwa, startInvitePwa, webappUrl } from "./invite-pwa.mjs";

const browser = await launchBrowser(speechWav());
test.after(cleanup);

test("A phone can save, replay and delete the recording if every transcription is empty", {
  skip: !browser && "No browser available", timeout: 90_000,
}, async t => {
  const pwa = await startInvitePwa(t);
  const store = openInviteStore(":memory:");
  let audioRequests = 0, modelRequests = 0;
  const gateway = await listenSafe(createInviteGateway({
    store, webOrigins: pwa, webappUrl, upstreamKey: "test-only",
    upstreamFetch: async url => {
      if (String(url).endsWith("/audio/transcriptions")) {
        audioRequests++;
        return Response.json({ text: "" });
      }
      modelRequests++;
      return Response.json({ error: { message: "No text to summarize" } }, { status: 400 });
    },
  }));
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "zh-CN",
    permissions: ["microphone"], serviceWorkers: "block",
  });
  t.after(async () => {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    store.close();
  });
  await connectInvitePwa(context, "http://127.0.0.1:" + gateway.address().port, pwa);
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.addInitScript(() => localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" })));
  const page = await context.newPage();
  const header = page.locator("header").first();
  await page.goto(pwa + "/#invite=" + store.issue().code, { waitUntil: "networkidle" });
  await header.getByRole("button", { name: "开始聆听" }).tap();
  const deadline = Date.now() + 22_000;
  while (audioRequests < 2 && Date.now() < deadline) await page.waitForTimeout(150);
  assert.ok(audioRequests > 0);
  assert.equal(await page.locator("[data-utterance]").count(), 0);
  await header.getByRole("button", { name: "暂停聆听" }).tap();
  await header.getByRole("button", { name: "开始聆听" }).waitFor();
  await header.getByRole("button", { name: "结束", exact: true }).tap({ timeout: 10_000 });
  const dialog = page.locator("[data-end-meeting]");
  await dialog.getByText(/保存本场录音（约 [\d.]+ (KB|MB)）/).waitFor({ timeout: 10_000 });
  const save = dialog.locator('[data-action="save-meeting"]');
  const keep = dialog.locator("[data-save-audio]");
  assert.ok(!await keep.isChecked());
  assert.ok(await save.isDisabled());
  assert.equal(await dialog.getByText("保存后在后台生成会后整理").count(), 0);
  await keep.check();
  await save.tap();
  await dialog.waitFor({ state: "detached" });
  await header.getByRole("button", { name: "会议库", exact: true }).tap({ timeout: 10_000 });
  const card = page.locator("[data-library-row]").first();
  await card.getByText("有录音").waitFor();
  await card.locator('[data-action="open-meeting"]').tap();
  const replay = page.locator("[data-replay]");
  const bar = replay.locator("[data-replay-audio]");
  await bar.locator('[data-action="play-recording"]').tap();
  await page.waitForFunction(() => {
    const audio = document.querySelector("[data-replay] audio");
    return audio?.src.startsWith("blob:") && audio.currentTime > 0;
  }, null, { timeout: 10_000 });
  await replay.getByRole("button", { name: "这场会议的更多操作" }).tap();
  await page.locator('[data-action="delete-recording"]').tap();
  await page.getByRole("button", { name: "删除录音" }).tap();
  await bar.waitFor({ state: "detached" });
  assert.equal(modelRequests, 0);
});
