import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { openAdminAuth } from "../../server/invite-admin-auth.mjs";
import { createInviteGateway } from "../../server/invite-gateway.mjs";
import { openInviteStore } from "../../server/invite-store.mjs";
import { cleanup, launchBrowser, tempDir } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
const options = { skip: !browser && "no browser could be started", timeout: 30_000 };

async function gateway(t, { applications = false, ...config } = {}) {
  const store = openInviteStore(":memory:");
  const auth = applications ? openAdminAuth(":memory:") : undefined;
  const windowsExe = path.join(tempDir("invite-distribution"), "Gloss-Setup.exe");
  await writeFile(windowsExe, Buffer.from([0x4d, 0x5a, 0, 1]));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    auth?.close();
    store.close();
  });
  server.on("request", createInviteGateway({
    store, windowsExe, upstreamKey: "local-test", ...config,
    ...(applications && {
      admin: { auth, publicAddress: origin + "/v1" },
      applications: {
        publicAddress: "https://try.meetgloss.test", sender: "trial@meetgloss.test",
        signingKey: "a".repeat(64), resendKey: "test-mail", fetch: async () => Response.json({ id: "notification-1" }),
      },
    }),
  }));
  return { store, origin };
}

async function assertMobileGroup(page, container, selectors) {
  const { width, height } = page.viewportSize();
  const frame = await page.locator(container).boundingBox();
  assert.ok(frame, `${width}×${height}: ${container} is visible`);
  const previous = [];
  for (const selector of selectors) {
    const element = page.locator(selector);
    const box = await element.boundingBox();
    const name = `${width}×${height}: ${selector}`;
    assert.ok(box, `${name} is visible`);
    assert.ok(box.x >= 0 && box.x + box.width <= width, `${name} fits the viewport width`);
    assert.ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width + 0.5
      && box.y >= frame.y && box.y + box.height <= frame.y + frame.height + 0.5,
      `${name} fits inside ${container}`);
    const { clipped, touchTarget } = await element.evaluate(node => ({
      clipped: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
      touchTarget: node.matches("button, summary, input, select, a.button, a.text-link"),
    }));
    assert.equal(clipped, false, `${name} has no clipped content`);
    if (touchTarget) assert.ok(box.height >= 40, `${name} has a 40px touch target`);
    for (const [otherSelector, other] of previous) {
      assert.ok(box.x >= other.x + other.width || other.x >= box.x + box.width
        || box.y >= other.y + other.height || other.y >= box.y + box.height,
        `${name} does not overlap ${otherSelector}`);
    }
    previous.push([selector, box]);
  }
}

test("Root and legacy links open the same invitation and keep the code out of request URLs", options, async t => {
  const webappUrl = "https://app.meetgloss.test/";
  const { store, origin } = await gateway(t, { webappUrl });
  const { code } = store.issue();
  const context = await browser.newContext({ locale: "zh-CN" });
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async value => { window.copiedInvite = value; } },
      });
    });
    const page = await context.newPage();
    const requests = [];
    page.on("request", r => requests.push({ url: r.url(), method: r.method(), body: r.postData() }));
    const destinationRequests = [];
    await page.route(webappUrl + "**", async route => {
      destinationRequests.push(route.request().url());
      await route.fulfill({ contentType: "text/html", body: "<title>Gloss Web App</title>" });
    });

    const fragment = "#invite=" + code;
    const canonical = origin + "/" + fragment;
    const input = page.locator("#invite-input");
    const ready = page.locator("#invite-ready");
    const change = page.locator("#change-invite");
    const open = page.locator("#open-webapp");
    const windows = page.locator("#download button[type=submit]");
    const copy = page.locator("#copy");
    for (const invitePath of ["/", "/v1", "/v1/"]) {
      const response = await page.goto(origin + invitePath + fragment);
      assert.equal(response.status(), 200);
      assert.equal(response.request().redirectedFrom(), null);
      await ready.waitFor();
      assert.equal(page.url(), canonical);
      assert.ok(await input.isHidden());
      assert.ok(await change.isVisible());
      assert.ok(await windows.isEnabled());
      assert.ok(await copy.isEnabled());
      assert.equal(await open.getAttribute("href"), webappUrl + fragment);
    }
    assert.ok(requests.every(r => r.method === "GET"));
    assert.deepEqual(store.listInvites().items.map(i => i.status), ["pending"]);

    await change.click();
    await input.waitFor();
    assert.equal(page.url(), origin + "/");
    assert.ok(await windows.isDisabled());
    assert.ok(await copy.isDisabled());
    for (const invalid of ["glinv_incomplete", "https://elsewhere.test/v1" + fragment]) {
      await input.fill(invalid);
      assert.ok(await input.isVisible());
      assert.ok(await windows.isDisabled());
      assert.equal(await open.getAttribute("href"), webappUrl);
    }

    for (const entry of [code, origin + "/v1" + fragment, canonical]) {
      await page.goto(origin + "/");
      await input.fill(entry);
      await ready.waitFor();
      assert.equal(page.url(), canonical);
      assert.equal(await open.getAttribute("href"), webappUrl + fragment);
    }
    await copy.click();
    assert.equal(await page.evaluate(() => window.copiedInvite), canonical);
    const download = page.waitForEvent("download");
    await windows.click();
    assert.equal((await download).suggestedFilename(), "Gloss-Setup.exe");
    assert.deepEqual(requests.filter(r => r.method === "POST").map(r => [r.url, r.body]), [
      [origin + "/v1/download/windows", "code=" + code],
    ]);
    assert.deepEqual(store.listInvites().items.map(i => i.status), ["pending"]);

    await open.click();
    await page.waitForURL(webappUrl + fragment);
    assert.deepEqual(destinationRequests, [webappUrl]);
    assert.ok(requests.every(r => !r.url.includes(code)));
  } finally {
    await context.close();
  }
});

test("Language and appearance follow the browser, switch, and persist across reload", options, async t => {
  const { origin } = await gateway(t);
  const context = await browser.newContext({ locale: "en-US", colorScheme: "dark", viewport: { width: 1366, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(origin + "/");
    await page.getByRole("heading", { name: "Get started with Gloss" }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    const english = await page.locator(".entry-card h2").allTextContents();
    assert.deepEqual(english, [
      "Web App (PWA)", "Windows Desktop App", "Local Self-Hosted Build", "macOS Desktop App · Planned",
    ]);

    const darkBackground = await page.locator("body").evaluate(node => getComputedStyle(node).backgroundColor);
    await page.locator("#theme-toggle").click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.notEqual(await page.locator("body").evaluate(node => getComputedStyle(node).backgroundColor), darkBackground);
    await page.locator("#language-toggle").click();
    await page.getByRole("heading", { name: "开始使用 Gloss" }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    assert.deepEqual(await page.locator(".entry-card h2").allTextContents(), [
      "在线网页版（PWA）", "Windows 桌面版", "本机自部署版", "macOS 桌面版 · 规划中",
    ]);
    await page.reload();
    await page.getByLabel("邀请码或邀请链接", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.locator("#theme-toggle").click();
    await page.locator("#language-toggle").click();
    await page.getByLabel("Invitation code or link", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  } finally {
    await context.close();
  }
});

test("The initial page follows the system dark scheme without JavaScript", options, async t => {
  const { origin } = await gateway(t);
  const context = await browser.newContext({ colorScheme: "dark", javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(origin + "/");
    await page.getByRole("heading", { name: "开始使用 Gloss" }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    assert.deepEqual(await page.evaluate(() => ({
      scheme: getComputedStyle(document.documentElement).colorScheme,
      rootBackground: getComputedStyle(document.documentElement).backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
    })), { scheme: "dark", rootBackground: "rgb(16, 18, 24)", bodyBackground: "rgb(16, 18, 24)" });
  } finally {
    await context.close();
  }
});

test("The four cards reflow on mobile and the application runs under the strict content policy", options, async t => {
  const { store, origin } = await gateway(t, { applications: true, webappUrl: "https://app.meetgloss.test/", showGitHub: true });
  const { code } = store.issue();
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1366, height: 900 } });
  try {
    await context.addInitScript(() => {
      window.cspViolations = [];
      window.addEventListener("securitypolicyviolation", (event) => {
        window.cspViolations.push([event.violatedDirective, event.blockedURI]);
      });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
    await page.goto(origin + "/");
    await page.getByRole("heading", { name: "开始使用 Gloss" }).waitFor();
    const cards = await page.locator(".entry-card").all();
    assert.equal(cards.length, 4);
    const desktop = await Promise.all(cards.map(card => card.boundingBox()));
    assert.ok(desktop[0].x < desktop[1].x && desktop[0].y === desktop[1].y);
    assert.ok(desktop[2].x < desktop[3].x && desktop[2].y === desktop[3].y && desktop[0].y < desktop[2].y);
    await page.locator("#language-toggle").click();
    assert.equal(await page.locator("#local-title").textContent(), "Open-Source Local Build");
    assert.ok(await page.getByRole("link", { name: "View GitHub repository" }).isVisible());
    await page.locator("#language-toggle").click();
    const summary = page.locator("#apply-trial summary");
    await summary.click();
    await page.locator("#apply-form").waitFor();
    for (const viewport of [{ width: 360, height: 780 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const language of ["zh-CN", "en"]) {
        const layout = `${viewport.width}×${viewport.height} (${language})`;
        assert.equal(await page.locator("html").getAttribute("lang"), language);
        await assertMobileGroup(page, ".topbar-inner", [".brand", ".preferences"]);
        await assertMobileGroup(page, ".preferences", ["#theme-toggle", "#language-toggle"]);
        await assertMobileGroup(page, ".invitation", ["#manual-invite", "#apply-trial"]);
        await assertMobileGroup(page, "#manual-invite", ["[for=invite-input]", "#invite-input"]);
        await assertMobileGroup(page, "#apply-trial", ["#apply-trial summary", "#apply-form"]);
        await assertMobileGroup(page, "#apply-form", [
          "[for=apply-email]", "#apply-email", "[for=apply-region]", "#apply-region", "#apply-form button",
        ]);
        await assertMobileGroup(page, ".entry-choices", cards.map((_, i) => `.entry-card:nth-child(${i + 1})`));
        await assertMobileGroup(page, "[aria-labelledby=web-title]", ["#web-title", "#open-webapp"]);
        await assertMobileGroup(page, "[aria-labelledby=windows-title]", ["#windows-title", "#download-public", "#download-portable"]);
        await assertMobileGroup(page, "[aria-labelledby=local-title]", ["#local-title", ".entry-card .text-link"]);
        await assertMobileGroup(page, "[aria-labelledby=macos-title]", ["#macos-title"]);

        const mobile = await Promise.all(cards.map(card => card.boundingBox()));
        for (let i = 1; i < mobile.length; i++) {
          assert.ok(mobile[i].y >= mobile[i - 1].y + mobile[i - 1].height && mobile[i].x === mobile[0].x,
            `${layout}: the four cards stack in one column`);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
          `${layout}: page fits the viewport width`);

        await page.locator("#invite-input").fill(code);
        await assertMobileGroup(page, "#invite-ready", ["#invite-ready > div", "#change-invite"]);
        await assertMobileGroup(page, "[aria-labelledby=windows-title]", ["#windows-title", "#download button", "#copy"]);
        await page.locator("#change-invite").click();
        await page.locator("#language-toggle").click();
      }
    }

    await page.locator("#apply-email").fill("reader@example.test");
    await page.locator("#apply-region").selectOption("other");
    const submitted = page.waitForResponse(r => r.request().method() === "POST" && r.url() === origin + "/v1/invites/apply");
    await page.locator("#apply-form button[type=submit]").click();
    assert.equal((await submitted).status(), 202);
    await page.locator("#apply-status").filter({ hasText: /申请已收到/ }).waitFor();
    const [application] = store.listApplications();
    assert.equal(application.email, "reader@example.test");
    assert.equal(application.region, "other");
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    assert.deepEqual(errors, []);
    assert.equal(await page.locator("[style]").count(), 0);
    assert.deepEqual(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(reg => reg.scope)), []);
  } finally {
    await context.close();
  }
});
