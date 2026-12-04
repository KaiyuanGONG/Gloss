import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser, tempDir } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

test("A user can enter a code at the public address, start once, and reopen their invitation", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async () => {
  const store = openInviteStore(":memory:");
  const { code } = store.issue();
  const windowsZip = path.join(tempDir("manual-invite"), "test.zip");
  await writeFile(windowsZip, Buffer.from("PK\u0005\u0006"));
  const app = createInviteGateway({
    store, windowsZip, upstreamKey: "local-test",
    upstreamFetch: async () => Response.json({ text: "Synthetic microphone test" }),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = "http://127.0.0.1:" + server.address().port + "/v1";
  const link = address + "#invite=" + code;
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ["microphone"] });
  try {
    const page = await context.newPage();
    const requests = [];
    page.on("request", r => requests.push({ path: r.url(), method: r.method(), data: r.postData() }));
    const input = page.getByLabel("邀请码", { exact: true });
    const start = page.getByRole("button", { name: "开始会议" });
    const windows = page.getByRole("button", { name: "下载 Windows 版" });
    await page.goto(link, { waitUntil: "networkidle" });
    await input.waitFor({ state: "hidden" });
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const entries = page.locator(".entry-choices").getByRole("heading", { level: 2 });
      assert.deepEqual(await entries.allTextContents(), [
        "在线网页版（PWA）",
        "Windows 桌面加强版",
        "本机完整版（自部署）",
        "macOS 桌面版 · 规划中",
      ]);
      assert.equal(await page.getByRole("button", {
        name: "打开完整 WebApp · 待开放", exact: true, includeHidden: true,
      }).count(), 0);
      for (const action of [start, windows]) {
        assert.ok(await action.isEnabled());
        const bounds = await action.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 &&
          bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1,
          "both invitations must be actionable in the first screen at " + viewport.width);
      }
    }
    assert.ok(requests.every(r => r.method === "GET"));
    await page.goto(address, { waitUntil: "networkidle" });
    assert.ok(await input.isVisible());
    assert.ok(await start.isDisabled());
    assert.ok(await windows.isVisible());
    assert.ok(await windows.isDisabled());
    await page.evaluate(() => {
      window.micAttempts = 0;
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (...args) => { window.micAttempts++; return original(...args); };
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
    });
    await input.fill("https://example.invalid/v1#invite=" + code);
    assert.ok(await start.isDisabled());
    await input.fill("glinv_incomplete");
    assert.ok(await start.isDisabled());
    await input.fill(link);
    assert.ok(await start.isEnabled());
    await input.fill(code);
    assert.ok(await start.isEnabled());
    await input.press("Enter");
    assert.equal(await page.evaluate(() => window.micAttempts), 0);
    assert.equal(page.url(), address);
    assert.ok(requests.every(r => r.method === "GET"));
    await page.locator("#copy").click();
    assert.equal(await page.evaluate(() => window.copied), link);
    const download = page.waitForEvent("download");
    await windows.click();
    assert.equal((await download).suggestedFilename(), "Gloss-Windows-x64.zip");
    assert.deepEqual(requests.filter(r => r.method === "POST").map(r => [r.path, r.data]), [
      [address + "/download/windows", "code=" + code],
    ]);
    assert.equal(store.listInvites().items[0].status, "pending");
    assert.equal(await page.evaluate(() => window.micAttempts), 0);

    const unknownLink = address + "#invite=glinv_" + "0".repeat(32);
    await page.goto(unknownLink);
    await input.waitFor({ state: "hidden" });
    const redemption = () => page.waitForResponse(r => r.url() === address + "/invites/redeem");
    const invalid = redemption();
    await start.click();
    assert.equal((await invalid).status(), 404);
    await input.waitFor();
    await page.waitForFunction(() => !document.getElementById("invite-input").disabled);
    assert.equal(page.url(), unknownLink);
    assert.match(await page.locator("#entry-status").textContent(), /找不到/);
    await input.fill(code);
    await page.locator("#target").selectOption("off");
    const ok = redemption();
    await start.click();
    const grant = await (await ok).json();
    assert.ok(grant.expiresAt);
    await page.locator("#meeting").waitFor();
    assert.equal(page.url(), link);
    await page.locator("#stop").click();
    await page.locator("#again").waitFor();
    await page.reload();
    assert.equal(await input.isVisible(), false);
    assert.ok(await start.isEnabled());
    const retry = redemption();
    await start.click();
    assert.equal((await (await retry).json()).expiresAt, grant.expiresAt);
    await page.locator("#meeting").waitFor();
    await page.locator("#stop").click();
    await page.locator("#again").waitFor();
    assert.ok(requests.every(r => !r.path.includes(code)), "the code must never appear in a network request URL");
  } finally {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
