import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { INVITE_MS, openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
test.after(cleanup);

function chatResponse(text) {
  const delta = JSON.stringify({ choices: [{ delta: { content: text } }] });
  return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("A browser invitation drains and exports the last words, then reopens in either browser", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async () => {
  let now = Date.now();
  const store = openInviteStore(":memory:", { now: () => now });
  const invite = store.issue();
  const firstText = "We will meet on Monday.";
  const tailText = "The final deadline is Friday.";
  const translated = new Map([[firstText, "我们周一开会。"], [tailText, "最后期限是周五。"]]);
  const answer = "周一开会。";
  const question = "哪天开会？";
  const tailRequested = Promise.withResolvers();
  const allowTail = Promise.withResolvers();
  let clips = 0;
  const translationInputs = [];
  const app = createInviteGateway({
    store, upstreamKey: "local-test-model-key",
    upstreamFetch: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith("/audio/transcriptions")) {
        assert.ok(Buffer.from(body.input_audio.data, "base64").length > 44);
        if (++clips === 1) return Response.json({ text: firstText });
        tailRequested.resolve();
        await allowTail.promise;
        return Response.json({ text: tailText });
      }
      assert.ok(url.endsWith("/chat/completions"));
      const content = body.messages.at(-1).content;
      const input = content.startsWith("{") ? JSON.parse(content) : { source_text: content };
      if (translated.has(input.source_text)) {
        translationInputs.push(input);
        return chatResponse(translated.get(input.source_text));
      }
      assert.ok(content.includes(firstText));
      assert.ok(content.includes(question));
      return chatResponse(answer);
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const url = origin + "/v1#invite=" + invite.code;
  const context = await browser.newContext({ permissions: ["microphone"] });
  const outsider = await browser.newContext({ permissions: ["microphone"] });
  try {
    const page = await context.newPage();
    const posts = [];
    page.on("request", r => { if (r.method() === "POST") posts.push(r.url()); });
    await page.goto(url, { waitUntil: "networkidle" });
    assert.deepEqual(posts, []);
    assert.equal(await page.getByRole("button", { name: "开始会议" }).isEnabled(), true);

    // The test browser auto-accepts all fake-device prompts. Return the native
    // denial error once, then use its real audio pipeline on the next click.
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const original = devices.getUserMedia.bind(devices);
      devices.getUserMedia = () => {
        devices.getUserMedia = original;
        return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
      };
    });
    await page.locator("#start").click();
    await page.waitForFunction(() => !document.querySelector("#start").disabled && document.querySelector("#entry-status").textContent);
    assert.deepEqual(posts, [], "denying microphone access must leave the invitation unused");
    const redeem = p => p.waitForResponse(r => r.url() === origin + "/v1/invites/redeem");
    const initialRequest = redeem(page);
    await page.locator("#start").click();
    const initial = await initialRequest;
    assert.equal(initial.status(), 200);
    const expires = (await initial.json()).expiresAt;
    assert.equal(Date.parse(expires), now + INVITE_MS);
    await page.locator("#rows").getByText(translated.get(firstText), { exact: true }).first().waitFor();
    await page.locator("#question").fill(question);
    await page.locator("#ask-form button").click();
    await page.locator("#answer").filter({ hasText: answer }).waitFor();
    await tailRequested.promise;
    await page.locator("#stop").click();
    await page.getByText("正在整理最后一句…", { exact: true }).waitFor();
    assert.equal(await page.locator("#export").isVisible(), false);
    allowTail.resolve();
    await page.locator("#export").waitFor();
    const ready = page.waitForEvent("download");
    await page.locator("#export").click();
    const download = await ready;
    assert.ok(download.suggestedFilename().endsWith(".txt"));
    const saved = await readFile(await download.path(), "utf8");
    for (const text of [firstText, tailText, ...translated.values(), question, answer]) assert.ok(saved.includes(text), text);
    assert.ok(translationInputs.some(input => input.source_text === tailText && input.preceding_speech === firstText));
    assert.ok(saved.indexOf(firstText) < saved.indexOf(tailText));

    now += 60_000;
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(url);
    const retryRequest = redeem(reopened);
    await reopened.locator("#start").click();
    const retry = await retryRequest;
    assert.equal(retry.status(), 200);
    assert.equal((await retry.json()).expiresAt, expires);
    await reopened.locator("#meeting").waitFor();
    await reopened.locator("#stop").click();
    await reopened.locator("#again").waitFor();

    const otherPage = await outsider.newPage();
    await otherPage.goto(url);
    const secondClient = redeem(otherPage);
    await otherPage.locator("#start").click();
    const reused = await secondClient;
    assert.equal(reused.status(), 200);
    assert.equal((await reused.json()).expiresAt, expires);
    await otherPage.locator("#meeting").waitFor();
    await otherPage.locator("#stop").click();
    await otherPage.locator("#again").waitFor();
  } finally {
    allowTail.resolve();
    await outsider.close();
    await context.close();
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
