// The window in the hero: a short meeting played on a loop, the way Gloss
// shows it. Each language has its own meeting, told from that reader's side.
const SCRIPTS = {
  zh: {
    page: { title: "这一页 · 第 4 页 · Q3 预算", summary: "工具投入 $15,000，分三个季度摊销" },
    lines: [
      { who: "Lisa", parts: [{ text: "Let’s walk through the Q3 numbers." }] },
      { who: "Lisa", parts: [{ text: "We’ll " }, { text: "amortize", gloss: "摊销" }, { text: " the tooling cost over three quarters." }] },
      { who: "王磊", parts: [{ text: "下个月我们先发" }, { text: "红蒙", fix: "鸿蒙", tag: "按发音改正" }, { text: "版本。" }] },
      { who: "Lisa", parts: [{ text: "Alex, does that timeline work for you?" }], calls: true },
    ],
    alert: "叫到你了 · Lisa",
    pointsLabel: "要点",
    points: "预算分三个季度摊销；鸿蒙版本下个月先发。",
    sayLabel: "可以这样说",
    say: "“Yes. If the HarmonyOS release is locked for next month, the timeline works.”",
    sayNote: "",
  },
  en: {
    page: { title: "This page · Slide 4 · Q3 budget", summary: "Tooling $15,000, spread over three quarters" },
    lines: [
      { who: "Wang Lei", parts: [{ text: "我们先过一下第三季度的数字。" }], tr: "Let’s go through the Q3 numbers first." },
      { who: "Lisa", parts: [{ text: "We’ll " }, { text: "amortize", gloss: "spread the cost" }, { text: " the tooling cost over three quarters." }] },
      { who: "Wang Lei", parts: [{ text: "下个月我们先发" }, { text: "红蒙", fix: "鸿蒙", tag: "fixed by sound" }, { text: "版本。" }], tr: "Next month we ship the HarmonyOS version first." },
      { who: "Wang Lei", parts: [{ text: "Alex，时间上你那边可以吗？" }], tr: "Alex, does the timeline work for you?", calls: true },
    ],
    alert: "You were called · Wang Lei",
    pointsLabel: "Key points",
    points: "Budget spread over three quarters; the HarmonyOS version ships next month.",
    sayLabel: "You could say",
    say: "“可以，只要鸿蒙版本下个月定下来，时间就没问题。”",
    sayNote: "Yes, as long as the HarmonyOS release is fixed for next month.",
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
  const lines = q("lines"), page = q("page"), alert = q("alert"), answer = q("answer");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let run = 0, visible = true, clock = 8 * 60 + 12, clockTimer;

  const wait = (ms, id) => new Promise((resolve, reject) => setTimeout(() => (id === run ? resolve() : reject(new Error("stale"))), ms));
  async function typeText(node, text, id, perChar) {
    if (!perChar) { node.textContent += text; return; }
    // Words for spaced scripts, characters for Chinese.
    const pieces = /\s/.test(text) ? text.split(/(?<=\s)/) : [...text];
    for (const piece of pieces) {
      node.textContent += piece;
      await wait(perChar * (piece.length > 1 ? 2.2 : 1), id);
    }
  }

  function reset(script) {
    lines.replaceChildren();
    page.classList.remove("show");
    q("page-title").textContent = script.page.title;
    q("page-summary").textContent = script.page.summary;
    alert.textContent = script.alert;
    alert.classList.remove("show");
    answer.classList.remove("show");
    q("points-label").textContent = script.pointsLabel;
    q("say-label").textContent = script.sayLabel;
    q("points").textContent = "";
    q("say").textContent = "";
    q("say-note").textContent = script.sayNote;
    q("say-note").hidden = !script.sayNote;
  }

  // Like the live transcript: older lines leave whole, never half cut.
  function trim() {
    while (lines.children.length > 1 && lines.scrollHeight > lines.clientHeight + 1) lines.firstElementChild.remove();
  }

  async function showLine(line, id, animate) {
    const item = h("li", "line" + (line.calls ? " calls" : "") + (line.parts.some((p) => p.gloss) ? " has-gloss" : ""));
    item.append(h("span", "who", line.who));
    const text = h("p", "said");
    item.append(text);
    lines.append(item);
    trim();
    if (animate) await wait(30, id);
    item.classList.add("show");
    for (const part of line.parts) {
      if (part.gloss) {
        const word = h("span", "g-word");
        const note = h("span", "g-note", part.gloss);
        const inner = h("span", "", "");
        word.append(inner, note);
        text.append(word);
        await typeText(inner, part.text, id, animate ? 45 : 0);
        if (animate) await wait(250, id);
        word.classList.add("show");
      } else if (part.fix) {
        const fix = h("span", "fix");
        const wrong = h("span", "wrong", "");
        const right = h("span", "right", part.fix);
        fix.append(wrong, right);
        text.append(fix);
        await typeText(wrong, part.text, id, animate ? 70 : 0);
        const rest = line.parts.slice(line.parts.indexOf(part) + 1).map((p) => p.text).join("");
        const tail = h("span", "", "");
        text.append(tail);
        await typeText(tail, rest, id, animate ? 70 : 0);
        if (animate) await wait(900, id);
        fix.classList.add("fixed");
        text.append(h("span", "fix-tag", part.tag));
        break;
      } else {
        const span = h("span", "", "");
        text.append(span);
        await typeText(span, part.text, id, animate ? (/[一-鿿]/.test(part.text) ? 70 : 45) : 0);
      }
    }
    if (line.tr) {
      if (animate) await wait(350, id);
      const tr = h("p", "tr", "");
      item.append(tr);
      await typeText(tr, line.tr, id, animate ? 28 : 0);
    }
    trim();
  }

  async function playOnce(id) {
    const script = SCRIPTS[getLang()] ?? SCRIPTS.zh;
    reset(script);
    root.classList.remove("fade");
    const animate = !still.matches;
    const [first, second, third, fourth] = script.lines;
    if (animate) await wait(500, id);
    await showLine(first, id, animate);
    if (animate) await wait(900, id);
    page.classList.add("show");
    if (animate) await wait(1300, id);
    await showLine(second, id, animate);
    if (animate) await wait(1400, id);
    await showLine(third, id, animate);
    if (animate) await wait(1500, id);
    await showLine(fourth, id, animate);
    if (animate) await wait(500, id);
    alert.classList.add("show");
    if (animate) await wait(700, id);
    answer.classList.add("show");
    await typeText(q("points"), script.points, id, animate ? 22 : 0);
    if (animate) await wait(400, id);
    await typeText(q("say"), script.say, id, animate ? 24 : 0);
  }

  async function play(id) {
    for (;;) {
      await playOnce(id);
      // Without motion the finished meeting simply stays.
      if (still.matches) return;
      await wait(5200, id);
      root.classList.add("fade");
      await wait(700, id);
    }
  }

  function restart() {
    const id = ++run;
    clearInterval(clockTimer);
    if (!visible) return;
    if (!still.matches)
      clockTimer = setInterval(() => {
        clock++;
        q("clock").textContent = `${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}`;
      }, 1000);
    play(id).catch(() => { /* A newer run took over. */ });
  }

  // A new width rewraps the lines: the still picture is drawn again, the
  // playing one drops what no longer fits.
  let size = "";
  new ResizeObserver(([entry]) => {
    const next = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
    if (next === size) return;
    size = next;
    if (still.matches) restart();
    else trim();
  }).observe(lines);

  // Only play while it can be seen.
  new IntersectionObserver(([entry]) => {
    const now = entry.isIntersecting && document.visibilityState === "visible";
    if (now !== visible) {
      visible = now;
      restart();
    }
  }).observe(root);
  document.addEventListener("visibilitychange", () => {
    const now = document.visibilityState === "visible";
    if (now !== visible) {
      visible = now;
      restart();
    }
  });
  still.addEventListener?.("change", restart);
  return restart;
}
