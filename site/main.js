import { site } from "./config.js";
import { startDemo } from "./demo.js";

const root = document.documentElement;
const KEY = "gloss-site-lang";
const FORM = {
  zh: {
    email: "请填写有效的邮箱。",
    region: "请选择你在哪里开会。",
    consent: "请先勾选同意，我们才能给你发邀请。",
    sending: "正在提交…",
    done: "收到了。审核通过后，邀请链接会发到你的邮箱。同一个邮箱重复提交只算一次。",
    invalid: "邮箱或地区不对，请检查后再提交。",
    busy: "今天的申请比较多，请明天再试。",
    failed: `暂时无法提交，请稍后再试，或写信到 ${site.contact}。`,
    offline: "连不上试用服务，请检查网络后重试。",
  },
  en: {
    email: "Enter a valid email address.",
    region: "Choose where you’ll use it.",
    consent: "Tick the box first, so that we may email you the invitation.",
    sending: "Sending…",
    done: "Got it. Once approved, your invitation link will arrive by email. Applying again with the same address counts once.",
    invalid: "The email or the region isn’t right. Check them and try again.",
    busy: "Many people applied today. Please try again tomorrow.",
    failed: `It can’t be sent right now. Try again later, or write to ${site.contact}.`,
    offline: "The trial service can’t be reached. Check your connection and try again.",
  },
};

const lang = () => (root.dataset.lang === "en" ? "en" : "zh");

function firstLang() {
  const asked = new URLSearchParams(location.search).get("lang");
  if (asked === "zh" || asked === "en") return asked;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch { /* Storage may be off; the browser language decides. */ }
  const preferred = (navigator.languages?.[0] || navigator.language || "").toLowerCase();
  return preferred.startsWith("zh") ? "zh" : "en";
}

let restartDemo = () => {};
function setLang(next, remember) {
  root.dataset.lang = next;
  root.lang = next === "zh" ? "zh-CN" : "en";
  // Each page names itself in both languages on its <html> element.
  const title = root.dataset[next === "zh" ? "titleZh" : "titleEn"];
  const description = root.dataset[next === "zh" ? "descZh" : "descEn"];
  if (title) document.title = title;
  if (description) document.querySelector('meta[name="description"]')?.setAttribute("content", description);
  for (const node of document.querySelectorAll("[data-aria-zh]"))
    node.setAttribute("aria-label", next === "zh" ? node.dataset.ariaZh : node.dataset.ariaEn);
  for (const option of document.querySelectorAll("option[data-zh]")) option.textContent = option.dataset[next];
  if (remember) {
    try { localStorage.setItem(KEY, next); } catch { /* Only this visit, then. */ }
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.set("lang", next);
      history.replaceState(null, "", url);
    }
  }
  const status = document.getElementById("apply-status");
  if (status) status.textContent = "";
  restartDemo();
}

// Links and lines that depend on this deployment.
for (const link of document.querySelectorAll("[data-trial-link]")) link.href = site.trialUrl;
for (const link of document.querySelectorAll("[data-contact]")) {
  link.href = "mailto:" + site.contact;
  link.textContent = site.contact;
}
for (const node of document.querySelectorAll("[data-github]")) {
  node.hidden = !site.github.show;
  if (node.tagName === "A") node.href = site.github.url;
}

setLang(firstLang(), false);
document.querySelector("[data-lang-toggle]")?.addEventListener("click", () => setLang(lang() === "zh" ? "en" : "zh", true));

const demo = document.querySelector("[data-demo]");
if (demo) {
  restartDemo = startDemo(demo, lang);
  restartDemo();
}

const form = document.querySelector("[data-apply]");
if (form) {
  const status = document.getElementById("apply-status");
  const button = form.querySelector('button[type="submit"]');
  const say = (key, tone = "", field) => {
    status.textContent = FORM[lang()][key];
    status.dataset.tone = tone;
    for (const input of form.querySelectorAll("input, select")) input.removeAttribute("aria-invalid");
    if (field) {
      field.setAttribute("aria-invalid", "true");
      field.focus();
    }
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const email = form.elements.email.value.trim();
    const region = form.elements.region.value;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return say("email", "error", form.elements.email);
    if (region !== "mainland" && region !== "other") return say("region", "error", form.elements.region);
    if (!form.elements.consent.checked) return say("consent", "error", form.elements.consent);
    button.disabled = true;
    say("sending");
    try {
      const response = await fetch(site.applyEndpoint, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, region }),
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 202) {
        form.reset();
        say("done", "ok");
      } else say(response.status === 400 ? "invalid" : response.status === 429 ? "busy" : "failed", "error");
    } catch {
      say("offline", "error");
    } finally {
      button.disabled = false;
    }
  });
}
