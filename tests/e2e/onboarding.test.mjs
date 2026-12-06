// The first start: the guide appears once on a fresh data folder, the tour
// runs on the built-in example meeting without a single model request, and
// The same meeting guide is available read-only under Settings → Help.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInviteGateway, defaultInviteModels } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeOpenAI, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const skip = browser ? false : "no browser could be started";
test.after(cleanup);

const FRESH = { providers: [], onboarded: false };
const tour = (page) => ({
  popover: page.locator(".driver-popover.gloss-tour"),
  title: page.locator(".driver-popover.gloss-tour .driver-popover-title"),
  next: page.locator(".driver-popover.gloss-tour .driver-popover-next-btn"),
  skip: page.locator(".driver-popover.gloss-tour .gloss-tour-skip"),
});
/** Waits until the tour's popover has this title. */
async function stop(page, title) {
  await page.locator(".driver-popover.gloss-tour .driver-popover-title", { hasText: title }).waitFor({ timeout: 10_000 });
}

async function enableStarPrompt(page) {
  const enable = () => { window.__GLOSS_SHOW_GITHUB__ = true; };
  await page.addInitScript(enable);
  await page.evaluate(enable);
}

async function startExampleTour(page, title = "从这里开始") {
  await page.locator('[data-action="welcome-next"]').click();
  await page.locator('[data-action="see-example"]').click();
  await stop(page, title);
}

async function goToLastTourStep(page, next = "下一步", done = "完成") {
  const at = tour(page);
  const progress = at.popover.locator(".driver-popover-progress-text");
  const total = Number((await progress.innerText()).split("/")[1]);
  assert.ok(total > 1);
  for (let step = 2; step <= total; step++) {
    await at.popover.getByRole("button", { name: next, exact: true }).click();
    await at.popover.getByText(`${step} / ${total}`, { exact: true }).waitFor();
  }
  assert.equal(await at.next.innerText(), done);
  assert.ok(await at.next.isEnabled());
}

function waitForOnboardingSave(page) {
  return page.waitForResponse(response => response.url().endsWith("/api/config")
    && response.request().method() === "PUT" && response.request().postDataJSON().onboarded === true);
}

test("A fresh data folder opens on the guide; the tour of the example asks no model for anything", { skip, timeout: 120_000 }, async () => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, FRESH, { key: false });
  const app = await openApp(browser, gloss.url);
  const { page } = app;
  const at = tour(page);
  try {
    // Step 1: the languages, saved as they are chosen.
    const guide = page.locator("[data-welcome]");
    await guide.waitFor();
    assert.equal(await guide.getAttribute("data-welcome"), "1");
    await guide.getByRole("button", { name: "Switch to English" }).click();
    await guide.getByRole("heading", { name: "Welcome to Gloss" }).waitFor();
    await guide.getByRole("button", { name: "切换到中文" }).click();
    await guide.getByRole("combobox", { name: "常开会的语言" }).selectOption("fr");
    await guide.locator('[data-action="welcome-next"]').click();
    // Step 2: connecting a service, or looking at the example first.
    await page.locator('[data-welcome="2"] [data-add-service="1"]').waitFor();
    assert.equal((await gloss.api("/api/config")).meetingLang, "fr");
    // Looking at the example first goes straight to it; meetings are saved in the default place.
    await page.locator('[data-action="see-example"]').click();
    await guide.waitFor({ state: "detached" });
    assert.equal((await gloss.api("/api/library")).dir, gloss.library);

    // The tour: the whole example is there from the first stop, so a quick
    // click never lands on an empty part; no banner asks for a service meanwhile.
    await stop(page, "从这里开始");
    await page.locator("[data-sample]").waitFor();
    assert.equal(await page.locator("[data-utterance]").count(), 8, "the example is shown whole at once");
    assert.equal(await page.locator('[data-action="add-first-service"]').count(), 0, "no service banner during the tour");
    assert.match(await at.popover.innerText(), /1 \/ 5/);
    await at.next.click();
    await stop(page, "字幕");
    await at.next.click();
    await stop(page, "回答");
    assert.ok((await page.locator("[data-answer]").count()) >= 1, "the highlighted answers are there");
    await at.next.click();
    await stop(page, "共享画面");
    assert.ok((await page.locator("[data-screen-marker]").count()) >= 1);
    await at.next.click();
    await stop(page, "结束并保存");
    assert.equal(await at.skip.count(), 0, "the last stop only has Done");
    assert.equal(await at.next.innerText(), "完成");
    await at.next.click();
    await at.popover.waitFor({ state: "detached" });

    // The example is gone, was never saved, and nothing was asked of a model.
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    assert.equal(await page.locator("[data-utterance]").count(), 0);
    assert.equal(await page.locator("[data-sample]").count(), 0);
    await page.waitForTimeout(1200);
    const session = await gloss.api("/api/session");
    assert.equal(session?.utterances?.length ?? 0, 0, "the example is not written to the session");
    assert.deepEqual(await gloss.api("/api/meetings"), []);
    assert.deepEqual(provider.requests.map((r) => r.route), [], "no request to the model provider");
    assert.equal((await gloss.api("/api/config")).onboarded, true);

    // It does not come back by itself.
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    assert.equal(await page.locator("[data-welcome]").count(), 0);
    assert.equal(await at.popover.count(), 0);

    await page.locator("header").getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "界面语言 · English" }).click();
    await page.locator("header").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Interface language · 中文" }).click();
    const settings = page.locator("header").getByRole("button", { name: "设置", exact: true });
    await settings.click();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.matches('[data-action="open-settings"]'));

    // Reviewing the guide keeps the real meeting and the settings dialog in place.
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    await page.getByRole("dialog").locator("aside").getByRole("button", { name: "使用帮助" }).click();
    await page.getByRole("button", { name: "打开新手引导" }).click();
    const help = page.locator("[data-help-guide]");
    await help.getByRole("heading", { name: /连接 AI 服务/ }).waitFor();
    assert.match(await help.innerText(), /Tavily.*DeepSeek/);
    await help.getByRole("button", { name: "下一步" }).click();
    await help.getByRole("heading", { name: /从这里开始/ }).waitFor();
    await page.getByRole("button", { name: "收起引导" }).click();
    await help.waitFor({ state: "detached" });
    assert.equal(await page.locator("[data-sample]").count(), 0);
  } finally {
    await app.close();
    await gloss.stop();
  }
});

test("Done shows the GitHub Star prompt at bottom right, and Later keeps it dismissed after reload", { skip, timeout: 60_000 }, async t => {
  const gloss = await startGloss(await fakeProvider(), FRESH, { key: false });
  t.after(() => gloss.stop());
  const app = await openApp(browser, gloss.url);
  t.after(() => app.close());
  const { page } = app;
  await enableStarPrompt(page);

  const at = tour(page);
  const prompt = page.locator("[data-star-prompt]");
  await startExampleTour(page);
  await goToLastTourStep(page);
  assert.equal(await prompt.count(), 0);
  const saved = waitForOnboardingSave(page);
  await at.next.click();
  assert.ok((await saved).ok());
  await page.locator('[data-sonner-toast][data-x-position="right"][data-y-position="bottom"] [data-star-prompt]')
    .getByText("入门引导已完成！", { exact: true }).waitFor();

  await prompt.getByRole("button", { name: "稍后", exact: true }).click();
  await prompt.waitFor({ state: "detached" });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "新会议" }).waitFor();
  assert.equal(await prompt.count(), 0);
  assert.ok(await page.evaluate(() => localStorage.getItem("gloss-star-prompted")));

  // Replay the sample with the same browser storage to verify the prompt is deduplicated.
  const reset = await page.request.put(`${gloss.url}/api/config`, { data: { onboarded: false } });
  assert.ok(reset.ok());
  await page.reload({ waitUntil: "networkidle" });
  await startExampleTour(page);
  await goToLastTourStep(page);
  const replaySaved = waitForOnboardingSave(page);
  await at.next.click();
  assert.ok((await replaySaved).ok());
  await at.popover.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "新会议" }).waitFor();
  assert.equal(await prompt.count(), 0);
});

test("Star on GitHub opens the repository and confirms before dismissing on a narrow window", { skip, timeout: 60_000 }, async t => {
  const gloss = await startGloss(await fakeProvider(), FRESH, { key: false });
  t.after(() => gloss.stop());
  const app = await openApp(browser, gloss.url, { uiLang: "en", width: 390, height: 844, theme: "dark" });
  t.after(() => app.close());
  const { page } = app;
  await enableStarPrompt(page);
  await page.evaluate(() => {
    window.open = (...args) => { window.openedGitHub = args; return null; };
  });

  await startExampleTour(page, "Start here");
  await goToLastTourStep(page, "Next", "Done");
  await tour(page).next.press("Enter");
  const prompt = page.locator("[data-star-prompt]");
  await prompt.getByText("Getting started complete!", { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const card = document.querySelector("[data-star-prompt]");
    if (!card) return false;
    const { left, right, bottom } = card.getBoundingClientRect();
    return left >= 0 && right <= window.innerWidth && bottom <= window.innerHeight;
  });
  await prompt.getByRole("button", { name: "Star on GitHub", exact: true }).click();
  await prompt.getByRole("button", { name: "Opened GitHub", exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.openedGitHub), [
    "https://github.com/KaiyuanGONG/Gloss", "_blank", "noopener,noreferrer",
  ]);
  await prompt.waitFor({ state: "detached", timeout: 4000 });
});

for (const exit of ["Skip", "Close", "Escape", "ArrowRight"]) {
  test(`Exiting the example tour with ${exit} leaves the GitHub Star prompt unused`, { skip, timeout: 60_000 }, async t => {
    const gloss = await startGloss(await fakeProvider(), FRESH, { key: false });
    t.after(() => gloss.stop());
    const app = await openApp(browser, gloss.url);
    t.after(() => app.close());
    const { page } = app;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await enableStarPrompt(page);
    await startExampleTour(page);

    const at = tour(page);
    const saved = waitForOnboardingSave(page);
    if (exit === "Skip") {
      await at.next.click();
      await stop(page, "字幕");
      await at.skip.click();
    } else {
      await goToLastTourStep(page);
      if (exit === "Close") await at.popover.locator(".driver-popover-close-btn").click();
      else await page.keyboard.press(exit);
    }
    assert.ok((await saved).ok());
    await at.popover.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "新会议" }).waitFor();
    assert.equal(await page.locator("[data-star-prompt]").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("gloss-star-prompted")), null);
  });
}

test("The guide connects a service, then goes on to the tour", { skip, timeout: 90_000 }, async () => {
  const fake = await fakeOpenAI({ models: ["deepseek-chat"] });
  const gloss = await startGloss(await fakeProvider(), FRESH, { key: false });
  const app = await openApp(browser, gloss.url);
  const { page } = app;
  try {
    await page.locator('[data-action="welcome-next"]').click();
    const flow = page.locator('[data-welcome="2"] [data-add-service]');
    await flow.locator('[data-preset="other"]').click();
    await flow.locator('[data-field="name"]').fill("Relay");
    await flow.locator('[data-field="baseUrl"]').fill(fake.url);
    await flow.locator('[data-field="key"]').fill(fake.key);
    // Going on needs a check that passed.
    assert.ok(await flow.locator('[data-action="next"]').isDisabled());
    await flow.locator('[data-action="check"]').click();
    await flow.locator('[data-check-result="ok"]').waitFor();
    await flow.locator('[data-action="next"]').click();
    // The only model the service lists is taken as its text model.
    assert.equal(await flow.locator('[data-slot="chat"]').inputValue(), "deepseek-chat");
    await flow.locator('[data-action="save-service"]').click();
    // The save location is set by the environment here: shown, not offered for change.
    const third = page.locator('[data-welcome="3"]');
    await third.locator("[data-library-location]").waitFor();
    const said = await third.innerText();
    assert.doesNotMatch(said, /现在就可以改/);
    assert.match(said, /环境变量/);
    await page.locator('[data-action="welcome-done"]').click();
    await page.locator("[data-welcome]").waitFor({ state: "detached" });
    await stop(page, "从这里开始");
    await tour(page).skip.click();
    const config = await gloss.api("/api/config");
    assert.deepEqual([config.providers.map((p) => p.id), config.onboarded], [["relay"], true]);
    assert.equal(await page.locator('[data-action="add-first-service"]').count(), 0);
  } finally {
    await app.close();
    await gloss.stop();
  }
});

test("Skipping the guide closes it for good; someone with a service is never shown it", { skip, timeout: 60_000 }, async () => {
  const provider = await fakeProvider();
  const fresh = await startGloss(provider, FRESH, { key: false });
  const first = await openApp(browser, fresh.url);
  try {
    await first.page.locator('[data-action="skip-welcome"]').click();
    await first.page.locator("[data-welcome]").waitFor({ state: "detached" });
    assert.equal(await tour(first.page).popover.count(), 0);
    await first.page.waitForTimeout(300);
    assert.equal((await fresh.api("/api/config")).onboarded, true);
  } finally {
    await first.close();
    await fresh.stop();
  }
  // A service is connected, though the guide was never finished.
  const set = await startGloss(provider, { onboarded: false });
  const second = await openApp(browser, set.url);
  try {
    await second.page.getByRole("heading", { name: "新会议" }).waitFor();
    await second.page.waitForTimeout(500);
    assert.equal(await second.page.locator("[data-welcome]").count(), 0);
  } finally {
    await second.close();
    await set.stop();
  }
});

test("a fresh user redeems a real trial in the guide without entering a personal key", { skip, timeout: 60_000 }, async t => {
  const store = openInviteStore(":memory:");
  const issued = store.issue("Onboarding test", "direct", { models: defaultInviteModels });
  const gateway = createInviteGateway({
    store, upstreamKey: "test-operator-key", directModels: defaultInviteModels, search: { kind: "tavily", key: "test-search-key" },
    upstreamFetch: async () => { throw Error("Onboarding should not call a model"); },
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(async () => { await new Promise(resolve => gateway.close(resolve)); store.close(); });
  const gloss = await startGloss(await fakeProvider(), FRESH, { key: false });
  t.after(() => gloss.stop());
  const app = await openApp(browser, gloss.url);
  t.after(() => app.close());
  const { page } = app;
  await page.locator('[data-action="welcome-next"]').click();
  const setup = page.locator('[data-welcome="2"]');
  assert.match(await setup.innerText(), /Tavily.*DeepSeek/);
  await setup.getByRole("button", { name: /使用邀请码/ }).click();
  await setup.getByLabel("邀请码或邀请链接").fill(`http://127.0.0.1:${gateway.address().port}/v1#invite=${issued.code}`);
  await setup.getByRole("button", { name: "兑换并使用" }).click();
  await page.locator('[data-welcome="3"]').waitFor();
  const config = await gloss.api("/api/config");
  assert.equal(config.providers.length, 1);
  assert.equal(config.inviteService, config.providers[0].id);
  assert.equal(config.providers[0].invite.webSearch, true);
  assert.equal(config.providers[0].invite.webSearchProvider, "tavily");
  assert.equal(config.resolved.answer.provider, config.inviteService);
  assert.equal(config.resolved.translate.provider, config.inviteService);
  assert.equal(config.resolved.stt.provider, config.inviteService);
});

test("narrow-window Help can be replayed while live without interrupting captions or discarding a settings draft", { skip, timeout: 60_000 }, async t => {
  const gloss = await startGloss(await fakeProvider(), {
    onboarded: true, sttEngine: "browser", meetingLang: "en", targetLang: "en", translateMode: "off", checkpoints: false,
  });
  t.after(() => gloss.stop());
  const app = await openApp(browser, gloss.url, { uiLang: "en", width: 390, height: 844 });
  t.after(() => app.close());
  const { page } = app;
  await enableStarPrompt(page);
  await page.addInitScript(() => {
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() {
        const results = [];
        window.feedHelpLine = text => {
          const row = [{ transcript: text }]; row.isFinal = true;
          results.push(row); this.onresult({ results });
        };
      }
      stop() { this.onend?.(); }
      abort() { this.stop(); }
    };
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("header").getByRole("button", { name: "Start listening", exact: true }).click();
  await page.waitForFunction(() => window.feedHelpLine);
  await page.evaluate(() => window.feedHelpLine("First meeting line."));
  await page.locator("[data-utterance]").filter({ hasText: "First meeting line." }).waitFor();
  await page.locator("header").getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const languageTab = dialog.locator('[data-section="language"]');
  await languageTab.click();
  await dialog.getByLabel("My language", { exact: true }).selectOption("fr");
  await dialog.locator("footer").getByRole("button", { name: "Help", exact: true }).click();
  await dialog.getByRole("button", { name: "Open meeting guide" }).click();
  const guide = dialog.locator("[data-help-guide]");
  assert.match(await guide.innerText(), /Tavily.*DeepSeek/);
  await page.evaluate(() => window.feedHelpLine("Second meeting line."));
  for (const title of ["Start here", "Captions", "Answers", "Share screen", "End and save"]) {
    await guide.getByRole("button", { name: "Next", exact: true }).click();
    await guide.getByRole("heading", { name: new RegExp(title) }).waitFor();
  }
  await guide.getByRole("button", { name: "Done" }).click();
  assert.equal(await page.locator("[data-star-prompt]").count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("gloss-star-prompted")), null);
  await languageTab.click();
  assert.equal(await dialog.getByLabel("My language", { exact: true }).inputValue(), "fr", "unsaved draft survives");
  assert.equal((await gloss.api("/api/config")).targetLang, "en", "the guide has not saved the draft");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.locator("header").getByRole("button", { name: "Pause listening", exact: true }).waitFor();
  for (const text of ["First meeting line.", "Second meeting line."])
    await page.locator("[data-utterance]").filter({ hasText: text }).waitFor();
  assert.equal(await page.locator("[data-sample]").count(), 0);
});
