import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const skip = !browser && "no Chrome, Edge or Playwright Chromium";
test.after(cleanup);

const invite = (url) => ({
  id: "gloss-invite",
  name: "Gloss Invite",
  kind: "openrouter",
  baseUrl: url,
  defaults: { stt: "gpt-transcribe", chat: "gemini-3.5-flash-lite", translate: "gemini-3.5-flash-lite", vision: "gemini-3.5-flash-lite", deep: "claude-sonnet-5-5" },
  inviteExpiresAt: new Date(Date.now() + 5.5 * 86_400_000).toISOString(),
  caps: { text: true, vision: true, stt: true, embed: false },
  invite: { profile: "direct", sources: { stt: "openai", chat: "gemini", translate: "gemini", vision: "gemini", deep: "anthropic" }, deepChoices: [] },
});

test("The status bar names where data goes and opens Settings → Where data goes", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider);
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const bar = page.locator("[data-status-bar]");
    await bar.locator('[data-status-mode="service"]').waitFor();
    assert.match(await bar.locator('[data-bar-job="stt"]').innerText(), /听写\s+OpenRouter/);
    await bar.locator("[data-status-routes]").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-section="routes"][aria-current="page"]').waitFor();
    await dialog.locator('[data-routes-mode="service"]').getByText("不经过 Gloss 的服务器", { exact: false }).waitFor();
    assert.equal(await dialog.locator("[data-route]").count(), 8);
    assert.match(await dialog.locator('[data-route="stt"]').innerText(), /声音片段发给 OpenRouter/);

    // Privacy mode switched on in the dialog: the page follows before anything is saved.
    await dialog.locator("aside").getByRole("button", { name: "隐私" }).click();
    await dialog.getByRole("switch", { name: "本地隐私模式" }).click();
    await dialog.locator("aside").getByRole("button", { name: "数据去向" }).click();
    await dialog.locator('[data-routes-mode="device"]').waitFor();
    assert.equal(await dialog.locator('[data-route="stt"] [data-place="device"]').count(), 1);
    assert.equal(await dialog.locator('[data-route] [data-place="service"]').count(), 0, "nothing goes to a service in privacy mode");
  } finally {
    await close();
    await gloss.stop();
  }
});

test("An invitation: the trial badge, the gateway in the summary, the providers behind each job", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  const gloss = await startGloss(
    provider,
    { providers: [{ id: "openrouter", name: "OpenRouter", kind: "openrouter", baseUrl: provider.url, defaults: { chat: "google/gemini-3.5-flash-lite" } }, invite(provider.url)], inviteService: "gloss-invite" },
    { keys: { "gloss-invite": "gls_" + "0".repeat(64) } },
  );
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const bar = page.locator("[data-status-bar]");
    await bar.locator('[data-status-mode="trial"]').waitFor();
    assert.match(await bar.locator("[data-status-trial]").innerText(), /试用剩 5 天/);
    assert.match(await bar.locator('[data-bar-job="stt"]').innerText(), /OpenAI/);
    await page.locator("[data-trial-badge]").click();
    const dialog = page.getByRole("dialog");
    const summary = dialog.locator('[data-routes-mode="trial"]');
    await summary.waitFor();
    for (const name of ["OpenAI", "Google Gemini", "Anthropic", new URL(provider.url).host, "留存策略由该网关运营方决定"]) assert.ok((await summary.innerText()).includes(name), name);
    assert.match(await dialog.locator('[data-route="deep"]').innerText(), /经 127\.0\.0\.1:\d+ 发给 Anthropic（claude-sonnet-5-5）/);
  } finally {
    await close();
  }
  // A narrow window keeps the bottom for the answers; the badge stays in the top bar.
  const narrow = await openApp(browser, gloss.url, { width: 420, height: 800 });
  try {
    await narrow.page.locator("[data-trial-badge]").waitFor();
    assert.equal(await narrow.page.locator("[data-status-bar]").count(), 0);
  } finally {
    await narrow.close();
    await gloss.stop();
  }
});
