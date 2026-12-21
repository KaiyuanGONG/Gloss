import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

// Renderer contract only. This shim cannot test native capture, the Dock,
// window ordering across Spaces or visibility to another participant.
for (const conflict of [false, true]) test(conflict
  ? "Mac preview keeps the overlay interactive when the recovery shortcut is unavailable"
  : "Mac preview requires an explicit overlay and honors native mouse recovery", {
  skip: !browser && "no browser could be started", timeout: 60_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    scene: "interview", speechPipeline: "v2", checkpoints: false, autoMinutes: false,
  }, { extraFiles: { "session.json": { source: "tab", utterances: [], answers: [], screens: [] } } });
  t.after(() => gloss.stop());
  const context = await browser.newContext({
    locale: "en-US", viewport: { width: 1440, height: 900 },
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/145.0.0.0 Electron/45.0 Safari/537.36",
  });
  t.after(() => context.close());
  context.setDefaultTimeout(12_000);
  const page = await context.newPage();
  await page.addInitScript(conflict => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "en", theme: "light" }));
    window.macCalls = { opened: 0, hidden: 0, clicks: [] };
    const open = window.open.bind(window);
    window.open = (...args) => {
      if (args[1] === "gloss-floating") window.macCalls.opened++;
      return open(...args);
    };
    window.glossNative = {
      platform: "darwin", captureProtected: false,
      setFloatingLayout() {},
      async setClickThrough(on) {
        window.macCalls.clicks.push(on);
        return on && !conflict && !window.lostKey;
      },
      onFloatingMouseRestored(handler) {
        window.restoreMouse = handler;
        return () => { window.restoreMouse = null; };
      },
      getUnavailableShortcuts: async () => conflict ? ["hide", "clickthrough"] : ["hide"],
      hideWindows() { window.macCalls.hidden++; },
      onShortcut(handler) {
        window.macShortcut = handler;
        return () => { window.macShortcut = null; };
      },
      onPickSource(handler) {
        window.macPicker = handler;
        return () => { window.macPicker = null; };
      },
    };
  }, conflict);
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  const tip = page.locator('[data-tip="interview-overlay"]');
  assert.match(await tip.innerText(), /may show both Gloss windows/);
  const opened = await page.evaluate(() => {
    window.macShortcut("assist");
    return window.macCalls.opened;
  });
  assert.equal(opened, 0, "requesting an answer must not reveal a floating window");

  for (const audio of [true, false]) {
    await page.evaluate(audio => { void window.macPicker([], audio); }, audio);
    const picker = page.getByRole("dialog", { name: "Choose what to share with Gloss" });
    const text = await picker.innerText();
    assert.match(text, /may show both Gloss windows/);
    assert.doesNotMatch(text, /never appear/);
    if (audio) assert.match(text, /audio from all apps/);
    await picker.getByRole("button", { name: "Close", exact: true }).click();
    await picker.waitFor({ state: "hidden" });
  }

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    tip.getByRole("button", { name: "Open top-most overlay" }).click(),
  ]);
  const warning = popup.locator('[data-floating-layout="compact"] [data-share-warning]');
  assert.match(await warning.innerText(), /may appear in screen shares/);
  const button = popup.getByRole("button", { name: "Click-through", exact: true });
  const banner = popup.locator("[data-click-through-banner]");
  if (conflict) {
    assert.equal(await button.isDisabled(), true);
    assert.match(await button.getAttribute("title"), /disabled.*⌘⌥⇧T/);
  } else {
    await button.click();
    assert.match(await banner.innerText(), /⌘⌥⇧T/);
    await page.evaluate(() => window.restoreMouse());
    await banner.waitFor({ state: "detached" });
    // The global key can be lost after the initial capability check.
    await page.evaluate(() => { window.lostKey = true; });
    await button.click();
    await page.getByText(/⌘⌥⇧T is in use or unavailable/).waitFor();
  }
  assert.equal(await banner.count(), 0);
  await warning.getByRole("button", { name: /Hide Gloss/ }).click();
  assert.deepEqual(await page.evaluate(() => window.macCalls), { opened: 1, hidden: 1, clicks: conflict ? [] : [true, true] });
  await page.locator("header").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: /Hide Gloss.*Restore from Dock/ }).click();
  // Menu actions run after Radix has removed the menu and restored focus.
  await page.waitForFunction(() => window.macCalls.hidden === 2);
  assert.equal(await page.evaluate(() => window.macCalls.hidden), 2);
});
