import { createDiagnostics } from "./diagnostics.mjs";
import { createMail } from "./mail.mjs";

const el = (id) => document.getElementById(id);
const page = document.body.dataset;
const options = {
  profile: page.profile || "default",
  mainland: page.mainland === "true",
  applications: page.applications === "true",
  recoverableLinks: page.recoverableLinks === "true",
};

const DAY = 86_400_000, HOUR = 3_600_000, REFRESH_MS = 60_000;
const MAX_REMARK_LENGTH = 80;
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const exact = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const dayOf = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const dayTime = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const STATES = { pending: "未激活", active: "进行中", expired: "已到期", revoked: "已撤销" };
const PROFILES = { direct: "直连优先", default: "默认", mainland: "大陆" };
const PHASES = { pending: ["待审核", "waiting"], sent: ["已发送", "sent"], send_failed: ["发送失败", "failed"], closed: ["已结束", "closed"] };
const MAIL_STATES = {
  delivered: ["邮局已签收", "active"],
  bounced: ["退信", "failed"],
  complained: ["投诉拦截", "failed"],
  failed: ["投递失败", "failed"],
  suppressed: ["阻止投递", "failed"],
  delivery_delayed: ["投递延迟", "delayed"],
  sent: ["已发出", "pending"],
  opened: ["已打开", "active"],
  clicked: ["已点击", "active"],
};
const PROVIDERS = { openrouter: "OpenRouter", openai: "OpenAI", gemini: "Gemini", anthropic: "Claude" };
const ROLES = [["stt", "听写"], ["translate", "翻译"], ["chat", "问答"], ["vision", "读屏"], ["deep", "深答与纪要"]];

const dashboard = el("dashboard"), password = el("password");
const issueDialog = el("issue-dialog"), adjustDialog = el("adjust-dialog"), confirmDialog = el("confirm-dialog");
const modelsDialog = el("models-dialog"), menu = el("menu"), filter = el("history-filter");
const approvalDialog = el("approval-dialog"), applicationLinkDialog = el("application-link-dialog");
const t = (zh, en) => document.documentElement.lang === "zh-CN" ? zh : en;
const detailsDialog = el("invite-details");
const pageSelection = el("invite-select-page"), selectResults = el("invite-select-results");
const deleteSelected = el("invite-delete-selected"), selectedInvites = new Set();

let pages = [null], nextCursor = null, filters = "";
let loadedInviteFilters = null, selectionLookup = null, deletingSelection = false;
let loading = null, lastLoaded = 0, refreshFailed = false, timer = null;
let applicationSyncVersion = 0;
let sessionGeneration = 0;
let applicationPages = [undefined], applicationNext = null;
const selectedRoutes = new Map();
let pendingIssue = null, issued = null, editing = null, approving = null;
let defaultLimits = null, pricingData = null;
const MIN_HISTORY_PRICED_REQUESTS = 50;
const openers = new Map();
const applicationSends = new Set(), resendRequests = new Map();

const themeKey = "gloss-admin-theme";
const root = document.documentElement, systemTheme = matchMedia("(prefers-color-scheme: dark)");
const themeToggle = el("theme-toggle");
try {
  const savedTheme = localStorage.getItem(themeKey);
  if (savedTheme === "light" || savedTheme === "dark") root.dataset.theme = savedTheme;
} catch { /* The system setting also works with storage disabled. */ }
const darkTheme = () => (root.dataset.theme ?? (systemTheme.matches ? "dark" : "light")) === "dark";
function renderThemeToggle() {
  const dark = darkTheme();
  themeToggle.setAttribute("aria-label", dark ? "切换到浅色模式" : "切换到深色模式");
  el("theme-sun").toggleAttribute("hidden", !dark);
  el("theme-moon").toggleAttribute("hidden", dark);
}
themeToggle.addEventListener("click", () => {
  root.dataset.theme = darkTheme() ? "light" : "dark";
  renderThemeToggle();
  try { localStorage.setItem(themeKey, root.dataset.theme); } catch { /* Keep the choice for this page. */ }
});
systemTheme.addEventListener("change", renderThemeToggle);
renderThemeToggle();

// The login code the launcher puts in the address; it is used once and dropped.
function takeHandedCode() {
  if (!location.hash) return null;
  const code = new URLSearchParams(location.hash.slice(1)).get("login");
  history.replaceState(null, "", location.pathname + location.search);
  return /^gla_[a-f0-9]{64}$/.test(code || "") ? code : null;
}
let handedCode = takeHandedCode();
el("timezone").textContent = `时间按 ${zone} 显示。`;

// ---- Talking to the gateway ----------------------------------------------

async function api(endpoint, body) {
  const writing = body !== undefined;
  const response = await fetch("/v1/admin/api/" + endpoint, {
    method: writing ? "POST" : "GET",
    credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: writing ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
    body: writing ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    let problem;
    try { problem = (await response.json())?.error; } catch { /* not JSON */ }
    const detail = problem?.message ?? "";
    const messages = {
      400: detail && /[一-鿿]/.test(detail) ? detail : "请检查填写的内容后再试。",
      401: endpoint === "login" ? "登录码无效、已用过或已过期，请重新获取。" : "登录已过期，请重新登录。",
      403: "这个请求没有获准，请从管理页面重新打开。",
      404: "找不到这份邀请，列表已刷新。",
      409: detail && /[一-鿿]/.test(detail) ? detail : "操作和别的改动冲突了，请刷新后再试。",
      413: endpoint === "invitations/delete-revoked" ? t("选中的邀请过多，请缩小筛选范围后分批删除。", "Too many selected invitations. Narrow the filter and delete in smaller batches.") : undefined,
      429: "操作太频繁，请一分钟后再试。",
      502: endpoint.startsWith("applications/") ? "邮件没有发出去，邀请已保留，可以重试发送。" : undefined,
      503: detail && /[一-鿿]/.test(detail) ? detail : undefined,
    };
    const error = new Error(messages[response.status] || "管理服务暂时不可用，请稍后重试。");
    error.status = response.status;
    error.code = problem?.code;
    throw error;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function errorText(error) {
  if (error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError") return "网络连接中断，请检查网络后重试。";
  return error?.message || "操作没有完成，请重试。";
}
const expired = (error) => error?.status === 401;
const panelTools = {
  api, el, node, t, when, selectTab, button: applicationAction, ask, toast, openDetails, errorText,
  refresh: () => void refresh({ quiet: true }),
  fail(error) {
    if (!expired(error)) return false;
    showLogin(errorText(error));
    return true;
  },
};
const diagnostics = createDiagnostics(panelTools);
const mail = options.applications ? createMail(panelTools) : null;

// ---- Small views ---------------------------------------------------------

function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}
function money(micros) {
  const usd = micros / 1e6;
  if (!Number.isFinite(usd) || usd === 0) return "$0";
  if (Math.abs(usd) < 0.0001) return usd > 0 ? "<$0.0001" : "$0";
  if (Math.abs(usd) < 0.01) return "$" + usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return "$" + usd.toFixed(2);
}
function when(stamp) {
  const time = typeof stamp === "number" ? stamp : stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(time) ? exact.format(time) : null;
}
function span(first, latest) {
  const end = when(latest) ?? "最近";
  if (!Number.isFinite(first) || !Number.isFinite(latest) || first === latest) return end;
  const sameDay = new Date(first).toDateString() === new Date(latest).toDateString();
  return `${when(first)}–${sameDay ? clock.format(latest) : end}`;
}
function toast(message, { tone = "ok", action, timeout } = {}) {
  const item = node("div", "toast" + (tone === "ok" ? "" : " " + tone));
  if (tone === "error") item.setAttribute("role", "alert");
  item.append(node("span", "toast-text", message));
  let gone = false;
  const close = () => { if (!gone) { gone = true; item.remove(); } };
  if (action) {
    const button = node("button", "", action.label);
    button.type = "button";
    button.addEventListener("click", () => { close(); action.run(); });
    item.append(button);
  }
  const shelf = el("toasts");
  shelf.append(item);
  while (shelf.children.length > 4) shelf.firstElementChild.remove();
  raiseToasts();
  setTimeout(close, timeout ?? (tone === "error" ? 9000 : 4500));
}

// ---- Dialogs, menu --------------------------------------------------------

// Toasts live in the top layer, so they show above a modal dialog too.
function raiseToasts() {
  const shelf = el("toasts");
  if (typeof shelf.showPopover !== "function") return;
  try {
    if (shelf.matches(":popover-open")) shelf.hidePopover();
    shelf.showPopover();
  } catch { /* an older browser keeps them under the dialog */ }
}
function openDialog(dialog, opener = document.activeElement) {
  openers.set(dialog, opener);
  dialog.showModal();
  raiseToasts();
}
for (const dialog of [issueDialog, adjustDialog, modelsDialog, approvalDialog, applicationLinkDialog, detailsDialog].filter(Boolean)) {
  dialog.addEventListener("close", () => {
    const opener = openers.get(dialog);
    openers.delete(dialog);
    if (opener?.isConnected) opener.focus();
    else if (el("panel-applications")?.hidden === false) el("tab-applications").focus();
    else el("open-issue").focus();
  });
}
for (const button of document.querySelectorAll("dialog [data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

/** The page's own question before something that cannot be undone. */
function ask({ title, message, ok, danger = true, cancel = "取消" }) {
  return new Promise((resolve) => {
    el("confirm-title").textContent = title;
    el("confirm-message").textContent = message;
    const yes = el("confirm-ok"), no = el("confirm-cancel");
    yes.textContent = ok;
    yes.className = danger ? "danger-button" : "primary";
    no.textContent = cancel;
    const opener = document.activeElement;
    const finish = (value) => {
      yes.onclick = no.onclick = confirmDialog.oncancel = null;
      confirmDialog.close();
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    yes.onclick = () => finish(true);
    no.onclick = () => finish(false);
    confirmDialog.oncancel = (event) => { event.preventDefault(); finish(false); };
    confirmDialog.showModal();
    raiseToasts();
    no.focus();
  });
}

let menuOwner = null, menuTop = 0;
function closeMenu(restore = false) {
  if (menu.hidden) return;
  menu.hidden = true;
  menu.replaceChildren();
  menuOwner?.setAttribute("aria-expanded", "false");
  if (restore) menuOwner?.focus();
  menuOwner = null;
}
function openMenu(button, entries) {
  if (menuOwner === button) return closeMenu(true);
  closeMenu();
  for (const entry of entries) {
    if (entry === "-") { menu.append(document.createElement("hr")); continue; }
    const item = node("button", entry.danger ? "danger-item" : "", entry.label);
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    item.addEventListener("click", () => { closeMenu(true); entry.run(); });
    menu.append(item);
  }
  menu.hidden = false;
  const rect = button.getBoundingClientRect();
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
  const below = rect.bottom + 4 + height <= window.innerHeight - 8;
  menu.style.left = left + "px";
  menu.style.top = (below ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)) + "px";
  button.setAttribute("aria-expanded", "true");
  menuOwner = button;
  menuTop = rect.top;
  menu.querySelector("[role=menuitem]")?.focus();
}
menu.addEventListener("keydown", (event) => {
  const items = [...menu.querySelectorAll("[role=menuitem]")];
  const at = items.indexOf(document.activeElement);
  const go = (index) => items[(index + items.length) % items.length]?.focus();
  if (event.key === "ArrowDown") { event.preventDefault(); go(at + 1); }
  else if (event.key === "ArrowUp") { event.preventDefault(); go(at - 1); }
  else if (event.key === "Home") { event.preventDefault(); go(0); }
  else if (event.key === "End") { event.preventDefault(); go(items.length - 1); }
  else if (event.key === "Escape") { event.preventDefault(); closeMenu(true); }
  else if (event.key === "Tab") closeMenu();
});
document.addEventListener("pointerdown", (event) => {
  if (!menu.hidden && !menu.contains(event.target) && !menuOwner?.contains(event.target)) closeMenu();
});
window.addEventListener("resize", () => closeMenu());
// The menu is pinned to the window: it closes once its button scrolls away from it.
document.addEventListener("scroll", () => {
  if (menuOwner && Math.abs(menuOwner.getBoundingClientRect().top - menuTop) > 2) closeMenu();
}, true);

// ---- Screens: loading, failed, login, dashboard ---------------------------

function show(view) {
  for (const id of ["loading", "failed", "login", "dashboard"]) el(id).hidden = id !== view;
  const inside = view === "dashboard";
  el("logout").hidden = el("refresh").hidden = el("updated").hidden = !inside;
  if (!inside) el("alert-banner").hidden = true;
}

function showLogin(message = "") {
  sessionGeneration++;
  stopRefresh();
  closeMenu();
  for (const dialog of [issueDialog, adjustDialog, modelsDialog, confirmDialog, approvalDialog, applicationLinkDialog, detailsDialog])
    if (dialog?.open) dialog.close();
  diagnostics.clear();
  mail?.clear();
  selectTab("invites");
  el("invite-detail-body").replaceChildren();
  el("overview-warning").hidden = true;
  lastLoaded = 0;
  defaultLimits = pricingData = null;
  renderOverview(null);
  forgetIssued();
  editing = null;
  approving = null;
  resendRequests.clear();
  selectedRoutes.clear();
  applicationPages = [undefined];
  applicationNext = null;
  pendingIssue = null;
  applicationSyncVersion++;
  if (options.applications) setMailStatusNote("");
  pages = [null]; nextCursor = null; filters = "";
  loadedInviteFilters = null;
  resetInviteSelection();
  filter.reset();
  el("clear-filter").hidden = true;
  el("history").replaceChildren();
  el("applications")?.replaceChildren();
  el("login-status").textContent = message;
  show("login");
  password.value = "";
  password.focus();
}

function showFailed(error) {
  el("failed-detail").textContent = errorText(error);
  show("failed");
}

// ---- Overview --------------------------------------------------------------

/** The spend of some requests, as pieces that wrap whole: "实报 $0.12", "估算 $0.03", "4 次未计价". */
function costParts(usage) {
  const parts = [];
  if (usage.pricedRequests) parts.push(`实报 ${money(usage.reportedMicros)}`, `估算 ${money(usage.estimatedMicros)}`);
  if (usage.requests > usage.pricedRequests) parts.push(`${usage.requests - usage.pricedRequests} 次未计价`);
  return parts;
}
function costLine(usage, className) {
  const parts = costParts(usage);
  if (!parts.length) return null;
  const line = node("p", className);
  parts.forEach((part, index) => {
    if (index) line.append(" · ");
    line.append(node("span", "seg", part));
  });
  return line;
}

function renderOverview(data) {
  if (data?.defaultLimits) defaultLimits = data.defaultLimits;
  if (data?.pricing) pricingData = data.pricing;
  if (issueDialog.open) renderCostEstimate(el("issue-form"), el("issue-profile").value || options.profile, el("issue-cost-estimate"), Math.max(1, el("issue-count").valueAsNumber || 1));
  if (approvalDialog?.open && approving) renderCostEstimate(el("approval-form"), el("approval-profile").value, el("approval-cost-estimate"), 1);
  el("active-count").textContent = data ? String(data.active) : "—";
  el("issued-count").textContent = data ? `累计签发 ${data.total} 份` : "暂时读不到总览";
  const usage = data?.usage;
  el("total-cost").textContent = usage ? money(usage.reportedMicros + usage.estimatedMicros) : "—";
  const detail = el("cost-detail");
  detail.replaceChildren();
  if (usage) detail.append(...(costLine(usage)?.childNodes ?? [document.createTextNode("还没有计费记录")]));
  const router = data?.openrouter, metric = el("router-metric");
  let value = "—", note = "";
  if (!data) note = "";
  else if (!router) note = "这个网关没有配置 OpenRouter";
  else if (router.unavailable) note = "暂时读不到，下次刷新再试";
  else if (router.remaining === null) { value = "不设上限"; note = "这个 Key 没有设消费上限"; }
  else { value = money(router.remaining * 1e6); note = router.low ? "不足 $1，请尽快充值或调高上限" : "按这个 Key 的消费上限计算"; }
  el("router-cap").textContent = value;
  el("router-note").textContent = note;
  metric.classList.toggle("warn", !!router?.low);
  const alerts = data?.paymentAlerts ?? [];
  const banner = el("alert-banner");
  banner.textContent = alerts.map(({ provider, at }) =>
    `${PROVIDERS[provider] ?? provider} 在 ${when(at) ?? "最近"} 返回了余额、额度或付款错误，新的请求可能失败，请检查这个账户。`).join(" ");
  banner.hidden = !alerts.length;
  const startedAt = data?.routeHealth?.startedAt;
  const sinceText = Number.isFinite(startedAt) ? `自 ${when(startedAt)} 网关启动以来` : "本次网关启动以来";
  el("route-since").textContent = sinceText;
  const errors = data?.upstreamErrors ?? [];
  const purposes = Object.entries(data?.routeHealth?.purposes ?? {});
  const labels = { stt: "听写", answer: "问答", deep: "深度回答", translate: "翻译", screen: "读屏", minutes: "纪要", notes: "笔记", legacy: "旧客户端" };
  const reasonNames = { length: "输出上限", context_window: "上下文上限", refusal: "模型拒绝", empty: "空答案",
    incomplete: "流中断", stream_error: "流内错误", timeout: "超时", request_error: "请求失败" };
  const upstreamReasons = { primary_timeout: "首选 3.5 秒未响应，已切备用", network_error: "连接失败" };
  const headings = [...el("route-outcomes").querySelectorAll("th")].map(th => th.textContent);
  el("route-outcomes").hidden = !purposes.length;
  el("route-outcome-list").replaceChildren(...purposes.map(([purpose, counts]) => {
    const row = node("tr");
    for (const cell of [labels[purpose] ?? purpose, counts.primaryFailures, counts.skipped, counts.backupSuccesses, counts.failures, counts.clientAborted ?? 0, counts.truncated])
      row.append(node("td", "", String(cell)));
    row.append(node("td", "", Object.entries(counts.reasons ?? {}).map(([reason, n]) => `${reasonNames[reason] ?? reason} ${n}`).join("、")));
    [...row.cells].forEach((cell, index) => { cell.dataset.caption = headings[index]; });
    return row;
  }));
  const retryAt = data?.routeHealth?.geminiRetryAt;
  const retryText = retryAt > Date.now() ? when(retryAt) : null;
  el("route-recovery").textContent = retryText ? `Gemini 端点暂时不可用，将在 ${retryText} 后重试。` : "";
  const grouped = new Map();
  for (const e of errors) {
    const label = [PROVIDERS[e.provider] ?? e.provider, e.model, e.status, e.type, e.code, e.param, upstreamReasons[e.reason] ?? e.reason].filter(Boolean).join(" · ");
    const row = grouped.get(label) ?? { latest: e.at, first: e.at, count: 0 };
    row.first = e.at;
    row.count++;
    grouped.set(label, row);
  }
  el("upstream-error-list").replaceChildren(...Array.from(grouped, ([label, row]) =>
    node("li", "", `${span(row.first, row.latest)} · ${label} · ${row.count} 次`)));
  el("upstream-errors").hidden = !errors.length && !purposes.length;

  const rejections = data?.gateRejections;
  const rejectionEntries = rejections?.entries ?? [];
  const rejectionTotals = rejections?.totals ?? {};
  const rejectionTotal = Number(rejections?.total) || 0;
  const gateNames = {
    concurrent_limit: "单邀请并发超上限（429）",
    rate_limit: "每分钟请求超上限（429）",
    invite_inactive: "邀请到期或已撤销（403）",
    INVITE_SPEECH_QUOTA_EXHAUSTED: "听写额度已用完（429）",
    INVITE_ANSWER_QUOTA_EXHAUSTED: "普通问答额度已用完（429）",
    INVITE_DEEP_QUOTA_EXHAUSTED: "深度问答额度已用完（429）",
    INVITE_SEARCH_QUOTA_EXHAUSTED: "联网查询额度已用完（429）",
    INVITE_QUOTA_EXHAUSTED: "总请求或预算额度已用完（429）",
  };
  const gateRoutes = { stt: "听写", chat: "对话/翻译", search: "联网", status: "状态检查" };
  const gateLabel = (reason, status) => {
    const name = gateNames[reason] ?? reason;
    if (!status || !name) return name;
    return name.replace(/（\d+）$/, "") + `（${status}）`;
  };
  const rejectionsPanel = el("gateway-rejections");
  if (rejectionsPanel) {
    el("gateway-rejections-summary").textContent = rejectionTotal ? `网关限流与额度拦截（共 ${rejectionTotal} 次）` : "网关限流与额度拦截";
    el("gateway-rejections-since").textContent = sinceText + (rejectionTotal > rejectionEntries.length ? `；下方仅列出最近 ${rejectionEntries.length} 条` : "");
    el("gateway-rejections-totals").textContent = Object.entries(rejectionTotals)
      .filter(([, n]) => n > 0)
      .map(([key, n]) => {
        const codes = new Set(rejectionEntries.filter((r) => r.reason === key && r.status).map((r) => r.status));
        const text = codes.size === 1 && rejectionEntries.filter((r) => r.reason === key).length === n
          ? gateLabel(key, [...codes][0]) : (gateNames[key] ?? key).replace(/（\d+）$/, "");
        return `${text} ${n} 次`;
      })
      .join(" · ");
    const groupedRejections = new Map();
    for (const r of rejectionEntries) {
      const label = [`邀请 ${r.inviteId}`, gateRoutes[r.route] ?? r.route, gateLabel(r.reason, r.status)].filter(Boolean).join(" · ");
      const row = groupedRejections.get(label) ?? { latest: r.at, first: r.at, count: 0 };
      row.first = r.at;
      row.count++;
      groupedRejections.set(label, row);
    }
    el("gateway-rejection-list").replaceChildren(...Array.from(groupedRejections, ([label, row]) =>
      node("li", "", `${span(row.first, row.latest)} · ${label} · ${row.count} 次`)));
    rejectionsPanel.hidden = !rejectionTotal && !rejectionEntries.length;
  }
}

// ---- Invitations -----------------------------------------------------------

function ratio(used, limit) {
  return Number.isFinite(limit) && limit > 0 ? used / limit : null;
}
function measures(item) {
  const { usage, limits } = item;
  const list = [
    ["听写", usage.speechMs / 60_000, limits.speechMinutes, "分钟", decimal.format(usage.speechMs / 60_000)],
    ["问答", usage.answers, limits.answers, "次", String(usage.answers)],
    ["深答", usage.deepAnswers, limits.deepAnswers, "次", String(usage.deepAnswers)],
    ...(limits.webSearches !== undefined ? [["联网", usage.webSearches ?? 0, limits.webSearches, "次", String(usage.webSearches ?? 0)]] : []),
    ["请求", usage.requests, limits.requests, "次", String(usage.requests)],
  ];
  if (item.budgetMicros !== undefined) list.push(["预算", usage.reservedMicros, item.budgetMicros, "", money(usage.reservedMicros)]);
  return list.map(([name, used, limit, unit, shown]) => ({ name, used, limit, unit, shown, share: ratio(used, limit) }));
}
const live = (item) => item.status === "active" || item.status === "pending";
function needsAttention(item, now = Date.now()) {
  if (!live(item)) return false;
  const left = item.status === "active" ? Date.parse(item.expiresAt) - now : Infinity;
  return left < DAY || measures(item).some((m) => m.share !== null && m.share >= 0.8);
}

function usageBlock(item) {
  const wrap = node("div");
  const all = measures(item);
  // Not opened yet: one line with what it may use, not four empty bars.
  if (item.status === "pending" && all.every((m) => !m.used)) {
    const line = node("p", "quota-line");
    line.append(node("span", "usage-name", "额度"), " ");
    const limited = all.filter((m) => m.limit !== undefined);
    limited.forEach((m, index) => {
      if (index) line.append(" · ");
      const amount = m.name === "预算" ? money(m.limit) : m.limit === 0 ? "未开放" : `${m.limit}${m.unit === "分钟" ? " 分钟" : ""}`;
      line.append(node("span", "seg", `${m.name} ${amount}`));
    });
    if (limited.length < all.length) line.append(" · ", node("span", "seg", "其余不单独限额"));
    wrap.append(line);
    return wrap;
  }
  const ended = !live(item);
  const grid = node("div", "usage" + (ended ? " ended" : ""));
  for (const m of all) {
    grid.append(node("span", "usage-name", m.name));
    if (m.limit === undefined) {
      grid.append(node("span", "usage-free", `${m.shown}${m.unit ? " " + m.unit : ""} · 不单独限额`));
      continue;
    }
    if (m.limit === 0) {
      grid.append(node("span", "usage-free", "未开放"));
      continue;
    }
    const track = node("span", "bar-track"), fill = node("span", "bar-fill");
    track.setAttribute("aria-hidden", "true");
    const level = ended ? "" : m.share >= 1 ? "full" : m.share >= 0.8 ? "hot" : "";
    if (level) fill.classList.add(level);
    fill.style.width = Math.min(100, Math.round(m.share * 1000) / 10) + "%";
    track.append(fill);
    const limit = m.name === "预算" ? money(m.limit) : m.name === "听写" ? String(m.limit) : String(m.limit);
    const count = node("span", "usage-count" + (level ? " " + level : ""), `${m.shown}/${limit}${m.unit === "分钟" ? " 分钟" : ""}`);
    count.title = `${m.name}：已用 ${m.shown}${m.unit && m.unit !== "次" ? " " + m.unit : m.unit}，上限 ${limit}${m.unit && m.unit !== "次" ? " " + m.unit : m.unit}`;
    grid.append(track, count);
  }
  wrap.append(grid);
  const cost = costLine(item.usage, "cost-line");
  if (cost) wrap.append(cost);
  return wrap;
}

function validity(item, now = Date.now()) {
  const issuedAt = item.issuedAt ? Date.parse(item.issuedAt) : NaN;
  const issuedDay = Number.isFinite(issuedAt) ? `${dayOf.format(issuedAt)}签发` : "签发时间不详";
  let text = issuedDay, soon = false;
  if (item.status === "pending") text = `未激活 · ${issuedDay}`;
  else if (item.status === "active") {
    const since = now - Date.parse(item.activatedAt), left = Date.parse(item.expiresAt) - now;
    const days = Math.floor(since / DAY);
    const first = days < 1 ? "今天激活" : `已激活 ${days} 天`;
    const rest = left >= DAY ? `剩 ${Math.floor(left / DAY)} 天` : left >= HOUR ? `剩 ${Math.floor(left / HOUR)} 小时` : "不到 1 小时";
    text = `${first} · ${rest}`;
    soon = left < DAY;
  } else if (item.status === "expired") text = `${dayOf.format(Date.parse(item.expiresAt))}到期`;
  const cell = node("span", "validity" + (soon ? " soon" : ""), text);
  cell.title = [
    ["签发", when(item.issuedAt) ?? "不详"],
    ["激活", when(item.activatedAt) ?? "未激活"],
    ["到期", when(item.expiresAt) ?? (item.status === "pending" ? "激活后 7 天" : "—")],
  ].map(([name, value]) => `${name}：${value}`).join("\n") + `\n（${zone}）`;
  return cell;
}

function cell(row, caption, content, className) {
  const td = row.insertCell();
  td.dataset.caption = caption;
  if (className) td.className = className;
  if (typeof content === "string") td.textContent = content;
  else if (content) td.append(content);
  return td;
}

function inviteRow(item) {
  const row = document.createElement("tr");
  row.dataset.id = item.id;
  row.dataset.status = item.status;
  if (needsAttention(item)) row.classList.add("attention");
  const who = node("div");
  const identityLink = applicationAction(item.label || "未备注", "who detail-link" + (item.label ? "" : " unnamed"),
    (opener) => openDetails(item.id, opener));
  identityLink.title = t("查看邀请详情", "Invitation details");
  identityLink.setAttribute("aria-label", t("查看详情 · ", "View details · ") + (item.label || item.id.slice(-8)));
  who.append(identityLink);
  const sub = node("span", "sub");
  sub.append(node("span", "profile-tag", PROFILES[item.profile ?? "default"] ?? item.profile), ` · ${item.id.slice(-8)}`);
  sub.title = item.id;
  who.append(sub);
  if (diagnostics.recent.has(item.id)) who.append(applicationAction(t("近期异常", "Recent incident"), "link incident-link",
    () => diagnostics.open(item.id)));
  const identity = node("div", "invite-who");
  if (item.status === "revoked") {
    const label = node("label", "invite-select-row");
    const checkbox = node("input", "invite-checkbox");
    checkbox.type = "checkbox";
    checkbox.value = item.id;
    checkbox.setAttribute("aria-label", t(`选中 ${item.label || item.id}`, `Select ${item.label || item.id}`));
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedInvites.add(item.id);
      else selectedInvites.delete(item.id);
      renderInviteSelection();
    });
    label.append(checkbox);
    identity.append(label);
  }
  identity.append(who);
  cell(row, "备注", identity, "cell-who");
  const state = Object.hasOwn(STATES, item.status) ? item.status : "pending";
  cell(row, "状态", node("span", "chip chip-" + state, STATES[state]));
  cell(row, "用量", usageBlock(item));
  cell(row, "有效期", validity(item));
  const actions = node("div", "row-actions");
  if (item.status !== "revoked") {
    const adjust = node("button", "secondary", "调整");
    adjust.type = "button";
    adjust.addEventListener("click", () => showAdjustment(item, adjust));
    actions.append(adjust);
  }
  const more = node("button", "more", "⋯");
  more.type = "button";
  more.setAttribute("aria-label", `${item.label || item.id.slice(-8)} 的更多操作`);
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  const canDelete = item.status === "expired" || item.status === "revoked";
  more.addEventListener("click", () => openMenu(more, [
    ...(item.canCopyLink ? [{ label: "复制邀请链接", run: () => void copyInviteLink(item, more) }] : []),
    { label: "查看模型配置", run: () => showModels(item, more) },
    { label: "复制编号", run: () => copyText(item.id, "已复制邀请编号。") },
    "-",
    ...(item.status !== "revoked" ? [{ label: "撤销邀请…", danger: true, run: () => revoke(item, more) }] : []),
    ...(canDelete ? [{ label: "永久删除…", danger: true, run: () => deleteInvitation(item, more) }] : []),
  ]));
  actions.append(more);
  cell(row, "操作", actions, "cell-actions");
  return row;
}

function renderInvites(items) {
  el("history").replaceChildren(...items.map(inviteRow));
  const empty = !items.length;
  el("invites-table").hidden = empty;
  el("empty").hidden = !empty;
  el("empty-title").textContent = filters ? "没有符合条件的邀请" : "还没有邀请";
  el("empty-hint").textContent = filters ? "换个关键词，或者清除筛选。" : "点右上角的「签发邀请」生成第一份。";
  el("pagination").hidden = pages.length === 1 && nextCursor == null;
  el("page-number").textContent = "第 " + pages.length + " 页";
  el("previous").disabled = pages.length <= 1;
  el("next").disabled = nextCursor == null;
  renderInviteSelection();
}

function inviteCheckboxes() {
  return [...el("history").querySelectorAll(".invite-checkbox")];
}

function renderInviteSelection() {
  const checkboxes = inviteCheckboxes();
  const current = loadedInviteFilters === filters;
  const busy = !current || selectionLookup !== null || deletingSelection;
  const paginated = pages.length > 1 || nextCursor != null;
  const status = new URLSearchParams(filters).get("status");
  const canSelectResults = paginated && (!status || status === "revoked") && !new URLSearchParams(filters).has("attention");
  for (const checkbox of checkboxes) {
    checkbox.checked = selectedInvites.has(checkbox.value);
    checkbox.disabled = busy;
  }
  const checked = checkboxes.filter((checkbox) => checkbox.checked).length;
  pageSelection.checked = checked > 0 && checked === checkboxes.length;
  pageSelection.indeterminate = checked > 0 && checked < checkboxes.length;
  pageSelection.disabled = busy || !checkboxes.length;
  el("invite-batch").hidden = !current || (!checkboxes.length && !selectedInvites.size && !canSelectResults);
  selectResults.hidden = !canSelectResults;
  selectResults.disabled = busy;
  const count = el("invite-selected-count");
  const text = t(`已选 ${selectedInvites.size} 份`, `${selectedInvites.size} selected`);
  if (count.textContent !== text) count.textContent = text;
  el("invite-clear-selection").disabled = deleteSelected.disabled = busy || !selectedInvites.size;
  deleteSelected.textContent = deletingSelection ? t("正在删除…", "Deleting…") : t("批量删除", "Delete selected");
}

function resetInviteSelection() {
  selectedInvites.clear();
  selectionLookup = null;
  renderInviteSelection();
}

pageSelection.addEventListener("change", () => {
  for (const checkbox of inviteCheckboxes()) {
    if (pageSelection.checked) selectedInvites.add(checkbox.value);
    else selectedInvites.delete(checkbox.value);
  }
  renderInviteSelection();
});
el("invite-clear-selection").addEventListener("click", resetInviteSelection);
selectResults.addEventListener("click", async () => {
  const query = new URLSearchParams(filters);
  query.delete("status");
  const lookup = api("invitations/revoked-ids" + (query.size ? "?" + query : ""));
  selectionLookup = lookup;
  renderInviteSelection();
  try {
    const { ids } = await lookup;
    if (selectionLookup !== lookup) return;
    selectedInvites.clear();
    for (const id of ids) selectedInvites.add(id);
    if (!ids.length) toast(t("没有符合筛选条件的已撤销邀请。", "No revoked invitations match these filters."));
  } catch (error) {
    if (selectionLookup !== lookup) return;
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
  } finally {
    if (selectionLookup === lookup) {
      selectionLookup = null;
      renderInviteSelection();
    }
  }
});

// ---- Applications ----------------------------------------------------------

function renderApplications({ items, waiting, failed, total, nextCursor }) {
  const body = el("applications");
  if (!body) return;
  applicationNext = nextCursor;
  el("applications-page").textContent = `第 ${applicationPages.length} 页 · 共 ${total} 份申请`;
  el("applications-previous").hidden = applicationPages.length <= 1;
  el("applications-next").hidden = !nextCursor;
  el("pending-count").textContent = String(waiting);
  el("pending-note").textContent = failed ? `${failed} 份邮件发送失败，需要重试` : waiting ? "点这里去审核" : "没有待处理的申请";
  el("applications-metric").classList.toggle("warn", failed > 0);
  const badge = el("applications-badge");
  badge.textContent = String(waiting + failed);
  badge.hidden = waiting + failed === 0;
  body.replaceChildren(...items.map(applicationRow));
  el("applications-table").hidden = !items.length;
  el("applications-empty").hidden = !!items.length;
  if (!items.length) {
    el("applications-empty-title").textContent = total ? "本页已没有申请" : "还没有试用申请";
    el("applications-empty-hint").textContent = total ? "点「上一页」继续查看申请。" : "有人在试用页提交邮箱后会出现在这里。通过后，邀请会直接发到对方邮箱。";
  }
}

function applicationRow(item) {
  const row = document.createElement("tr");
  row.dataset.id = item.id;
  const mainland = item.region === "mainland";
  const who = node("div");
  who.append(node("span", "email", item.email));
  if (item.inviteId) who.append(applicationAction(t("邀请详情", "Invitation details"), "link related-invite",
    (opener) => openDetails(item.inviteId, opener)));
  if (item.inviteId && item.inviteLabel !== item.email)
    who.append(node("span", "hint application-remark", `备注：${item.inviteLabel || "未备注"}`));
  if (item.note)
    who.append(node("p", "application-note", `申请备注：${item.note}`));
  cell(row, "邮箱", who, "cell-who");
  cell(row, "地区", mainland ? "中国大陆" : "其他地区", "nowrap");
  const asked = Date.parse(item.requestedAt);
  const time = cell(row, "提交", Number.isFinite(asked) ? dayTime.format(asked) : "—", "nowrap");
  time.title = when(item.requestedAt) ?? "";
  const canManage = item.inviteId && ["pending", "active"].includes(item.inviteStatus)
    && ["sent", "send_failed"].includes(item.status);
  const [phase, tone] = PHASES[item.status] ?? ["未知", "closed"];
  const status = node("div", "application-status");
  status.append(node("span", "chip chip-" + tone, phase + (item.profile ? " · " + (PROFILES[item.profile] ?? item.profile) : "")));
  if (Object.hasOwn(STATES, item.inviteStatus))
    status.append(node("span", "chip chip-" + item.inviteStatus, STATES[item.inviteStatus]));
  const delivery = Object.hasOwn(MAIL_STATES, item.mailStatus) ? MAIL_STATES[item.mailStatus] : null;
  if (delivery) status.append(node("span", "chip chip-" + delivery[1], delivery[0]));
  if (item.mailId) {
    const details = node("a", "external-link", "发信详情 ↗");
    details.href = "https://resend.com/emails/" + encodeURIComponent(item.mailId);
    details.target = "_blank";
    details.rel = "noreferrer";
    if (item.sentAt) details.title = `发送于 ${when(item.sentAt)}`;
    status.append(details);
  }
  if (canManage && delivery?.[1] === "failed")
    status.append(node("span", "hint", "可复制邀请链接，手动发给申请人。"));
  cell(row, "状态", status);
  const controls = node("div", "approve-controls");
  if (item.status === "pending") {
    const route = document.createElement("select");
    route.setAttribute("aria-label", `${item.email} 的试用路线`);
    const recommended = mainland && options.mainland ? "mainland" : options.profile;
    const needsReview = mainland && !options.mainland;
    approvalRoutes(route, selectedRoutes.get(item.id) ?? recommended);
    if (needsReview) {
      const review = new Option(t("需核查地区", "Check region"), "");
      review.disabled = true;
      route.prepend(review);
      route.value = selectedRoutes.get(item.id) ?? "";
      route.title = t("大陆方案未启用。核实实际使用地区后再选择服务。", "Mainland service is unavailable. Verify the region before choosing a service.");
      status.append(node("span", "hint stale", route.title));
    } else {
      route.title = t("已按申请地区预选，可按需调整", "Chosen from the application region. Override when needed.");
      const preferred = [...route.options].find((o) => o.value === recommended);
      if (preferred) preferred.textContent = t("自动", "Auto");
    }
    controls.append(
      route,
      applicationAction("通过并发送", "primary", async (button) => {
        const profile = route.value;
        if (!profile) return;
        if (mainland && profile !== "mainland") return sendApplication(item, "approve", { profile }, button);
        const defaults = defaultLimits?.[profile];
        const summary = defaults ? t(`首次激活起 7 天，听写 ${defaults.speechMinutes} 分钟，普通问答 ${defaults.answers} 次，深度问答 ${defaults.deepAnswers} 次。`, `7 days from activation, ${defaults.speechMinutes} transcription minutes, ${defaults.answers} answers and ${defaults.deepAnswers} in-depth answers.`) : "";
        if (await ask({ title: "通过这份试用申请？", message: `将按「${PROFILES[profile]}」路线向 ${item.email} 发送邀请。` + summary, ok: "确认发送", danger: false }))
          await sendApplication(item, "approve", { profile }, button);
      }),
      applicationAction("定制…", "secondary", (button) => openApproval(item, route.value, button)),
      applicationAction("驳回", "secondary", () => rejectApplication(item)),
    );
    const setApprovalState = () => {
      for (const action of [...controls.querySelectorAll("button")].slice(0, 2)) action.disabled = !route.value;
    };
    route.addEventListener("change", () => { selectedRoutes.set(item.id, route.value); setApprovalState(); });
    setApprovalState();
  } else if (canManage) {
    controls.append(
      applicationAction("复制链接", "secondary", (button) => copyApplicationLink(item, button)),
      applicationAction("重发邮件", "secondary", (button) => resendApplication(item, button)),
      applicationAction("调整", "secondary", (button) => adjustApplicationInvite(item, button)),
    );
  } else controls.append(node("span", "hint", "—"));
  cell(row, "操作", controls, "cell-actions");
  return row;
}

async function rejectApplication(item) {
  if (!await ask({ title: "驳回并删除这份申请？", message: `将删除 ${item.email} 的待审申请。不会签发邀请或发送邮件。`, ok: "驳回并删除" })) return;
  try {
    await api("applications/" + encodeURIComponent(item.id) + "/reject", {});
    selectedRoutes.delete(item.id);
    toast("已驳回并删除申请。");
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
  }
  await refresh({ quiet: true });
}

function applicationAction(label, className, run) {
  const button = node("button", className, label);
  button.type = "button";
  button.addEventListener("click", () => void run(button));
  return button;
}

function approvalRoutes(select, profile) {
  select.replaceChildren(new Option(PROFILES[options.profile], options.profile));
  if (options.mainland) select.add(new Option(PROFILES.mainland, "mainland"));
  select.value = profile;
}

function openApproval(item, profile, opener) {
  if (applicationSends.has(item.id)) return;
  approving = item;
  el("approval-form").reset();
  el("approval-email").textContent = item.email;
  const noteEl = el("approval-note");
  noteEl.textContent = item.note ? `申请备注：${item.note}` : "";
  noteEl.hidden = !item.note;
  el("approval-error").textContent = "";
  const remark = el("approval-label");
  remark.value = item.email.slice(0, MAX_REMARK_LENGTH);
  approvalRoutes(el("approval-profile"), profile);
  applyDefaultsToForm(el("approval-form"), profile, "approval-budget-field");
  renderCostEstimate(el("approval-form"), profile, el("approval-cost-estimate"), 1);
  openDialog(approvalDialog, opener);
  remark.focus();
}

async function sendApplication(item, action, settings, button, errorField) {
  if (applicationSends.has(item.id)) return;
  if (action === "approve" && item.region === "mainland" && settings.profile !== "mainland") {
    const confirmed = await ask({
      title: t("实际使用地区已核实？", "Have you verified the actual region?"),
      message: t(`${item.email} 申请时选择了中国大陆。仅在已确认实际使用地区支持「${PROFILES[settings.profile]}」方案后发送。未核实时请取消。`,
        `${item.email} selected mainland China. Only send after verifying that the actual region supports the ${settings.profile} profile. Otherwise cancel.`),
      ok: t("已核实，确认发送", "Verified, send invitation"), danger: false,
    });
    if (!confirmed || dashboard.hidden) return;
    settings = { ...settings, regionOverride: true };
  }
  applicationSends.add(item.id);
  const label = button.textContent;
  const cancel = errorField ? approvalDialog.querySelector("[data-close]") : null;
  button.disabled = true;
  button.textContent = "正在发送…";
  if (cancel) cancel.disabled = true;
  if (errorField) errorField.textContent = "";
  try {
    await api("applications/" + encodeURIComponent(item.id) + "/" + action, settings);
    selectedRoutes.delete(item.id);
    resendRequests.delete(item.id);
    if (errorField) approvalDialog.close();
    if (!dashboard.hidden) toast(`已把${PROFILES[settings.profile ?? item.profile] ?? "试用"}邀请发到 ${item.email}。`);
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    if (errorField && error.status !== 502) errorField.textContent = errorText(error);
    else {
      if (errorField) approvalDialog.close();
      toast(errorText(error), { tone: "error" });
    }
  } finally {
    applicationSends.delete(item.id);
    button.disabled = false;
    button.textContent = label;
    if (cancel) cancel.disabled = false;
  }
  if (!dashboard.hidden) await refresh({ quiet: true });
}

function resendApplication(item, button) {
  const previous = resendRequests.get(item.id);
  const request = previous && previous.mailId === item.mailId ? previous : { mailId: item.mailId, requestId: crypto.randomUUID() };
  resendRequests.set(item.id, request);
  return sendApplication(item, "resend", { requestId: request.requestId }, button);
}

async function copyInviteLink(item, opener) {
  try {
    const { invitation } = await api("invitations/" + encodeURIComponent(item.id) + "/link", {});
    if (dashboard.hidden) return;
    await copyText(invitation, "邀请链接已复制。", null, () => {
      const field = el("application-link");
      if (!field || !applicationLinkDialog) return;
      field.value = invitation;
      openDialog(applicationLinkDialog, opener);
      field.focus();
      field.select();
    });
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
    if (error.status === 404 || error.status === 409) void refresh({ quiet: true });
  }
}

async function copyApplicationLink(item, button) {
  button.disabled = true;
  try {
    const { invitation } = await api("applications/" + encodeURIComponent(item.id) + "/link", {});
    if (dashboard.hidden) return;
    await copyText(invitation, "邀请链接已复制。", null, () => {
      const field = el("application-link");
      field.value = invitation;
      openDialog(applicationLinkDialog, button);
      field.focus();
      field.select();
    });
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
    if (error.status === 404 || error.status === 409) void refresh({ quiet: true });
  } finally { button.disabled = false; }
}

async function adjustApplicationInvite(item, button) {
  button.disabled = true;
  try {
    const invitation = await api("invitations/" + encodeURIComponent(item.inviteId));
    if (dashboard.hidden || adjustDialog.open) return;
    if (live(invitation)) showAdjustment(invitation, button);
    else {
      toast("这份邀请已到期或撤销，列表已刷新。", { tone: "info" });
      void refresh({ quiet: true });
    }
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
    if (error.status === 404) void refresh({ quiet: true });
  } finally { button.disabled = false; }
}

function setMailStatusNote(message) {
  const note = el("mail-status-note");
  note.textContent = message;
  note.hidden = !message;
}

async function syncMailStatus() {
  const button = el("sync-mail-status");
  button.disabled = true;
  button.textContent = "正在同步…";
  try {
    const before = applicationPages.at(-1);
    const result = await api("applications/mail-status", { before });
    if (dashboard.hidden) return;
    if (before === applicationPages.at(-1)) {
      applicationSyncVersion++;
      renderApplications(result);
    }
    setMailStatusNote(result.sendingOnly ? "当前 Key 可能仅限发信或已失效。请检查密钥权限，或前往 Resend 查看发信详情。"
      : result.unavailable ? "部分投递状态暂时无法获取，请稍后同步。" : "");
    if (!result.sendingOnly && !result.unavailable) toast("已同步投递状态。");
    mail?.refresh();
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
  } finally {
    button.disabled = false;
    button.textContent = "同步投递状态";
  }
}

const tabNames = options.applications ? ["invites", "applications", "diagnostics", "mail"] : ["invites", "diagnostics"];
function selectTab(name, focus = false, reload = true) {
  for (const key of tabNames) {
    const tab = el("tab-" + key);
    const on = key === name;
    el("panel-" + key).hidden = !on;
    if (!tab) continue;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  }
  const toggle = el("toggle-diagnostics");
  if (toggle) {
    toggle.textContent = name === "diagnostics" ? t("返回邀请", "Back to invitations") : t("服务异常", "Incidents");
    toggle.setAttribute("aria-expanded", String(name === "diagnostics"));
  }
  if (reload && name === "diagnostics") void diagnostics.read();
  if (reload && name === "mail") mail?.enter();
}
el("toggle-diagnostics")?.addEventListener("click", () => selectTab(el("panel-diagnostics").hidden ? "diagnostics" : "invites"));
el("overview-toggle").addEventListener("click", (event) => {
  const expanded = dashboard.classList.toggle("expanded");
  event.currentTarget.setAttribute("aria-expanded", String(expanded));
  event.currentTarget.textContent = expanded ? t("收起总览", "Collapse overview") : t("展开总览", "Show overview");
});
el("active-metric").addEventListener("click", () => {
  selectTab("invites", true);
  filter.reset();
  filter.elements.status.value = "active";
  applyFilters();
});
if (applicationLinkDialog) {
  el("copy-application-link").addEventListener("click", () => {
    const field = el("application-link");
    void copyText(field.value, "邀请链接已复制。", field);
  });
  applicationLinkDialog.addEventListener("close", () => { el("application-link").value = ""; });
}
if (options.applications) {
  el("applications-next").addEventListener("click", () => {
    if (applicationNext) void refresh({ applicationStack: [...applicationPages, applicationNext] });
  });
  el("applications-previous").addEventListener("click", () => {
    if (applicationPages.length > 1) void refresh({ applicationStack: applicationPages.slice(0, -1) });
  });
  for (const name of tabNames) el("tab-" + name).addEventListener("click", () => selectTab(name));
  el("applications-metric").addEventListener("click", () => selectTab("applications", true));
  el("sync-mail-status").addEventListener("click", () => void syncMailStatus());
  approvalDialog.addEventListener("cancel", (event) => {
    if (el("approval-submit").disabled) event.preventDefault();
  });
  approvalDialog.addEventListener("close", () => { approving = null; });
  el("approval-profile").addEventListener("change", () => {
    const profile = el("approval-profile").value;
    applyDefaultsToForm(el("approval-form"), profile, "approval-budget-field");
    renderCostEstimate(el("approval-form"), profile, el("approval-cost-estimate"), 1);
  });
  for (const eventName of ["input", "change"]) {
    el("approval-form").addEventListener(eventName, (event) => {
      if (event.target.closest(".limit-fields"))
        renderCostEstimate(el("approval-form"), el("approval-profile").value, el("approval-cost-estimate"), 1);
    });
  }
  el("approval-save-defaults").addEventListener("click", (event) => {
    void saveDefaultLimits(el("approval-form"), el("approval-profile").value, event.currentTarget, el("approval-error"));
  });
  el("approval-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!approving) return;
    const error = el("approval-error"), inputs = quotaInputs(event.currentTarget);
    const label = readRemark(el("approval-label"), error);
    if (label === null) return;
    const invalid = inputs.find((input) => !input.checkValidity());
    if (invalid) {
      error.textContent = quotaErrorText(invalid);
      invalid.focus();
      return;
    }
    const limits = Object.fromEntries(inputs.map((input) => [input.name, input.valueAsNumber]));
    void sendApplication(approving, "approve", { profile: el("approval-profile").value, label, limits },
      el("approval-submit"), error);
  });
  el("tab-invites").parentElement.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = tabNames.findIndex((key) => el("tab-" + key).getAttribute("aria-selected") === "true");
    const next = index + (event.key === "ArrowRight" ? 1 : -1);
    selectTab(event.key === "Home" ? "invites" : event.key === "End" ? tabNames.at(-1) : tabNames[(next + tabNames.length) % tabNames.length], true);
  });
}

// ---- Loading and refreshing --------------------------------------------------

function markUpdated(failed = false) {
  const label = el("updated");
  label.textContent = lastLoaded ? `更新于 ${clock.format(lastLoaded)}${failed ? " · 刷新失败" : ""}` : "";
  label.classList.toggle("stale", failed);
}

async function load(stack = pages, applicationStack = applicationPages) {
  const session = sessionGeneration;
  const before = stack.at(-1);
  const syncVersion = applicationSyncVersion;
  const inviteFilters = filters;
  const query = new URLSearchParams(inviteFilters);
  if (before != null) query.set("before", before);
  const [result, incoming, overview] = await Promise.all([
    api("invitations" + (query.size ? "?" + query : "")),
    options.applications ? api("applications" + (applicationStack.at(-1) ? "?before=" + encodeURIComponent(applicationStack.at(-1)) : "")) : null,
    api("overview").catch((error) => { if (expired(error)) throw error; return null; }),
  ]);
  if (session !== sessionGeneration) return;
  if (overview) {
    renderOverview(overview);
    diagnostics.update(overview.diagnostics);
    el("overview-warning").hidden = true;
    lastLoaded = Date.now();
  } else {
    diagnostics.unavailable();
    el("overview-warning").hidden = false;
    el("overview-warning-text").textContent = t("总览读取失败。", "Overview unavailable.") + (lastLoaded ?
      t(` 费用与上游记录保留上次数据（${when(lastLoaded)}）。`, ` Showing costs and upstream records from ${when(lastLoaded)}.`) : "");
  }
  if (inviteFilters === filters) {
    loadedInviteFilters = inviteFilters;
    nextCursor = result.nextCursor;
    pages = stack;
    renderInvites(result.items);
  }
  // An overview request can still be in flight after a newer mail sync has rendered.
  if (incoming && (syncVersion === applicationSyncVersion || applicationStack.at(-1) !== applicationPages.at(-1))) {
    applicationPages = applicationStack;
    renderApplications(incoming);
  }
  refreshFailed = !overview;
  markUpdated(!overview);
  if (!el("panel-diagnostics").hidden) void diagnostics.read(false, true);
  mail?.refresh();
}

/** Loads again; `quiet` keeps errors to one toast and the data on screen. */
async function refresh({ stack = pages, applicationStack = applicationPages, quiet = false } = {}) {
  const inviteFilters = filters;
  while (loading) await loading;
  if (inviteFilters !== filters) return;
  const button = el("refresh");
  button.classList.add("refreshing");
  el("panel-invites").setAttribute("aria-busy", "true");
  loading = (async () => {
    try { await load(stack, applicationStack); }
    catch (error) {
      if (expired(error)) return showLogin(errorText(error));
      if (!quiet || !refreshFailed) toast(errorText(error), { tone: "error", action: { label: "重试", run: () => void refresh({ stack, applicationStack }) } });
      refreshFailed = true;
      markUpdated(true);
    } finally {
      loading = null;
      button.classList.remove("refreshing");
      el("panel-invites").removeAttribute("aria-busy");
    }
  })();
  return loading;
}

function stopRefresh() {
  clearTimeout(timer);
  timer = null;
}
function scheduleRefresh() {
  stopRefresh();
  timer = setTimeout(async () => {
    const quietNow = document.visibilityState === "visible" && !dashboard.hidden && !issueDialog.open && !adjustDialog.open
      && !approvalDialog?.open && !applicationLinkDialog?.open && !confirmDialog.open && menu.hidden;
    if (quietNow) await refresh({ quiet: true });
    if (!dashboard.hidden) scheduleRefresh();
  }, REFRESH_MS);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !dashboard.hidden && Date.now() - lastLoaded > REFRESH_MS) void refresh({ quiet: true });
});

async function enter() {
  show("dashboard");
  scheduleRefresh();
}

async function start() {
  show("loading");
  // A code from the launcher signs in straight away, without asking first
  // whether a session is still open.
  if (handedCode) {
    showLogin("");
    password.value = handedCode;
    handedCode = null;
    el("login-form").requestSubmit();
    return;
  }
  try {
    await load([null]);
    await enter();
  } catch (error) {
    if (!expired(error)) return showFailed(error);
    showLogin("");
  }
}

// ---- Issuing ---------------------------------------------------------------

function applyDefaultsToForm(form, profile, budgetFieldId) {
  const budgetField = el(budgetFieldId);
  if (budgetField) {
    const hide = profile !== "mainland";
    budgetField.hidden = hide;
    const budgetInput = budgetField.querySelector("input");
    if (budgetInput) budgetInput.disabled = hide;
  }
  const defaults = defaultLimits?.[profile];
  if (!defaults) return;
  for (const input of form.querySelectorAll(".limit-fields input")) {
    if (Object.hasOwn(defaults, input.name) && defaults[input.name] !== undefined)
      input.value = String(defaults[input.name]);
  }
}

function readNumberInput(form, name) {
  const input = form.querySelector(`.limit-fields input[name="${name}"]`);
  if (!input || input.disabled) return 0;
  const value = input.valueAsNumber;
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function renderCostEstimate(form, profile, targetEl, count = 1) {
  if (!targetEl) return;
  const rate = pricingData?.profiles?.[profile];
  if (!rate) {
    targetEl.hidden = true;
    targetEl.replaceChildren();
    return;
  }
  const speechMinutes = readNumberInput(form, "speechMinutes");
  const answers = readNumberInput(form, "answers");
  const deepAnswers = readNumberInput(form, "deepAnswers");
  const webSearches = readNumberInput(form, "webSearches");
  const budgetCents = readNumberInput(form, "budgetCents");

  const speechUsd = speechMinutes * (rate.speechPerMinUsd ?? 0);
  const translateUsd = speechMinutes * (rate.translatePerMinUsd ?? 0);
  const answerUsd = answers * (rate.answerPerCallUsd ?? 0);
  const deepUsd = deepAnswers * (rate.deepPerCallUsd ?? 0);
  const searchUsd = webSearches * (rate.searchPerCallUsd ?? 0);
  const totalUsd = speechUsd + translateUsd + answerUsd + deepUsd + searchUsd;
  const copies = Number.isSafeInteger(count) && count > 1 ? count : 1;

  const summary = node("p", "cost-estimate-title");
  let headline = `按官方牌价估算的全部额度成本：约 ${money(totalUsd * 1e6)} / 份`;
  if (copies > 1) headline += `（${copies} 份共约 ${money(totalUsd * copies * 1e6)}）`;
  if (profile === "mainland" && budgetCents > 0) headline += ` · 大陆预算硬上限 ${money(budgetCents * 10_000)}`;
  summary.textContent = headline;

  const breakdown = node("p", "cost-estimate-breakdown",
    `听写 ${money(speechUsd * 1e6)} + 实时翻译 ${money(translateUsd * 1e6)} + 普通问答 ${money(answerUsd * 1e6)} + 深答 ${money(deepUsd * 1e6)} + 联网 ${money(searchUsd * 1e6)}` +
    (rate.unpriced?.length ? `（${rate.unpriced.join("、")}暂无官方牌价，按 $0 计）` : ""));

  const a = pricingData.assumptions ?? {};
  const assumptions = node("p", "cost-estimate-assumptions",
    `假设：按「${PROFILES[profile] ?? profile}」主路由官方牌价估算（听写含约 ${a.segmentsPerMin ?? 12} 句/分钟实时翻译，每次约 ${a.translateInputTokens ?? 350} 入/${a.translateOutputTokens ?? 60} 出 token；普通问答 ${a.answerInputTokens ?? 3000} 入/${a.answerOutputTokens ?? 400} 出；深答 ${a.deepInputTokens ?? 6000} 入/${a.deepOutputTokens ?? 1200} 出；未计缓存折扣与重试）。`);

  const children = [summary, breakdown, assumptions];
  const hist = pricingData.history?.[profile];
  if (hist && hist.pricedRequests >= MIN_HISTORY_PRICED_REQUESTS && hist.totalMicros > 0) {
    const avgPerReq = hist.totalMicros / hist.pricedRequests;
    const avgPerMin = hist.speechMs >= 60_000 ? hist.totalMicros / (hist.speechMs / 60_000) : null;
    children.push(node("p", "cost-estimate-history",
      `历史实际均价参考：每次已计价请求均价 ${money(avgPerReq)}（基于 ${hist.invites} 份邀请、${hist.pricedRequests} 次请求）${avgPerMin ? `，折合听写约 ${money(avgPerMin)}/分钟` : ""}。`));
  }
  targetEl.replaceChildren(...children);
  targetEl.hidden = false;
}

async function saveDefaultLimits(form, profile, button, errorEl) {
  if (button.disabled) return;
  const inputs = quotaInputs(form);
  const invalid = inputs.find((input) => !input.checkValidity());
  if (invalid) {
    const details = form.querySelector(".trial-limits");
    if (details) details.open = true;
    errorEl.textContent = quotaErrorText(invalid);
    invalid.focus();
    return;
  }
  errorEl.textContent = "";
  const limits = Object.fromEntries(inputs.map((input) => [input.name, input.valueAsNumber]));
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "正在保存…";
  try {
    const result = await api("default-limits", { profile, limits });
    if (result?.defaultLimits) defaultLimits = result.defaultLimits;
    toast(`已保存「${PROFILES[profile] ?? profile}」默认额度。`);
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    errorEl.textContent = errorText(error);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function forgetIssued() {
  issued = null;
  el("invite-link").value = el("invite-code").value = el("batch-links").value = "";
  el("issued").hidden = true;
  el("issue-form").hidden = false;
}
function syncIssueForm() {
  const profile = el("issue-profile").value || options.profile;
  el("issue-routing").textContent = profile === "mainland" ?
    t("使用大陆方案，按分段听写服务和预算计量。", "Uses the mainland profile with segmented transcription and a spending cap.") :
    t(`采用「${PROFILES[profile]}」方案。`, `Using the ${profile} profile.`) +
    (options.mainland ? t(" 在中国大陆使用时，请改选大陆方案。", " Choose the mainland profile for mainland China.") : "");
  applyDefaultsToForm(el("issue-form"), profile, "issue-budget-field");
  renderCostEstimate(el("issue-form"), profile, el("issue-cost-estimate"), Math.max(1, el("issue-count").valueAsNumber || 1));
}
function openIssue(opener) {
  forgetIssued();
  el("issue-error").textContent = "";
  syncIssueForm();
  openDialog(issueDialog, opener);
  el("label").focus();
}
el("open-issue").addEventListener("click", (event) => openIssue(event.currentTarget));
el("issue-profile").addEventListener("change", syncIssueForm);
for (const eventName of ["input", "change"]) {
  el("issue-form").addEventListener(eventName, (event) => {
    if (event.target.id === "issue-count" || event.target.closest(".limit-fields"))
      renderCostEstimate(el("issue-form"), el("issue-profile").value || options.profile, el("issue-cost-estimate"), Math.max(1, el("issue-count").valueAsNumber || 1));
  });
}
el("issue-save-defaults").addEventListener("click", (event) => {
  void saveDefaultLimits(el("issue-form"), el("issue-profile").value || options.profile, event.currentTarget, el("issue-error"));
});

function quotaInputs(form) {
  return [...form.querySelectorAll(".limit-fields input:not(:disabled)")];
}
function readRemark(input, error) {
  const label = input.value.trim();
  if ([...label].length <= MAX_REMARK_LENGTH) return label;
  error.textContent = `受邀者备注最多 ${MAX_REMARK_LENGTH} 个字符。`;
  input.focus();
  return null;
}
function quotaErrorText(input) {
  return `「${input.parentElement.firstChild.textContent.trim()}」要在 ${input.min} 到 ${input.max} 之间。`;
}

el("issue-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, error = el("issue-error"), submit = el("issue-submit");
  if (submit.disabled) return;
  const count = el("issue-count").valueAsNumber;
  if (!Number.isInteger(count) || count < 1 || count > 20) { error.textContent = "签发份数填 1 到 20。"; el("issue-count").focus(); return; }
  const inputs = quotaInputs(form);
  const invalid = inputs.find((input) => !input.checkValidity());
  if (invalid) {
    form.querySelector(".trial-limits").open = true;
    error.textContent = quotaErrorText(invalid);
    invalid.focus();
    return;
  }
  const settings = {
    label: el("label").value.trim(),
    profile: el("issue-profile").value || undefined,
    count,
    limits: Object.fromEntries(inputs.map((input) => [input.name, input.valueAsNumber])),
  };
  error.textContent = "";
  submit.disabled = true;
  submit.textContent = "正在生成…";
  try {
    // A retry of the same request (after a timeout, say) gets the same invitations back.
    const signature = JSON.stringify(settings);
    if (pendingIssue?.signature !== signature) pendingIssue = { signature, requestId: crypto.randomUUID() };
    const result = await api("invitations", { ...settings, requestId: pendingIssue.requestId });
    pendingIssue = null;
    showIssued(result.items ?? [result], settings.label);
    el("label").value = "";
    el("issue-count").value = "1";
    toast(`已签发 ${issued.items.length} 份邀请。`);
    filter.reset();
    applyFilters({ quiet: true });
  } catch (failure) {
    if (failure.code === "INVITE_ISSUE_DELETED") pendingIssue = null;
    if (expired(failure)) return showLogin(errorText(failure));
    error.textContent = errorText(failure);
  } finally {
    submit.disabled = false;
    submit.textContent = "生成邀请";
  }
});

function showIssued(items, remark) {
  issued = { items, copied: false };
  const single = items.length === 1;
  el("issue-form").hidden = true;
  el("issued").hidden = false;
  el("issued-single").hidden = !single;
  el("issued-batch").hidden = single;
  el("issued-title").textContent = single ? (remark ? `已签发给「${remark}」` : "新邀请已签发") : `已签发 ${items.length} 份邀请`;
  if (single) {
    el("invite-link").value = items[0].invitation;
    el("invite-code").value = items[0].code;
    el("copy-link").focus();
  } else {
    el("batch-links").value = items.map((item) => item.invitation).join("\n");
    el("copy-batch").focus();
  }
}

/** Closing the result loses the links for good: ask first unless one was copied. */
async function leaveIssued(next) {
  if (issued && !issued.copied) {
    const sure = await ask({
      title: "还没有复制邀请链接",
      message: options.recoverableLinks
        ? "稍后也可以在邀请列表的「⋯」菜单中重新复制，确定现在关闭吗？"
        : "关闭后就看不到这些链接和邀请码了，只能撤销后重新签发。",
      ok: "仍要关闭",
      cancel: "返回复制",
    });
    if (!sure) return;
  }
  forgetIssued();
  next();
}
el("issued-done").addEventListener("click", () => void leaveIssued(() => issueDialog.close()));
el("issue-another").addEventListener("click", () => void leaveIssued(() => { syncIssueForm(); el("label").focus(); }));
issueDialog.addEventListener("cancel", (event) => {
  if (el("issue-submit").disabled) return event.preventDefault();
  if (issued) {
    event.preventDefault();
    void leaveIssued(() => issueDialog.close());
  }
});

async function copyText(value, success, field, onDenied) {
  try {
    await navigator.clipboard.writeText(value);
    toast(success);
    return true;
  } catch {
    if (onDenied) onDenied();
    else {
      if (field) { field.focus(); field.select(); }
      toast(field ? "已选中内容，请按 Ctrl+C（Mac 上 ⌘C）复制。" : `复制没有成功，请手动复制：${value}`, { tone: "info", timeout: 9000 });
    }
    return false;
  }
}
async function copyIssued(id, button, success) {
  const field = el(id), label = button.dataset.label ?? (button.dataset.label = button.textContent);
  if (!(await copyText(field.value, success, field))) return;
  if (issued) issued.copied = true;
  button.textContent = "已复制";
  setTimeout(() => { button.textContent = label; }, 2000);
}
for (const [id, field, success] of [["copy-link", "invite-link", "邀请链接已复制。"], ["copy-code", "invite-code", "邀请码已复制。"], ["copy-batch", "batch-links", "已复制这批邀请链接。"]])
  el(id).addEventListener("click", (event) => void copyIssued(field, event.currentTarget, success));

// ---- Adjusting, revoking, models ----------------------------------------------

const adjustmentNames = {
  days: t("延期天数", "Days added"), speechMinutes: t("听写分钟", "Transcription minutes"),
  answers: t("普通问答", "Answers"), deepAnswers: t("深度回答", "In-depth answers"),
  webSearches: t("联网搜索", "Web searches"), requests: t("总请求", "Requests"),
  budgetCents: t("预算（美分）", "Budget (cents)"),
};

let detailsTicket = 0;
detailsDialog.addEventListener("close", () => {
  detailsTicket++;
  el("invite-detail-body").replaceChildren();
});
async function openDetails(id, opener) {
  const ticket = ++detailsTicket;
  const body = el("invite-detail-body"), status = el("invite-details-status");
  status.textContent = t("正在读取邀请…", "Loading invitation…");
  body.replaceChildren();
  if (!detailsDialog.open) openDialog(detailsDialog, opener);
  try {
    const item = await api("invitations/" + encodeURIComponent(id));
    if (ticket !== detailsTicket || !detailsDialog.open) return;
    status.textContent = item.id + " · " + zone;
    const heading = node("div", "record-top");
    heading.append(node("strong", "", item.label || t("未备注", "Unnamed")),
      node("span", "chip chip-" + item.status, STATES[item.status]));
    if (item.status !== "revoked") heading.append(applicationAction(t("调整", "Adjust"), "secondary", (button) => showAdjustment(item, button)));
    body.append(heading);
    const times = node("dl", "models-list");
    for (const [label, stamp, fallback] of [[t("签发", "Issued"), item.issuedAt], [t("激活", "Activated"), item.activatedAt],
      [t("到期", "Expires"), item.expiresAt, item.status === "pending" && t("首次激活后 7 天", "7 days after activation")]]) {
      times.append(node("dt", "", label), node("dd", "", when(stamp) || fallback || "—"));
    }
    body.append(times, usageBlock(item));
    const service = node("section", "details-part");
    service.append(node("h3", "", t("服务方案", "Service profile") + " · " + PROFILES[item.profile ?? "default"]));
    const models = node("dl", "models-list");
    for (const [role, label] of ROLES) {
      const slot = item.models?.[role] ? role : "chat";
      models.append(node("dt", "", label), node("dd", "", [item.sources?.[slot], item.models?.[slot]].filter(Boolean).join(" · ") || "—"));
    }
    service.append(models, node("p", "hint", item.profile === "mainland" ? t("大陆方案提供分段听写。", "The mainland profile uses segmented transcription.") :
      t("此处为邀请配置，实际服务与备用结果请看下方记录。", "These are invitation settings. See incidents for actual service and fallback results.")));
    body.append(service);
    const log = node("section", "details-part");
    log.append(node("h3", "", t("近期调整", "Recent adjustments")));
    for (const entry of item.adjustments ?? []) {
      const changes = Object.entries(entry.changes).filter(([k, v]) => Object.hasOwn(adjustmentNames, k) && v > 0)
        .map(([k, v]) => adjustmentNames[k] + " +" + v);
      if (entry.renamed) changes.push(t("已修改备注", "Renamed"));
      log.append(node("p", "hint", [when(entry.at), ...changes].filter(Boolean).join(" · ")));
    }
    if (!item.adjustments?.length) log.append(node("p", "hint", t("暂无调整记录。", "No adjustments yet.")));
    body.append(log);
    for (const [title, panel] of [[t("服务异常", "Incidents"), diagnostics], [t("投递记录", "Deliveries"), mail]]) {
      if (!panel) continue;
      const section = node("section", "details-part"), bar = node("div", "section-title"), records = node("div", "record-list");
      bar.append(node("h3", "", title), applicationAction(t("查看全部", "View all"), "link", () => {
        detailsDialog.close();
        panel.open(item.id);
      }));
      section.append(bar, records);
      body.append(section);
      void panel.perInvite(item.id, records);
    }
  } catch (error) {
    if (ticket !== detailsTicket || panelTools.fail(error)) return;
    status.textContent = errorText(error);
    body.append(applicationAction(t("重试", "Retry"), "secondary", () => openDetails(id)));
  }
}

function adjustmentFields(item) {
  const inputs = quotaInputs(el("adjust-form"));
  const values = Object.fromEntries(inputs.map((input) => [input.name, input.value === "" ? 0 : input.valueAsNumber]));
  const label = el("adjust-remark").value.trim();
  if (label !== (item.label ?? "")) values.label = label;
  return values;
}
function grantSignature(item) {
  return JSON.stringify([item.label, item.status, item.expiresAt, item.limits, item.budgetMicros, item.mailRecipient]);
}
function adjustSummary(item, values) {
  const changes = [];
  if (values.days > 0) {
    const was = Date.parse(item.expiresAt);
    const from = Math.max(Date.now(), was);
    changes.push([t("到期", "Expiry"), when(was), "→", when(from + values.days * DAY), zone].join(" "));
  }
  for (const [key, name] of Object.entries(adjustmentNames)) {
    if (key === "days" || !(values[key] > 0)) continue;
    const current = key === "budgetCents" ? (item.budgetMicros ?? 0) / 10_000 : (item.limits[key] ?? 0);
    changes.push(`${name} ${current} → ${current + values[key]}`);
  }
  if (Object.hasOwn(values, "label")) changes.push(t("修改备注", "Rename invitation"));
  return changes.join(" · ");
}
let notifyTimer, notifyTicket = 0;
function updateAdjustment() {
  const target = editing;
  if (!target || target.saving) return;
  const item = target.item, values = adjustmentFields(item);
  if (target.pending?.uncertain) {
    el("adjust-error").textContent = t("上次提交的结果不明确。请核对邀请详情，或保持原内容重试同一操作。", "Last submission unconfirmed. Verify details or retry with the original values.");
  }
  target.preview = null;
  const ticket = ++notifyTicket;
  clearTimeout(notifyTimer);
  const summary = el("adjust-summary"), submit = el("adjust-submit");
  summary.textContent = adjustSummary(item, values);
  summary.hidden = !summary.textContent;
  if (!mail) return;
  const notify = el("adjust-notify"), note = el("adjust-mail-note"), content = el("notify-content");
  const eligible = ["days", "speechMinutes", "answers", "deepAnswers", "webSearches"].some((key) => values[key] > 0);
  const recipient = item.mailRecipient;
  const needsExtension = item.status === "expired" && !(values.days > 0);
  notify.disabled = !recipient?.enabled || !eligible || needsExtension;
  if (notify.disabled) notify.checked = false;
  note.textContent = !recipient?.enabled ? recipient?.reason || t("没有已关联的申请邮箱。", "No linked application address.") :
    needsExtension ? t("邀请已到期。先增加天数才能通知，也可以只保存权益。", "This invitation has expired. Add days to notify the recipient, or save the benefits without email.") :
    !eligible ? t("增加天数或用户权益后可通知。仅调整备注或内部预算时不会发信。", "Available when adding days or benefits. Internal changes do not trigger email.") :
      t("仅告知新增天数与权益名称，不包含具体用量。", "Only added days and benefit names are disclosed.");
  const on = notify.checked;
  el("notify-preview").hidden = !on;
  el("notify-reload").hidden = true;
  el("notify-recipient").textContent = "";
  content.replaceChildren();
  submit.textContent = on ? t("保存并发送通知", "Save and notify") : t("保存调整", "Save changes");
  submit.disabled = on;
  if (!on) return;
  content.textContent = t("正在生成预览…", "Preparing preview…");
  notifyTimer = setTimeout(async () => {
    try {
      if (quotaInputs(el("adjust-form")).some((input) => !input.checkValidity()))
        throw new Error(t("请先检查调整数值。", "Check the changes first."));
      const result = await api("invitations/" + encodeURIComponent(item.id) + "/adjust-preview", values);
      if (ticket !== notifyTicket || target !== editing) return;
      if (!result.previewToken || !result.maskedEmail) throw new Error(t("尚未确认通知对象。", "Recipient not verified."));
      el("notify-recipient").textContent = [result.maskedEmail, mail.language(result.language), mail.kindLabel(result.kind)].join(" · ");
      mail.displayPreview(content, result, null, true);
      target.preview = { signature: JSON.stringify(values), token: result.previewToken };
      submit.disabled = false;
    } catch (error) {
      if (ticket !== notifyTicket || target !== editing || panelTools.fail(error)) return;
      content.textContent = errorText(error);
      el("notify-reload").hidden = false;
    }
  }, 200);
}
el("adjust-form").addEventListener("input", updateAdjustment);
el("notify-reload")?.addEventListener("click", updateAdjustment);

function showAdjustment(item, opener) {
  editing = { id: item.id, item, label: item.label ?? "", status: item.status, pending: null, preview: null, saving: false };
  if (mail) el("adjust-notify").checked = false;
  el("adjust-submit").disabled = false;
  el("adjust-label").textContent = `${item.label || "未备注"} · ${PROFILES[item.profile ?? "default"]} · ${item.id.slice(-8)}`;
  const remark = el("adjust-remark");
  remark.disabled = false;
  remark.value = editing.label;
  el("adjust-pending-note").hidden = item.status !== "pending";
  el("adjust-error").textContent = "";
  const fields = el("adjust-fields");
  fields.replaceChildren();
  const available = [];
  if (item.activatedAt) available.push(["days", "延期（天）", 30]);
  if (item.limits.speechMinutes !== undefined) available.push(["speechMinutes", "追加听写（分钟）", 10000]);
  if (item.limits.answers !== undefined) available.push(["answers", "追加问答（次）", 10000]);
  if (item.limits.deepAnswers !== undefined) available.push(["deepAnswers", "追加深答（次）", 10000]);
  available.push(["webSearches", "追加联网查询（次）", 10000]);
  available.push(["requests", "追加总请求（次）", 100000]);
  if (item.budgetMicros !== undefined) available.push(["budgetCents", "追加大陆预算（美分）", 1000]);
  for (const [name, title, max] of available) {
    const caption = node("label", "", title), input = document.createElement("input");
    Object.assign(input, { name, type: "number", min: "0", max: String(max), step: "1", placeholder: "0", inputMode: "numeric" });
    caption.append(input);
    fields.append(caption);
  }
  updateAdjustment();
  openDialog(adjustDialog, opener);
  remark.focus();
}
adjustDialog.addEventListener("cancel", (event) => { if (editing?.saving) event.preventDefault(); });
adjustDialog.addEventListener("close", () => {
  clearTimeout(notifyTimer);
  notifyTicket++;
  editing = null;
  if (mail) {
    el("notify-content").replaceChildren();
    el("notify-recipient").textContent = "";
    el("adjust-notify").checked = false;
  }
});
el("adjust-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = editing, error = el("adjust-error"), submit = el("adjust-submit"), cancel = el("cancel-adjust");
  if (!target || target.saving || submit.disabled) return;
  const remark = el("adjust-remark"), label = readRemark(remark, error);
  if (label === null) return;
  const inputs = quotaInputs(event.currentTarget);
  const invalid = inputs.find((input) => !input.checkValidity());
  if (invalid) { error.textContent = `「${invalid.parentElement.firstChild.textContent}」要在 0 到 ${invalid.max} 之间的整数。`; invalid.focus(); return; }
  const fields = adjustmentFields(target.item);
  if (label === target.label && !Object.values(fields).some((value) => value > 0)) {
    error.textContent = "至少修改备注，或填写一项追加额度或延期天数";
    remark.focus();
    return;
  }
  if (el("adjust-notify")?.checked) {
    if (!target.preview || target.preview.signature !== JSON.stringify(fields)) { updateAdjustment(); return; }
    fields.notify = true;
    fields.previewToken = target.preview.token;
  }
  if (target.pending?.uncertain && target.pending.signature !== JSON.stringify(fields)) {
    error.textContent = t("上次提交结果待核实。请关闭并检查邀请详情，勿重复追加。", "The last submission is unconfirmed. Close and check the invitation before adding more.");
    return;
  }
  error.textContent = "";
  target.saving = submit.disabled = cancel.disabled = true;
  const controls = [...event.currentTarget.querySelectorAll("input:not(:disabled)")];
  for (const control of controls) control.disabled = true;
  submit.textContent = "正在保存…";
  try {
    const signature = JSON.stringify(fields);
    const endpoint = "invitations/" + encodeURIComponent(target.id);
    if (target.pending?.signature !== signature) {
      const current = await api(endpoint);
      if (editing !== target) return;
      if (grantSignature(current) !== grantSignature(target.item)) {
        error.textContent = t("这份邀请已有变化。请关闭后重新打开，核对最新权益再提交。", "This invitation changed. Reopen it and verify the current allowances.");
        void refresh({ quiet: true });
        if (detailsDialog.open) void openDetails(target.id);
        return;
      }
      target.pending = { signature, requestId: crypto.randomUUID() };
    }
    const result = await api(endpoint + "/adjust", { ...fields, requestId: target.pending.requestId });
    if (editing !== target) return;
    adjustDialog.close();
    if (result?.mail) {
      const status = result.mail.status;
      toast(t("调整已生效。邮件", "Changes applied. Email · ") + mail.statusLabel(status),
        { tone: ["failed", "bounced", "complained", "suppressed", "unknown"].includes(status) ? "error" : "info",
          action: { label: t("查看记录", "View history"), run: () => { detailsDialog.close(); mail.open(target.id); } } });
    } else toast(live(target) ? "已保存调整，原邀请继续可用。" : "已保存调整。");
    if (detailsDialog.open) void openDetails(target.id);
    void refresh({ quiet: true });
  } catch (failure) {
    if (editing !== target) return;
    if (expired(failure)) return showLogin(errorText(failure));
    error.textContent = errorText(failure);
    if (target.pending && (!failure.status || failure.status >= 500)) {
      target.pending.uncertain = true;
      error.textContent = t("提交结果待核实。可原样重试本次操作，或关闭后检查详情。", "Submission unconfirmed. Retry unchanged or close and verify the invitation.");
      void refresh({ quiet: true });
    } else if (failure.status === 409) {
      target.pending = null;
      if (fields.notify) target.preview = null;
      void refresh({ quiet: true });
    }
    if (failure.status === 404) void refresh({ quiet: true });
  } finally {
    for (const control of controls) control.disabled = false;
    target.saving = submit.disabled = cancel.disabled = false;
    submit.textContent = fields.notify ? t("保存并发送通知", "Save and notify") : t("保存调整", "Save changes");
    if (editing === target && fields.notify && !target.preview) updateAdjustment();
  }
});

async function revoke(item, opener) {
  const name = item.label ? `「${item.label}」` : `编号 ${item.id.slice(-8)} `;
  const sure = await ask({
    title: "撤销这份邀请？",
    message: `${name}的试用会立刻停止，所有设备都不能再用。已经在进行的请求可能仍会计费。这一步不能撤回。`,
    ok: "撤销邀请",
  });
  if (!sure) return;
  try {
    await api("invitations/" + encodeURIComponent(item.id) + "/revoke", {});
    toast(`已撤销${name.trim()}。`);
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
  }
  await refresh({ quiet: true });
  opener?.isConnected && opener.focus();
}

async function deleteInvitation(item, opener) {
  const confirmed = await ask({
    title: "永久删除这份邀请？",
    message: `「${item.label || "未备注"}」，编号 ${item.id}。邀请记录、关联的试用申请和用量记录会永久删除，无法恢复。`,
    ok: "永久删除",
  });
  if (!confirmed) return;
  const row = opener.closest("tr");
  const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
  opener.disabled = true;
  try {
    await api("invitations/" + encodeURIComponent(item.id) + "/delete", {});
    selectedInvites.delete(item.id);
    renderInviteSelection();
    toast("已永久删除邀请。");
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
    if (error.status !== 404 && error.status !== 409) return;
  } finally { opener.disabled = false; }
  await refresh({ quiet: true });
  while (!dashboard.hidden && pages.length > 1 && el("invites-table").hidden && !refreshFailed)
    await refresh({ stack: pages.slice(0, -1), quiet: true });
  if (dashboard.hidden) return;
  const history = el("history");
  const actionFor = (id) => history.querySelector(`tr[data-id="${CSS.escape(id)}"] .more`);
  const focusRow = actionFor(item.id) ?? (neighbor ? actionFor(neighbor.dataset.id) : null);
  (focusRow ?? el("tab-invites") ?? el("open-issue")).focus();
}

deleteSelected.addEventListener("click", async () => {
  const ids = [...selectedInvites];
  if (!ids.length) return;
  const confirmed = await ask({
    title: t("永久删除选中的邀请？", "Permanently delete the selected invitations?"),
    message: t(
      `将永久删除选中的 ${ids.length} 份已撤销邀请及关联的试用申请和用量记录，无法恢复。`,
      `This permanently deletes the ${ids.length} selected revoked invitations, their trial applications and usage records.`,
    ),
    ok: t("永久删除", "Permanently delete"),
    cancel: t("取消", "Cancel"),
  });
  if (!confirmed) return;
  deletingSelection = true;
  renderInviteSelection();
  try {
    const { deleted } = await api("invitations/delete-revoked", { ids });
    for (const id of ids) selectedInvites.delete(id);
    toast(deleted
      ? t(`已永久删除 ${deleted} 份邀请。`, `Permanently deleted ${deleted} invitations.`)
      : t("选中的邀请已删除。", "The selected invitations have already been deleted."));
    await refresh({ stack: [null], quiet: true });
  } catch (error) {
    if (expired(error)) return showLogin(errorText(error));
    toast(errorText(error), { tone: "error" });
  } finally {
    deletingSelection = false;
    renderInviteSelection();
    if (!dashboard.hidden && document.activeElement === document.body) {
      const target = !deleteSelected.disabled ? deleteSelected : !pageSelection.disabled ? pageSelection : filter.elements.status;
      target.focus();
    }
  }
});

function showModels(item, opener) {
  el("models-label").textContent = `${item.label || "未备注"} · ${PROFILES[item.profile ?? "default"]}`;
  const list = el("models-list");
  list.replaceChildren();
  if (!item.models) list.append(node("dd", "", "读不到这份邀请的模型配置。"));
  else for (const [role, name] of ROLES) {
    const slot = item.models[role] ? role : "chat";
    list.append(node("dt", "", name), node("dd", "", [item.sources?.[slot], item.models[slot]].filter(Boolean).join(" · ") || "—"));
  }
  openDialog(modelsDialog, opener);
}

// ---- Filters, paging, login ----------------------------------------------------

function applyFilters({ quiet = false } = {}) {
  const next = new URLSearchParams([...new FormData(filter)].filter(([, value]) => String(value).trim())).toString();
  if (filters !== next) {
    filters = next;
    resetInviteSelection();
  }
  el("clear-filter").hidden = !filters;
  void refresh({ stack: [null], quiet });
}
filter.addEventListener("submit", (event) => { event.preventDefault(); applyFilters(); });
for (const select of filter.querySelectorAll("select")) select.addEventListener("change", () => applyFilters());
el("clear-filter").addEventListener("click", () => { filter.reset(); applyFilters(); });
el("previous").addEventListener("click", () => { if (loadedInviteFilters === filters && pages.length > 1) void refresh({ stack: pages.slice(0, -1) }); });
el("next").addEventListener("click", () => { if (loadedInviteFilters === filters && nextCursor != null) void refresh({ stack: [...pages, nextCursor] }); });
el("refresh").addEventListener("click", () => void refresh());
el("overview-retry").addEventListener("click", () => void refresh());
el("retry-load").addEventListener("click", () => void start());

el("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = password.value.trim(), button = event.currentTarget.querySelector("button[type=submit]");
  if (button.disabled) return;
  if (!value) { el("login-status").textContent = "请粘贴管理员登录码。"; password.focus(); return; }
  button.disabled = true;
  button.textContent = "正在登录…";
  el("login-status").textContent = "";
  try {
    await api("login", { password: value });
    password.value = "";
    await load([null]);
    await enter();
  } catch (error) {
    el("login-status").textContent = errorText(error);
    password.select();
  } finally {
    button.disabled = false;
    button.textContent = "登录";
  }
});
el("logout").addEventListener("click", async () => {
  try { await api("logout", {}); } catch (error) { if (!expired(error)) return toast(errorText(error), { tone: "error" }); }
  showLogin("已退出登录。");
});

// The launcher can open the same address in a tab that is already here.
window.addEventListener("hashchange", () => {
  const code = takeHandedCode();
  if (!code || dashboard.hidden === false) return;
  show("login");
  password.value = code;
  el("login-form").requestSubmit();
});

// The one-time links must not survive in the back/forward cache.
window.addEventListener("pagehide", () => {
  forgetIssued();
  if (applicationLinkDialog) el("application-link").value = "";
  password.value = "";
});
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
void start();
