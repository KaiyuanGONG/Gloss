import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";
import { listenSafe } from "../fixtures/loopback.mjs";
import { cleanup, launchBrowser, root } from "./helpers.mjs";

const browser = await launchBrowser();
test.after(cleanup);

// Real layout, revision tracker and V2 store. Only the audio / ask actions are
// synthetic, so no recognition endpoint or saved meeting is needed.
const harness = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,">
<div id="root" style="height:100dvh" class="flex flex-col bg-bg text-fg"></div><script type="module">
  import "/src/styles.css";
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { MeetingContext } from "/src/hooks/meeting-context.ts";
  import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
  import { Workspace } from "/src/components/app/meeting-app.tsx";
  import { TopBar } from "/src/components/app/top-bar.tsx";
  import { useGlossStore as store, showAnswers } from "/src/lib/store.ts";
  import { sourceKey } from "/src/lib/transcript-revision.mjs";
  import { useAppearance as prefs, watchAppearance } from "/src/lib/appearance.ts";

  const speech = [
    ["The lecture starts with a simple question.", "这节课从一个简单的问题讲起。"],
    ["How do different models learn the same pattern?", "不同的模型如何学到相同的规律？"],
    ["Consider what happens when we train two networks on the same images.", "想象一下，用同一组图像训练两个网络会发生什么。"],
    ["Each one begins with different weights.", "两个网络的初始权重并不相同。"],
  ];
  const slide = { id:"slide", n:1, at:1, title:"Shared representations", summary:"两种模型如何学到相同的表征。", points:["从同一组图像出发"], source:"image", status:"ready" };
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e7f2fe";
  ctx.fillRect(0,0,300,150);
  ctx.fillStyle = "#215768";
  ctx.font = "24px sans-serif";
  ctx.fillText("Shared representations",20,80);
  const oldLines = Array.from({length: 120}, (_, i) => ({
    id: "row-" + i, at: i + 2, en:speech[i % 4][0], zh:speech[i % 4][1],
    status:"final", captionStatus:"final", lang:"en", tl:"zh", speaker:"them", isQuestion:i % 4 === 1,
  }));
  const set = patch => flushSync(() => store.setState(patch));
  const engine = mode => set({ v2Metrics: { active:true, mode, governorAction:"ok", plan:"auto", uploadRatio:1, estimatedCostUsd:0 } });
  set({ loading:false, loaded:true, listening:true, source:"mic", screenState:"off", qaMode:false,
    config:{ speechPipeline:"v2", sttEngine:"cloud", meetingLang:"en", targetLang:"zh", translateMode:"full", scene:"lecture", resolved:{}, providers:[] },
    screens:[slide], thumbs:{slide:canvas.toDataURL()}, utterances:oldLines });
  engine("dual");
  prefs.getState().set({ uiLang:"zh", theme:"light", display:"both" });
  watchAppearance();
  const asks = [];
  const actions = { answerNow(id) {
    const row = store.getState().utterances.find(u => u.id === id);
    asks.push([id, row.en]);
    showAnswers();
  }};
  const props = { preparing:false, onStart:() => store.setState(s => ({listening:!s.listening})) };
  createRoot(document.querySelector("#root")).render(h(MeetingContext.Provider, { value: actions },
    h(TooltipProvider, {}, h(TopBar, props), h(Workspace, props))));
  const scroller = () => document.querySelector("[data-tour=transcript] .overflow-y-auto");
  const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const line = (status, text, translation) => flushSync(() => store.getState().upsertV2CaptionRow({
    id:"current", status, text, segmentIds:["s1"], textSource:"stream", translation,
  }));
  const answer = () => {
    const row = store.getState().utterances.at(-1);
    set({ answers:[{ id:"a1", at:Date.now(), utteranceId:row.id, sourceKey:sourceKey(row,{}), sourceSegments:row.segmentIds,
      question:row.en, mode:"explain", sources:[], raw:"原计划是周二见面。", status:"ready", truncated:true }] });
  };
  window.mobile = { set, line, asks, engine, scroller, paint, answer, store, prefs };
</script>`;

const folder = process.env.GLOSS_MOBILE_UX_SCREENSHOTS;
async function shot(page, name) {
  if (folder) await page.screenshot({ path:path.join(folder, name + ".png"), animations:"disabled" });
}

test("Mobile captions, focus, reading position and revision-aware answers", {
  skip: !browser && "No browser available", timeout: 90_000,
}, async t => {
  const vite = await createServer({
    root, cacheDir:path.join(root, "node_modules", ".vite", "gloss-mobile-125"),
    logLevel:"error", envFile:false, server:{middlewareMode:true, hmr:false},
    plugins:[{name:"mobile-125", configureServer(server) {
      server.middlewares.use("/mobile-125", async (_req, res) => {
        res.setHeader("Content-Type","text/html");
        res.end(await server.transformIndexHtml("/mobile-125.html", harness));
      });
    }}],
  });
  const server = await listenSafe(createHttpServer(vite.middlewares));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({
    viewport:{width:360,height:640}, isMobile:true, hasTouch:true, reducedMotion:"reduce",
    userAgent:"Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
  });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); t.diagnostic(e.stack); });
  page.on("console", m => { if (m.type() === "error") { errors.push(m.text()); t.diagnostic(m.text()); } });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
    if (url.pathname === "/api/ocr") return route.fulfill({ json:{supported:false,languages:[]} });
    return route.continue();
  });
  await page.goto(origin + "/mobile-125");
  const stage = page.locator("[data-tour=transcript]");
  const sheet = page.locator("[data-answer-sheet]");
  const slide = page.locator("[data-page-strip]");
  const current = page.locator("[data-utterance=current]");
  const button = name => page.getByRole("button",{name,exact:true});
  const ready = () => page.evaluate(() => window.mobile.paint());
  const geometry = () => page.evaluate(async () => {
    const { scroller, paint } = window.mobile;
    await paint();
    const panel = scroller();
    const line = panel.querySelector("[data-utterance=current] p:last-of-type");
    const box = line.getBoundingClientRect();
    const area = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + 5, box.bottom - 8);
    return { gap:panel.scrollHeight - panel.clientHeight - panel.scrollTop, height:area.height,
      pageWidth:[document.documentElement.scrollWidth,innerWidth], panelWidth:[panel.scrollWidth,panel.clientWidth],
      fits:document.documentElement.scrollWidth <= innerWidth && panel.scrollWidth <= panel.clientWidth + 1,
      visible:box.bottom <= area.bottom + 1 && box.bottom > area.top && line.contains(hit) };
  });
  await stage.waitFor({ timeout:20_000 });
  await ready();

  await t.test("One row grows through recognition, revision and translation with an accessible sentence action", async () => {
    await page.evaluate(() => window.mobile.line("partial", "We"));
    const first = await current.elementHandle();
    await page.evaluate(() => window.mobile.line("partial", "We will meet on Tuesday."));
    assert.equal(await stage.locator("[data-caption-phase]").innerText(), "识别中");
    assert.equal(await current.locator(".caption-source").innerText(), "We will meet on Tuesday.");
    const ask = current.getByRole("button", {name:"就这句提问",exact:true});
    const box = await ask.boundingBox();
    assert.ok(box.width >= 32 && box.width <= 40 && box.height >= 32);
    assert.equal(await ask.innerText(), "");
    assert.equal(await stage.locator("[data-segmented-speech]").count(), 0);
    assert.ok((await slide.boundingBox()).height <= 56);
    const before = await geometry();
    assert.ok(before.height > 320 && before.fits && before.visible, JSON.stringify(before));
    await shot(page, "360-live");
    await page.evaluate(() => window.mobile.line("closed", "We will meet on Tuesday.", {status:"pending"}));
    assert.equal(await stage.locator("[data-caption-phase]").innerText(), "待校对");
    await page.evaluate(() => window.mobile.line("final", "We will meet on Tuesday.", {status:"final",text:"我们周二见面。"}));
    assert.ok(await first.evaluate(el => el === document.querySelector("[data-utterance=current]")));
    await button("展开这一页").tap();
    await slide.getByText("从同一组图像出发").waitFor();
    await slide.locator("[data-action=expand-page]").tap();
    await page.getByLabel("补录一句会议原文").fill("留存这条草稿");
    await button("专注字幕").tap();
    assert.equal(await slide.count(), 0);
    assert.equal(await page.getByLabel("补录一句会议原文").isVisible(), false);
    const after = await geometry();
    assert.ok(after.height > before.height + 80 && after.visible, JSON.stringify(after));
    await button("字幕显示与语言").tap();
    await page.getByRole("menuitem", {name:"原文"}).tap();
    await current.locator(".caption-target").waitFor({state:"detached"});
    await button("字幕显示与语言").tap();
    await page.getByRole("menuitem", {name:"双语"}).tap();
    await current.locator(".caption-target").waitFor();
    await button("退出字幕专注").tap();
    assert.equal(await page.getByLabel("补录一句会议原文").inputValue(), "留存这条草稿");
    await button("专注字幕").tap();
  });

  await t.test("A disconnected stream reports clip timing only while running in fallback", async () => {
    await page.evaluate(() => window.mobile.engine("chunked"));
    assert.equal(await stage.locator("[data-segmented-speech]").innerText(), "分段听写，停顿后显示");
    await button("暂停聆听").tap();
    assert.equal(await stage.locator("[data-segmented-speech]").count(), 0);
    await button("开始聆听").tap();
    await page.evaluate(() => window.mobile.engine("stream"));
    assert.equal(await stage.locator("[data-segmented-speech]").count(), 0);
    await button("字幕大一号").tap();
    await shot(page, "360-focused");
    await button("字幕小一号").tap();
  });

  await t.test("Earlier edits retain the visible line even without browser scroll anchoring", async () => {
    const result = await page.evaluate(async () => {
      const { paint, scroller, store, set } = window.mobile;
      const panel = scroller();
      panel.style.overflowAnchor = "none";
      const chosen = panel.querySelector("[data-utterance=row-40]");
      const offset = () => chosen.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      panel.scrollTop += offset() + 4;
      // The page can become visible before the browser delivers the scroll.
      document.dispatchEvent(new Event("visibilitychange"));
      // A late resize can arrive before that same queued scroll event.
      panel.style.height = (panel.clientHeight - 18) + "px";
      await paint();
      const before = offset();
      set({utterances:store.getState().utterances.map(u => u.id === "row-2" ?
        {...u, zh:"这一句在精修后补全了较长的说明。".repeat(12)} : u)});
      await paint();
      const result = {before, after:offset(), gap:panel.scrollHeight-panel.clientHeight-panel.scrollTop};
      panel.style.height = "";
      return result;
    });
    assert.ok(Math.abs(result.after - result.before) < 1 && result.gap > 1000, JSON.stringify(result));
    await shot(page,"360-review");
    await button("回到最新").tap();
    const box = await geometry();
    assert.ok(box.visible && box.gap <= 1, JSON.stringify(box));
  });

  await t.test("Focus prevents an automatic answer stealing the screen, but permits explicit re-asking after revision", async () => {
    await page.evaluate(() => window.mobile.answer());
    await ready();
    assert.equal(await sheet.getAttribute("data-answer-sheet"), "folded");
    await page.evaluate(() => window.mobile.line("final", "We will meet on Thursday.", {status:"final", text:"我们周四见面。"}));
    await page.setViewportSize({width:390,height:844});
    await current.getByRole("button",{name:"就这句提问"}).tap();
    await sheet.locator("[data-revised-source]").waitFor();
    assert.match(await sheet.innerText(), /We will meet on Tuesday\./);
    assert.equal(await button("继续回答").count(), 0);
    await button("按最新原文重问").tap();
    assert.deepEqual(await page.evaluate(() => window.mobile.asks), Array(2).fill(["current","We will meet on Thursday."]));
    await shot(page,"390-revised");
    await page.setViewportSize({width:390,height:410});
    await sheet.locator("textarea").focus();
    // On mobile the keyboard resize and the transcript ResizeObserver may
    // land in different frames. Require the current row to catch up promptly,
    // then verify that the keyboard and answer sheet did not cover it.
    await page.waitForFunction(() => {
      const panel = window.mobile.scroller();
      return innerHeight === 410 && document.activeElement?.tagName === "TEXTAREA" &&
        panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 1;
    }, undefined, {timeout: 1000});
    const box = await geometry();
    assert.ok(box.fits && box.visible && box.height >= 48, JSON.stringify(box));
    await shot(page, "390-typing");
    await page.setViewportSize({width:390,height:844});
    await button("收起回答").tap();
    await button("退出字幕专注").tap();
    await page.evaluate(() => window.mobile.prefs.getState().set({uiLang:"en", theme:"dark"}));
    for (const [width,height] of [[320,568],[844,390],[1280,790]]) {
      await page.setViewportSize({width,height});
      // CSS reflow, the media-query subscription and the ResizeObserver can
      // run in different frames, especially when switching to two columns.
      await page.waitForFunction(width => {
        const panel = window.mobile.scroller();
        return innerWidth === width && !!document.querySelector("[data-answer-sheet]") === (width < 860) &&
          panel && panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 1;
      }, width, {timeout: 5000}).catch(async error => {
        const state = await page.evaluate(() => {
          const panel = window.mobile.scroller();
          return { width:innerWidth, sheet:!!document.querySelector("[data-answer-sheet]"),
            gap:panel.scrollHeight - panel.clientHeight - panel.scrollTop,
            reviewing:!!panel.nextElementSibling, visibility:document.visibilityState };
        });
        t.diagnostic(JSON.stringify({expected:width, ...state}));
        throw error;
      });
      const box = await geometry();
      await shot(page, width+"-dark");
      if (!box.fits) t.diagnostic(await page.evaluate(() => Array.from(document.querySelectorAll("body *"))
        .filter(el => el.getBoundingClientRect().right > innerWidth + 1).slice(0,8).map(el => el.outerHTML.slice(0, 130)).join(" ")));
      assert.ok(box.fits && box.visible && box.gap <= 1, JSON.stringify({ width, ...box }));
    }
    await page.evaluate(() => window.mobile.store.getState().removeV2CaptionRow("current"));
    await stage.locator("[data-utterance=current]").waitFor({state:"detached"});
    assert.equal(await button("Ask with revised text").count(), 0);
    assert.match(await page.locator("[data-revised-source]").innerText(), /Choose a sentence/);
  });
  await t.test("Following survives 240 streamed lines, earlier merges, withdrawals and viewport changes", async () => {
    await page.setViewportSize({width:390,height:700});
    // Reset the deliberate manual review and inline overflow-anchor override.
    await page.reload();
    await stage.waitFor();
    await ready();
    const report = await page.evaluate(async () => {
      const { set, paint, scroller, engine } = window.mobile;
      const panel = scroller();
      const sample = i => ({id:"stream-" + i, at:1000 + i * 1200, speaker:"them", lang:"en", tl:"zh",
        en:"Our models learn similar representations when training on the same images. Example " + i + ".",
        zh:"我们用同一组图像训练模型，研究它们学到的表征是否相似。", status:"final", captionStatus:"final"});
      let rows = Array.from({length:240}, (_, i) => sample(i));
      set({utterances:rows});
      await paint();
      const snapshot = () => ({ top:panel.scrollTop, height:panel.scrollHeight, viewport:panel.clientHeight,
        gap:panel.scrollHeight - panel.clientHeight - panel.scrollTop });
      const nativeEvents = [];
      panel.addEventListener("scroll", event => {
        if (event.isTrusted && nativeEvents.length < 6) nativeEvents.push(snapshot());
      });
      const result = { anchoring:getComputedStyle(panel).overflowAnchor, additions:0, failedFrames:0,
        missedSource:0, missedTarget:0, maxGap:0, firstFailure:null, end:null };
      for (let cycle = 0; cycle < 30; cycle++) {
        if (cycle === 15) panel.style.overflowAnchor = result.anchoring === "auto" ? "none" : "auto";
        // Packet callbacks arrive in separate tasks. Updating in an animation
        // frame would always let ResizeObserver run before the scroll event.
        await new Promise(resolve => setTimeout(resolve, 0));
        nativeEvents.length = 0;
        const before = snapshot();
        // A refinement absorbs several short rows. Force an intermediate
        // layout as a browser measurement would, without scrolling by script.
        const older = rows.length - 16;
        const joined = {...rows[older], en:"We compared the models.", zh:"我们比较了这些模型。"};
        rows = [...rows.slice(0,older), joined, ...rows.slice(older + 4)];
        set({utterances:rows});
        const merged = snapshot();
        // Deliver later speech, translations and route/layout updates before
        // the queued native scroll event and the next ResizeObserver callback.
        const more = Array.from({length:8}, (_, j) => sample(240 + cycle * 8 + j));
        rows = [...rows.slice(2), ...more];
        set({utterances:rows});
        if (cycle % 3) engine(cycle % 2 ? "dual" : "chunked");
        const added = snapshot();
        await paint();
        const settled = snapshot();
        if (cycle === 0) result.initial = {before, merged, added, settled, events:nativeEvents.slice()};
        const last = panel.querySelector("[data-utterance=" + more.at(-1).id + "]");
        const area = panel.getBoundingClientRect();
        const visible = selector => {
          const box = last.querySelector(selector).getBoundingClientRect();
          return box.top >= area.top - 1 && box.bottom <= area.bottom + 1;
        };
        result.additions += more.length;
        result.missedSource += Number(!visible(".caption-source"));
        result.missedTarget += Number(!visible(".caption-target"));
        result.maxGap = Math.max(result.maxGap, settled.gap);
        if (settled.gap > 1) {
          result.failedFrames++;
          result.firstFailure ??= {cycle, before, merged, added, settled, events:nativeEvents.slice(),
            reviewing:[...document.querySelectorAll("button")].some(b => /回到最新|Jump to latest/.test(b.textContent))};
        }
      }
      result.end = snapshot();
      return result;
    });
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.additions, 240);
    assert.equal(report.failedFrames, 0, JSON.stringify(report));
    assert.equal(report.missedSource + report.missedTarget, 0, JSON.stringify(report));
  });

  await t.test("Equal-height replacements after a forced clamp must not turn on review mode", async () => {
    const report = await page.evaluate(async () => {
      const { set, paint, scroller } = window.mobile;
      const panel = scroller();
      panel.style.removeProperty("overflow-anchor");
      const frame = () => ({ top:panel.scrollTop, height:panel.scrollHeight, viewport:panel.clientHeight,
        gap:panel.scrollHeight - panel.clientHeight - panel.scrollTop });
      const sample = i => ({id:"same-" + i, at:1000 + i * 1200, speaker:"them", lang:"en", tl:"zh",
        en:"Our example " + i + ".", zh:"示例 " + i + "。", status:"final", captionStatus:"final"});
      const rows = Array.from({length:240}, (_, i) => sample(100 + i));
      set({utterances:rows});
      await paint();
      await new Promise(resolve => setTimeout(resolve, 0));
      const before = frame();
      const retained = rows.slice(0, -4);
      set({utterances:[...retained, sample(340)]});
      const merged = frame();
      const revised = [...retained, ...[340,341,342,343].map(sample)];
      set({utterances:revised});
      const added = frame();
      await paint();
      const settled = frame();
      set({utterances:[...revised, sample(344)]});
      await paint();
      return { before, merged, added, settled, after:frame(),
        reviewing:[...document.querySelectorAll("button")].some(b => /回到最新|Jump to latest/.test(b.textContent)) };
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.before.top > report.merged.top, "the browser clamped the scroll position");
    assert.equal(report.before.height, report.added.height);
    assert.equal(report.before.viewport, report.added.viewport);
    assert.ok(report.settled.gap <= 1 && report.after.gap <= 1 && !report.reviewing, JSON.stringify(report));
  });

  await t.test("A phone swipe still pauses following during new speech until the reader returns", async () => {
    const cdp = await page.context().newCDPSession(page);
    const area = await stage.locator(".overflow-y-auto").first().boundingBox();
    await page.evaluate(() => {
      const { scroller } = window.mobile;
      window.mobile.stopped = false;
      scroller().addEventListener("scrollend", () => { window.mobile.stopped = true; }, {once:true});
    });
    const touch = (type, fraction = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints:type === "touchEnd" ?
      [] : [{x:area.x + area.width / 2, y:area.y + fraction * area.height}] });
    try {
      // Move the content down to read earlier speech. Use Chromium's touch
      // input rather than dispatching a synthetic DOM scroll or setting scrollTop.
      await touch("touchStart", 0.2);
      for (const fraction of [0.28, 0.4, 0.55, 0.68, 0.78]) {
        await touch("touchMove", fraction);
        await ready();
      }
      await ready();
      await ready();
      await touch("touchEnd");
    } finally { await cdp.detach(); }
    const resume = button("回到最新");
    await resume.waitFor({timeout:3000});
    // A tap on an active kinetic scroll is consumed by Chrome to brake the
    // fling. Wait for the reader to stop before checking the return button.
    await page.waitForFunction(() => window.mobile.stopped, null, {timeout:4000});
    const report = await page.evaluate(async () => {
      const { paint, scroller, line } = window.mobile;
      const panel = scroller();
      await paint();
      const before = panel.scrollHeight - panel.clientHeight - panel.scrollTop;
      line("partial", "We will keep talking while the reader checks an earlier sentence.");
      await paint();
      const after = panel.scrollHeight - panel.clientHeight - panel.scrollTop;
      return { before, after };
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.before > 80 && report.after > report.before, JSON.stringify(report));
    await resume.tap();
    await resume.waitFor({state:"detached", timeout:2000});
    await page.evaluate(() => window.mobile.line("final", "We will keep talking while you review.", {status:"final", text:"回看时仍在听写。"}));
    const latest = await geometry();
    assert.ok(latest.visible && latest.gap <= 1, JSON.stringify(latest));
  });

  await t.test("Same-row corrections can also clamp and restore height before a frame", async () => {
    if (await button("回到最新").isVisible()) await button("回到最新").click();
    const report = await page.evaluate(async () => {
      const { set, paint, scroller, store } = window.mobile;
      const panel = scroller();
      const rows = store.getState().utterances;
      const frame = () => ({ top:panel.scrollTop, height:panel.scrollHeight,
        gap:panel.scrollHeight - panel.clientHeight - panel.scrollTop });
      const replace = en => set({utterances:[...rows.slice(0,-1), {...rows.at(-1), en}]});
      const long = "We will compare the two sets of results. ".repeat(5);
      replace(long);
      await paint();
      await new Promise(resolve => setTimeout(resolve, 0));
      const before = frame();
      replace("We will");
      const shortened = frame();
      replace(long.replace("will", "must"));
      const restored = frame();
      await paint();
      return {before, shortened, restored, settled:frame()};
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.before.top > report.shortened.top, JSON.stringify(report));
    assert.equal(report.before.height, report.restored.height);
    assert.ok(report.settled.gap <= 1, JSON.stringify(report));
  });
  await t.test("A long meeting catches up when layout callbacks stop, without overriding review", async () => {
    if (await button("回到最新").isVisible()) await button("回到最新").click();
    const report = await page.evaluate(async () => {
      const { set, paint, scroller, store } = window.mobile;
      const panel = scroller();
      const list = panel.firstElementChild;
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const gap = () => panel.scrollHeight - panel.clientHeight - panel.scrollTop;
      const seed = store.getState().utterances[0];
      const rows = Array.from({length:1221}, (_,i) => ({
        ...seed, id:"history-"+i, en:"This presentation will continue after the break.",
        zh:"休息后继续发言。", status:"final", captionStatus:"final", translationStatus:"final", at:i*4000,
      }));
      set({utterances:rows, listening:true});
      await paint();
      const start = gap();
      const originalFrame = window.requestAnimationFrame;
      // Grow scrollable overflow without changing the box observed by the
      // browser, then suppress animation frames while new sentences arrive.
      list.style.height = list.offsetHeight + "px";
      await paint();
      window.requestAnimationFrame = () => 0;
      const append = n => set({utterances:rows.concat({ ...rows[0], id:"tail", at:rows.length*4000,
        en:"Here is the next sentence. ".repeat(n) })});
      try {
        append(14);
        const lag = gap();
        await sleep(700);
        const caughtUp = gap();
        panel.dispatchEvent(new WheelEvent("wheel", {bubbles:true, deltaY:-220}));
        panel.scrollTop -= 220;
        panel.dispatchEvent(new Event("scroll"));
        await sleep(900);
        const reading = panel.scrollTop;
        append(24);
        await sleep(700);
        return {start, lag, caughtUp, reading, after:panel.scrollTop, behind:gap()};
      } finally {
        window.requestAnimationFrame = originalFrame;
        list.style.height = "";
      }
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.start <= 1 && report.lag > 80);
    assert.ok(report.caughtUp <= 1, JSON.stringify(report));
    assert.equal(report.reading, report.after);
    assert.ok(report.behind > 200);
  });
  assert.deepEqual(errors, []);
});
