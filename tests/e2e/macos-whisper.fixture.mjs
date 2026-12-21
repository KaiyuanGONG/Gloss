// Optional CPU-only regression for the packaged app. See docs/macos-preview.md.
// Keep the public model inputs out of the repo. Serve only the seven pinned files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { chromium } from "playwright";
import { listenSafe } from "../fixtures/loopback.mjs";
import { onExit } from "./helpers.mjs";

const model = "onnx-community/whisper-base";
const revision = "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c";
const files = {
  "config.json": "f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b",
  "generation_config.json": "61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0",
  "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
  "tokenizer_config.json": "2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573",
  "onnx/decoder_model_merged_quantized.onnx": "fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b",
  "onnx/encoder_model_quantized.onnx": "5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46"
};
const hash = data => createHash("sha256").update(data).digest("hex");

// Generate the guide's sentences in memory. Never play sound on the host.
function sentences() {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$fmt = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 'Sixteen', 'Mono')
foreach ($text in @('The blue train leaves at nine on Friday.', 'The green bus arrives at six on Monday.')) {
  $voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
  $stream = [System.IO.MemoryStream]::new()
  try {
    $voice.SetOutputToAudioStream($stream, $fmt)
    $voice.SelectVoice('Microsoft Zira Desktop')
    $voice.Rate = -2
    $voice.Speak($text)
    $voice.SetOutputToNull()
    [Convert]::ToBase64String($stream.ToArray())
  } finally { $voice.Dispose(); $stream.Dispose() }
}`;
  const encoded = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 30_000, encoding: "ascii" }).trim().split(/\r?\n/);
  const clips = encoded.map(s => Buffer.from(s, "base64"));
  assert.deepEqual(clips.map(hash), [
    "d9e4963a5adffe14733dbec315bf4ebeb7ea6a668da7ef726cadf33209478a14",
    "937dfca518d0ed4a8051484dc035536a46a7b9b63678ae16f105dcdcd956d523",
  ], "The Windows Zira voice differs from the reference samples");
  return clips.map(input => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "s16le", "-ar", "16000",
    "-ac", "1", "-i", "-", "-ar", "48000", "-ac", "1", "-f", "f32le", "-"], { input, timeout: 15_000 }).toString("base64"));
}

export async function whisperFixture(base) {
  const data = new Map();
  for (const [file, digest] of Object.entries(files)) {
    const bytes = readFileSync(path.join(base, "whisper-base-" + revision.slice(0, 7), file));
    assert.equal(hash(bytes), digest, "Check the pinned Whisper model file " + file);
    data.set("/" + model + "/resolve/main/" + file, bytes);
  }
  const clips = sentences();
  const served = new Set(), denied = [];
  const server = await listenSafe(createServer((req, res) => {
    const key = req.url.split("?")[0];
    if (req.method !== "GET" || !data.has(key)) {
      denied.push(key);
      res.writeHead(404).end();
      return;
    }
    served.add(key);
    res.writeHead(200, {
      "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Type": key.endsWith(".json") ? "application/json" : "application/octet-stream",
      "Content-Length": data.get(key).length,
    });
    res.end(data.get(key));
  }));
  const origin = "http://127.0.0.1:" + server.address().port;
  const close = async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    data.clear();
  };
  onExit(close);
  return {
    clips, settings: { providers: [], sttEngine: "local", localStt: model, privacy: false, hfMirror: origin },
    allows: url => server.listening && url.origin === origin,
    async launch() {
      const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        "--disable-webgpu", "--disable-gpu", "--disable-features=WebGPU"] });
      onExit(() => browser.close());
      return browser;
    },
    async prepare(page) {
      const dialog = page.getByRole("dialog");
      const button = (parent, name) => parent.getByRole("button", { name, exact: true });
      await button(page.locator("header"), "Settings").click();
      await button(dialog.locator("aside"), "Privacy").click();
      assert.equal(await dialog.getByRole("combobox", { name: "Local speech model" }).inputValue(), model);
      await button(dialog, "Download and load").click();
      await button(dialog, "Ready").last().waitFor({ timeout: 50_000 });
      assert.deepEqual(served, new Set(data.keys()));
      assert.deepEqual(denied, []);
      const privacy = dialog.getByRole("switch", { name: "Privacy mode", exact: true });
      assert.equal(await privacy.getAttribute("aria-checked"), "false");
      await privacy.click();
      await button(dialog, "Save").click();
      await dialog.waitFor({ state: "detached" });
      await page.locator("[data-privacy-badge]").waitFor();
      await close();
      await page.reload({ waitUntil: "networkidle" });
      await page.locator("[data-privacy-badge]").waitFor();
      console.log("Whisper model ready, privacy on, mirror closed, renderer reloaded", revision);
    },
  };
}

// Serialized by Playwright. Observe the actual worker. No stub transcripts.
export function observeWhisper() {
  const probe = window.whisperProbe = { results: [], devices: [], errors: 0 };
  window.Worker = class extends window.Worker {
    constructor(...args) {
      super(...args);
      if (!String(args[0]).includes("whisper-worker")) return;
      this.addEventListener("message", ({ data }) => {
        if (data?.type === "ready") probe.devices.push(data.device);
        if (data?.type === "result") probe.results.push(data.text);
        if (data?.type === "error") probe.errors++;
      });
    }
  };
}

export async function verifyWhisper(page, seconds) {
  const count = seconds / 5;
  const atPause = await page.evaluate(() => window.whisperProbe.results.length);
  await page.waitForFunction(n => window.whisperProbe.results.length >= n, count, { timeout: 45_000 });
  await page.locator('[data-tour="start"][aria-label="Start listening"]').first().waitFor();
  const { results, devices, errors } = await page.evaluate(() => window.whisperProbe);
  assert.ok(devices.includes("wasm"));
  assert.equal(errors, 0);
  const normalize = s => s.toLowerCase().replace(/\b9\b/g, "nine").replace(/\b6\b/g, "six").replace(/[.,!?]/g, "").trim();
  const expected = Array.from({ length: count }, (_, i) =>
    i % 2 ? "the green bus arrives at six on monday" : "the blue train leaves at nine on friday");
  assert.deepEqual(results.map(normalize), expected);
  const file = path.join(process.env.GLOSS_DATA_DIR, "session.json");
  const read = () => JSON.parse(readFileSync(file, "utf8")).utterances;
  const end = Date.now() + 16_000;
  while (read().length < count && Date.now() < end) await page.waitForTimeout(500);
  const disk = read();
  const saved = await page.evaluate(async () => {
    const response = await fetch("/api/session");
    if (!response.ok) throw Error("Session read failed " + response.status);
    return (await response.json()).utterances;
  });
  for (const rows of [disk, saved]) {
    assert.equal(rows.length, count);
    assert.deepEqual(rows.map(r => normalize(r.en)), expected);
    assert.equal(new Set(rows.map(r => r.id)).size, count);
    assert.ok(rows.every((r, i) => r.status === "final" && r.channel === (i % 2 ? "mic" : "system")));
  }
  assert.deepEqual(disk.map(r => r.id), saved.map(r => r.id));
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("[data-privacy-badge]").waitFor();
  await page.waitForFunction(() => /friday/i.test(document.body.innerText) && /monday/i.test(document.body.innerText));
  console.log("Offline transcripts", JSON.stringify({ atPause, final: results.length, disk: disk.length,
    session: saved.length, micB: count / 2, systemA: count / 2, reloaded: true }));
  return results.length;
}
