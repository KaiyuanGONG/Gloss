import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createInviteGateway, defaultInviteModels } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser, speechWav } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: !browser && "no browser could be started", timeout: 60_000 };
test.after(cleanup);

const READING = "TITLE: Q3 预算\nPOINTS:\n- 工具投入 $15,000\n- 分三个季度摊销\nTEXT:\nQ3 Budget\nTooling $15,000";

function stream(text) {
  const delta = JSON.stringify({ choices: [{ delta: { content: text } }] });
  return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

/** A gateway whose models answer from the test; `photo` answers requests that carry an image. */
async function trial(t, { photo = () => stream(READING), viewport = { width: 390, height: 844 } } = {}) {
  const store = openInviteStore(":memory:");
  const images = [];
  let clips = 0;
  const app = createInviteGateway({
    store, upstreamKey: "local-fixture",
    upstreamFetch: async (url, request) => {
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: "Line " + ++clips + " of the meeting." });
      const body = JSON.parse(request.body);
      const last = body.messages.at(-1).content;
      if (Array.isArray(last)) {
        images.push(body);
        return photo(images.length);
      }
      return stream("译文：" + last);
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext({ viewport, permissions: ["microphone"] });
  t.after(async () => {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { page, origin, url: origin + "/v1#invite=" + store.issue().code, images, clips: () => clips };
}

/** A slide-like JPEG, drawn in the page. */
async function slidePhoto(page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 900;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fafaf8";
    g.fillRect(0, 0, 1200, 900);
    g.fillStyle = "#1d1d1f";
    g.font = "bold 80px sans-serif";
    g.fillText("Q3 Budget", 80, 160);
    g.fillStyle = "#0071e3";
    for (let i = 0; i < 4; i++) g.fillRect(140 + i * 240, 800 - (i + 2) * 90, 140, (i + 2) * 90);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  return { name: "slide.jpg", mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}

test("A photo is read by the invitation's vision model and filed among the lines by when it was taken", options, async (t) => {
  const { page, url, images, clips } = await trial(t);
  await page.goto(url, { waitUntil: "networkidle" });
  assert.equal(await page.locator("#photo-btn").isVisible(), false, "no photo button before the meeting");
  await page.locator("#start").click();
  await page.locator("#rows article").first().waitFor();
  const before = clips();
  await page.locator("#photo-input").setInputFiles(await slidePhoto(page));
  const row = page.locator(".photo-row");
  await row.locator(".photo-title").filter({ hasText: "Q3 预算" }).waitFor();
  assert.deepEqual(await row.locator("li").allTextContents(), ["工具投入 $15,000", "分三个季度摊销"]);
  assert.match(await row.locator(".photo-label").textContent(), /^照片 · \d{2}:\d{2}$/);
  assert.ok((await row.locator("img").getAttribute("src")).startsWith("blob:"));

  // One request, on the vision model, with one inline JPEG it can take.
  assert.equal(images.length, 1);
  const [request] = images;
  assert.equal(request.model, defaultInviteModels.vision);
  const parts = request.messages.at(-1).content;
  const image = parts.find((part) => part.type === "image_url").image_url.url;
  assert.match(image, /^data:image\/jpeg;base64,/);
  assert.ok(image.length <= 3_000_000);
  assert.match(request.messages[0].content, /Simplified Chinese/);

  // Lines heard after the photo come after it.
  await page.waitForFunction((n) => document.querySelectorAll("#rows article:not(.photo-row)").length > n, before);
  const order = await page.locator("#rows > article").evaluateAll((nodes) => nodes.map((n) => (n.classList.contains("photo-row") ? "photo" : "line")));
  assert.equal(order[0], "line");
  assert.ok(order.indexOf("photo") > 0 && order.indexOf("photo") < order.length - 1, order.join(","));

  await page.locator("#stop").click();
  await page.locator("#export").waitFor();
  assert.equal(await page.locator("#photo-btn").isVisible(), false, "no photos once the meeting has ended");
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const saved = await readFile(await (await download).path(), "utf8");
  assert.match(saved, /\[照片 \d{2}:\d{2}\] Q3 预算\n- 工具投入 \$15,000\n- 分三个季度摊销\n照片里的文字：\nQ3 Budget/);
});

test("A photo the model could not read can be read again", options, async (t) => {
  const { page, url, images } = await trial(t, {
    photo: (n) => (n === 1 ? Response.json({ error: { message: "temporarily unavailable" } }, { status: 503 }) : stream(READING)),
  });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.locator("#start").click();
  await page.locator("#rows article").first().waitFor();
  await page.locator("#photo-input").setInputFiles(await slidePhoto(page));
  const row = page.locator(".photo-row");
  await row.locator(".photo-error").waitFor();
  await row.getByRole("button", { name: "重新识别" }).click();
  await row.locator(".photo-title").filter({ hasText: "Q3 预算" }).waitFor();
  assert.equal(images.length, 2);
  assert.equal(await page.locator(".photo-row").count(), 1);
});

test("The trial page can be installed, and its worker keeps only the page's own files", options, async (t) => {
  const { page, origin, url } = await trial(t, { viewport: { width: 1280, height: 800 } });
  const manifest = await fetch(origin + "/v1/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get("content-type"), /^application\/manifest\+json/);
  const app = await manifest.json();
  // Invitation links open /v1; the installed app starts at /v1/.
  assert.equal(app.scope, "/v1");
  assert.ok(app.start_url.startsWith(app.scope));
  assert.equal(app.display, "standalone");
  for (const icon of app.icons) {
    const file = await fetch(origin + icon.src);
    assert.equal(file.status, 200, icon.src);
    assert.equal(file.headers.get("content-type"), "image/png");
    await file.arrayBuffer();
  }
  assert.ok(app.icons.some((icon) => icon.purpose === "maskable" && icon.sizes === "512x512"));
  const worker = await fetch(origin + "/v1/sw.js");
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get("content-type"), /javascript/);
  assert.equal(worker.headers.get("service-worker-allowed"), "/v1");
  await worker.text();

  const response = await page.goto(url, { waitUntil: "networkidle" });
  const policy = response.headers()["content-security-policy"];
  assert.match(policy, /manifest-src 'self'/);
  assert.match(policy, /img-src 'self' blob:/);
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute("href"), "/v1/manifest.webmanifest");
  assert.equal(await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"), "/v1/web/apple-touch-icon.png");
  // The invitation link itself is in scope, so the page installs from there.
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  assert.equal(scope, origin + "/v1");

  // Opened as the installed app does, then a meeting request: only the page's files are kept.
  await page.goto(origin + "/v1/", { waitUntil: "networkidle" });
  await page.evaluate(() => fetch("/v1/invites/status", { headers: { Authorization: "Bearer gls_" + "0".repeat(64) } }).catch(() => {}));
  const kept = await page.evaluate(async () => {
    const names = [];
    for (const key of await caches.keys()) for (const request of await (await caches.open(key)).keys()) names.push(new URL(request.url).pathname);
    return names.sort();
  });
  assert.ok(kept.includes("/v1/"), kept.join(","));
  assert.ok(kept.includes("/v1/web/app.mjs"), kept.join(","));
  for (const path of kept) assert.ok(["/v1", "/v1/", "/v1/manifest.webmanifest"].includes(path) || path.startsWith("/v1/web/"), path);
  assert.ok(!kept.some((path) => path.startsWith("/v1/web/asr-preview/")));
});
