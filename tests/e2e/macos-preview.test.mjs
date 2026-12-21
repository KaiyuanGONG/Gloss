import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

// Desktop web contents + mocked Electron bridge and generated Web Audio only.
// Native permission dialogs and audio routing require physical Macs.
const browser = await launchBrowser();
test.after(cleanup);
const opts = { skip: !browser && "no browser could be started", timeout: 65_000 };
const snapshots = process.env.GLOSS_MAC_QA_SHOTS;
async function capture(page, name) {
  if (snapshots) await page.screenshot({ path: path.join(snapshots, name + ".png"), fullPage: false });
}
async function open(t, device, width = 1120, locale = "en-US") {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, { privacy: true, speechPipeline: "v2" });
  const context = await browser.newContext({
    locale, viewport: { width, height: 800 },
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/145.0.0.0 Electron/45.6.1 Safari/537.36",
  });
  // Shut down the page first, so pending local fetches are never cut off by a
  // server teardown while the browser is still recording console errors.
  t.after(async () => {
    try { await context.close(); }
    finally { await gloss.stop(); }
  });
  context.setDefaultTimeout(14_000);
  const page = await context.newPage();
  const errors = [], external = [], requests = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (["error", "warning"].includes(m.type())) errors.push(m.text()); });
  page.on("request", r => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/")) requests.push(url.pathname);
    if (/^https?:$/.test(url.protocol) && url.origin !== new URL(gloss.url).origin) external.push(url.origin);
  });
  await page.addInitScript(device => {
    window.testState = { calls: [], sources: [], mode: "active", clipboard: "", settings: [], access: "granted" };
    const state = window.testState;
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async text => { if (state.manual) throw Error("denied"); state.clipboard = text; },
    } });
    window.glossNative = {
      platform: "darwin", captureProtected: false,
      previewDevice: async () => device,
      previewLibraries: async () => device ? { sherpa: true, canvas: true } : null,
      requestMicrophone: async () => {
        if (state.mode === "ask") return new Promise(resolve => { state.grant = () => resolve("granted"); });
        return state.access;
      },
      cancelPreviewPick: () => { state.cancelled = true; },
      getMediaAccessStatus: async () => state.access,
      openMediaSettings: async kind => { state.settings.push(kind); return true; },
      getUnavailableShortcuts: async () => [],
      onOpenMacCheck(callback) { state.openCheck = callback; return () => { state.openCheck = null; }; },
      onPickSource(callback) { state.pick = callback; return () => { state.pick = null; }; },
    };
    async function media(kind) {
      state.calls.push(kind);
      const mode = state.mode;
      if (mode === "deny") throw new DOMException("private error", "NotAllowedError");
      if (mode === "pick") {
        const picked = await state.pick([{ id: "window:1", kind: "window", name: "Guide", thumbnail: "/favicon.svg" }], true);
        if (!picked) throw new DOMException("cancelled", "AbortError");
      }
      if (mode === "pending") await new Promise(resolve => { state.resolve = resolve; });
      const ctx = new AudioContext({ sinkId: { type: "none" }, latencyHint: 0.020 });
      const target = ctx.createMediaStreamDestination();
      const gain = ctx.createGain();
      gain.gain.value = mode === "quiet" || mode === "lost" ? 0 : 0.1;
      const tone = ctx.createOscillator();
      tone.connect(gain).connect(target);
      tone.start();
      await ctx.resume();
      const stream = target.stream;
      if (kind === "system") {
        const canvas = document.createElement("canvas");
        canvas.getContext("2d").fillRect(0, 0, 2, 2);
        stream.addTrack(canvas.captureStream(1).getVideoTracks()[0]);
      }
      if (mode === "missing") stream.getAudioTracks()[0].stop();
      state.sources.push(stream);
      return stream;
    }
    navigator.mediaDevices.getUserMedia = () => media("mic");
    navigator.mediaDevices.getDisplayMedia = () => media("system");
  }, device);
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  assert.equal(new URL(page.url()).origin, new URL(gloss.url).origin);
  assert.match(await page.title(), /Gloss/);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.equal(await page.locator("[data-mac-check]").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(await page.evaluate(() => window.testState.calls), []);
  assert.deepEqual(requests, [], "no meeting or provider requests before entering Gloss");
  t.after(() => {
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  });
  return page;
}
const intel = { os: "13.7.8", arch: "x64", audio: "limited", translated: false };
const apple = { os: "14.2.1", arch: "arm64", audio: "test", translated: false };
const lane = (p, k) => p.locator('[data-mac-lane="' + k + '"]');
const click = (p, name) => p.getByRole("button", { name, exact: true }).click();
const setMode = (p, mode) => p.evaluate(mode => { window.testState.mode = mode; }, mode);
const stopped = p => p.waitForFunction(() => window.testState.sources.length &&
  window.testState.sources.every(s => s.getTracks().every(track => track.readyState === "ended")));

test("Mac preview identifies a limited Intel Mac, switches language and safely copies real test states", opts, async t => {
  const p = await open(t, intel, 1120, "zh-CN");
  assert.match(await p.locator("[data-mac-device]").innerText(), /Intel · macOS 13\.7\.8/);
  await p.getByText(/低于 14.2/).waitFor();
  await capture(p, "mac-intel-zh");
  await click(p, "English");
  await p.getByText(/Below macOS 14.2/).waitFor();
  await click(p, "Test microphone");
  await lane(p, "mic").getByText(/Signal detected/).waitFor();
  await stopped(p);
  await setMode(p, "pick");
  await click(p, "Test computer audio");
  await p.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await lane(p, "system").getByText(/Stopped or no source/).waitFor();
  await click(p, "Test computer audio");
  await p.getByRole("dialog").getByRole("button", { name: "Guide" }).click();
  await lane(p, "system").getByText(/Signal detected/).waitFor();
  await stopped(p);
  await click(p, "Copy check results");
  const report = await p.evaluate(() => window.testState.clipboard);
  assert.match(report, /^Gloss [\d.]+-r8 \| CPU=x64 \| macOS=13\.7\.8 \| Rosetta=0 \| Sherpa=ok \| Canvas=ok \| Mic=signal \| System=signal$/);
  await capture(p, "mac-intel-en");
  await click(p, "Open Gloss");
  await p.locator("[data-mac-check]").waitFor({ state: "detached" });
  await p.getByRole("button", { name: "Start listening" }).first().waitFor();
  assert.equal(await p.evaluate(() => localStorage.getItem("gloss-mac-checked")), "1");
  await p.reload({ waitUntil: "networkidle" });
  assert.equal(await p.locator("[data-mac-check]").count(), 0);
  await p.getByRole("button", { name: "Start listening" }).first().waitFor();
  await p.evaluate(() => {
    window.testState.mode = "pick";
    window.testState.openCheck();
  });
  await p.locator("[data-mac-check]").waitFor();
  await click(p, "Test computer audio");
  await p.getByRole("dialog", { name: "Choose what to share with Gloss" }).getByRole("button", { name: "Guide" }).click();
  await lane(p, "system").getByText(/Signal detected/).waitFor();
  await stopped(p);
  await click(p, "Back to Gloss");
  await p.locator("[data-mac-check]").waitFor({ state: "detached" });
  assert.equal(await p.evaluate(() => typeof window.testState.pick), "function");
});

test("Mac preview checks Apple Silicon, recovers from denial, silence and disconnected tracks", opts, async t => {
  const p = await open(t, apple, 860);
  assert.match(await p.locator("[data-mac-device]").innerText(), /Apple Silicon · macOS 14\.2\.1/);
  await capture(p, "mac-arm-en");
  await setMode(p, "deny");
  await p.evaluate(() => { window.testState.access = "denied"; });
  await click(p, "Test microphone");
  await lane(p, "mic").getByText(/Access restricted/).waitFor();
  assert.deepEqual(await p.evaluate(() => window.testState.calls), []);
  await click(p, "Open System Settings");
  assert.deepEqual(await p.evaluate(() => window.testState.settings), ["microphone"]);
  await p.evaluate(() => { window.testState.access = "granted"; });
  await setMode(p, "quiet");
  await click(p, "Test microphone");
  await lane(p, "mic").getByText(/Listening for/).waitFor();
  assert.ok(await p.getByRole("button", { name: "Test computer audio" }).isDisabled());
  await lane(p, "mic").getByText(/No clear signal/).waitFor();
  await stopped(p);
  await setMode(p, "lost");
  await click(p, "Test computer audio");
  await lane(p, "system").getByText(/Listening for/).waitFor();
  await p.evaluate(() => {
    const s = window.testState.sources.at(-1);
    if (s.getVideoTracks()[0].readyState !== "ended") throw Error("Video should stop immediately");
    s.getAudioTracks()[0].stop();
  });
  await lane(p, "system").getByText(/Input disconnected/).waitFor();
  await setMode(p, "missing");
  await click(p, "Test computer audio");
  await lane(p, "system").getByText(/No audio track/).waitFor();
  await stopped(p);
  await p.evaluate(() => { window.testState.manual = true; });
  await click(p, "Copy check results");
  const value = await p.getByRole("textbox").inputValue();
  assert.match(value, /Mic=quiet \| System=missing/);
  assert.doesNotMatch(value, /private error|User|window:|Guide/);
});

test("Mac preview handles failed device checks and closes a late permission result after exit", opts, async t => {
  const p = await open(t, null, 390);
  await p.getByText(/Check About This Mac/).waitFor();
  await setMode(p, "ask");
  await click(p, "Test microphone");
  await click(p, "Stop");
  await p.evaluate(() => window.testState.grant());
  assert.deepEqual(await p.evaluate(() => window.testState.calls), []);
  await setMode(p, "pending");
  await click(p, "Test microphone");
  await click(p, "Stop");
  await p.evaluate(() => window.testState.resolve());
  await stopped(p);
  await click(p, "Test computer audio");
  await p.waitForFunction(() => window.testState.calls.length === 2);
  await click(p, "Open Gloss");
  await p.evaluate(() => window.testState.resolve());
  await p.waitForFunction(() => window.testState.sources.length === 2);
  await stopped(p);
  assert.equal(await p.evaluate(() => window.testState.cancelled), true);
});
