import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, launchBrowser, root } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

// Real useMeeting, store, SSE decoder and Retry button. Only the API transport
// is simulated. Keep the stream open after "done" to exercise late callbacks.
const harness = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><div id="root" style="height:100vh"></div><script type="module">
  import "/src/styles.css";
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { MeetingContext } from "/src/hooks/meeting-context.ts";
  import { useMeeting } from "/src/hooks/use-meeting.ts";
  import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
  import { TranscriptPanel } from "/src/components/app/transcript-panel.tsx";
  import { useGlossStore as store } from "/src/lib/store.ts";
  import { useAppearance } from "/src/lib/appearance.ts";

  const requests = [];
  const config = {
    meetingLang: "en", targetLang: "zh", translateMode: "full", speechPipeline: "v2",
    scene: "general", presets: [], providers: [], resolved: {}, understood: [],
  };
  window.fetch = async (url, options = {}) => {
    if (url === "/api/translate") {
      const request = { input: JSON.parse(options.body), signal: options.signal };
      const stream = new ReadableStream({ start(controller) { request.controller = controller; } });
      requests.push(request);
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (url === "/api/session" && options.method === "PUT") return Response.json({ active: true });
    const session = { meetingId: "test", utterances: [], answers: [], screens: [] };
    return Response.json(({
      "/api/config": config, "/api/documents": [], "/api/glossary": { entries: [] },
      "/api/session/open": session, "/api/session": session,
    })[url] ?? {});
  };
  useAppearance.getState().set({ uiLang: "en", display: "target" });
  function Harness() {
    return h(MeetingContext.Provider, { value: useMeeting() }, h(TooltipProvider, {}, h(TranscriptPanel)));
  }
  createRoot(document.querySelector("#root")).render(h(Harness));
  window.cap = {
    store, requests,
    line(text, status, translation, phase) {
      flushSync(() => store.getState().upsertV2CaptionRow({
        id: "line", text, status: phase, segmentIds: ["seg"], textSource: "stream",
        translation: { status, sourceText: text, text: translation },
      }));
    },
    send(index, packets, close) {
      const { controller } = requests[index];
      for (const p of packets)
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(p) + "\\n\\n"));
      if (close) controller.close();
    },
  };
</script>`;

test("A translation retry belongs to exactly one meeting, caption and source sentence", {
  skip: !browser && "No browser available", timeout: 90_000,
}, async t => {
  const vite = await createServer({
    root, cacheDir: path.join(root, "node_modules", ".vite", "gloss-retry-test"),
    logLevel: "error", envFile: false, server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_WEB_ONLY": '"0"' },
    plugins: [{ name: "translation-retry", configureServer(server) {
      server.middlewares.use("/retry-test", async (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end(await server.transformIndexHtml("/retry-test.html", harness));
      });
    } }],
  });
  const server = await listenSafe(createHttpServer(vite.middlewares));
  const page = await browser.newPage({ viewport: { width: 390, height: 490 }, isMobile: true, hasTouch: true });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + "/retry-test");
  await page.waitForFunction(() => window.cap?.store.getState().loaded, null, { timeout: 40_000 });
  const row = page.locator("[data-utterance=line]");
  const retry = row.getByRole("button", { name: "Retry" });
  const line = (source, status, translation, phase = "final") =>
    page.evaluate(args => window.cap.line(...args), [source, status, translation, phase]);
  const read = () => page.evaluate(() => {
    const { status, translationStatus, en, zh } = window.cap.store.getState().utterances[0];
    return { status, translationStatus, en, zh };
  });
  const click = async expected => {
    const count = await page.evaluate(() => window.cap.requests.length);
    await retry.click({ timeout: 4000 });
    const requested = await page.evaluate(i => window.cap.requests[i]?.input.text, count);
    assert.equal(requested, expected);
    return count;
  };
  const send = async (index, packets, close = true) => {
    await page.evaluate(async args => {
      window.cap.send(...args);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, [index, packets, close]);
  };
  const delta = delta => ({ type: "delta", delta });
  const done = { type: "done", totalMs: 125 };
  const original = "Imagine how different models can learn the same representation.";
  const corrected = "Actually, the models learn different representations.";
  const translated = "想象一下，不同的模型如何学习同一种表征。";
  const fixed = "实际上，几个模型学到的表征不同。";

  await line(original, "incomplete", "想象一下。", "closed");
  const first = await click(original);
  await send(first, [delta(translated)], false);
  assert.equal((await read()).translationStatus, "streaming");
  await send(first, [done], false);
  await line(original, "incomplete", "想象一下。");
  assert.deepEqual(await read(), { status: "final", translationStatus: "final", en: original, zh: translated });
  assert.equal(await retry.count(), 0);

  // The next input can fail before the previous stream reaches EOF.
  await line(corrected, "error", "");
  const second = await click(corrected);
  await send(first, []);
  await send(second, [delta("残片")]);
  assert.equal((await read()).translationStatus, "error");
  const third = await click(corrected);
  await send(third, [done]);
  assert.match(await row.textContent(), /No translation received/);
  const fourth = await click(corrected);
  await send(fourth, [delta(fixed), done]);
  assert.deepEqual(await read(), { status: "final", translationStatus: "final", en: corrected, zh: fixed });
  assert.equal(await retry.count(), 0);

  // Old deltas must not overwrite automatic corrections to the same row.
  await line(original, "incomplete", "", "closed");
  const stale = await click(original);
  await line(corrected, "final", fixed);
  await send(stale, [delta(translated), done]);
  assert.equal((await read()).zh, fixed);

  // A new click can take over while the old request is still in progress.
  await line(original, "incomplete", "", "closed");
  const earlier = await click(original);
  await line(corrected, "error", "");
  const later = await click(corrected);
  await send(earlier, [delta(translated), done]);
  await send(later, [delta(fixed), done]);
  assert.equal((await read()).zh, fixed);

  // An explicit context invalidation is different from a repeated failure.
  await page.evaluate(text => window.cap.store.getState().upsertV2CaptionRow({
    id: "line", text, status: "final", segmentIds: ["seg"], textSource: "refine",
  }), corrected);
  assert.equal((await read()).zh, undefined);

  // An unchanged organization name can be a translation, a copied reply can't.
  await line("Figma.", "incomplete", "");
  await send(await click("Figma."), [delta("Figma。"), done]);
  assert.equal((await read()).zh, "Figma。");
  await line("Tensor flow.", "incomplete", "");
  await send(await click("Tensor flow."), [delta("Tensor"), delta("Flow。"), done]);
  assert.equal((await read()).zh, "TensorFlow");
  assert.equal((await read()).translationStatus, "final");
  await line("Then.", "incomplete", "");
  await send(await click("Then."), [delta("["), delta("[KEEP_NA"), done]);
  assert.equal((await read()).translationStatus, "error");
  assert.doesNotMatch(await row.textContent(), /KEEP/);
  await send(await click("Then."), [delta("Then."), done]);
  assert.equal((await read()).translationStatus, "error");
  assert.equal(await retry.count(), 1);
  await send(await click("Then."), [delta("然后。"), done]);
  assert.equal((await read()).zh, "然后。");

  await line(original, "incomplete", "");
  const oldMeeting = await click(original);
  await page.evaluate(() => window.cap.store.setState({ meetingId: "another", utterances: [] }));
  await line(original, "error", "");
  await send(oldMeeting, [delta(translated), done]);
  assert.equal(await page.evaluate(() => window.cap.store.getState().meetingId), "another");
  assert.equal((await read()).status, "error");
  assert.equal(await retry.count(), 1);
});
