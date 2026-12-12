import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, speechWav, startGloss } from "./helpers.mjs";

const browser = await launchBrowser(speechWav());
const options = { skip: browser ? false : "no browser could be started", timeout: 65_000 };
test.after(cleanup);

const openaiService = {
  id: "openai",
  name: "OpenAI",
  kind: "openai",
  preset: "openai",
  baseUrl: "https://api.openai.com/v1",
  defaults: {
    chat: "gpt-5.4-mini",
    vision: "gpt-5.4-mini",
    stt: "gpt-transcribe",
    embed: "text-embedding-3-small",
  },
  caps: { text: true, vision: true, stt: true, embed: true },
};

test("v2 pipeline renders light streaming draft then replaces in place on final without row jump", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(
    provider,
    {
      speechPipeline: "v2",
      sttPlan: "mai-hybrid",
      farField: true,
      meetingLang: "en",
      targetLang: "zh",
      translateMode: "full",
      checkpoints: false,
      autoMinutes: false,
      providers: [
        openaiService,
        {
          id: "openrouter",
          name: "OpenRouter",
          kind: "openrouter",
          preset: "openrouter",
          baseUrl: provider.url,
          defaults: {
            chat: "google/gemini-3.5-flash-lite",
            vision: "google/gemini-3.1-flash-lite",
            stt: "nvidia/parakeet-tdt-0.6b-v3",
            embed: "openai/text-embedding-3-small",
          },
          caps: { text: true, vision: true, stt: true, embed: true },
        },
      ],
    },
    { keys: { openai: `sk-proj-${"0".repeat(48)}` } },
  );

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    permissions: ["microphone"],
  });
  t.after(async () => {
    await context.close();
    await gloss.stop();
  });

  await context.addInitScript(() => {
    localStorage.setItem("gloss-appearance", JSON.stringify({ uiLang: "zh" }));
    const RealWS = window.WebSocket;
    window.__wsUrls = [];
    window.__liveSockets = [];
    window.WebSocket = class MockSpeechSocket {
      constructor(url, protocols) {
        if (!String(url).includes("/api/speech/realtime")) {
          return new RealWS(url, protocols);
        }
        this.url = url;
        this.readyState = 0;
        this.bufferedAmount = 0;
        this._listeners = new Map();
        this._sentAppends = 0;
        window.__wsUrls.push(String(url));
        window.__liveSockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this._dispatch("open", {});
          this._serverMsg({ type: "session.created", session: { id: "sess-v2-e2e" } });
        });
      }
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, new Set());
        this._listeners.get(type).add(fn);
      }
      removeEventListener(type, fn) {
        this._listeners.get(type)?.delete(fn);
      }
      _dispatch(type, ev) {
        for (const fn of this._listeners.get(type) ?? []) fn(ev);
        this[`on${type}`]?.(ev);
      }
      _serverMsg(obj) {
        this._dispatch("message", { data: JSON.stringify(obj) });
      }
      send(raw) {
        const msg = JSON.parse(raw);
        if (msg.type === "input_audio_buffer.append") {
          this._sentAppends++;
          if (this._sentAppends === 1) {
            window.__mockWsAppendSeen = true;
          }
        }
        if (msg.type === "input_audio_buffer.commit" && !this._committedOnce) {
          this._committedOnce = true;
          this._serverMsg({
            type: "conversation.item.input_audio_transcription.completed",
            item_id: "item-1",
            transcript: "We have fifteen slots.",
            usage: { seconds: 1.1 },
          });
        }
      }
      close(code = 1000, reason = "") {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this._dispatch("close", { code, reason });
      }
    };
  });

  const page = await context.newPage();
  const refineGate = Promise.withResolvers();
  let transcribeCount = 0;

  await page.route("**/*huggingface.co/**", (route) => route.abort());
  await page.route("**/*silero*", (route) => route.abort());
  await page.route("**/api/transcribe", async (route) => {
    transcribeCount++;
    if (transcribeCount === 1) {
      await refineGate.promise;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ text: "We have 15 slots.", cost: 0.002, seconds: 1.1 }),
      });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "", cost: 0, seconds: 0 }),
    });
  });

  await page.route("**/api/translate", async (route) => {
    const body = route.request().postDataJSON();
    const out = String(body.text || "").includes("15") ? "我们有 15 个名额。" : "我们有十五个名额。";
    const sse = [{ type: "delta", delta: out, model: "fixture", firstTokenMs: 12 }, { type: "done", model: "fixture", totalMs: 25 }]
      .map((p) => `data: ${JSON.stringify(p)}\n\n`)
      .join("");
    await route.fulfill({ contentType: "text/event-stream", body: sse });
  });

  try {
    await page.goto(gloss.url, { waitUntil: "networkidle" });
    await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
    await page.waitForFunction(() => window.__mockWsAppendSeen === true, null, { timeout: 20_000 });

    // Emit partial streaming delta -> must render lighter draft caption (not final).
    await page.evaluate(() => {
      window.__liveSockets[0]._serverMsg({
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "item-1",
        delta: "We have fifteen",
      });
    });

    const partialRow = page.locator("[data-utterance][data-caption-status='partial']").first();
    await partialRow.waitFor({ timeout: 10_000 });
    const rowId = await partialRow.getAttribute("data-utterance");
    assert.ok(rowId);
    assert.match(await partialRow.textContent(), /We have fifteen/);

    // Complete sentence in stream -> closes draft for early subtitle translation before refine finishes.
    await page.evaluate(() => {
      window.__liveSockets[0]._serverMsg({
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "item-1",
        delta: " slots.",
      });
    });

    const closedRow = page.locator(`[data-utterance="${rowId}"][data-caption-status="closed"]`);
    await closedRow.waitFor({ timeout: 10_000 });
    await closedRow.getByText("我们有十五个名额。").waitFor({ timeout: 10_000 });

    // Now release batch refine response -> same row ID transitions in place to final without jumping.
    refineGate.resolve();
    const finalRow = page.locator(`[data-utterance="${rowId}"][data-caption-status="final"]`);
    await finalRow.waitFor({ timeout: 15_000 });
    assert.equal(await page.locator("[data-utterance]").count(), 1);
    assert.equal(await page.locator(`[data-utterance="${rowId}"]`).count(), 1);
    assert.match(await finalRow.textContent(), /We have 15 slots\./);
    await finalRow.getByText("我们有 15 个名额。").waitFor({ timeout: 10_000 });

    // Far-field hides A/B/C speaker badges.
    assert.doesNotMatch(await finalRow.textContent() ?? "", /说话人\s*[A-H]|Speaker\s*[A-H]/);

    // StatusBar renders v2 upload ratio & cost.
    await page.locator("[data-status-v2-ratio]").waitFor({ timeout: 10_000 });
  } finally {
    refineGate.resolve();
  }
});

test("Pre-meeting & Settings persist speechPipeline, sttPlan (with hourly cost), farField, and speakerMax", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    speechPipeline: "v1",
    sttPlan: "auto",
    farField: false,
    speakerMax: 0,
  });
  const app = await openApp(browser, gloss.url);
  t.after(async () => {
    await app.close();
    await gloss.stop();
  });
  const { page } = app;

  // 1. Pre-meeting page persistence for speakerMax & farField.
  await page.locator('[data-premeeting="speakerMax"]').selectOption("4");
  await page.locator('[data-premeeting="farField"]').click();
  await page.waitForTimeout(300);

  let cfg = await gloss.api("/api/config");
  assert.equal(cfg.speakerMax, 4);
  assert.equal(cfg.farField, true);

  // 2. Settings panel: Advanced -> speech + speakers folds, verify hourly cost, change sttPlan & speechPipeline.
  await page.locator("header").getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("aside").getByRole("button", { name: "高级" }).click();
  await dialog.locator("[data-fold='speech'] > button").click();
  await dialog.locator("[data-fold='speakers'] > button").click();

  // Verify hourly cost preview renders inside recognition plan.
  const costText = await dialog.locator("[data-stt-plan-cost]").textContent();
  assert.match(costText ?? "", /\/小时|\/hr/);

  await dialog.locator("[data-setting='speechPipeline']").getByRole("radio", { name: "v2" }).click();
  await dialog.locator("[data-setting='sttPlan']").selectOption("chunked");
  assert.match(await dialog.locator("[data-fold='speech']").innerText(), /microsoft\/mai-transcribe-2\.5/);
  await dialog.locator("[data-setting='speakerMax']").selectOption("3");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "detached" });

  await page.reload({ waitUntil: "networkidle" });
  cfg = await gloss.api("/api/config");
  assert.equal(cfg.speechPipeline, "v2");
  assert.equal(cfg.sttPlan, "chunked");
  assert.equal(cfg.speakerMax, 3);
  assert.equal(cfg.farField, true);
});

test("v2 privacy mode blocks external speech requests and reflects local VAD/diarization models in Data Routes", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {
    speechPipeline: "v2",
    sttPlan: "mai-hybrid",
    privacy: true,
    providers: [
      openaiService,
      {
        id: "openrouter",
        name: "OpenRouter",
        kind: "openrouter",
        preset: "openrouter",
        baseUrl: provider.url,
        defaults: { chat: "google/gemini-3.5-flash-lite", vision: "google/gemini-3.1-flash-lite", stt: "nvidia/parakeet-tdt-0.6b-v3", embed: "openai/text-embedding-3-small" },
        caps: { text: true, vision: true, stt: true, embed: true },
      },
    ],
  });
  const app = await openApp(browser, gloss.url);
  t.after(async () => {
    await app.close();
    await gloss.stop();
  });
  const { page } = app;

  const cloudSpeechRequests = [];
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("/api/transcribe") || url.includes("/api/speech/realtime")) {
      cloudSpeechRequests.push(url);
    }
  });

  // Check Data Routes view reflects device-only mode, 8 routes, and Silero/CAM++/pyannote note.
  await page.locator("header").getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("aside").getByRole("button", { name: "数据去向" }).click();
  assert.equal(await dialog.locator("[data-routes-mode]").getAttribute("data-routes-mode"), "device");
  assert.equal(await dialog.locator("[data-route]").count(), 8);
  const note = await dialog.locator("[data-local-models-note]").textContent();
  assert.match(note ?? "", /Silero VAD/);
  assert.match(note ?? "", /CAM\+\+/);
  assert.match(note ?? "", /pyannote/);
  assert.doesNotMatch(note ?? "", /本地/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // Attempt starting listening under privacy mode (offline local assets aborted so preflight fails locally without hitting cloud).
  await page.route("**/*huggingface.co/**", (route) => route.abort());
  await page.locator("header").getByRole("button", { name: "开始聆听" }).click();
  await page.waitForTimeout(400);
  assert.equal(cloudSpeechRequests.length, 0);
});

test("Fresh v1.2.0 server defaults to speechPipeline v2 and shows version inside Settings", options, async (t) => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, {}, {
    files: {
      "settings.json": { version: 2, onboarded: true, providers: [] },
      "secrets.json": { providers: {} },
    },
  });
  const app = await openApp(browser, gloss.url);
  t.after(async () => {
    await app.close();
    await gloss.stop();
  });

  const cfg = await gloss.api("/api/config");
  assert.equal(cfg.speechPipeline, "v2");

  await app.page.locator("header").getByRole("button", { name: "设置" }).click();
  const dialog = app.page.getByRole("dialog");
  await dialog.locator("[data-app-version]").waitFor();
  assert.match((await dialog.locator("[data-app-version]").textContent()) ?? "", /Gloss v1\.2\.0/);
  await dialog.locator("aside").getByRole("button", { name: "使用帮助" }).click();
  assert.match((await dialog.locator("[data-help-version]").textContent()) ?? "", /Gloss v1\.2\.0/);
});
