import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, fakeProvider, launchBrowser, onExit, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const skip = !browser && "no Chrome, Edge or Playwright Chromium";
test.after(cleanup);

/** A SearXNG instance on this computer that records what it was asked. */
async function fakeSearxng() {
  const queries = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/search") {
      res.writeHead(404);
      return res.end();
    }
    queries.push(Object.fromEntries(url.searchParams));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        results: [
          { title: "Acme SLA policy", url: "https://acme.example/sla", content: "Acme guarantees 99.95% monthly uptime." },
          { title: "Acme status", url: "https://status.acme.example/", content: "All systems operational." },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  onExit(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return { url: `http://127.0.0.1:${server.address().port}`, queries };
}

test("A question with Web on: one short query out, the results cited and linked under the answer", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  const searx = await fakeSearxng();
  const gloss = await startGloss(provider, { search: { kind: "searxng", baseUrl: searx.url } });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const box = page.getByRole("textbox", { name: "向 Gloss 提问" });
    await box.fill("What SLA does Acme publish?");
    await page.locator("[data-web-toggle]").click();
    await box.press("Enter");
    const results = page.locator("[data-answer] [data-web-results]");
    await results.waitFor();
    assert.match(await results.innerText(), /联网：用 SearXNG 搜了「Acme SLA 2026」[\s\S]*\[W1\][\s\S]*Acme SLA policy/);
    assert.equal(await results.locator('a[href="https://acme.example/sla"][target="_blank"]').count(), 1);
    await page.locator("[data-answer]").filter({ hasText: "2 条网页" }).waitFor();
    // The search service got the short query and nothing else.
    assert.equal(searx.queries.length, 1);
    assert.deepEqual(searx.queries[0], { q: "Acme SLA 2026", format: "json" });
    // The answer model got the results to cite as [W1]…
    const answer = provider.to("/chat/completions").find((r) => /real-time meeting copilot/.test(JSON.stringify(r.body.messages)));
    assert.match(JSON.stringify(answer.body.messages), /WEB RESULTS for \\"Acme SLA 2026\\"[\s\S]*\[W1\] Acme SLA policy/);
    // …and Web is on for that one question only.
    assert.equal(await page.locator("[data-web-toggle]").getAttribute("aria-pressed"), "false");
  } finally {
    await close();
    await gloss.stop();
  }
});

test("A search that fails: the answer still comes, with a note saying why", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  // Nothing listens there: the search cannot reach its service.
  const gloss = await startGloss(provider, { search: { kind: "searxng", baseUrl: "http://127.0.0.1:9" } });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const box = page.getByRole("textbox", { name: "向 Gloss 提问" });
    await box.fill("What SLA does Acme publish?");
    await page.locator("[data-web-toggle]").click();
    await box.press("Enter");
    await page.getByText("联网查询没成功（连不上联网查询服务（SearXNG）。），这次只按会议内容和资料回答。").waitFor();
    await page.locator("[data-answer]").filter({ hasText: "可以这样说" }).waitFor();
  } finally {
    await close();
    await gloss.stop();
  }
});

test("Settings: set up SearXNG, check it, and privacy mode takes Web away", { skip, timeout: 90_000 }, async () => {
  const provider = await fakeProvider();
  const searx = await fakeSearxng();
  const gloss = await startGloss(provider);
  const { page, close } = await openApp(browser, gloss.url);
  try {
    assert.equal(await page.locator("[data-web-toggle]").count(), 0, "no search service, no Web switch");
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("aside").getByRole("button", { name: "AI 服务" }).click();
    const group = dialog.locator("[data-web-search]");
    await group.getByRole("combobox", { name: "搜索服务" }).selectOption("searxng");
    await group.getByRole("textbox", { name: "SearXNG 地址" }).fill(searx.url);
    await group.getByRole("button", { name: "保存", exact: true }).click();
    await group.getByText("已保存。可以点「检测」试一次搜索。").waitFor();
    await group.getByRole("button", { name: "检测" }).click();
    await group.getByText(/能用：SearXNG 找到 2 条/).waitFor();
    assert.equal(searx.queries.length, 1);
    await dialog.getByRole("button", { name: "取消" }).click();
    await page.locator("[data-web-toggle]").waitFor();

    // Privacy mode: the switch goes, and Where data goes says so.
    await page.locator("header").getByRole("button", { name: "设置" }).click();
    await dialog.locator("aside").getByRole("button", { name: "隐私" }).click();
    await dialog.getByRole("switch", { name: "本地隐私模式" }).click();
    await dialog.locator("aside").getByRole("button", { name: "数据去向" }).click();
    assert.match(await dialog.locator('[data-route="web"]').innerText(), /隐私模式下不联网查询/);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await page.locator("[data-privacy-badge]").waitFor();
    assert.equal(await page.locator("[data-web-toggle]").count(), 0);
  } finally {
    await close();
    await gloss.stop();
  }
});

test("Sponsored Web follows the selected invitation in AI services and in each manual question", { skip, timeout: 90_000 }, async (t) => {
  const provider = await fakeProvider();
  const personal = await fakeSearxng();
  const localFetch = globalThis.fetch;
  const searches = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const address = new URL(url);
    if (address.hostname === "127.0.0.1") return localFetch(url, init);
    assert.ok(["api.tavily.com", "api.deepseek.com"].includes(address.hostname), address.hostname);
    searches.push(address.hostname);
    return Response.json({ results: [{ title: "Test SLA", url: "https://acme.example/sla", snippet: "One public result." }] });
  });
  const store = openInviteStore(":memory:");
  const gateway = createInviteGateway({
    store, upstreamKey: "fixture", mainlandEnabled: true,
    search: { kind: "tavily", key: "fixture-tavily" }, mainlandSearch: { kind: "deepseek", key: "fixture-deepseek" },
    upstreamFetch: (url, init) => url.endsWith("/endpoints")
      ? Promise.resolve(Response.json({ data: { endpoints: [{ tag: "alibaba", pricing: { prompt: "0", completion: "0" } }] } }))
      : localFetch(provider.url + new URL(url).pathname.replace(/^\/api\/v1/, ""), init),
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise(resolve => { gateway.closeAllConnections(); gateway.close(() => { store.close(); resolve(); }); }));
  const gloss = await startGloss(provider, { search: { kind: "searxng", baseUrl: personal.url } }, { env: { GLOSS_SEARCH_API_KEY: "" } });
  const { page, close } = await openApp(browser, gloss.url);
  try {
    const dialog = page.getByRole("dialog");
    const group = dialog.locator("[data-web-search]");
    const web = page.locator("[data-web-toggle]");
    const box = page.getByRole("textbox", { name: "向 Gloss 提问" });
    const openSettings = async () => {
      await page.locator("header").getByRole("button", { name: "设置" }).click();
      await dialog.locator("aside").getByRole("button", { name: "AI 服务" }).click();
    };
    const save = async () => {
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    };
    for (const [region, name, answers] of [["default", "Tavily", 30], ["mainland", "DeepSeek", 42]]) {
      const { code } = store.issue("Browser fixture", region, { limits: { webSearches: 1, requests: 50, answers } });
      if (region === "default") await openSettings();
      await dialog.getByRole("button", { name: "添加服务" }).click();
      await dialog.getByRole("button", { name: /使用邀请码/ }).click();
      await dialog.getByLabel("邀请码或邀请链接", { exact: true }).fill(`http://127.0.0.1:${gateway.address().port}/v1#invite=${code}`);
      await dialog.getByRole("button", { name: "兑换并使用" }).click();
      await group.getByText(name, { exact: true }).waitFor();
      await dialog.getByText(new RegExp(`问答 ${answers} 次 · 联网 1 次`)).waitFor();
      assert.equal(await dialog.getByLabel("模型服务", { exact: true }).inputValue(), "gloss-invite", "another code from this gateway replaces the lease in the same service slot");
      assert.equal(await group.locator("input,select").count(), 0, "the host owns the search settings");
      await save();
      await web.waitFor();
      assert.equal(await web.getAttribute("aria-pressed"), "true");

      if (region === "mainland") {
        const english = await openApp(browser, gloss.url, { uiLang: "en" });
        try {
          await english.page.locator("header").getByRole("button", { name: "Settings" }).click();
          const settings = english.page.getByRole("dialog");
          await settings.locator("aside").getByRole("button", { name: "AI services" }).click();
          await settings.locator("[data-web-search]").getByText("DeepSeek", { exact: true }).waitFor();
          await settings.getByText(/On by default for manual questions/).waitFor();
        } finally { await english.close(); }
      }
      await web.click();
      await box.fill("Answer without looking this up");
      await page.route("**/api/ask", route => route.fulfill({ status: 503, json: { error: "Test interruption" } }), { times: 1 });
      let request = page.waitForRequest(r => r.url().endsWith("/api/ask"));
      await box.press("Enter");
      assert.equal((await request).postDataJSON().web, false);
      assert.equal(await web.getAttribute("aria-pressed"), "true", "next question returns to the invitation default");
      request = page.waitForRequest(r => r.url().endsWith("/api/ask"));
      const retried = page.waitForResponse(r => r.url().endsWith("/api/ask"));
      await page.getByRole("button", { name: "重新生成" }).last().click();
      assert.equal((await request).postDataJSON().web, false, "retry preserves this question’s opt-out");
      await (await retried).finished();
      assert.equal((await gloss.api("/api/config")).search.status, "ready", "a question without web preserves the allowance");
      await page.reload();
      await web.waitFor();
      assert.equal(await web.getAttribute("aria-pressed"), "true");
      await box.fill("What SLA does Acme publish?");
      request = page.waitForRequest(r => r.url().endsWith("/api/ask"));
      await box.press("Enter");
      assert.equal((await request).postDataJSON().web, true);
      await page.locator("[data-web-results]").filter({ hasText: name }).first().waitFor();
      await web.waitFor({ state: "detached" });
      await openSettings();
      await group.getByText("本邀请的联网查询额度已用完。").waitFor();
      await dialog.getByText(/联网 0 次/).waitFor();
      assert.equal(await group.locator("input,select").count(), 0);
    }
    await dialog.getByLabel("模型服务", { exact: true }).selectOption("");
    await save();
    await web.waitFor();
    assert.equal(await web.getAttribute("aria-pressed"), "false", "personal search is opt-in");
    assert.deepEqual(searches, ["api.tavily.com", "api.deepseek.com"]);
    assert.equal(personal.queries.length, 0, "the saved personal service was never charged");
  } finally { await close(); await gloss.stop(); }
});
