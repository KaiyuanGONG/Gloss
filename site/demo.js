// Interactive preview in the hero, in the two postures people actually use:
//   main  · following a call or a class: transcript, the shared page, and the
//           alert / answer column (three panes when there is room);
//   float · presenting or interviewing: your shared screen underneath and the
//           overlay excluded from the share (slide cues, a question card, captions).
// Each replay opens mid-conversation, with readable context before new text arrives.
const SCRIPTS = {
  zh: {
    interpIdle: "耳机同传 · 中文离线语音",
    interpActive: "同传朗读中",
    pause: "暂停",
    play: "继续",
    panes: { lines: "实时字幕", page: "这一页 · 读屏", side: "提醒与问答" },
    page: {
      title: "第 4 页 · Q3 预算",
      badge: "本机 OCR · 只发文字",
      summary: "工具投入 $15,000，分三个季度摊销",
      points: ["每季度 $5,000", "回本周期约 14 个月"],
    },
    lines: [
      { who: "说话人 A · Lisa", speaker: "a", parts: [{ text: "Let’s walk through the Q3 numbers." }] },
      {
        who: "说话人 A · Lisa",
        speaker: "a",
        parts: [{ text: "We’ll " }, { text: "amortize", gloss: "摊销" }, { text: " the tooling cost over three quarters." }],
      },
      {
        who: "说话人 B · 王磊",
        speaker: "b",
        parts: [{ text: "下个月我们先发" }, { text: "红蒙", fix: "鸿蒙", tag: "按读音纠错" }, { text: "版本。" }],
      },
      { who: "说话人 A · Lisa", speaker: "a", parts: [{ text: "Alex, does that timeline work for you?" }], calls: true },
    ],
    ttsLabel: "耳机同传 · 分句朗读",
    ttsText: "“工具投入将分三个季度摊销。”",
    alert: "叫到你了 · 说话人 A",
    pointsLabel: "要点",
    points: "预算分三个季度摊销；鸿蒙版本下个月先发。",
    sayLabel: "可以这样说",
    say: "“Yes. If the HarmonyOS release is locked for next month, the timeline works.”",
    sayNote: "",
    ask: { reply: "帮我回答", explain: "帮我理解", hint: "输入对方问的问题，或你想表达的意思…", deep: "深度", web: "联网" },
    floating: {
      sharing: "你正在共享整个屏幕",
      slide: "Q3 预算 · 第 4 页",
      seen: "共享画面只显示幻灯片",
      shield: "不进入共享画面",
      meta: "提词卡 + 问题卡",
      cue: {
        who: "提词 · 当前第 4 页 · 要点",
        badge: "正在主讲",
        covered: "✓ 已提及",
        pending: "重点 · 还没讲",
        checks: ["工具投入 $15,000", "分三个季度摊销", "回本周期 14 个月"],
      },
      question: {
        who: "答辩 · Lisa 提问",
        badge: "新问题 · 28s",
        ask: "Why not expense it all in Q3?",
        say: "“Spreading it over three quarters matches when the tooling pays off.”",
        note: "分三个季度摊销，正好对应工具见效的节奏。",
      },
      captionWho: "听众 · Lisa",
      captionTag: "实时字幕",
      captionSaid: "Got it. And when does it break even?",
      captionTr: "明白。那什么时候回本？",
    },
  },
  en: {
    interpIdle: "Earphone TTS · Local voice",
    interpActive: "Speaking in earphones",
    pause: "Pause",
    play: "Resume",
    panes: { lines: "Transcript", page: "This page · screen read", side: "Alerts & answers" },
    page: {
      title: "Slide 4 · Q3 budget",
      badge: "Local OCR · Text only",
      summary: "Tooling $15,000, spread over three quarters",
      points: ["$5,000 per quarter", "Payback in about 14 months"],
    },
    lines: [
      {
        who: "Speaker B · Wang Lei",
        speaker: "b",
        parts: [{ text: "我们先过一下第三季度的数字。" }],
        tr: "Let’s walk through the Q3 numbers first.",
      },
      {
        who: "Speaker A · Lisa",
        speaker: "a",
        parts: [{ text: "We’ll " }, { text: "amortize", gloss: "spread the cost" }, { text: " the tooling cost over three quarters." }],
      },
      {
        who: "Speaker B · Wang Lei",
        speaker: "b",
        parts: [{ text: "下个月我们先发" }, { text: "红蒙", fix: "鸿蒙", tag: "fixed by sound" }, { text: "版本。" }],
        tr: "Next month we ship the HarmonyOS build first.",
      },
      {
        who: "Speaker B · Wang Lei",
        speaker: "b",
        parts: [{ text: "Alex，时间上你那边可以吗？" }],
        tr: "Alex, does that timeline work for you?",
        calls: true,
      },
    ],
    ttsLabel: "Earphone TTS · Live clause",
    ttsText: "“Next month we ship the HarmonyOS build first.”",
    alert: "Called on you · Speaker B",
    pointsLabel: "Key points",
    points: "Budget spread over three quarters; HarmonyOS ships next month.",
    sayLabel: "You could say",
    say: "“可以，只要鸿蒙版本下个月定下来，时间就没问题。”",
    sayNote: "Yes, as long as the HarmonyOS release is locked for next month.",
    ask: { reply: "Reply", explain: "Explain", hint: "Type their question, or what you want to say…", deep: "Deep", web: "Web" },
    floating: {
      sharing: "You are sharing your whole screen",
      slide: "Q3 budget · Slide 4",
      seen: "Others see only your slides",
      shield: "Excluded from screen share",
      meta: "Cue card + question card",
      cue: {
        who: "Cues · Slide 4",
        badge: "Presenting",
        covered: "✓ Covered",
        pending: "Key · not yet said",
        checks: ["Tooling spend $15,000", "Spread over three quarters", "Payback in 14 months"],
      },
      question: {
        who: "Q&A · Wang Lei asks",
        badge: "New · 28s",
        ask: "为什么不在第三季度一次性计入？",
        say: "“分三个季度摊销，正好对应工具见效的节奏。”",
        note: "Spreading it over three quarters matches when the tooling pays off.",
      },
      captionWho: "Audience · Wang Lei",
      captionTag: "Live captions",
      captionSaid: "明白。那什么时候回本？",
      captionTr: "Got it. And when does it break even?",
    },
  },
};

const h = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function startDemo(root, getLang) {
  const q = (name) => root.querySelector(`[data-demo-${name}]`);
  const qFloat = (name) => root.querySelector(`[data-float-${name}]`);
  const mainPanel = root.querySelector('[data-demo-panel="main"]');
  const floatPanel = root.querySelector('[data-demo-panel="float"]');
  const tabs = [...root.querySelectorAll("[data-demo-view]")];
  const toggleBtn = q("toggle");
  const toggleLabel = q("toggle-label");
  const replayBtn = q("replay");

  const lines = q("lines");
  const page = q("page");
  const tts = q("tts");
  const alert = q("alert");
  const answer = q("answer");
  const interp = q("interp");
  const interpText = q("interp-text");
  const floatQueue = qFloat("queue");
  const floatCaption = qFloat("caption");

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const stale = Symbol("superseded demo run");
  let run = 0;
  let onscreen = true;
  let paused = false;
  let animating = false;
  let view = "main";
  let clock = 8 * 60 + 12;
  let clockTimer;
  let resumeWaiters = [];

  const getScript = () => SCRIPTS[getLang()] ?? SCRIPTS.zh;
  const isVisible = () => onscreen && document.visibilityState === "visible";

  function flushResume() {
    const list = resumeWaiters;
    resumeWaiters = [];
    for (const resolve of list) resolve();
  }

  function syncControls() {
    const script = getScript();
    toggleBtn?.setAttribute("aria-pressed", String(paused));
    if (toggleLabel) toggleLabel.textContent = paused ? script.play : script.pause;
    root.classList.toggle("paused", paused);
    for (const tab of tabs) {
      const on = tab.dataset.demoView === view;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    if (mainPanel) mainPanel.hidden = view !== "main";
    if (floatPanel) floatPanel.hidden = view !== "float";
  }

  function updateClockTimer() {
    clearInterval(clockTimer);
    if (!isVisible() || paused || still.matches) return;
    clockTimer = setInterval(() => {
      clock++;
      const el = q("clock");
      if (el) {
        el.textContent = `${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}`;
      }
    }, 1000);
  }

  function setInterp(active) {
    const script = getScript();
    interp?.classList.toggle("speaking", active);
    if (interpText) interpText.textContent = active ? script.interpActive : script.interpIdle;
  }

  async function wait(ms, id) {
    if (id !== run) throw stale;
    await new Promise((resolve) => setTimeout(resolve, ms));
    while (id === run && paused) {
      await new Promise((resolve) => resumeWaiters.push(resolve));
    }
    if (id !== run) throw stale;
  }

  async function typeText(node, text, id, perChar) {
    if (!perChar) {
      node.textContent += text;
      return;
    }
    const pieces = /\s/.test(text) ? text.split(/(?<=\s)/) : [...text];
    for (const piece of pieces) {
      node.textContent += piece;
      await wait(perChar * (piece.length > 1 ? 2.1 : 1), id);
    }
  }

  function resetMain(script) {
    lines.replaceChildren();
    lines.scrollTop = 0;
    page.classList.add("show");
    tts.classList.add("show");
    alert.classList.remove("show");
    answer.classList.remove("show");
    setInterp(true);
    q("pane-lines").textContent = script.panes.lines;
    q("pane-page").textContent = script.panes.page;
    q("pane-side").textContent = script.panes.side;
    q("page-title").textContent = script.page.title;
    q("page-badge").textContent = script.page.badge;
    q("page-summary").textContent = script.page.summary;
    q("page-points").replaceChildren(...script.page.points.map((point) => h("li", "", point)));
    q("tts-label").textContent = script.ttsLabel;
    q("tts-text").textContent = script.ttsText;
    alert.textContent = script.alert;
    q("points-label").textContent = script.pointsLabel;
    q("say-label").textContent = script.sayLabel;
    q("points").textContent = "";
    q("say").textContent = "";
    q("say-note").textContent = script.sayNote;
    q("say-note").hidden = !script.sayNote;
    q("ask-reply").textContent = script.ask.reply;
    q("ask-explain").textContent = script.ask.explain;
    q("ask-hint").textContent = script.ask.hint;
    q("ask-deep").textContent = script.ask.deep;
    q("ask-web").textContent = script.ask.web;
  }

  function resetFloat(script) {
    const fl = script.floating;
    setInterp(false);
    qFloat("sharing").textContent = fl.sharing;
    qFloat("slide").textContent = fl.slide;
    qFloat("seen").textContent = fl.seen;
    qFloat("shield").textContent = fl.shield;
    qFloat("meta").textContent = fl.meta;
    floatQueue.replaceChildren();
    floatCaption.classList.remove("show");
    qFloat("cap-who").textContent = fl.captionWho;
    qFloat("cap-tag").textContent = fl.captionTag;
    qFloat("cap-said").textContent = "";
    qFloat("cap-tr").textContent = "";
  }

  async function showLine(line, id, { animate = false, type = animate } = {}) {
    const following = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 2;
    const item = h("li", line.calls ? "line calls" : "line");
    item.append(h("span", `speaker-pill speaker-${line.speaker}`, line.who));
    const text = h("p", "said");
    item.append(text);
    lines.append(item);
    if (type) await wait(30, id);
    item.classList.add("show");
    for (const part of line.parts) {
      if (part.gloss) {
        const word = h("span", "g-word");
        const note = h("span", "g-note", part.gloss);
        const inner = h("span", "", "");
        word.append(inner, note);
        text.append(word);
        await typeText(inner, part.text, id, type ? 42 : 0);
        if (type) await wait(220, id);
        word.classList.add("show");
      } else if (part.fix) {
        const fix = h("span", "fix");
        const wrong = h("span", "wrong", "");
        const right = h("span", "right", part.fix);
        fix.append(wrong, right);
        text.append(fix);
        await typeText(wrong, part.text, id, type ? 65 : 0);
        const rest = line.parts.slice(line.parts.indexOf(part) + 1).map((p) => p.text).join("");
        const tail = h("span", "", "");
        text.append(tail);
        await typeText(tail, rest, id, type ? 65 : 0);
        if (animate) await wait(600, id);
        fix.classList.add("fixed");
        text.append(h("span", "fix-tag", part.tag));
        break;
      } else {
        const span = h("span", "", "");
        text.append(span);
        await typeText(span, part.text, id, type ? (/[一-鿿]/.test(part.text) ? 62 : 40) : 0);
      }
    }
    if (line.tr) {
      if (type) await wait(260, id);
      const tr = h("p", "tr", "");
      item.append(tr);
      await typeText(tr, line.tr, id, type ? 25 : 0);
    }
    if (type && following) lines.scrollTop = lines.scrollHeight;
  }

  async function playMainOnce(id, animate) {
    const script = getScript();
    resetMain(script);
    const [first, second, third, fourth] = script.lines;
    await showLine(first, id);
    await showLine(second, id);
    await showLine(third, id, { animate, type: false });
    if (animate) await wait(600, id);
    await showLine(fourth, id, { animate });
    if (animate) await wait(220, id);
    alert.classList.add("show");
    if (animate) await wait(240, id);
    answer.classList.add("show");
    await typeText(q("points"), script.points, id, animate ? 20 : 0);
    if (animate) await wait(180, id);
    await typeText(q("say"), script.say, id, animate ? 22 : 0);
  }

  function card(who, badge, badgeKind) {
    const item = h("li", "float-q");
    const head = h("div", "float-q-head");
    head.append(h("span", "float-q-who", who), h("span", `float-q-badge ${badgeKind}`, badge));
    item.append(head);
    return item;
  }

  async function playFloatOnce(id, animate) {
    const script = getScript();
    const fl = script.floating;
    resetFloat(script);

    // Cue card: the points for the slide on screen, ticked off as they are said.
    const cue = card(fl.cue.who, fl.cue.badge, "pinned");
    const checks = h("ul", "float-checks");
    const items = fl.cue.checks.map((text) => {
      const item = h("li", "float-check", text);
      item.append(h("span", "float-check-state", ""));
      return item;
    });
    checks.append(...items);
    cue.append(checks);
    floatQueue.append(cue);
    cue.classList.add("show");
    for (const [index, item] of items.entries()) {
      const last = index === items.length - 1;
      if (animate && index > 0) await wait(650, id);
      item.classList.add(last ? "pending" : "done");
      item.lastElementChild.textContent = last ? fl.cue.pending : fl.cue.covered;
    }

    // Question card: an audience question arrives; the reply stays short.
    if (animate) await wait(900, id);
    const question = card(fl.question.who, fl.question.badge, "timer");
    const say = h("p", "float-q-say", "");
    question.append(h("p", "float-q-ask", fl.question.ask), say, h("p", "float-q-note", fl.question.note));
    floatQueue.append(question);
    if (animate) await wait(30, id);
    question.classList.add("show");
    await typeText(say, fl.question.say, id, animate ? 20 : 0);

    if (animate) await wait(650, id);
    setInterp(true);
    floatCaption.classList.add("show");
    await typeText(qFloat("cap-said"), fl.captionSaid, id, animate ? 26 : 0);
    if (animate) await wait(250, id);
    await typeText(qFloat("cap-tr"), fl.captionTr, id, animate ? 22 : 0);
  }

  async function play(id, animate) {
    for (;;) {
      if (view === "main") await playMainOnce(id, animate);
      else await playFloatOnce(id, animate);
      if (!animate) return;
      await wait(5200, id);
    }
  }

  function restart() {
    const id = ++run;
    flushResume();
    syncControls();
    updateClockTimer();
    animating = isVisible() && !still.matches && !paused;
    play(id, animating).catch((error) => {
      if (error !== stale) throw error;
    });
  }

  function setView(next) {
    if (next !== "main" && next !== "float") return;
    if (view === next) return;
    view = next;
    restart();
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => setView(tab.dataset.demoView));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = view === "main" ? "float" : "main";
      setView(next);
      root.querySelector(`[data-demo-view="${next}"]`)?.focus();
    });
  }

  toggleBtn?.addEventListener("click", () => {
    paused = !paused;
    if (!paused && !animating && isVisible() && !still.matches) {
      restart();
      return;
    }
    syncControls();
    updateClockTimer();
    if (!paused) flushResume();
  });

  replayBtn?.addEventListener("click", () => {
    paused = false;
    restart();
  });

  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting !== onscreen) {
      onscreen = entry.isIntersecting;
      restart();
    }
  }).observe(root);

  document.addEventListener("visibilitychange", restart);

  still.addEventListener?.("change", restart);
  return restart;
}
