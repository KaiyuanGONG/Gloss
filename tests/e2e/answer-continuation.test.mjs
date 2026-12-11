import { listenSafe } from "../fixtures/loopback.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, onExit, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no Chrome, Edge or Playwright Chromium", timeout: 90_000 };
test.after(cleanup);

const partial = "第一部分给出了合同期限。";
const secondPart = "第二部分补充了续约条款。";
const source = { title: "公开续约条款", url: "https://terms.example/renewal", content: "续约期为一年。" };

// Use the shared model fixture for the catalog and search-query writer. Only
// the answer stream needs a provider that first reports a length limit.
async function continuationProvider({ firstText = partial } = {}) {
  const normal = await fakeProvider();
  const answers = [];
  const searches = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/search") {
      searches.push(url.searchParams.get("q"));
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ results: [source] }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (url.pathname === "/v1/chat/completions") {
      const body = JSON.parse(raw);
      if (String(body.messages[0]?.content).includes("real-time meeting copilot")) {
        answers.push(body);
        const first = answers.length === 1;
        const content = first ? firstText : secondPart;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = content ? { content } : { reasoning_content: "Checking the clauses." };
        res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ finish_reason: first ? "length" : "stop" }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
    }
    const upstream = await fetch(new URL(req.url, normal.url), {
      method: req.method,
      headers: { "content-type": "application/json" },
      ...(raw.length && { body: raw }),
    });
    res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await listenSafe(server);
  onExit(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { url: origin + "/v1", origin, answers, searches };
}

function recordQuestions(page) {
  const requests = [];
  page.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/ask")
      requests.push(req.postDataJSON());
  });
  return requests;
}

async function submit(page, question) {
  const box = page.getByRole("textbox", { name: "向 Gloss 提问" });
  await box.fill(question);
  await box.press("Enter");
}

test("A truncated deep answer continues on its original card with the same web source and one search", options, async t => {
  const provider = await continuationProvider();
  const gloss = await startGloss(provider, { search: { kind: "searxng", baseUrl: provider.origin } });
  t.after(gloss.stop);
  const { page, close } = await openApp(browser, gloss.url);
  t.after(close);
  const asks = recordQuestions(page);
  await page.getByRole("button", { name: "深度", exact: true }).click();
  await page.locator("[data-web-toggle]").click();
  await submit(page, "合同到期后怎么续约？");
  const card = page.locator("[data-answer]");
  await card.getByText(partial, { exact: true }).waitFor();
  const cardId = await card.getAttribute("data-answer");
  const link = card.locator(`[data-web-results] a[href="${source.url}"]`);
  assert.match(await link.innerText(), /公开续约条款/);
  const more = card.getByRole("button", { name: "继续回答" });
  await more.click();
  await card.getByText(secondPart, { exact: true }).waitFor();
  await more.waitFor({ state: "detached" });
  assert.equal(await card.count(), 1);
  assert.equal(await card.getAttribute("data-answer"), cardId);
  assert.match(await card.innerText(), /第一部分给出了合同期限。[\s\S]*第二部分补充了续约条款。/);
  assert.match(await link.innerText(), /公开续约条款/);
  assert.equal(await link.count(), 1);
  assert.equal(asks.length, 2);
  assert.equal(asks[0].deep && asks[1].deep, true);
  assert.equal(asks[0].web, true);
  assert.equal(asks[1].continuation.text, partial);
  assert.equal(asks[1].continuation.web.results[0].url, source.url);
  assert.deepEqual(provider.searches, ["Acme SLA 2026"]);
  assert.equal(provider.answers.length, 2);
  assert.match(JSON.stringify(provider.answers[1].messages), /第一部分给出了合同期限。/);
  for (const answer of provider.answers)
    assert.match(JSON.stringify(answer.messages), /\[W1\] 公开续约条款/);
});

test("A reasoning-only length limit offers continuation before any visible answer arrives", options, async t => {
  const provider = await continuationProvider({ firstText: "" });
  const gloss = await startGloss(provider, { search: { kind: "searxng", baseUrl: provider.origin } });
  t.after(gloss.stop);
  const { page, close } = await openApp(browser, gloss.url);
  t.after(close);
  const asks = recordQuestions(page);
  await page.getByRole("button", { name: "深度", exact: true }).click();
  await page.locator("[data-web-toggle]").click();
  const firstStream = page.waitForResponse(r => r.url().endsWith("/api/ask") && r.request().method() === "POST");
  await submit(page, "续约需要提前多久通知？");
  assert.match(await (await firstStream).text(), /"truncated":true/);
  const card = page.locator("[data-answer]");
  const more = card.getByRole("button", { name: "继续回答" });
  await more.waitFor({ timeout: 10_000 }).catch(async error => {
    throw new Error(`The API reported a length limit, but the card was ${await card.allInnerTexts()}`, { cause: error });
  });
  const cardId = await card.getAttribute("data-answer");
  await more.click();
  await card.getByText(secondPart, { exact: true }).waitFor();
  await more.waitFor({ state: "detached" });
  assert.equal(await card.count(), 1);
  assert.equal(await card.getAttribute("data-answer"), cardId);
  assert.equal(asks[1].continuation.text, "");
  assert.equal(asks[1].continuation.web.results[0].url, source.url);
  assert.equal(await card.locator(`[data-web-results] a[href="${source.url}"]`).count(), 1);
  assert.equal(provider.searches.length, 1);
});

async function uploadSlide(page, title, color) {
  const png = await page.evaluate(({ title, color }) => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 240;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    ctx.fillRect(20, 65, 110, 150);
    ctx.font = "30px sans-serif";
    ctx.fillText(title, 20, 45);
    return canvas.toDataURL().split(",")[1];
  }, { title, color });
  const stored = page.waitForResponse(r => r.url().endsWith("/api/screens") && r.request().method() === "POST");
  await page.locator('input[accept="image/*"]').first().setInputFiles({
    name: title + ".png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
  });
  const response = await stored;
  assert.equal(response.status(), 200);
  assert.match(await response.text(), /"type":"done"/);
  return response.request().postDataJSON();
}

test("A general typed question sends no screen, while a question about the chart on the left sends its image", options, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, { screenMode: "image" });
  t.after(gloss.stop);
  const { page, close } = await openApp(browser, gloss.url);
  t.after(close);
  const asks = recordQuestions(page);
  const old = await uploadSlide(page, "Last meeting", "teal");
  const chart = await uploadSlide(page, "Current budget chart", "crimson");
  assert.notEqual(old.id, chart.id);
  const general = "我们下次应该什么时候开会？";
  const visual = "左边图上的预算大约多少？";
  for (const question of [general, visual]) {
    await submit(page, question);
    await page.locator("[data-answer]").filter({ hasText: question }).getByText(/标准 SLA 是/).waitFor();
  }
  assert.equal(asks.length, 2);
  assert.equal(asks[0].screen, undefined);
  assert.equal(asks[0].attachImage, false);
  assert.equal(asks[1].screen?.id, chart.id);
  assert.equal(asks[1].attachImage, true);
  const answers = provider.to("/chat/completions").map(r => r.body)
    .filter(body => String(body.messages[0]?.content).includes("real-time meeting copilot"));
  const images = body => body.messages.flatMap(m => Array.isArray(m.content)
    ? m.content.filter(p => p.type === "image_url").map(p => p.image_url.url) : []);
  assert.equal(answers.length, 2);
  assert.deepEqual(images(answers[0]), []);
  assert.deepEqual(images(answers[1]), [chart.image.startsWith("data:") ? chart.image : "data:image/jpeg;base64," + chart.image]);
});
