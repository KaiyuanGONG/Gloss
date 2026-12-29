import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { cleanup, launchBrowser, root } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);
const snapshots = process.env.GLOSS_MAC_QA_SHOTS;
const start = pathToFileURL(path.join(root, "mac-checklist.html")).href;
const intel = "Gloss 2.0.0-r8 | CPU=x64 | macOS=13.7.8 | Rosetta=0 | Sherpa=ok | Canvas=ok | Mic=signal | System=idle";
const apple = "Gloss 2.0.0-r8 | CPU=arm64 | macOS=15.2 | Rosetta=0 | Sherpa=ok | Canvas=failed | Mic=quiet | System=signal";

async function setup(t, locale, width) {
  const page = await browser.newPage({ locale, viewport: { width, height: 860 } });
  const errors = [], requests = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (["error", "warning"].includes(m.type())) errors.push(m.text()); });
  page.on("request", r => { if (!r.url().startsWith("file:")) requests.push(r.url()); });
  await page.addInitScript(() => {
    // No OS clipboard, network speech, microphone or system volume changes.
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async v => { if (window.manual) throw Error("not available"); window.copied = v; },
    } });
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [{ lang: "en-US", localService: false }, ...(window.voice ? [{ lang: "en-GB", localService: true }] : [])],
      speak: line => { window.voiceUsed = line.voice; line.onstart(); line.onend(); },
      cancel: () => {},
    } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  });
  await page.goto(start, { waitUntil: "load" });
  assert.equal(page.url(), start);
  assert.match(await page.title(), /Gloss Preview.*Mac/);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  assert.equal(await page.locator("h1").isVisible(), true);
  assert.equal(await page.locator("#items select").count(), 13);
  return page;
}

const opts = { skip: !browser && "no browser could be started", timeout: 40_000 };
test("Mac offline guide keeps both languages, narrow layouts and feedback in sync", opts, async t => {
  const page = await setup(t, "zh-CN", 1180);
  assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
  const report = page.locator("#report");
  await page.locator("#diagnostic").fill(intel);
  assert.equal(await page.locator("#chip").inputValue(), "Intel");
  assert.equal(await page.locator("#os").inputValue(), "13.7.8");
  assert.match(await page.locator("#parsed").innerText(), /可跳过/);
  assert.equal(await page.locator("#progress").getAttribute("value"), "0");
  await page.locator("#client").fill("Test client");
  await page.locator("#notes").fill("Trial <script>1</script>");
  await page.locator("#single").selectOption("4");
  await page.locator("#items select").nth(0).selectOption("1");
  await page.locator("#items select").nth(1).selectOption("2");
  await page.locator("#items select").nth(2).selectOption("3");
  for (const width of [1180, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 860 });
    for (const locale of ["zh", "en"]) {
      await page.locator("#" + locale).click();
      assert.equal(await page.locator("#" + locale).getAttribute("aria-pressed"), "true");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await page.locator("#progress").getAttribute("value"), "3");
      assert.equal(await page.locator("#single").inputValue(), "4");
      assert.equal(await page.locator("#items select").nth(1).inputValue(), "2");
      assert.ok((await report.inputValue()).includes(intel));
      assert.match(await report.inputValue(), /Test client/);
      assert.match(await report.inputValue(), /Trial <script>1<\/script>/);
      if (locale === "en") {
        assert.match(await page.locator("#counter").innerText(), /Pass 1.*Issue 1.*Skipped 1/);
        assert.match(await page.locator("#parsed").innerText(), /optional/);
        assert.doesNotMatch(await page.locator("body").innerText().then(s => s.replace("中文", "")), /[\u4e00-\u9fff]/);
      }
      if (snapshots && [390,1180].includes(width)) {
        await page.evaluate(() => window.scrollTo(0,0));
        await page.screenshot({ path: path.join(snapshots, "guide-" + locale + "-" + width + ".png") });
      }
    }
  }
  await page.locator("#gate summary").click();
  assert.match(await page.locator("#gate").innerText(), /Open Anyway/);
  assert.equal(await page.locator("#apple").getAttribute("href"), "https://support.apple.com/en-us/102445");
  await page.locator('[href="#full-test"]').click();
  assert.equal(await page.locator("#full-test").evaluate(el => el.open), true);
  await page.locator("#copy").click();
  assert.equal(await page.evaluate(() => window.copied), await report.inputValue());
  await page.evaluate(() => { window.manual = true; });
  await page.locator("#copy").click();
  assert.match(await page.locator("#message").innerText(), /Press ⌘C/);
  assert.equal(await report.evaluate(el => el.selectionEnd - el.selectionStart), (await report.inputValue()).length);
});

test("Mac guide accepts only status fields and can play a local sample or tone with no network", opts, async t => {
  const page = await setup(t, "en-GB", 970);
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.locator("#diagnostic").fill(apple);
  assert.equal(await page.locator("#chip").inputValue(), "Apple Silicon");
  assert.equal(await page.locator("#os").inputValue(), "15.2");
  assert.match(await page.locator("#parsed").innerText(), /report the component status.*quiet/);
  await page.locator("#diagnostic").fill(apple + " | Private=discard me");
  assert.match(await page.locator("#parsed").innerText(), /Unrecognized/);
  assert.doesNotMatch(await page.locator("#report").inputValue(), /discard me|arm64/);
  await page.locator("#play").click();
  assert.match(await page.locator("#playing").innerText(), /No local voice/);
  assert.equal(await page.evaluate(() => window.voiceUsed), undefined);
  await page.evaluate(() => { window.voice = true; });
  await page.locator("#play").click();
  assert.deepEqual(await page.evaluate(() => window.voiceUsed), { lang: "en-GB", localService: true });
  await page.locator("#tone").click();
  await page.getByText("Playing three tones").waitFor();
  await page.getByText("Tones finished").waitFor();
  await page.locator("#halt").click();
  assert.equal(await page.locator("#playing").innerText(), "");
});
