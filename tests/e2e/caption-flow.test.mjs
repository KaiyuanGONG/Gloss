import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, launchBrowser, root } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

// Use the real store and transcript panel with a deterministic stream, including
// the frames between recognition, translation and finalization.
const harness = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><div id="root" style="height:100vh"></div><script type="module">
  import "/src/styles.css";
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { MeetingContext } from "/src/hooks/meeting-context.ts";
  import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
  import { TranscriptPanel } from "/src/components/app/transcript-panel.tsx";
  import { useGlossStore as store, updateTranslationDraft } from "/src/lib/store.ts";
  import { useAppearance as prefs } from "/src/lib/appearance.ts";
  store.setState({ listening: true, config: { meetingLang: "en", targetLang: "zh", translateMode: "full" } });
  prefs.getState().set({ uiLang: "en", display: "source" });
  const retries = [];
  const actions = { retryTranslation: id => {
    retries.push(id);
    store.getState().updateUtterance(id, { status: "translating" });
  } };
  createRoot(document.querySelector("#root")).render(h(MeetingContext.Provider, { value: actions }, h(TooltipProvider, {}, h(TranscriptPanel))));
  window.captions = {
    retries,
    delta: (source, text) => flushSync(() => updateTranslationDraft("latest", source, text)),
    savedTranslation: () => store.getState().utterances.at(-1)?.zh,
    set: patch => flushSync(() => store.setState(patch)),
    display: display => flushSync(() => prefs.getState().set({display})),
    ui: uiLang => flushSync(() => prefs.getState().set({uiLang})),
    line: (status, text, translation) => flushSync(() => store.getState().upsertV2CaptionRow({
      id: "latest", status, text, translation, segmentIds: ["seg"], textSource: "stream"
    })),
    scroller: () => document.querySelector("[data-tour=transcript] .overflow-y-auto"),
    paint: () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  };
</script>`;

test("Live captions stay readable and follow speech until the reader scrolls away", {
  skip: !browser && "No browser available", timeout: 55_000,
}, async t => {
  // Give this harness a Vite-managed dependency cache separate from the dev
  // server. Absolute temp paths on Windows can contain URL fragments (#).
  const cacheDir = path.join(root, "node_modules", ".vite", "gloss-caption-test");
  const vite = await createServer({
    root, cacheDir, logLevel: "error", envFile: false,
    server: { middlewareMode: true, hmr: false },
    plugins: [{ name: "caption-test", configureServer(server) {
      server.middlewares.use("/caption-test", async (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end(await server.transformIndexHtml("/caption-test.html", harness));
      });
    } }],
  });
  // Hold a Fetch-safe port throughout the test, including Vite's startup.
  const server = await listenSafe(createHttpServer(vite.middlewares));
  const page = await browser.newPage({ viewport: { width: 720, height: 640 } });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  });
  page.on("pageerror", error => t.diagnostic(error.message));
  page.on("console", message => { if (message.type() === "error") t.diagnostic(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/caption-test`);
  await page.locator("[data-tour=transcript]").waitFor({ timeout: 10_000 });

  await t.test("The first draft is visible immediately and keeps its size when finalized", async () => {
    const result = await page.evaluate(() => {
      const { line } = window.captions;
      const sample = "We will meet next week.";
      line("partial", sample);
      const row = document.querySelector("[data-utterance]");
      const visible = getComputedStyle(row).opacity;
      const size = () => getComputedStyle(row.querySelector("p")).fontSize;
      const draft = size();
      line("final", sample);
      return { visible, draft, final: size(), sameRow: row === document.querySelector("[data-utterance]") };
    });
    assert.equal(result.visible, "1");
    assert.equal(result.draft, result.final);
    assert.ok(result.sameRow);
  });

  await t.test("Interim speech respects the same display choice as confirmed lines", async () => {
    const result = await page.evaluate(() => {
      const { set, display } = window.captions;
      set({ utterances: [], interim: "Hello", interimZh: "你好" });
      const visible = () => Array.from(document.querySelectorAll("ol p[class*='caption-']"), el => el.textContent);
      const source = visible();
      display("target");
      const target = visible();
      display("both");
      return { source, target, both: visible() };
    });
    assert.deepEqual(result, { source: ["Hello"], target: ["你好"], both: ["Hello", "你好"] });
  });

  await t.test("The bilingual line keeps its layout until the translation starts", async () => {
    const sizes = await page.evaluate(() => {
      const { set, line, display } = window.captions;
      set({ utterances: [], interim: "", interimZh: "" });
      display("both");
      const sample = "Let's review the report tomorrow.";
      const size = () => getComputedStyle(document.querySelector("[data-utterance] p")).fontSize;
      line("partial", sample);
      const draft = size();
      line("final", sample);
      const confirmed = size();
      line("final", sample, { status: "pending" });
      const pending = size();
      const height = () => document.querySelector("[data-utterance]").offsetHeight;
      const placeholder = height();
      line("final", sample, { status: "streaming", text: "我们明天" });
      return { draft, confirmed, pending, placeholder, streaming: height() };
    });
    assert.equal(sizes.draft, sizes.confirmed);
    assert.equal(sizes.confirmed, sizes.pending);
    assert.equal(sizes.placeholder, sizes.streaming);
  });

  await t.test("A corrected negative never shows the previous affirmative translation", async () => {
    const text = await page.evaluate(() => {
      const { line, display } = window.captions;
      display("both");
      line("closed", "We can approve it.", { status: "final", text: "可以通过。" });
      line("final", "We cannot approve it.", { status: "pending" });
      return document.querySelector("[data-utterance]").textContent;
    });
    assert.match(text, /We cannot approve it/);
    assert.doesNotMatch(text, /可以通过/);
  });

  await t.test("Translation-only mode keeps readable words until the first translated word", async () => {
    const result = await page.evaluate(() => {
      const { set, line, display } = window.captions;
      set({ utterances: [] });
      display("target");
      const sample = "Let's review the report tomorrow.";
      const current = () => document.querySelector("[data-utterance] p").textContent;
      line("partial", sample);
      const first = current();
      line("final", sample, { status: "pending" });
      const pending = current();
      line("final", sample, { status: "streaming", text: "我们明天" });
      return { first, pending, translated: current() };
    });
    assert.equal(result.first, result.pending);
    assert.equal(result.translated, "我们明天");
  });

  await t.test("Translation deltas appear in place without becoming saved text, including resets and corrections", async () => {
    const result = await page.evaluate(() => {
      const { set, line, display, delta, savedTranslation } = window.captions;
      set({ utterances: [] });
      display("target");
      const source = "We can approve it.";
      const corrected = "We cannot approve it.";
      const current = () => document.querySelector("[data-utterance] p").textContent;
      line("closed", source);
      delta(source, "我们");
      const first = current();
      delta(source, "我们可以");
      const next = current();
      const saved = Boolean(savedTranslation());
      delta(source, "");
      const reset = current();
      line("final", corrected);
      delta(source, "我们可以批准。");
      const stale = current();
      delta(corrected, "我们不能");
      const fresh = current();
      line("final", corrected, { status: "final", text: "我们不能批准。" });
      delta(corrected, "");
      return { first, next, saved, reset, stale, fresh, final: current(), savedFinal: savedTranslation() };
    });
    assert.deepEqual(result, { first: "我们", next: "我们可以", saved: false, reset: "We can approve it.",
      stale: "We cannot approve it.", fresh: "我们不能", final: "我们不能批准。", savedFinal: "我们不能批准。" });
  });

  await t.test("An incomplete translation keeps the source and offers retry, even in translation-only mode", async () => {
    const source = "Imagine how different models can learn the same representation.";
    const row = page.locator("[data-utterance=latest]");
    await page.evaluate(() => window.captions.set({ utterances: [] }));
    for (const [mode, text] of [["both", ""], ["target", "想象一下。"]]) {
      await page.evaluate(({ mode, source, text }) => {
        const { display, line } = window.captions;
        display(mode);
        line("final", source, { status: "incomplete", text });
      }, { mode, source, text });
      assert.equal(await row.locator("p").first().textContent(), source);
      assert.match(await row.textContent(), /incomplete/i);
      assert.equal(await row.locator(".caret").count(), 0);
      if (text) assert.equal(await row.locator(".caption-target").textContent(), text);
      await row.getByRole("button", { name: "Retry" }).click({ timeout: 2000 });
      assert.doesNotMatch(await row.textContent(), /incomplete/i);
      if (text) assert.equal(await row.locator(".caption-target").textContent(), text);
      else {
        await page.evaluate(source => window.captions.delta(source, "想象"), source);
        assert.equal(await row.locator(".caption-target.caret").textContent(), "想象");
        await page.evaluate(source => window.captions.delta(source, ""), source);
      }
    }
    assert.deepEqual(await page.evaluate(() => window.captions.retries), ["latest", "latest"]);
    await page.evaluate(source => window.captions.line("final", source, { status: "error", text: "" }), source);
    assert.match(await row.textContent(), /Translation failed/);
    await page.evaluate(source => window.captions.line("final", source, { status: "final", text: "想象一下，不同的模型如何学习同一种表征。" }), source);
    assert.equal(await row.getByRole("button", { name: "Retry" }).count(), 0);
    assert.doesNotMatch(await row.textContent(), /incomplete|Translation failed|Imagine/);
  });

  await t.test("Phone drafts update immediately in one row and a trailing caret never occupies a line by itself", async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 450 }, isMobile: true, hasTouch: true });
    try {
      await phone.goto(page.url());
      await phone.locator("[data-tour=transcript]").waitFor({ timeout: 10_000 });
      const fragments = ["This", "This model", "This model learns", "This model learns a shared representation."];
      const result = await phone.evaluate(async fragments => {
        const { set, line, ui, display, paint } = window.captions;
        ui("zh");
        display("both");
        const visible = [];
        const row = () => document.querySelector("[data-utterance=latest]");
        let first = null;
        for (const fragment of fragments) {
          line("partial", fragment);
          first ??= row();
          const draft = row().querySelector(".caption-source.caret");
          visible.push(first === row() && draft?.textContent);
          await paint();
        }
        const sample = fragments.at(-1);
        line("closed", sample, { status: "pending" });
        line("final", sample, { status: "streaming", text: "这个模型" });
        const streaming = row().querySelector(".caption-target.caret")?.textContent;
        line("final", sample, { status: "final", text: "这个模型学习共享表征。" });
        const finalized = first === row() && !row().querySelector(".caret");
        set({ listening: false });
        const paused = row().querySelector(".caption-target").textContent;
        set({ listening: true });
        return { visible, streaming, finalized, paused, resumed: row().querySelector(".caption-target").textContent };
      }, fragments);
      assert.deepEqual(result, { visible: fragments, streaming: "这个模型", finalized: true,
        paused: "这个模型学习共享表征。", resumed: "这个模型学习共享表征。" });
      const sizes = await phone.evaluate(() => {
        const { line } = window.captions;
        line("partial", "This model learns");
        const draft = document.querySelector(".caption-source");
        const range = document.createRange();
        range.selectNodeContents(draft);
        draft.style.width = (Math.ceil(range.getBoundingClientRect().width) + 1) + "px";
        const before = draft.offsetHeight;
        line("final", "This model learns");
        return { before, after: draft.offsetHeight };
      });
      assert.equal(sizes.before, sizes.after, "a caret alone must not add another line");
    } finally {
      await phone.close();
    }
  });

  await t.test("A stalled microphone has a distinct waiting state until recognition resumes", async () => {
    const result = await page.evaluate(() => {
      const { set, scroller } = window.captions;
      set({ utterances: [], listening: true, speechNotices: { mic: { reason: "rate", retryAt: Date.now() + 10000 } } });
      const waiting = scroller().textContent;
      set({ speechNotices: { mic: { reason: "rate", recovered: true, missedAt: Date.now() - 15000 } } });
      const recovered = scroller().textContent;
      set({ speechNotices: {}, error: { message: "Unrelated error" } });
      const unrelated = scroller().textContent;
      set({ error: null });
      return { waiting, recovered, unrelated };
    });
    assert.match(result.waiting, /Waiting for transcription/);
    assert.match(result.recovered, /Listening/);
    assert.equal(result.unrelated, result.recovered);
  });

  await t.test("A phone never puts action buttons on top of continuing speech or translated words", async () => {
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: 610 });
      const result = await page.evaluate(() => {
        const { set, display, scroller } = window.captions;
        const sample = "We should study the alignment between different network architectures.";
        const first = { id: "first", at: 1, en: "Our findings", status: "final" };
        const last = { id: "last", at: 2, en: sample, status: "final", lang: "en" };
        const show = patch => set({ utterances: [first, { ...last, ...patch }] });
        const row = () => document.querySelector("[data-utterance=last]");
        const overlaps = () => {
          const buttons = Array.from(row().querySelectorAll('button'), b => b.getBoundingClientRect());
          const range = document.createRange();
          range.selectNodeContents(row().querySelector("p"));
          return Array.from(range.getClientRects()).some(r => buttons.some(b =>
            r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top));
        };
        display("both");
        show({ glossed: true });
        const gloss = overlaps();
        display("target");
        show({ zh: "本页介绍了柏拉图式表征假设，指出不同神经网络正在向共享的统计模型收敛。" });
        const target = overlaps();
        display("source");
        show({ en: "LongTerm".repeat(12), captionStatus: "partial" });
        const overflow = scroller().scrollWidth - scroller().clientWidth;
        return { gloss, target, overflow };
      });
      assert.deepEqual(result, { gloss: false, target: false, overflow: 0 }, "viewport " + width);
    }
  });

  await t.test("Reading a caption's timing details does not move nearby text", async () => {
    await page.setViewportSize({ width: 720, height: 640 });
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      const { set, display } = window.captions;
      display("both");
      set({ utterances: [
        { id: "line", at: 1, en: "First sentence.", firstTokenMs: 120, totalMs: 330, status: "final" },
        { id: "second", at: 2, en: "Next sentence.", status: "final" },
      ] });
    });
    const next = page.locator("[data-utterance=second]");
    const before = await next.boundingBox();
    await page.locator("[data-utterance=line]").hover();
    await page.waitForTimeout(300);
    assert.equal((await next.boundingBox()).y, before.y);
  });

  await t.test("Resizing follows the last line, and same-row edits respect a reader's position", async () => {
    await page.evaluate(async () => {
      const { set, line, paint } = window.captions;
      set({ utterances: [], interim: "", interimZh: "" });
      line("final", "An earlier citation.");
      // Focusing a citation already at the bottom causes no scroll event.
      // Following should still work when the next lines arrive.
      set({ focusUtteranceId: "latest" });
      await paint();
      set({ focusUtteranceId: null });
      set({ utterances: Array.from({ length: 60 }, (_, i) => ({
        id: "earlier-" + i, at: i + 1, en: "Earlier speech " + i, status: "final",
      })) });
      line("partial", "We will");
      await paint();
    });
    const distance = () => page.evaluate(async () => {
      await window.captions.paint();
      const el = window.captions.scroller();
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    });
    assert.ok(await distance() <= 1);
    await page.setViewportSize({ width: 720, height: 340 });
    assert.ok(await distance() <= 1, "the current sentence stays in view after shrinking the window");
    await page.evaluate(async () => {
      const { line } = window.captions;
      for (let i = 1; i <= 16; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        line("partial", "We will " + "review the results together ".repeat(i));
      }
    });
    assert.ok(await distance() <= 1, "rapid line wrapping keeps following the last word");
    const before = await page.evaluate(async () => {
      const { scroller, paint, line } = window.captions;
      const el = scroller();
      el.scrollTop = 100;
      await paint();
      const start = el.scrollTop;
      line("partial", "We will " + "review the results together ".repeat(10));
      await paint();
      return start;
    });
    assert.equal(await page.evaluate(() => window.captions.scroller().scrollTop), before);
    const latest = page.getByRole("button", { name: "Jump to latest" });
    assert.ok(await latest.isVisible());
    await latest.click();
    await page.evaluate(() => window.captions.line("final", "We will " + "review the results together ".repeat(20)));
    await page.waitForFunction(() => {
      const el = window.captions.scroller();
      return el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    }, null, { timeout: 2500 });
  });

  await t.test("A translation arriving between automatic scrolling and its scroll event keeps the draft visible", async () => {
    await page.setViewportSize({ width: 390, height: 600 });
    const result = await page.evaluate(async () => {
      const { set, paint, scroller, display } = window.captions;
      display("both");
      const entries = Array.from({ length: 28 }, (_, i) => ({
        id: "mobile-" + i, at: i + 1, en: "Our next example is number " + i + ".", status: "final",
      }));
      set({ utterances: entries });
      await paint();
      const panel = scroller();
      const live = { id: "now", at: 29, en: "This draft should remain in view.", status: "transcribing", captionStatus: "partial" };
      // Some engines anchor the bottom during this update, masking the race.
      panel.style.overflowAnchor = "none";
      // Reproduce the ordering of two consecutive frames deterministically.
      // The height changes after the panel has written scrollTop but before
      // React receives the corresponding scroll event.
      const gap = panel.scrollHeight - panel.clientHeight - panel.scrollTop;
      const top = panel.scrollTop;
      set({ utterances: [...entries.slice(0, -1), { ...entries.at(-1), zh: "接下来我们看下一个例子。" }, live] });
      const changed = { gap, top, endTop: panel.scrollTop, grew: panel.scrollHeight - panel.clientHeight - panel.scrollTop };
      panel.dispatchEvent(new Event("scroll"));
      await paint();
      return { ...changed, finalGap: panel.scrollHeight - panel.clientHeight - panel.scrollTop };
    });
    assert.ok(result.gap <= 1 && result.grew > 8, JSON.stringify(result));
    assert.ok(result.finalGap <= 1, JSON.stringify(result));
    assert.equal(await page.getByRole("button", { name: "Jump to latest" }).isVisible(), false);
  });

  await t.test("A merged draft can clamp scrollTop before its replacement and late translations arrive", async () => {
    const state = await page.evaluate(async () => {
      const { set, paint, scroller } = window.captions;
      const first = Array.from({ length: 45 }, (_, i) => ({
        id: "clamp-" + i, at: i + 1, en: "Our findings " + i + ".", status: "final",
      }));
      set({ utterances: first });
      await paint();
      const panel = scroller();
      const gap = () => panel.scrollHeight - panel.clientHeight - panel.scrollTop;
      const before = panel.scrollTop;
      set({ utterances: first.slice(0, -3) });
      const clamped = panel.scrollTop;
      set({ utterances: [...first.slice(0, -3), {
        id: "replacement", at: 44, en: "A revised sentence.", zh: "这是修订后的完整句子。", status: "final",
      }] });
      const during = gap();
      panel.dispatchEvent(new Event("scroll"));
      await paint();
      const immediately = gap();
      set({ utterances: first.concat({ id: "continued", at: 46, en: "Still visible.", status: "final" }) });
      await paint();
      return { before, clamped, during, immediately, after: gap() };
    });
    assert.ok(state.before > state.clamped && state.during > 8, JSON.stringify(state));
    assert.ok(state.immediately <= 1 && state.after <= 1, JSON.stringify(state));
  });
});
