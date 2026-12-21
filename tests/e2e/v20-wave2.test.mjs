import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no browser could be started", timeout: 90_000 };
test.after(cleanup);

function installDesktopHudFixture() {
  localStorage.setItem("gloss-appearance", JSON.stringify({ theme: "light", uiLang: "zh" }));
  const shortcutHandlers = new Set();
  const syncedShortcuts = [];
  window.fixtureSyncedShortcuts = syncedShortcuts;
  window.fixtureTriggerShortcut = (name) => {
    for (const fn of shortcutHandlers) fn(name);
  };
  window.glossNative = {
    captureProtected: true,
    platform: "win32",
    onShortcut(handler) {
      shortcutHandlers.add(handler);
      return () => shortcutHandlers.delete(handler);
    },
    async syncGlobalShortcuts(overrides) {
      syncedShortcuts.push(overrides);
      return { unavailable: [], clickThroughAvailable: overrides?.clickthrough !== "" };
    },
    async getShortcutStatus() {
      return { unavailable: [], clickThroughAvailable: true };
    },
    async setClickThrough(on) {
      return Boolean(on);
    },
    onFloatingMouseRestored() {
      return () => {};
    },
    setFloatingLayout(layout, height) {
      void window.resizeHudPopup?.(layout, height);
    },
    unlockFloatingHeight() {},
    onFloatingState() {
      return () => {};
    },
    async getFloatingState() {
      return { compactHeightLocked: false };
    },
    setFloatingOpacity() {},
  };
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#f4f4f5";
    ctx.font = "28px monospace";
    ctx.fillText("def solve(a, dp): # LeetCode", 24, 90);
    const stream = canvas.captureStream(5);
    const audio = new AudioContext();
    await audio.resume();
    const destination = audio.createMediaStreamDestination();
    const marker = audio.createOscillator();
    const quiet = audio.createGain();
    quiet.gain.value = 0.00001;
    marker.connect(quiet).connect(destination);
    marker.start();
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    const timer = setInterval(() => {
      ctx.fillRect(0, 0, 1, 1);
    }, 150);
    window.addEventListener("pagehide", () => {
      clearInterval(timer);
      void audio.close();
    }, { once: true });
    return stream;
  };
}

test("Snap & Solve streams 3-layer code before screen summary completes, copies raw array subscripts, cycles HUD layers/paging, and syncs rebound shortcuts", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    scene: "interview",
    screenMode: "image",
    meetingLang: "en",
    targetLang: "zh",
    checkpoints: false,
    autoMinutes: false,
  });
  const viewport = { width: 1366, height: 768 };
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Electron/45.0 Safari/537.36",
  });
  context.setDefaultTimeout(15_000);
  t.after(async () => {
    await context.close();
    await gloss.stop();
  });

  let popup;
  let requestedSize;
  await context.exposeBinding("resizeHudPopup", async (_source, layout, height) => {
    const width = 500;
    const nextHeight = layout === "full" ? 640 : Math.max(120, Math.min(720, Number(height) || 220));
    requestedSize = { width, height: nextHeight };
    if (popup && !popup.isClosed()) await popup.setViewportSize(requestedSize);
  });
  await context.addInitScript(() => {
    Object.defineProperty(screen, "availHeight", { configurable: true, get: () => 768 });
  });
  await context.addInitScript(installDesktopHudFixture);

  const page = await context.newPage();
  page.on("popup", (opened) => {
    popup = opened;
    if (requestedSize) void opened.setViewportSize(requestedSize);
  });

  const asks = [];
  const codeBlock = [
    "```python",
    "def solve(a: list[int], dp: list[list[int]]) -> int:",
    ...Array.from({ length: 18 }, (_, i) => `    step_${i} = a[0] + dp[1][2] + ${i}`),
    "    return a[0] + dp[1][2]",
    "```",
  ].join("\n");
  const solveRaw = [
    "---REPLY---",
    "I would use dynamic programming to combine the base array value with our cached transition table. That keeps each lookup constant time.",
    "---DETAIL---",
    codeBlock,
    "---FOLLOWUPS---",
    "- Can we optimize the space complexity to O(n)?",
    "- What if the input array is empty?",
  ].join("\n");

  await page.route("**/api/screens/inspect", (route) =>
    route.fulfill({ json: { text: "def solve(a, dp)", boxes: [] } }),
  );
  // Let the real Node /api/screens route write the JPEG and emit `stored` immediately!
  await page.route("**/api/ask", async (route) => {
    const body = route.request().postDataJSON();
    asks.push(body);
    const reply = asks.length === 1 ? solveRaw : "---REPLY---\nYes, rolling rows drops space to O(n).";
    const events = [
      { type: "delta", delta: reply, firstTokenMs: 12, model: "fixture-vl" },
      { type: "done", totalMs: 25, firstTokenMs: 12, imageAttached: Boolean(body.attachImage) },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    await route.fulfill({ contentType: "text/event-stream", body: events });
  });

  await page.goto(gloss.url, { waitUntil: "networkidle" });

  // Start computer-audio + screen sharing and confirm full-screen region.
  await page.getByRole("radio", { name: "线上会议" }).click();
  await page.getByRole("switch", { name: "也收我的麦克风" }).uncheck();
  await page.getByRole("switch", { name: "读共享画面" }).check();
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await page.locator("header").getByText("聆听中", { exact: true }).waitFor();
  await page.getByRole("button", { name: "读整个画面" }).click();

  // Trigger global shortcut assistSnap (Ctrl+Alt+Shift+A): opens floating HUD and dispatches solve immediately.
  const popupPromise = page.waitForEvent("popup");
  await page.evaluate(() => window.fixtureTriggerShortcut("assistSnap"));
  const floating = await popupPromise;
  await floating.locator('[data-floating-layout="compact"]').waitFor();

  // Answer card renders in main window BEFORE screen summary has even finished!
  const card = page.locator("[data-answer]").first();
  await card.locator("[data-answer-detail]").waitFor();
  assert.equal(asks.length, 1);
  assert.equal(asks[0].intent, "solve");
  assert.equal(asks[0].web, false);

  // Copy code preserves a[0] + dp[1][2] verbatim without citation-stripping corruption.
  await card.locator("[data-copy-code]").click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /return a\[0\] \+ dp\[1\]\[2\]/);
  assert.doesNotMatch(copied, /```/);

  // Compact HUD starts on spoken reply layer, cycles to detail (code) layer, and scrolls via global shortcuts.
  await floating.locator('[data-compact-layer="reply"]').waitFor();
  await page.evaluate(() => window.fixtureTriggerShortcut("cycleLayer"));
  await floating.locator('[data-compact-layer="detail"]').waitFor();

  const scroller = floating.locator("[data-compact-layer-scroll]");
  await floating.waitForFunction(() => {
    const el = document.querySelector("[data-compact-layer-scroll]");
    return el && el.scrollHeight > el.clientHeight;
  });
  await page.evaluate(() => window.fixtureTriggerShortcut("scrollDown"));
  await floating.waitForFunction(() => {
    const el = document.querySelector("[data-compact-layer-scroll]");
    return el && el.scrollTop > 0;
  });
  assert.ok((await scroller.evaluate((el) => el.scrollTop)) > 0);

  // Next cycleLayer moves to captions-only mode.
  await page.evaluate(() => window.fixtureTriggerShortcut("cycleLayer"));
  await floating.locator('[data-floating-layer="captions"]').waitFor();
  assert.equal(await floating.locator("[data-compact-layer]").count(), 0);

  // Clicking a predicted follow-up pill binds the same screenId.
  const firstScreenId = asks[0].screen?.id;
  assert.ok(firstScreenId);
  assert.equal(asks[0].attachImage, true);
  await card.locator("[data-followup]").first().click();
  await page.waitForFunction(() => document.querySelectorAll("[data-answer]").length === 2);
  assert.equal(asks.length, 2);
  assert.equal(asks[1].screen?.id, firstScreenId);

  // Rebind assistSnap in Settings → 全局快捷键 and verify Electron IPC syncs it.
  await page.locator('[data-action="open-settings"]').click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("aside").getByRole("button", { name: "全局快捷键" }).click();
  const snapInput = dialog.locator("#shortcut-assistSnap");
  await snapInput.waitFor();
  await snapInput.fill("Ctrl+Alt+K");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() =>
    window.fixtureSyncedShortcuts.some((item) => item && item.assistSnap === "Ctrl+Alt+K"),
  );
});

test("Companion dialog pairs with approval banner IP, clears consumed QR on deny, and discloses LAN route", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider);
  const { page, close } = await openApp(browser, gloss.url);
  t.after(async () => {
    await close();
    await gloss.stop();
  });

  const qr1 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  const qr2 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
  let hostState = {
    supported: true,
    running: false,
    interfaces: [{ name: "Wi-Fi", address: "192.168.1.10" }],
    selectedIpv4: null,
    port: null,
    pairUrl: null,
    qrSvg: null,
    fingerprint: null,
    expiresAt: null,
    pendingRequest: null,
    connectedDevice: null,
    privacyBlocked: false,
  };

  await page.route("**/api/companion/host/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/active")) {
      return route.fulfill({ json: { active: Boolean(hostState.connectedDevice) } });
    }
    if (pathname.endsWith("/status")) {
      return route.fulfill({ json: hostState });
    }
    if (pathname.endsWith("/start")) {
      const body = route.request().postDataJSON();
      hostState = {
        ...hostState,
        running: true,
        selectedIpv4: body.selectedIpv4,
        port: 54321,
        qrSvg: qr1,
        fingerprint: "AA:BB:CC:DD:EE:FF",
        expiresAt: Date.now() + 90_000,
      };
      return route.fulfill({ json: hostState });
    }
    if (pathname.endsWith("/renew")) {
      hostState = { ...hostState, qrSvg: qr2, expiresAt: Date.now() + 90_000, pendingRequest: null };
      return route.fulfill({ json: hostState });
    }
    if (pathname.endsWith("/approve")) {
      const { allowed } = route.request().postDataJSON();
      hostState = {
        ...hostState,
        qrSvg: null,
        expiresAt: null,
        connectedDevice: allowed ? { deviceName: "My iPhone", remoteIp: "192.168.1.25" } : null,
        pendingRequest: null,
      };
      return route.fulfill({ json: hostState });
    }
    if (pathname.endsWith("/disconnect")) {
      hostState = { ...hostState, connectedDevice: null, qrSvg: null, expiresAt: null };
      return route.fulfill({ json: hostState });
    }
    if (pathname.endsWith("/stop")) {
      hostState = { ...hostState, running: false, connectedDevice: null, pendingRequest: null, qrSvg: null };
      return route.fulfill({ json: hostState });
    }
    return route.fulfill({ json: { active: Boolean(hostState.connectedDevice), actions: [] } });
  });

  await page.locator('[data-action="open-companion"]').click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "开启手机副屏" }).click();
  await dialog.getByAltText("手机副屏配对二维码").waitFor();
  assert.match(await dialog.innerText(), /核对 TLS 证书指纹/);

  // Close dialog while phone requests pairing; top banner must display device name + remoteIp.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  hostState = {
    ...hostState,
    qrSvg: null,
    expiresAt: null,
    pendingRequest: { requestId: "req-1", deviceName: "My iPhone", remoteIp: "192.168.1.25" },
  };
  const banner = page.getByRole("status").filter({ hasText: "My iPhone (192.168.1.25)" });
  await banner.waitFor();

  // Deny request: re-opening dialog must NOT show the consumed stale QR code.
  await banner.getByRole("button", { name: "拒绝" }).click();
  await banner.waitFor({ state: "hidden" });
  await page.locator('[data-action="open-companion"]').click();
  await dialog.getByText("请刷新二维码").waitFor();
  assert.equal(await dialog.getByAltText("手机副屏配对二维码").count(), 0);

  // Renew QR, receive request, and Allow.
  await dialog.getByRole("button", { name: "刷新二维码" }).click();
  await dialog.getByAltText("手机副屏配对二维码").waitFor();
  hostState = {
    ...hostState,
    qrSvg: null,
    pendingRequest: { requestId: "req-2", deviceName: "My iPhone", remoteIp: "192.168.1.25" },
  };
  await dialog.getByRole("button", { name: "允许" }).click();
  await dialog.getByText("My iPhone (192.168.1.25)").waitFor();
  await page.keyboard.press("Escape");

  // Top-bar connected dot + Settings → Where data goes shows LAN companion disclosure.
  await page.locator('[data-action="open-companion"] [aria-label="已连接"]').waitFor();
  await page.locator('[data-action="open-settings"]').click();
  const settings = page.getByRole("dialog");
  await settings.locator("aside").getByRole("button", { name: "数据去向" }).click();
  await settings.locator('[data-route="companion"]').waitFor();
  assert.match(await settings.locator('[data-route="companion"]').innerText(), /手动批准.*同一局域网.*自签名 HTTPS/);
});
