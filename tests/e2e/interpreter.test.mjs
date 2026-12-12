import test from "node:test";
import assert from "node:assert/strict";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

test("headphones start at the first formal clause before done, survive a retry and cancel on privacy", {
  skip: !browser && "no browser could be started", timeout: 50_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "browser", meetingLang: "en", targetLang: "zh", translateMode: "full", checkpoints: false,
  });
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  t.after(async () => { await context.close(); await gloss.stop(); });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    localStorage.setItem("gloss-interpreter", JSON.stringify({ on: true, onlyThem: false, voice: "fixture-voice" }));
    const voice = { name: "Test", lang: "zh-CN", voiceURI: "fixture-voice", localService: false };
    window.spokenLines = [];
    window.cancelCount = 0;
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [voice],
      speak: line => { window.spokenLines.push(line.text); window.playing = line; line.onstart?.(); },
      cancel: () => { window.cancelCount++; },
      addEventListener() {}, removeEventListener() {},
    } });
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() {
        const completed = [];
        window.feedSpeech = (text, final) => {
          const row = [{ transcript: text }]; row.isFinal = final;
          this.onresult({ results: [...completed, row] });
          if (final) completed.push(row);
        };
      }
      stop() { this.onend?.(); }
      abort() { this.stop(); }
    };
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (url !== "/api/translate" || init?.method !== "POST") return nativeFetch(url, init);
      const encode = packet => new TextEncoder().encode("data: " + JSON.stringify(packet) + "\n\n");
      const preview = JSON.parse(init.body).preview;
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          if (preview) {
            controller.enqueue(encode({ type: "delta", delta: "旧额度 50000。" }));
            controller.enqueue(encode({ type: "done" })); controller.close();
          } else {
            window.sendPacket = packet => controller.enqueue(encode(packet));
            window.finishPackets = () => controller.close();
          }
        },
      }), { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  const page = await context.newPage();
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await page.waitForFunction(() => window.feedSpeech);
  const sentence = "Welcome to the meeting, the budget is fifteen thousand.";
  await page.evaluate(text => window.feedSpeech(text, false), sentence);
  await page.getByText("旧额度 50000。", { exact: true }).waitFor();
  await page.evaluate(text => window.feedSpeech(text, true), sentence);
  await page.waitForFunction(() => window.sendPacket);
  assert.deepEqual(await page.evaluate(() => window.spokenLines), [], "the carried-over preview must stay silent");
  await page.evaluate(() => window.sendPacket({ type: "delta", delta: "欢迎大家。预算是 50,000。" }));
  await page.waitForFunction(() => window.spokenLines.length === 1);
  assert.deepEqual(await page.evaluate(() => window.spokenLines), ["欢迎大家。"], "done is still withheld");
  await page.evaluate(() => {
    window.playing.onend();
    window.sendPacket({ type: "reset" });
    window.sendPacket({ type: "delta", delta: "欢迎大家。预算是 15,000。尚未批准。" });
    window.sendPacket({ type: "done" }); window.finishPackets();
  });
  await page.waitForFunction(() => window.spokenLines.length === 2);
  assert.deepEqual(await page.evaluate(() => window.spokenLines), ["欢迎大家。", "预算是 15,000。尚未批准。"]);
  await page.evaluate(() => {
    window.sendPacket = undefined;
    window.feedSpeech("We will discuss the plan next.", true);
  });
  await page.waitForFunction(() => window.sendPacket);
  await page.evaluate(() => {
    window.sendPacket({ type: "delta", delta: "接下来讨论计划。" });
    window.sendPacket({ type: "done" }); window.finishPackets();
  });
  await page.getByText("接下来讨论计划。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.spokenLines.length), 2, "the newer utterance waits for its turn");
  const burst = ["第一个方案。", "第二个方案。", "第三个方案。", "第四个方案。"];
  for (const [i, translation] of burst.entries()) {
    await page.evaluate(i => {
      window.sendPacket = undefined;
      window.feedSpeech("Please check the proposed option number " + i + " today.", true);
    }, i);
    await page.waitForFunction(() => window.sendPacket);
    await page.evaluate(delta => {
      window.sendPacket({ type: "delta", delta });
      window.sendPacket({ type: "done" }); window.finishPackets();
    }, translation);
    await page.getByText(translation, { exact: true }).waitFor();
  }
  for (const [i, text] of ["接下来讨论计划。", ...burst].entries()) {
    await page.evaluate(() => window.playing.onend());
    await page.waitForFunction(n => window.spokenLines.length === n, i + 3);
    assert.equal(await page.evaluate(() => window.spokenLines.at(-1)), text);
  }
  await page.locator("header").getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("aside").getByRole("button", { name: "隐私" }).click();
  await dialog.getByRole("switch", { name: "本地隐私模式" }).click();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.cancelCount > 0);
  await page.evaluate(() => window.playing.onend?.());
  assert.equal(await page.evaluate(() => window.spokenLines.length), 7, "a late callback must not restart audio");
});
