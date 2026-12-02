import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createInviteGateway, defaultInviteModels } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
test.after(cleanup);

test("Quick trial and the full WebApp share one invitation, with separate personal and sponsored model settings", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async () => {
  const store = openInviteStore(":memory:");
  const directModels = { ...defaultInviteModels, deep: "anthropic::mock-deep-first" };
  const deepChoices = ["openai::mock-deep-alternative"];
  const issued = store.issue("Shared browser trial", "direct", { models: directModels, deepChoices,
    limits: { requests: 50, speechMinutes: 45, answers: 30, deepAnswers: 3 } });
  const upstream = await fakeProvider();
  upstream.transcribe = () => ({ json: { text: "邀请会议的第一句话。" } });
  const calls = [];
  const app = createInviteGateway({
    store, upstreamKey: "operator-test-key",
    upstreams: { openai: "mock-openai", anthropic: "mock-anthropic" }, directModels, directDeepChoices: deepChoices,
    upstreamFetch: (url, options) => {
      assert.equal(options.headers.Authorization, "Bearer operator-test-key");
      const route = new URL(url).pathname.replace(/^\/api\/v1/, "");
      calls.push(route);
      return fetch(upstream.url + route, options);
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = "http://127.0.0.1:" + server.address().port + "/v1";
    const url = base + "#invite=" + issued.code;
    const quickContext = await browser.newContext({ permissions: ["microphone"] });
    let quickExpires;
    try {
      const quick = await quickContext.newPage();
      await quick.goto(url);
      const redeemed = quick.waitForResponse((response) => response.url().endsWith("/invites/redeem"));
      await quick.locator("#start").click();
      quickExpires = (await (await redeemed).json()).expiresAt;
      await quick.locator("#meeting").waitFor();
      await quick.locator("#stop").click();
      await quick.locator("#again").waitFor();
    } finally { await quickContext.close(); }
    const local = await startGloss(upstream, {
      providers: [], roles: {}, meetingLang: "zh", targetLang: "zh", sttEngine: "cloud",
    }, { key: false });
    const { page, close } = await openApp(browser, local.url);
    try {
      await page.locator('[data-action="add-first-service"]').click();
      await page.getByRole("button", { name: /使用邀请码/ }).click();
      await page.getByLabel("邀请码或邀请链接", { exact: true }).fill(url);
      await page.getByRole("button", { name: "兑换并使用" }).click();
      await page.locator('[data-service="gloss-invite"] time').waitFor();
      const config = await local.api("/api/config");
      assert.equal(config.resolved.stt.provider, "gloss-invite");
      assert.equal(config.resolved.answer.provider, "gloss-invite");
      assert.equal(config.providers[0].inviteExpiresAt, quickExpires);
      assert.ok(Date.parse(config.providers[0].inviteExpiresAt) > Date.now() + 6 * 86400_000);
      assert.doesNotMatch(JSON.stringify(config), /operator-test-key|gls_[a-f0-9]{64}|glinv_[a-f0-9]{32}/);
      await page.getByText("由邀请配置", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("模型服务", { exact: true }).inputValue(), "gloss-invite");
      const usage = await local.api("/api/invites/usage?service=gloss-invite");
      assert.equal(usage.deepAnswers, 3);
      await page.getByLabel("深度思考时换模型", { exact: true }).check();
      await page.getByLabel("深度回答模型", { exact: true }).selectOption("mock-deep-alternative");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const chosen = await local.api("/api/config");
      assert.equal(chosen.resolved.deep.model, "mock-deep-alternative");
      assert.equal(chosen.resolved.answer.model, defaultInviteModels.chat);
      const own = await fetch(local.url + "/api/config", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteService: null }) });
      assert.equal(own.status, 200);
      assert.equal((await own.json()).resolved.answer, null);
      const back = await fetch(local.url + "/api/config", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteService: "gloss-invite" }) });
      assert.equal(back.status, 200);
      await page.reload();
      await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
      await page.locator("[data-utterance]").filter({ hasText: "邀请会议的第一句话" }).first().waitFor();
      await page.locator("header").getByRole("button", { name: "停止聆听" }).click();
      assert.ok(calls.includes("/audio/transcriptions"));
    } finally {
      await close();
      await local.stop();
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
