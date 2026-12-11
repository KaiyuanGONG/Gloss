import { freePort } from "../fixtures/loopback.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import { cleanup, fakeProvider, launchBrowser, onExit, root, startGloss } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

async function waitForSaved(page, condition) {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    if (await page.evaluate(condition)) return;
    await delay(100);
  }
  assert.fail("Timed out waiting for the persisted meeting");
}

// Exercise the real store and archive APIs without rendering thousands of React list items.
const harness = `<!doctype html><script type="module">
  import { useGlossStore, hydrateGlossStore, watchGlossStore } from "/src/lib/store.ts";
  import { saveMeetingToHistory } from "/src/lib/history.ts";
  import { meetingMarkdown } from "/src/lib/meeting-markdown.mjs";
  import { api } from "/src/lib/ai.ts";
  import { enterSample, showSample, leaveSample } from "/src/lib/sample-meeting.ts";
  await hydrateGlossStore();
  if (location.search !== "?rows") watchGlossStore();
  window.meetingTest = { store: useGlossStore, saveMeetingToHistory, meetingMarkdown, api, enterSample, showSample, leaveSample };
</script>`;

for (const web of [false, true]) {
  test(`Concurrent edits and a first long-meeting archive survive in ${web ? "IndexedDB" : "the local service"}`, {
    skip: !browser && "No browser available", timeout: 150_000,
  }, async t => {
    const gloss = await startGloss(await fakeProvider());
    const cacheDir = await mkdtemp(path.join(root, "node_modules", ".vite-session-"));
    onExit(() => rm(cacheDir, { recursive: true, force: true, maxRetries: 3 }));
    const vite = await createServer({
      root, cacheDir, logLevel: "error", envFile: false,
      define: { "import.meta.env.VITE_WEB_ONLY": JSON.stringify(web ? "1" : "0") },
      server: { host: "127.0.0.1", port: await freePort(), strictPort: true, hmr: false,
        proxy: { "/api": { target: gloss.url, changeOrigin: true, configure(proxy) {
          proxy.on("proxyReq", (request, source) => {
            if (source.headers.origin) request.setHeader("Origin", gloss.url);
          });
        } } },
      },
      plugins: [{ name: "session-test-page", configureServer(server) {
        server.middlewares.use("/meeting-test", (_req, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end(harness);
        });
      } }],
    });
    await vite.listen();
    const context = await browser.newContext();
    t.after(async () => { await context.close(); await vite.close(); await gloss.stop(); });
    const url = `http://127.0.0.1:${vite.httpServer.address().port}/meeting-test`;
    // Exercise the real store before opening the two concurrent writers. Keep these
    // permutations in a separate tab with no persistence subscriber.
    const rows = await context.newPage();
    await rows.goto(url + "?rows");
    await rows.waitForFunction(() => !!window.meetingTest);
    const permutations = await rows.evaluate(() => {
      const { store } = window.meetingTest;
      const permutations = [];
      for (const order of ["abc", "acb", "bac", "bca", "cab", "cba"]) {
        store.setState({ utterances: [], speakers: { A: { name: "Guess", confirmed: false } } });
        const add = (id, start, final = false) => store.getState().upsertV2CaptionRow({
          id, wall: { start, end: start + 80 }, segmentIds: [id],
          speakerRef: { id: "S1", name: "Suggestion", confirmed: false },
          text: final ? "请在会议后回复。" : "This is the first line.",
          status: final ? "final" : "partial", textSource: final ? "refine" : "stream",
        }, { lang: "auto", origin: { channel: id === "b" ? "mic" : "system" } });
        for (const id of order) add(id, { a: 300, b: 200, c: 400 }[id]);
        add("c", 100, true);
        add("c", 100, true);
        const { utterances } = store.getState();
        permutations.push([utterances.map(u => u.id).join(""), utterances[0].lang,
          utterances.some(u => u.speakerRef?.name || u.speakerRef?.confirmed)]);
      }
      return permutations;
    });
    assert.deepEqual(permutations, Array.from({ length: 6 }, () => ["cba", "zh", false]));
    await rows.close();
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all(pages.map(async page => {
      await page.goto(url);
      await page.waitForFunction(() => !!window.meetingTest);
    }));
    await Promise.all(pages.map((page, i) => page.evaluate(i => {
      const { store } = window.meetingTest;
      store.getState().addFinal("tab " + i);
      store.getState().nameSpeaker(i ? "B" : "A", i ? "Bob" : "Ann");
    }, i)));
    for (const page of pages) await page.waitForFunction(() => {
      const { utterances, speakers } = window.meetingTest.store.getState();
      return utterances.length === 2 && speakers.A?.name === "Ann" && speakers.B?.name === "Bob";
    });
    await pages[1].close();
    const page = pages[0];
    await page.reload();
    await page.waitForFunction(() => window.meetingTest?.store.getState().speakers.B?.name === "Bob");
    // Both pages try to replace the same meeting. The background page edits before hearing who won.
    const background = await context.newPage();
    await background.addInitScript(() => Object.defineProperty(window, "BroadcastChannel", { value: undefined }));
    await background.goto(url);
    await background.waitForFunction(() => !!window.meetingTest);
    await page.evaluate(() => window.meetingTest.store.getState().clearSession());
    await waitForSaved(page, async () => {
      const { api, store } = window.meetingTest;
      return (await api("/api/session")).meetingId === store.getState().meetingId;
    });
    await background.evaluate(() => {
      const s = window.meetingTest.store.getState();
      s.clearSession();
      s.addFinal("Immediately after the competing switch");
    });
    await waitForSaved(background, async () => {
      const { api, store } = window.meetingTest;
      const saved = await api("/api/session");
      return saved.meetingId === store.getState().meetingId && saved.utterances.some(r => r.en === "Immediately after the competing switch");
    });
    await background.reload();
    await background.waitForFunction(() => window.meetingTest?.store.getState().utterances.some(r => r.en === "Immediately after the competing switch"));
    await background.close();
    const example = await page.evaluate(async () => {
      const { store, enterSample, showSample, leaveSample, api, saveMeetingToHistory } = window.meetingTest;
      const unloadBlocked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      store.setState({ listening: true });
      const recording = unloadBlocked();
      store.setState({ listening: false });
      const stopped = unloadBlocked();
      store.getState().addFinal("My note just before the example");
      const own = store.getState().meetingId;
      enterSample("en");
      showSample("en");
      const sampleId = store.getState().meetingId;
      const sampleSave = (await saveMeetingToHistory()).status;
      window.dispatchEvent(new Event("pagehide"));
      // The pre-sample writer already has its own recovery copy even if it is still in flight.
      const saved = await api("/api/session");
      leaveSample();
      return { recording, stopped, sampleSave, distinct: sampleId !== own, originalStillActive: saved.meetingId === own,
        restored: store.getState().utterances.some(r => r.en === "My note just before the example") };
    });
    assert.deepEqual(example, { recording: true, stopped: false, sampleSave: "empty", distinct: true, originalStillActive: true, restored: true });
    await waitForSaved(page, async () => (await window.meetingTest.api("/api/session")).utterances.some(r => r.en === "My note just before the example"));
    const result = await page.evaluate(async () => {
      const { store, saveMeetingToHistory, meetingMarkdown, api } = window.meetingTest;
      const state = store.getState();
      state.clearSession();
      for (let i = 1; i <= 3003; i++) state.addFinal("LINE-" + i + "!");
      for (let i = 1; i <= 403; i++) state.addScreen({ id: "scr_audit_" + i, n: i, at: i,
        title: "SCREEN-" + i + "!", summary: "", points: [], raw: "", source: "demo", status: "ready" });
      for (let i = 1; i <= 103; i++) {
        const id = state.startAnswer({ question: "QUESTION-" + i + "!", mode: "reply" });
        state.updateAnswer(id, { raw: "ANSWER-" + i + "!", status: "ready" });
      }
      for (let i = 1; i <= 303; i++) state.addCheckpoint({ id: "note-" + i, n: i, at: i,
        from: i, to: i + 1, title: "NOTE-" + i + "!", points: [], raw: "", status: "ready", trigger: "manual" });
      const current = store.getState();
      const counts = s => [s.utterances, s.screens, s.answers, s.checkpoints].map(rows => rows.length);
      const live = counts(current);
      const { status } = await saveMeetingToHistory();
      const archived = await api("/api/meetings/" + current.meetingId);
      const md = meetingMarkdown(archived, "en");
      const marks = [["LINE",3003], ["SCREEN",403], ["ANSWER",103], ["NOTE",303]];
      return { status, live, archived: counts(archived),
        exported: marks.map(([label, count]) => Array.from({ length: count }, (_, i) => md.includes(label + "-" + (i + 1) + "!")).filter(Boolean).length) };
    });
    assert.deepEqual(result, { status: "saved", live: [3000,400,100,300], archived: [3003,403,103,303], exported: [3003,403,103,303] });
    t.diagnostic(JSON.stringify(result));
    const concurrent = await page.evaluate(async () => {
      const { api } = window.meetingTest;
      const put = data => api("/api/session", { method: "PUT", body: JSON.stringify(data) });
      const start = async id => put({ meetingId: id, utterances: [], answers: [], write: {
        writer: "archive-test", seq: 1, replaces: (await api("/api/session")).meetingId,
      } });
      const id = "mtg_parallel_archive";
      await start(id);
      const earlier = await api("/api/session");
      const append = (prefix, at, length) => put({ meetingId: id, write: { writer: prefix, seq: 1 },
        utterances: Array.from({ length }, (_, i) => ({ id: prefix + i, at: at+i, en: prefix+i, status: "ready" })),
      });
      await append("a", 0, 1600);
      await append("b", 1600, 1600);
      const live = (await api("/api/session")).utterances.length;
      // Finalizing a stale, empty snapshot must file both acknowledged windows, including 200 evicted rows.
      const finish = () => api("/api/meetings", { method: "POST",
        body: JSON.stringify({ id, session: earlier, draftWrite: null, allowEmpty: true }) });
      await finish();
      await append("c", 3200, 1);
      await finish();
      await start("mtg_after_archive");
      const rejected = await append("retired", 4000, 1);
      const history = await api("/api/meetings/" + id);
      return { live, archived: history.utterances.length, unique: new Set(history.utterances.map(row => row.id)).size,
        first: history.utterances[0].id, last: history.utterances.at(-1).id, rejected: rejected.active === false };
    });
    assert.deepEqual(concurrent, { live: 3000, archived: 3201, unique: 3201, first: "a0", last: "c0", rejected: true });
  });
}
