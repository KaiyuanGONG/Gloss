import { site } from "./config.js?v=3";
import { startDemo } from "./demo.js?v=2";
import { initScenes } from "./scenes.js?v=2";
import { initFx } from "./fx.js?v=2";

const root = document.documentElement;
const LANG_KEY = "gloss-site-lang";
const THEME_KEY = "gloss-site-theme";
const FORM = {
  zh: {
    email: "请填写有效的邮箱地址。",
    region: "请选择主要在哪里使用。",
    note: "申请备注最多 500 字，请精简后再试。",
    consent: "请先勾选同意，方便我们将邀请链接发往你的邮箱。",
    sending: "正在提交…",
    done: "已收到申请。审核通过后，我们会把邀请链接发到你的邮箱（同一邮箱无需重复提交）。如果几分钟内没在收件箱看到审核邮件，也请留意垃圾邮件箱（Spam / Junk）。",
    invalid: "邮箱地址、使用地区或备注有误，请检查后再试。",
    busy: "短时间内申请较多，请稍后再试。",
    failed: `暂时无法提交，请稍后再试，或直接写信至 ${site.contact}。`,
    offline: "暂时连不上体验服务，请检查网络后重试。",
  },
  en: {
    email: "Please enter a valid email address.",
    region: "Please choose where you’ll mainly use Gloss.",
    note: "Please keep your note within 500 characters.",
    consent: "Please check the box first so we can email your invitation.",
    sending: "Submitting…",
    done: "Application received. Once approved, we’ll email your invite link (no need to submit twice). If the email doesn’t appear in your inbox within a few minutes, please check your Spam or Junk folder.",
    invalid: "Please check your email address, region, and note, then try again.",
    busy: "There have been too many applications. Please try again later.",
    failed: `Couldn’t submit right now. Please try again shortly, or write to ${site.contact}.`,
    offline: "Couldn’t reach the trial service. Please check your connection and try again.",
  },
};

const lang = () => (root.dataset.lang === "en" ? "en" : "zh");
const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function firstLang() {
  const asked = new URLSearchParams(location.search).get("lang");
  if (asked === "zh" || asked === "en") return asked;
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch { /* Storage may be off; the browser language decides. */ }
  const preferred = (navigator.languages?.[0] || navigator.language || "").toLowerCase();
  return preferred.startsWith("zh") ? "zh" : "en";
}

function resolvedTheme() {
  if (root.dataset.theme === "dark" || root.dataset.theme === "light") return root.dataset.theme;
  return darkQuery.matches ? "dark" : "light";
}

function initTheme() {
  const toggle = document.querySelector("[data-theme-toggle]");
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const syncTheme = () => {
    const dark = resolvedTheme() === "dark";
    toggle?.setAttribute("aria-pressed", String(dark));
    if (themeColor) themeColor.content = dark ? "#050507" : "#f5f5f7";
  };
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") root.dataset.theme = saved;
  } catch { /* Storage may be off; system theme decides. */ }
  syncTheme();
  toggle?.addEventListener("click", () => {
    const next = resolvedTheme() === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    syncTheme();
    try { localStorage.setItem(THEME_KEY, next); } catch { /* Only this visit, then. */ }
  });
  darkQuery.addEventListener?.("change", syncTheme);
}

function initReveal() {
  const nodes = [...document.querySelectorAll("[data-reveal]")];
  if (!nodes.length) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  root.classList.add("has-reveal");
  const pending = new Set(nodes);
  const show = (node) => {
    node.classList.add("is-visible");
    pending.delete(node);
    io.unobserve(node);
    if (pending.size === 0) window.removeEventListener("scroll", sweep);
  };
  const sweep = () => {
    const limit = window.innerHeight + 24;
    for (const node of [...pending]) {
      if (node.getBoundingClientRect().top <= limit) show(node);
    }
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting || entry.boundingClientRect.top <= window.innerHeight) {
          show(entry.target);
        }
      }
    },
    { rootMargin: "0px 0px 40px 0px", threshold: 0.01 },
  );
  for (const node of nodes) io.observe(node);
  sweep();
  if (pending.size > 0) window.addEventListener("scroll", sweep, { passive: true });
}

function keepSceneTabVisible(list) {
  if (!list) return;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const revealSelected = () => {
    if (list.scrollWidth <= list.clientWidth) return;
    const tab = list.querySelector('[aria-selected="true"]');
    if (!tab) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left >= list.scrollLeft && right <= list.scrollLeft + list.clientWidth) return;
    list.scrollTo({
      left: left - (list.clientWidth - tab.offsetWidth) / 2,
      behavior: motion.matches ? "instant" : "smooth",
    });
  };
  new MutationObserver(revealSelected).observe(list, {
    subtree: true, attributes: true, attributeFilter: ["aria-selected"],
  });
  revealSelected();
}

let restartDemo = () => {};
let lastStatus = null;

function renderStatus() {
  const status = document.getElementById("apply-status");
  if (!status) return;
  if (!lastStatus) {
    status.textContent = "";
    status.dataset.tone = "";
    return;
  }
  status.textContent = FORM[lang()][lastStatus.key];
  status.dataset.tone = lastStatus.tone;
}

function setLang(next, remember) {
  root.dataset.lang = next;
  root.lang = next === "zh" ? "zh-CN" : "en";
  for (const node of document.querySelectorAll("[data-aria-zh]")) {
    node.setAttribute("aria-label", next === "zh" ? node.dataset.ariaZh : node.dataset.ariaEn);
  }
  for (const option of document.querySelectorAll("option[data-zh]")) {
    option.textContent = option.dataset[next];
  }
  for (const field of document.querySelectorAll("[data-placeholder-zh]")) {
    field.placeholder = next === "zh" ? field.dataset.placeholderZh : field.dataset.placeholderEn;
  }
  if (remember) {
    try { localStorage.setItem(LANG_KEY, next); } catch { /* Only this visit, then. */ }
    const url = new URL(location.href);
    url.searchParams.set("lang", next);
    history.replaceState(null, "", url);
  }
  const explicitLanguage = new URLSearchParams(location.search).get("lang");
  if (explicitLanguage === "en" || explicitLanguage === "zh") {
    for (const link of document.querySelectorAll('a[href^="/"]')) {
      const url = new URL(link.href);
      if (url.origin !== location.origin || !["/", "/privacy"].includes(url.pathname)) continue;
      url.searchParams.set("lang", next);
      link.setAttribute("href", url.pathname + url.search + url.hash);
    }
  }
  renderStatus();
  restartDemo();
}

// Deployment-specific links and repository visibility.
for (const link of document.querySelectorAll("[data-trial-link]")) link.href = site.trialUrl;
const webApp = site.webAppUrl ?? {};
const webAppOpen = Boolean(webApp.show && webApp.url);
for (const link of document.querySelectorAll("[data-web-app]")) {
  link.hidden = !webAppOpen;
  if (webAppOpen) link.href = webApp.url;
}
for (const link of document.querySelectorAll("[data-contact]")) {
  link.href = "mailto:" + site.contact;
  link.textContent = site.contact;
}
for (const node of document.querySelectorAll("[data-github]")) {
  node.hidden = !site.github.show;
  if (node.tagName === "A") node.href = site.github.url;
}
for (const node of document.querySelectorAll("[data-github-closed]")) {
  node.hidden = Boolean(site.github.show);
}
const douyinOpen = Boolean(site.douyin?.show && site.douyin.url);
for (const link of document.querySelectorAll("[data-douyin]")) {
  link.hidden = !douyinOpen;
  if (douyinOpen) link.href = site.douyin.url;
}
const xiaohongshuOpen = Boolean(site.xiaohongshu?.show && site.xiaohongshu.url);
for (const link of document.querySelectorAll("[data-xiaohongshu]")) {
  link.hidden = !xiaohongshuOpen;
  if (xiaohongshuOpen) link.href = site.xiaohongshu.url;
}
// Public Windows download: off while the build is invite-only.
const download = site.download ?? {};
const downloadOpen = Boolean(download.show && download.windowsUrl);
const heroDownloadOpen = Boolean(download.heroShow && download.windowsUrl);
for (const node of document.querySelectorAll("[data-download]")) {
  const open = node.closest(".hero") ? heroDownloadOpen : downloadOpen;
  node.hidden = !open;
  if (open && node.tagName === "A") node.href = download.windowsUrl;
}
if (download.portableUrl) {
  for (const link of document.querySelectorAll("[data-download-portable]")) link.href = download.portableUrl;
}
for (const node of document.querySelectorAll("[data-download-closed]")) {
  node.hidden = downloadOpen;
}

initTheme();
initReveal();
setLang(firstLang(), false);
document.querySelector("[data-lang-toggle]")?.addEventListener("click", () => {
  setLang(lang() === "zh" ? "en" : "zh", true);
});

const demo = document.querySelector("[data-demo]");
if (demo) {
  restartDemo = startDemo(demo, lang);
  restartDemo();
}

const scenes = document.querySelector("[data-scenes]");
if (scenes) {
  initScenes(scenes);
  keepSceneTabVisible(scenes.querySelector(".scene-tabs"));
}

// Aura, card spotlights, stage tilt and sliding tab pills. Decorative: the page
// is complete without them, so a failure here must not break anything else.
initFx().catch(() => {});

const form = document.querySelector("[data-apply]");
if (form) {
  const button = form.querySelector('button[type="submit"]');
  const noteField = form.elements.note;
  const noteCount = document.getElementById("apply-note-count");
  const syncNoteCount = () => {
    if (noteCount && noteField) noteCount.textContent = `${[...noteField.value].length} / 500`;
  };
  noteField?.addEventListener("input", syncNoteCount);
  syncNoteCount();
  const say = (key, tone = "", field) => {
    lastStatus = { key, tone };
    renderStatus();
    for (const input of form.querySelectorAll("input, select, textarea")) input.removeAttribute("aria-invalid");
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
    const note = (noteField?.value ?? "").trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return say("email", "error", form.elements.email);
    if (region !== "mainland" && region !== "other") return say("region", "error", form.elements.region);
    if ([...note].length > 500) return say("note", "error", noteField);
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
        body: JSON.stringify({ email, region, language: lang(), ...(note ? { note } : {}) }),
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 202) {
        form.reset();
        syncNoteCount();
        say("done", "ok");
      } else {
        say(response.status === 400 ? "invalid" : response.status === 429 ? "busy" : "failed", "error");
      }
    } catch {
      say("offline", "error");
    } finally {
      button.disabled = false;
    }
  });
}
