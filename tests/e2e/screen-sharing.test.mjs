import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { cleanup, fakeProvider, openApp, startGloss } from "./helpers.mjs";

test.after(cleanup);

// Only the OS picker and provider are fixtures. The meeting, WebAudio capture,
// microphone, screen watcher, queued requests, layout and controls are the real ones.
for (const channel of ["msedge", "chrome"]) for (const surface of ["monitor", "browser"]) {
  test(`Missing ${surface} audio is recoverable on ${channel}, including cancellation and an existing picture`, { timeout: 90_000 }, async t => {
    let browser;
    try { browser = await chromium.launch({ channel, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] }); }
    catch { return t.skip(channel + " unavailable"); }
    t.after(() => browser.close());
    const provider = await fakeProvider();
    const gloss = await startGloss(provider, {
      sttEngine: "cloud", checkpoints: false, autoMinutes: false, targetLang: "en", meetingLang: "en", screenMode: "image",
    }, { extraFiles: { "session.json": { source: "both", utterances: [], answers: [], screens: [] } } });
    t.after(() => gloss.stop());
    const app = await openApp(browser, gloss.url);
    t.after(() => app.close());
    const page = app.page;
    async function evidence(name) {
      if (!process.env.GLOSS_SCREEN_EVIDENCE || channel !== "chrome" || surface !== "monitor") return;
      const dir = path.resolve(process.env.GLOSS_SCREEN_EVIDENCE);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, name + ".png") });
    }
    let text = "Revenue for April 50,000 USD";
    let inspections = 0, descriptions = 0;
    await page.route("**/api/screens/inspect", route => {
      inspections++;
      return route.fulfill({ json: { text, boxes: text ? [{ x: 0.1, y: 0.2, w: 0.5, h: 0.13 }] : [] } });
    });
    page.on("request", r => { if (new URL(r.url()).pathname === "/api/screens" && r.method() === "POST") descriptions++; });
    await page.evaluate(surface => {
      window.picks = 0; window.toneSource = null;
      const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async c => {
        const s = await mic(c);
        window.roomMic = s.getAudioTracks()[0];
        window.roomMic.enabled = false;  // A transcription in this test must come from the restored computer track.
        return s;
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        const n = ++window.picks;
        if (n === 2) throw new DOMException("cancelled", "NotAllowedError");
        const canvas = document.createElement("canvas");
        canvas.width = 640; canvas.height = 360;
        const g = canvas.getContext("2d");
        let slide = 0;
        function paint() {
          g.fillStyle = ["#fff", "#252525", "#777", "#333", "#eee"][slide]; g.fillRect(0, 0, 640, 360);
          g.fillStyle = slide % 2 ? "#fff" : "#121"; g.font = "36px sans-serif"; g.fillText("Budget meeting", 35, 95);
        }
        paint();
        const timer = setInterval(paint, 100);
        window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
        const result = canvas.captureStream(6);
        if (n === 1) {
          window.originalVideo = result.getVideoTracks()[0];
          window.originalVideo.getSettings = () => ({ displaySurface: surface });
          window.changePicture = () => { slide++; paint(); };
        } else {
          window.extraVideo = result.getVideoTracks()[0];
          const audio = new AudioContext();
          await audio.resume();
          const output = audio.createMediaStreamDestination();
          result.addTrack(output.stream.getAudioTracks()[0]);
          window.repairedAudio = result.getAudioTracks()[0];
          window.toneSource = () => {
            const tone = audio.createOscillator(), env = audio.createGain();
            const at = audio.currentTime + 0.05;
            env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(0.18, at + 0.1);
            env.gain.linearRampToValueAtTime(0, at + 1.1); tone.connect(env).connect(output);
            tone.start(at); tone.stop(at + 1.1);
          };
        }
        return result;
      };
    }, surface);
    await page.getByText("共享时在浏览器选择框里勾选「同时分享音频」。").waitFor();
    await page.getByRole("switch", { name: "读共享画面" }).check();
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.getByRole("dialog").getByRole("img", { name: "当前共享画面" }).waitFor();
    await evidence("01-select-area");
    await page.getByRole("button", { name: "读整个画面" }).click();
    const repair = page.getByRole("button", { name: "补选电脑声音" });
    await repair.waitFor();
    await evidence("02-add-audio");
    await repair.click();
    await page.waitForFunction(() => window.picks === 2);
    assert.ok(await repair.isVisible());
    assert.deepEqual(await page.evaluate(() => [window.roomMic.readyState, window.originalVideo.readyState]), ["live", "live"]);
    await repair.click();
    await repair.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => [window.picks, window.originalVideo.readyState, window.roomMic.readyState,
      window.repairedAudio.readyState, window.extraVideo.readyState]), [3, "live", "live", "live", "ended"]);
    const transcribed = page.waitForRequest(r => new URL(r.url()).pathname === "/api/transcribe");
    assert.equal(provider.to("/audio/transcriptions").length, 0, "the original mic is silent");
    await page.evaluate(() => window.toneSource());
    await transcribed;
    await page.getByRole("region", { name: "屏幕画面" }).getByText("已读 1 次", { exact: false }).waitFor();
    if (surface === "browser") return;
    await evidence("03-screen-column");

    // Same words but a different background: local OCR may be called, the
    // cloud description must not run again. New numbers require a new read.
    const waitInspection = () => page.waitForResponse(r => r.url().endsWith("/api/screens/inspect"));
    let response = waitInspection();
    await page.evaluate(() => window.changePicture());
    await response;
    assert.equal(descriptions, 1);
    text = "Revenue for April 15,000 USD";
    response = page.waitForRequest(r => new URL(r.url()).pathname === "/api/screens" && r.method() === "POST");
    await page.evaluate(() => window.changePicture());
    await response;
    assert.equal(descriptions, 2);
    text = "";
    response = waitInspection();
    await page.evaluate(() => window.changePicture());
    await response;
    await page.getByText("未发现可读文字；图表可按 S 查看。").waitFor();
    assert.equal(descriptions, 2);
    await page.getByRole("checkbox", { name: "只在我按下时读" }).check();
    const before = inspections;
    await page.evaluate(() => window.changePicture());
    await page.waitForTimeout(4100);
    assert.equal(inspections, before);
    assert.equal(descriptions, 2);
    response = page.waitForRequest(r => new URL(r.url()).pathname === "/api/screens" && r.method() === "POST");
    await page.getByRole("button", { name: "立即读", exact: true }).click();
    await response;
    assert.equal(descriptions, 3);
    await page.setViewportSize({ width: 900, height: 900 });
    await page.locator("[data-page-strip]").waitFor();
    assert.equal(await page.getByRole("region", { name: "屏幕画面" }).count(), 0);
  });
}
