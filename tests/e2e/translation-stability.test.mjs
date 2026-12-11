import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { translationRevisionRate } from "../../src/lib/translation-revisions.mjs";

const browser = await launchBrowser();
test.after(cleanup);

test("A confirmed caption keeps the visible draft while its final translation is pending", {
  skip: !browser && "no browser could be started", timeout: 55_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "browser", meetingLang: "en", targetLang: "zh", translateMode: "full", checkpoints: false,
  });
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  t.after(async () => { await context.close(); await gloss.stop(); });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    class Recognition {
      start() { window.feedSpeech = (text, final) => {
        const row = [{ transcript: text }];
        row.isFinal = final;
        this.onresult?.({ results: [row] });
      }; }
      stop() { this.onend?.(); }
      abort() { this.stop(); }
    }
    window.SpeechRecognition = window.webkitSpeechRecognition = Recognition;
  });
  const page = await context.newPage();
  const expected = "我们有十五个名额，";
  const confirmed = "我们有十五个名额，不能增加。";
  const finalStarted = Promise.withResolvers(), release = Promise.withResolvers();
  const packets = text => [{ type: "delta", delta: text }, { type: "done", model: "fixture" }]
    .map(p => "data: " + JSON.stringify(p) + "\n\n").join("");
  await page.route("**/api/translate", async route => {
    const body = route.request().postDataJSON();
    if (!body.preview) {
      finalStarted.resolve(body);
      await release.promise;
    }
    await route.fulfill({ contentType: "text/event-stream", body: packets(body.preview ? expected : confirmed) }).catch(() => {});
  });
  try {
    await page.goto(gloss.url, { waitUntil: "networkidle" });
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.waitForFunction(() => !!window.feedSpeech);
    await page.evaluate(() => window.feedSpeech("We have fifteen slots,", false));
    await page.getByText(expected, { exact: true }).waitFor();
    await page.evaluate(() => window.feedSpeech("We have fifteen slots, and cannot add more.", true));
    const request = await finalStarted.promise;
    assert.equal(request.text, "We have fifteen slots, and cannot add more.");
    assert.doesNotMatch(JSON.stringify(request), /previous_?translation|我们有十五个名额/i);
    const row = page.locator("[data-utterance]").filter({ hasText: "We have fifteen slots" });
    await row.getByText(expected, { exact: true }).waitFor();
    release.resolve();
    await row.getByText(confirmed, { exact: true }).waitFor();
  } finally { release.resolve(); }
});

test("A final translation restarting after its displayed text grew never shrinks the rendered caption", {
  skip: !browser && "no browser could be started", timeout: 55_000,
}, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    sttEngine: "browser", meetingLang: "en", targetLang: "zh", translateMode: "full", checkpoints: false,
  });
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  t.after(async () => { await context.close(); await gloss.stop(); });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() {
        window.feedFinal = () => {
          const row = [{ transcript: "Alex reviewed the pilot today." }]; row.isFinal = true;
          this.onresult({ results: [row] });
        };
      }
      stop() { this.onend?.(); }
    };
    const fetch = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (url !== "/api/translate" || init?.method !== "POST") return fetch(url, init);
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          window.pushPacket = packet => controller.enqueue(encoder.encode("data: " + JSON.stringify(packet) + "\n\n"));
          window.finishPackets = () => controller.close();
        },
      }), { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  const page = await context.newPage();
  await page.goto(gloss.url, { waitUntil: "networkidle" });
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await page.waitForFunction(() => window.feedFinal);
  await page.evaluate(() => window.feedFinal());
  await page.waitForFunction(() => window.pushPacket);
  const row = page.locator("[data-utterance]").first();
  const first = "Alex 今天审阅了试点。", last = "Alex 今天评估了整个试点项目。";
  await page.evaluate(delta => window.pushPacket({ type: "delta", delta }), first);
  await row.getByText(first, { exact: true }).waitFor();
  await page.evaluate(() => {
    window.pushPacket({ type: "reset" });
    window.pushPacket({ type: "delta", delta: "Alex" });
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await row.getByText(first, { exact: true }).isVisible(), "the retry has only produced four characters");
  await page.evaluate(rest => {
    window.pushPacket({ type: "delta", delta: rest }); window.pushPacket({ type: "done", model: "fixture" }); window.finishPackets();
  }, last.slice(4));
  await row.getByText(last, { exact: true }).waitFor();
});

for (const fixture of [
  { from: "en", to: "zh", a: "Alex reviewed the USD 15,000 budget,", b: "but did not approve it.", x: "Alex 审阅了 15,000 美元的预算，", y: "但没有批准。" },
  { from: "zh", to: "en", a: "陈琳审阅了15,000美元的预算，", b: "但没有批准。", x: "Chen Lin reviewed the USD 15,000 budget,", y: "but did not approve it." },
  { from: "zh", to: "fr", a: "陈琳审阅了15,000美元的预算，", b: "但没有批准。", x: "Chen Lin a examiné le budget de 15 000 dollars,", y: "mais ne l’a pas approuvé." },
]) {
  test(`Recorded UI timings for a name, amount and negation in ${fixture.from} → ${fixture.to}`, {
    skip: !browser && "no browser could be started", timeout: 55_000,
  }, async t => {
    const { from, to, a, b, x, y } = fixture;
    const provider = await fakeProvider();
    const gloss = await startGloss(provider, {
      sttEngine: "browser", meetingLang: from, targetLang: to, translateMode: "full", checkpoints: false,
    });
    const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
    t.after(async () => { await context.close(); await gloss.stop(); });
    await context.addInitScript(() => {
      localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() { window.feedSpeech = (text, final) => {
          const row = [{ transcript: text }]; row.isFinal = final; this.onresult({ results: [row] });
        }; }
        stop() { this.onend?.(); }
      };
    });
    const page = await context.newPage();
    const requests = [];
    const join = to === "zh" ? "" : " ";
    const full = x + join + y;
    await page.route("**/api/translate", async route => {
      const body = route.request().postDataJSON(); requests.push(body);
      const normalize = text => text.replace(/\s+/gu, "");
      const translated = body.preview ? (normalize(body.text) === normalize(a) ? x : normalize(body.text) === normalize(b) ? y : null) : full;
      assert.ok(translated, body.text);
      const packets = [{ type: "delta", delta: translated }, { type: "done", model: "fixture" }];
      await route.fulfill({ contentType: "text/event-stream", body: packets.map(p => "data: " + JSON.stringify(p) + "\n\n").join("") });
    });
    await page.goto(gloss.url, { waitUntil: "networkidle" });
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.waitForFunction(() => !!window.feedSpeech);
    await page.evaluate(({ x, full, a }) => {
      const state = window.measurements = { start: performance.now(), history: [] };
      const observe = () => {
        const text = document.body.textContent;
        const visible = text.includes(full) ? full : text.includes(x) ? x : "";
        if (visible && visible !== state.history.at(-1)) {
          state.first ??= performance.now();
          state.history.push(visible);
        }
        if (state.confirmed && !state.finished && document.querySelector("[data-utterance]")?.textContent?.includes(full)) state.finished = performance.now();
      };
      new MutationObserver(observe).observe(document.body, { childList: true, characterData: true, subtree: true });
      window.feedSpeech(a, false);
    }, { x, full, a });
    await page.waitForFunction(() => window.measurements.first);
    // The final hypothesis adds the negation, so its arrival must preserve the name and amount until corrected.
    await page.evaluate(text => { window.measurements.confirmed = performance.now(); window.feedSpeech(text, true); }, a + (from === "en" ? " " : "") + b);
    await page.waitForFunction(() => window.measurements.finished);
    const times = await page.evaluate(() => window.measurements);
    const result = {
      from, to, firstTranslationMs: Math.round(times.first - times.start), finalTranslationMs: Math.round(times.finished - times.confirmed),
      previews: requests.filter(r => r.preview).length, finals: requests.filter(r => !r.preview).length,
      revisionRate: translationRevisionRate(times.history), previousDraftForwarded: requests.some(r => /previous_?translation/i.test(JSON.stringify(r)) || JSON.stringify(r).includes(x)),
    };
    assert.deepEqual([result.previews, result.finals, result.previousDraftForwarded], [1, 1, false]);
    assert.ok(result.revisionRate < 0.1);
    console.log("Translation metrics:", JSON.stringify(result));
    if (process.env.GLOSS_TRANSLATION_METRICS) {
      await mkdir(process.env.GLOSS_TRANSLATION_METRICS, { recursive: true });
      await writeFile(path.join(process.env.GLOSS_TRANSLATION_METRICS, from + "-" + to + ".json"), JSON.stringify(result, null, 2));
    }
  });
}

test("An unfinished sentence and its continuation share one translation, shown once where the passage ends", {
  skip: !browser && "no browser could be started", timeout: 55_000,
}, async t => {
  const provider = await fakeProvider();
  // Computer audio stays silent; the user's own microphone (browser recognition) says both lines.
  provider.transcribe = () => ({ json: { text: "" } });
  const gloss = await startGloss(provider, {
    sttEngine: "browser", meetingLang: "en", targetLang: "zh", translateMode: "full", checkpoints: false, autoMinutes: false,
  });
  const context = await browser.newContext({ locale: "zh-CN", permissions: ["microphone"] });
  t.after(async () => { await context.close(); await gloss.stop(); });
  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    class Recognition {
      start() {
        const results = [];
        window.feedSpeech = (text, final) => {
          const row = [{ transcript: text }];
          row.isFinal = final;
          if (results.length && !results.at(-1).isFinal) results[results.length - 1] = row;
          else results.push(row);
          this.onresult?.({ results: [...results] });
        };
      }
      stop() { this.onend?.(); }
      abort() { this.stop(); }
    }
    window.SpeechRecognition = window.webkitSpeechRecognition = Recognition;
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.getContext("2d").fillRect(0, 0, 24, 24);
      const display = canvas.captureStream(1);
      const synthetic = await navigator.mediaDevices.getUserMedia({ audio: true });
      display.addTrack(synthetic.getAudioTracks()[0]);
      return display;
    };
  });
  const page = await context.newPage();
  const first = "Then we compare the results with the", rest = "baseline.";
  const partial = "然后我们把结果与……", whole = "然后我们把结果与基线进行比较。";
  const joined = Promise.withResolvers(), release = Promise.withResolvers();
  const packets = text => [{ type: "delta", delta: text }, { type: "done", model: "fixture" }]
    .map(p => "data: " + JSON.stringify(p) + "\n\n").join("");
  await page.route("**/api/translate", async route => {
    const body = route.request().postDataJSON();
    if (body.text === `${first} ${rest}`) {
      joined.resolve(body);
      await release.promise;
      return route.fulfill({ contentType: "text/event-stream", body: packets(whole) }).catch(() => {});
    }
    await route.fulfill({ contentType: "text/event-stream", body: packets(body.text === first ? partial : "") }).catch(() => {});
  });
  const shown = text => page.locator("[data-utterance]").getByText(text, { exact: true });
  try {
    await page.goto(gloss.url, { waitUntil: "networkidle" });
    await page.getByRole("radio", { name: "线上会议" }).click();
    await page.getByRole("switch", { name: "也收我的麦克风" }).check();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.waitForFunction(() => !!window.feedSpeech);
    await page.evaluate(text => window.feedSpeech(text, true), first);
    await shown(partial).waitFor();
    await page.evaluate(text => window.feedSpeech(text, true), rest);
    const request = await joined.promise;
    assert.equal(request.text, `${first} ${rest}`);
    assert.doesNotMatch(JSON.stringify(request), /previous_?translation|然后我们把结果与/i);
    const second = page.locator("[data-utterance]").filter({ hasText: rest });
    // While the passage is retranslated, the first line's translation already sits under the second, once.
    await second.getByText(partial, { exact: true }).waitFor();
    assert.equal(await shown(partial).count(), 1);
    // The continuation reads as part of the same passage: no second speaker header.
    assert.equal(await second.locator("time").count(), 0);
    release.resolve();
    await second.getByText(whole, { exact: true }).waitFor();
    assert.equal(await shown(whole).count(), 1);
    assert.equal(await shown(partial).count(), 0);
    assert.equal(await page.getByText("译文接在下句").count(), 0);
    await page.getByRole("radiogroup", { name: "字幕显示" }).getByRole("radio", { name: "译文", exact: true }).click();
    assert.equal(await shown(first).count(), 0);
    assert.equal(await shown(rest).count(), 0);
    assert.equal(await shown(whole).count(), 1);
  } finally { release.resolve(); }
});
