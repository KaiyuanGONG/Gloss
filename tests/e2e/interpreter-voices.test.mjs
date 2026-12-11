import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../../src/lib/audio-segmenter.mjs";
import { cleanup, fakeProvider, launchBrowser, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
const options = { timeout: 45_000, skip: !browser && "no browser could be started" };
test.after(cleanup);

async function meeting(t, { privacy = false, targetLang = "zh", preference = "", localMandarin = false } = {}) {
  const provider = await fakeProvider();
  const app = await startGloss(provider, { privacy, targetLang, meetingLang: "en" }, { extraFiles: {
    "session.json": { source: "mic", answers: [], utterances: [
      { id: "voice-test", at: Date.now() - 15000, status: "final", en: "Finished the agenda." },
    ] },
  } });
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1200, height: 800 } });
  t.after(async () => { await context.close(); await app.stop(); });
  await context.addInitScript(([saved, localMandarin]) => {
    if (!localStorage.getItem("gloss-interpreter")) localStorage.setItem("gloss-interpreter", JSON.stringify({ voice: saved }));
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    const voices = [
      { name: "Online Mandarin", voiceURI: "fixture-zh", lang: "zh-CN", localService: false },
      { name: "Local French", voiceURI: "fixture-fr", lang: "fr-FR", localService: true },
    ];
    if (localMandarin) voices.push({ name: "Local Mandarin", voiceURI: "local-zh", lang: "zh-CN", localService: true });
    class SystemSpeech extends EventTarget {
      getVoices() { return voices; }
      cancel() {}
      speak(utterance) {
        window.playedSystemVoice = utterance.voice?.voiceURI;
        utterance.onstart?.();
        queueMicrotask(() => utterance.onend?.());
      }
    }
    Object.defineProperty(window, "speechSynthesis", { value: new SystemSpeech() });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class { constructor(text) { this.text = text; } } });
  }, [preference, localMandarin]);
  return { page: await context.newPage(), url: app.url };
}

test("On-device voice selection downloads on request, retries, previews offline and survives reopening", options, async t => {
  const { page, url } = await meeting(t, { privacy: true });
  const total = 31_559_701;
  const model = { available: true, ready: false, downloading: false, bytes: 0, total, error: "" };
  let prepares = 0;
  const spoken = [];
  await page.route("**/api/local-voice/status", route => route.fulfill({ json: model }));
  await page.route("**/api/local-voice/prepare", route => {
    prepares++;
    if (prepares === 1) return route.fulfill({ status: 503, json: { error: "fixture" } });
    if (!model.ready) Object.assign(model, { downloading: true, bytes: Math.floor(total / 2) });
    return route.fulfill({ json: model });
  });
  await page.route("**/api/local-voice/speak", route => {
    spoken.push(route.request().postDataJSON());
    return route.fulfill({ contentType: "audio/wav", body: Buffer.from(encodeWav(new Float32Array(400), 16_000)) });
  });
  await page.goto(url);
  const shortcut = page.getByRole("button", { name: "选择同传音色" });
  await shortcut.click();
  const dialog = page.getByRole("dialog");
  const voice = dialog.locator("#interpreter-voice");
  await voice.selectOption("gloss-local:male");
  assert.equal(await voice.locator('option[value="fixture-zh"]').count(), 0, "privacy filters the online voice");
  assert.equal(prepares, 0, "choosing a voice does not start the download");
  await dialog.getByText("请在开启隐私模式前下载语音包。").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "下载语音包" }).isDisabled(), true);
  assert.equal(prepares, 0);
  assert.ok((await page.request.put(url + "/api/config", { data: { privacy: false } })).ok());
  await page.reload();
  await shortcut.click();
  await dialog.getByText(/男女声共用约 30.1 MiB/).waitFor();
  const preview = dialog.getByRole("button", { name: "播放一句" });
  assert.equal(await preview.isEnabled(), false);
  await dialog.getByRole("button", { name: "下载语音包" }).click();
  await dialog.getByRole("button", { name: "重试下载" }).click();
  await dialog.getByRole("status").filter({ hasText: "50%" }).waitFor();
  Object.assign(model, { ready: true, downloading: false, bytes: total });
  await dialog.getByText("男女声均已就绪，可离线使用。").waitFor();
  assert.equal(prepares, 2);
  assert.ok((await page.request.put(url + "/api/config", { data: { privacy: true } })).ok());
  await page.reload();
  await shortcut.click();
  await dialog.getByText("男女声均已就绪，可离线使用。").waitFor();
  const speak = page.waitForRequest("**/api/local-voice/speak");
  await preview.click();
  await speak;
  assert.equal(spoken[0].gender, "male");
  assert.equal(spoken[0].lang, "zh");
  assert.match(spoken[0].text, /两百/);
  await page.reload();
  await shortcut.click();
  await dialog.getByText("男女声均已就绪，可离线使用。").waitFor();
  assert.equal(await voice.inputValue(), "gloss-local:male");
  await voice.selectOption("");
  assert.match(await voice.locator("option:checked").innerText(), /本机中文女声/);
  assert.equal(await dialog.getByRole("switch", { name: "同传朗读", exact: true }).isEnabled(), true);
});

test("Changing the translation language preserves the stored voice and offers matching system voices", options, async t => {
  const { page, url } = await meeting(t, { targetLang: "fr", preference: "gloss-local:male" });
  await page.route("**/api/local-voice/status", route => route.fulfill({ status: 404 }));
  await page.goto(url);
  await page.getByRole("button", { name: "选择同传音色" }).click();
  const voice = page.getByRole("dialog").locator("#interpreter-voice");
  await voice.waitFor();
  assert.equal(await voice.inputValue(), "");
  assert.deepEqual(await voice.locator("option").evaluateAll(nodes => nodes.map(n => n.value)), ["", "fixture-fr"]);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("gloss-interpreter")).voice), "gloss-local:male");
});

test("An older server can preview an available system voice after a newer server saved a local voice", options, async t => {
  const { page, url } = await meeting(t, { preference: "gloss-local:male", localMandarin: true });
  let statusRequests = 0;
  await page.route("**/api/local-voice/status", route => {
    statusRequests++;
    return route.fulfill({ status: 404 });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "选择同传音色" }).click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.locator("#interpreter-voice option:checked").innerText(), /仅用系统本机音色/);
  assert.match(await dialog.locator('option[value="fixture-zh"]').innerText(), /在线/);
  await dialog.getByRole("button", { name: "播放一句" }).click();
  await page.waitForFunction(() => window.playedSystemVoice === "local-zh", null, { timeout: 5000 });
  assert.ok(statusRequests > 0);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("gloss-interpreter")).voice), "gloss-local:male");
});
