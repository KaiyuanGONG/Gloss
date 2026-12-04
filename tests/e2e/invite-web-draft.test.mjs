import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 45_000 };
test.after(cleanup);

const speech = "The field trip is on Tuesday.";
const translation = "实地考察定在周二。";
const photoTitle = "考察路线";
const photoPoint = "从北门出发";
const photoText = "Route A";
const question = "考察定在哪天？";
const answer = "考察定在周二。";

// Pace a single recorded segment precisely while using the real meeting flow,
// gateway, translation, photo preparation, and question handling.
const pacedMicrophone = `
  import { encodeWav } from "./audio-segmenter.mjs";
  export async function prepareMicrophone(onSegment) {
    return {
      start() { window.speak = () => onSegment(encodeWav(new Float32Array(320), 16000), { overlap: 0 }); },
      async stop() { delete window.speak; },
    };
  }
`;

function chatResponse(text) {
  const delta = JSON.stringify({ choices: [{ delta: { content: text } }] });
  return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function trial(t, reply = answer) {
  const store = openInviteStore(":memory:");
  const app = createInviteGateway({
    store, upstreamKey: "local-fixture",
    upstreamFetch: async (url, request) => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: speech });
      assert.ok(url.endsWith("/chat/completions"));
      const input = JSON.parse(request.body).messages.at(-1).content;
      if (Array.isArray(input)) return chatResponse(`TITLE: ${photoTitle}\nPOINTS:\n- ${photoPoint}\nTEXT:\n${photoText}`);
      if (input.includes(question)) return chatResponse(reply);
      const source = input.startsWith("{") ? JSON.parse(input).source_text : input;
      assert.equal(source, speech);
      return chatResponse(translation);
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  t.after(async () => {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const welcome = "http://127.0.0.1:" + server.address().port + "/v1";
  const page = await context.newPage();
  const posts = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  page.setDefaultTimeout(10_000);
  page.on("dialog", dialog => dialog.accept());
  await page.route("**/v1/web/capture.mjs", route => route.fulfill({ contentType: "text/javascript", body: pacedMicrophone }));
  await page.goto(welcome + "#invite=" + store.issue().code);
  await page.locator("#start").click();
  await page.locator("#meeting").waitFor();
  await page.evaluate(() => window.speak());
  await page.locator("#rows").getByText(translation, { exact: true }).waitFor();
  return { page, welcome, posts };
}

async function submitPhoto(page) {
  const encoded = await page.evaluate(() => document.createElement("canvas").toDataURL("image/png").split(",")[1]);
  await page.locator("#photo-input").setInputFiles({
    name: "route.png", mimeType: "image/png", buffer: Buffer.from(encoded, "base64"),
  });
  await page.locator(".photo-row").getByText(photoTitle, { exact: true }).waitFor();
}

async function submitQuestion(page) {
  await page.locator("#question").fill(question);
  await page.locator("#ask-form button").click();
  await page.waitForFunction(() => !document.querySelector("#ask-form button").disabled);
}

async function downloadText(page, button) {
  const ready = page.waitForEvent("download");
  await button.click();
  const download = await ready;
  assert.ok(download.suggestedFilename().endsWith(".txt"));
  return readFile(await download.path(), "utf8");
}

test("Reloading an active meeting restores its translation, photo reading and Q&A for local export", options, async t => {
  const { page, posts } = await trial(t);
  await submitPhoto(page);
  await submitQuestion(page);
  assert.equal(await page.locator("#answer").textContent(), answer);

  await page.reload();
  const recovery = page.locator("#draft-recovery");
  await recovery.waitFor();
  const status = await recovery.locator("#draft-status").textContent();
  assert.match(status, /\d{1,2}:\d{2}/, "show when the last meeting took place");
  assert.match(status, /\b3\s*条/, "count speech, recognized photo and completed question");
  const saved = await downloadText(page, recovery.getByRole("button", { name: "导出上次记录" }));
  for (const text of [speech, translation, photoTitle, photoPoint, photoText, question, answer]) {
    assert.ok(saved.includes(text), text);
  }
  assert.deepEqual(posts, [
    "/v1/invites/redeem", "/v1/audio/transcriptions",
    "/v1/chat/completions", "/v1/chat/completions", "/v1/chat/completions",
  ], "only redeem, speech, translation, photo and question send POST requests");
  await recovery.waitFor();
});

test("An oversized draft retains the recent text and identifies the partial recovery", options, async t => {
  const first = "回答开头";
  const last = "回答结尾";
  const reply = first + "字".repeat(160 * 1024) + last;
  const { page } = await trial(t, reply);
  await submitQuestion(page);
  assert.equal(await page.locator("#answer").textContent(), reply);
  await page.reload();
  const recovery = page.locator("#draft-recovery");
  await recovery.waitFor();
  assert.match(await recovery.locator("#draft-status").textContent(), /仅暂存部分/);
  const saved = await downloadText(page, recovery.getByRole("button", { name: "导出上次记录" }));
  assert.ok(saved.length < reply.length && !saved.includes(first));
  assert.ok(saved.endsWith(last));
});

test("Clearing a local draft removes it from future welcome visits", options, async t => {
  const { page, welcome } = await trial(t);
  await page.goto(welcome);
  const recovery = page.locator("#draft-recovery");
  await recovery.waitFor();
  await recovery.getByRole("button", { name: "清除本机草稿" }).click();
  await recovery.waitFor({ state: "hidden" });
  await page.reload();
  assert.ok(await recovery.isHidden());
});

test("Exporting the completed meeting clears its draft on the next visit", options, async t => {
  const { page, welcome } = await trial(t);
  await page.locator("#stop").click();
  const button = page.locator("#export");
  await button.waitFor();
  const welcomePage = await page.context().newPage();
  welcomePage.setDefaultTimeout(10_000);
  await welcomePage.goto(welcome);
  const recovery = welcomePage.locator("#draft-recovery");
  await recovery.waitFor();
  const saved = await downloadText(page, button);
  assert.ok(saved.includes(translation));
  await welcomePage.reload();
  assert.ok(await recovery.isHidden());
});
