const el = (id) => document.getElementById(id);
const root = document.documentElement;
const browserTheme = matchMedia("(prefers-color-scheme: dark)");
const languageKey = "gloss-invite-language";
const themeKey = "gloss-invite-theme";
const languageToggle = el("language-toggle");
const themeToggle = el("theme-toggle");
const staticCopy = Array.from(document.querySelectorAll("[data-en]"), (node) => [node, node.textContent]);
const messages = {
  placeholder: ["粘贴邀请码或完整邀请链接", "Paste an invitation code or full link"],
  inviteInvalid: ["请输入完整邀请码，或粘贴本网站的邀请链接。", "Enter a full invitation code or paste an invitation link from this site."],
  inviteIncomplete: ["链接中的邀请码不完整，请在上方输入邀请码。", "The invitation code in this link is incomplete. Enter your code above."],
  copyComplete: ["已复制邀请链接。", "Invitation link copied."],
  copyManually: ["请复制选中的邀请链接。", "Copy the selected invitation link."],
  copyLabel: ["完整邀请链接", "Full invitation link"],
  applySending: ["正在提交申请…", "Submitting your application…"],
  applyReceived: ["申请已收到。审核通过后，邀请链接会发到你填写的邮箱。如果几分钟内没在收件箱看到审核邮件，也请留意垃圾邮件箱（Spam / Junk）。", "Application received. If approved, an invitation link will be sent to your email. If the email doesn’t appear in your inbox within a few minutes, please check your Spam or Junk folder."],
  applyInvalid: ["请检查邮箱和使用地区。", "Check your email address and region."],
  applyLimit: ["近期申请较多，请稍后再试。", "The application limit has been reached. Please try again later."],
  applyUnavailable: ["暂时无法提交申请，请稍后重试。", "Applications are temporarily unavailable. Try again in a moment."],
  applyNetwork: ["暂时无法连接，请稍后重试。", "Couldn't connect. Try again in a moment."],
  themeLight: ["切换到浅色模式", "Switch to light mode"],
  themeDark: ["切换到深色模式", "Switch to dark mode"],
};

function readPreference(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function savePreference(key, value) {
  try { localStorage.setItem(key, value); }
  catch { /* The preference still applies for this visit. */ }
}

const savedLanguage = readPreference(languageKey);
let language = savedLanguage === "zh-CN" || savedLanguage === "en" ? savedLanguage
  : /^zh\b/i.test(navigator.language) ? "zh-CN" : "en";
const savedTheme = readPreference(themeKey);
let themePreference = savedTheme === "light" || savedTheme === "dark" ? savedTheme : null;
const localized = (message) => messages[message]?.[language === "en" ? 1 : 0] ?? "";

const codeInput = el("invite-input");
const webappLink = el("open-webapp");
const webappUrl = webappLink?.href;
const download = el("download");
const publicDownload = el("download-public");
const portableDownload = el("download-portable");
const application = el("apply-trial");
const copyButton = el("copy");
const copyFallback = el("copy-fallback");
const feedback = new Map();
let code = "";

function setFeedback(id, message) {
  const node = el(id);
  if (!node) return;
  feedback.set(node, message);
  node.textContent = localized(message);
}

function showTheme() {
  const theme = themePreference ?? (browserTheme.matches ? "dark" : "light");
  root.dataset.theme = theme;
  themeToggle.setAttribute("aria-label", localized(theme === "dark" ? "themeLight" : "themeDark"));
}

function showLanguage() {
  root.lang = language;
  for (const [node, chinese] of staticCopy) {
    node.textContent = language === "en" ? node.dataset.en : chinese;
  }
  document.title = document.querySelector("h1").textContent;
  languageToggle.setAttribute("aria-label", language === "en" ? "切换到中文" : "Switch to English");
  codeInput.placeholder = localized("placeholder");
  copyFallback.setAttribute("aria-label", localized("copyLabel"));
  const privacy = el("apply-privacy");
  if (privacy) privacy.search = "lang=" + (language === "en" ? "en" : "zh");
  for (const [node, message] of feedback) node.textContent = localized(message);
  showTheme();
}

languageToggle.addEventListener("click", () => {
  language = language === "en" ? "zh-CN" : "en";
  savePreference(languageKey, language);
  showLanguage();
});

themeToggle.addEventListener("click", () => {
  themePreference = root.dataset.theme === "dark" ? "light" : "dark";
  savePreference(themeKey, themePreference);
  showTheme();
});
browserTheme.addEventListener("change", showTheme);

const valid = (value) => /^glinv_[a-f0-9]{32}$/.test(value);
const fragmentCode = (hash) => new URLSearchParams(hash.slice(1)).get("invite") ?? "";
const inviteHash = (value) => value ? "#invite=" + value : "";
const invitePath = (path) => path === "/" || path === "/v1" || path === "/v1/";

function parseInvite(value) {
  if (valid(value)) return value;
  try {
    const url = new URL(value);
    if (url.origin === location.origin && !url.username && !url.password && !url.search && invitePath(url.pathname)) {
      return fragmentCode(url.hash);
    }
  } catch { /* A partially entered link has no usable code yet. */ }
  return "";
}

function showInvite(nextCode, error = "") {
  const ready = valid(nextCode);
  code = ready ? nextCode : "";
  el("manual-invite").hidden = ready;
  el("invite-ready").hidden = !ready;
  if (application) application.hidden = ready;
  codeInput.setAttribute("aria-invalid", String(Boolean(error)));
  setFeedback("entry-status", error);
  if (webappLink) webappLink.href = new URL(inviteHash(code), webappUrl).href;
  if (publicDownload) publicDownload.hidden = ready;
  if (portableDownload) portableDownload.hidden = ready;
  if (download) {
    if (publicDownload) download.hidden = !ready;
    download.elements.code.value = code;
    download.querySelector("button").disabled = !ready;
  }
  if (publicDownload) copyButton.hidden = !ready;
  copyButton.disabled = !ready;
  copyFallback.value = "";
  copyFallback.hidden = true;
  setFeedback("copy-status", "");
}

function replaceInviteHash(hash) {
  history.replaceState(history.state, "", "/" + location.search + hash);
}

function readLocation() {
  const hash = location.hash;
  if (location.pathname === "/v1" || location.pathname === "/v1/") replaceInviteHash(hash);
  const fromLink = fragmentCode(hash);
  const incomplete = new URLSearchParams(hash.slice(1)).has("invite") && !valid(fromLink);
  codeInput.value = "";
  showInvite(fromLink, incomplete ? "inviteIncomplete" : "");
}

codeInput.addEventListener("input", () => {
  const value = codeInput.value.trim();
  const next = parseInvite(value);
  if (valid(next)) {
    replaceInviteHash(inviteHash(next));
    showInvite(next);
    codeInput.value = "";
    el("change-invite").focus();
  } else {
    showInvite("", value ? "inviteInvalid" : "");
  }
});

el("change-invite").addEventListener("click", () => {
  replaceInviteHash("");
  showInvite("");
  codeInput.focus();
});

copyButton.addEventListener("click", async () => {
  if (!code) return;
  const selected = code;
  const link = new URL("/" + inviteHash(selected), location.origin).href;
  try {
    await navigator.clipboard.writeText(link);
    if (code === selected) setFeedback("copy-status", "copyComplete");
  } catch {
    if (code !== selected) return;
    copyFallback.value = link;
    copyFallback.hidden = false;
    copyFallback.select();
    setFeedback("copy-status", "copyManually");
  }
});

el("apply-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  if (button.disabled) return;
  button.disabled = true;
  setFeedback("apply-status", "applySending");
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      body: JSON.stringify({ email: form.elements.email.value.trim(), region: form.elements.region.value, language }),
      signal: AbortSignal.timeout(10000),
    });
    const results = { 202: "applyReceived", 400: "applyInvalid", 429: "applyLimit" };
    if (response.status === 202) form.reset();
    setFeedback("apply-status", results[response.status] || "applyUnavailable");
  } catch {
    setFeedback("apply-status", "applyNetwork");
  } finally {
    button.disabled = false;
  }
});

window.addEventListener("hashchange", readLocation);
showLanguage();
readLocation();
