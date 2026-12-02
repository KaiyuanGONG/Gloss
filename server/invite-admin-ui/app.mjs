const el = (id) => document.getElementById(id);
const dashboard = el("dashboard"), login = el("login"), notice = el("notice");
const loginStatus = el("login-status"), password = el("password"), label = el("label");
const applications = el("applications");
const filter = el("history-filter"), adjustDialog = el("adjust-dialog");
const dates = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 6 });
el("timezone").textContent = "时间按 " + dates.resolvedOptions().timeZone + " 显示";
const states = { pending: "未激活", active: "已激活", expired: "已到期", revoked: "已撤销" };
const profiles = { direct: "直连优先", default: "默认试用", mainland: "大陆" };
const providerLabels = { openrouter: "OpenRouter", openai: "OpenAI", gemini: "Gemini", anthropic: "Claude" };
let pages = [null], nextCursor = null, filters = "", pendingIssue = null, issued = [], editing = null, busy = false;

if (location.hash) {
  const code = new URLSearchParams(location.hash.slice(1)).get("login");
  history.replaceState(null, "", location.pathname + location.search);
  if (/^gla_[a-f0-9]{64}$/.test(code || "")) password.value = code;
}

function clearIssued() {
  issued = [];
  el("issued").hidden = true;
  el("invite-link").value = "";
  el("invite-code").value = "";
  el("batch-links").value = "";
  el("issued-title").textContent = "新邀请";
}

function showLogin(message = "") {
  dashboard.hidden = el("logout").hidden = true;
  if (adjustDialog.open) adjustDialog.close();
  editing = null;
  el("loading").hidden = true;
  login.hidden = false;
  clearIssued();
  el("history").replaceChildren();
  applications?.replaceChildren();
  label.value = "";
  filter.reset();
  pendingIssue = null; pages = [null]; nextCursor = null; filters = "";
  notice.textContent = "";
  loginStatus.textContent = message;
}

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
    const messages = {
      400: "请检查填写的内容后再试。",
      401: endpoint === "login" ? "登录码无效、已使用或已过期，请重新获取。" : "管理员登录已失效，请重新登录。",
      403: "当前请求未获准，请从管理页面重新打开。",
      404: "找不到这份邀请，请刷新列表。",
      409: "操作冲突，请刷新列表后重试。",
      429: "操作过于频繁，请稍后再试。",
      502: endpoint.startsWith("applications/") ? "发信失败，邀请已保留。可以重试发送。" : undefined,
    };
    const error = new Error(messages[response.status] || "管理服务暂时不可用，请稍后重试。");
    error.status = response.status;
    throw error;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function errorText(error) {
  if (error instanceof TypeError || error.name === "TimeoutError") return "网络连接中断，请重试。";
  return error.message || "操作未能完成，请重试。";
}

function syncControls() {
  for (const btn of document.querySelectorAll("button")) btn.disabled = busy;
  for (const control of document.querySelectorAll("select, form input")) control.disabled = busy;
  el("previous").disabled = busy || pages.length <= 1;
  el("next").disabled = busy || nextCursor == null;
}

async function run(action, feedback = notice) {
  if (busy) return;
  busy = true;
  syncControls();
  try { await action(); }
  catch (error) {
    if (error.status === 401 && !dashboard.hidden) showLogin(errorText(error));
    else (dashboard.hidden ? loginStatus : feedback).textContent = errorText(error);
  } finally { busy = false; syncControls(); }
}

function cell(row, caption, value) {
  const td = row.insertCell();
  td.dataset.caption = caption;
  if (typeof value === "string") td.textContent = value;
  else td.append(value);
  return td;
}
function formatTime(stamp) {
  if (!stamp) return "—";
  const date = new Date(stamp);
  return Number.isNaN(date.getTime()) ? "—" : dates.format(date);
}
function amount(micros) { return currency.format(micros / 1_000_000); }

function costSummary(usage) {
  const { pricedRequests, requests, reportedMicros, estimatedMicros } = usage;
  const parts = [];
  if (pricedRequests) parts.push(`实报 ${amount(reportedMicros)} · 估算 ${amount(estimatedMicros)}`);
  if (requests > pricedRequests) parts.push(`${requests - pricedRequests} 次未计价`);
  return parts.join(" · ");
}

function renderOverview(data) {
  el("active-count").textContent = data ? data.active : "—";
  el("issued-count").textContent = data ? `累计签发 ${data.total} 份` : "";
  const usage = data?.usage;
  el("total-cost").textContent = usage?.pricedRequests ? amount(usage.reportedMicros + usage.estimatedMicros) : "—";
  el("cost-detail").textContent = usage ? costSummary(usage) || "暂无计费记录" : "";
  const router = data?.openrouter;
  el("router-cap").textContent = Number.isFinite(router?.remaining) ? currency.format(router.remaining) : "—";
  el("router-note").textContent = router?.unavailable ? "暂时无法读取" : router?.remaining === null ? "此 Key 未设消费上限"
    : router?.low ? "Key 额度不足 $1" : router ? "按此 Key 的消费上限计算" : "";
  el("payment-alerts").textContent = (data?.paymentAlerts ?? []).map(({ provider, at }) =>
    `${providerLabels[provider] ?? provider} 在 ${formatTime(at)} 返回余额、额度或付款错误`).join("。 ");
}

function renderApplications(items) {
  applications.replaceChildren();
  el("applications-table").hidden = !items.length;
  el("applications-empty").hidden = !!items.length;
  const phases = { pending: "待审核", sent: "已发送", send_failed: "发送失败", closed: "已结束" };
  const defaultProfile = applications.dataset.issueProfile;
  const mainlandEnabled = applications.dataset.mainland === "true";
  for (const item of items) {
    const row = applications.insertRow();
    const mainland = item.region === "mainland";
    cell(row, "邮箱", item.email);
    cell(row, "地区", mainland ? "中国大陆" : "其他地区");
    cell(row, "提交时间", formatTime(item.requestedAt));
    cell(row, "状态", [phases[item.status], profiles[item.profile]].filter(Boolean).join(" · "));
    if (!["pending", "send_failed"].includes(item.status)) {
      cell(row, "操作", "—");
      continue;
    }
    const controls = document.createElement("div"), approve = document.createElement("button");
    controls.className = "approval-controls";
    const route = document.createElement("select");
    if (item.status === "pending") {
      route.setAttribute("aria-label", "试用路线");
      route.add(new Option(profiles[defaultProfile], defaultProfile));
      if (mainlandEnabled) route.add(new Option(profiles.mainland, "mainland"));
      route.value = mainland && mainlandEnabled ? "mainland" : defaultProfile;
      controls.append(route);
    }
    approve.type = "button";
    approve.textContent = item.status === "pending" ? "通过并发送" : "重试发送";
    approve.addEventListener("click", () => {
      const profile = item.profile || route.value;
      void run(async () => {
        try { await api("applications/" + encodeURIComponent(item.id) + "/approve", { profile }); }
        catch (error) {
          if (error.status === 502) await loadPage([null]);
          throw error;
        }
        await loadPage([null]);
        notice.textContent = "试用邀请已发送。";
      });
    });
    controls.append(approve);
    cell(row, "操作", controls);
  }
}

function modelDetails(item) {
  const details = document.createElement("details"), caption = document.createElement("summary");
  details.className = "model-details";
  caption.textContent = "配置模型";
  details.append(caption);
  const roles = { stt: "听写", translate: "翻译", chat: "问答", vision: "读屏", deep: "深答与纪要" };
  for (const [role, name] of Object.entries(roles)) {
    const slot = item.models[role] ? role : "chat";
    const line = document.createElement("div");
    line.textContent = `${name} ${[item.sources?.[slot], item.models[slot]].filter(Boolean).join(" · ")}`;
    details.append(line);
  }
  return details;
}

function usageCell(item) {
  const totals = document.createElement("div");
  totals.className = "usage-totals";
  const { usage, limits } = item;
  const min = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(usage.speechMs / 60_000);
  const speech = `听写 ${min}${limits.speechMinutes === undefined ? "" : "/" + limits.speechMinutes} 分钟`;
  const answers = `问答 ${usage.answers}${limits.answers === undefined ? "" : "/" + limits.answers}`;
  const deep = `深答 ${usage.deepAnswers}${limits.deepAnswers === undefined ? "" : "/" + limits.deepAnswers}`;
  const requests = `请求 ${usage.requests}/${limits.requests}`;
  const rows = [speech + " · " + answers, deep + " · " + requests, costSummary(usage)];
  if (item.budgetMicros !== undefined) rows.push(`大陆预算预留 ${amount(usage.reservedMicros)} / ${amount(item.budgetMicros)}`);
  for (const [i, text] of rows.entries()) {
    if (!text) continue;
    const line = document.createElement("span");
    if (i > 1) line.className = "hint";
    line.textContent = text;
    totals.append(line);
  }
  return totals;
}

function showAdjustment(item) {
  editing = { id: item.id, pending: null };
  el("adjust-label").textContent = `${item.label || item.id.slice(-8)} · ${profiles[item.profile ?? "default"]}`;
  el("adjust-error").textContent = "";
  const fields = el("adjust-fields");
  fields.replaceChildren();
  const available = [["requests", "追加总请求（次）", 10000]];
  if (item.activatedAt) available.unshift(["days", "延期（天）", 30]);
  if (item.limits.speechMinutes !== undefined) available.push(["speechMinutes", "追加听写（分钟）", 10000]);
  if (item.limits.answers !== undefined) available.push(["answers", "追加问答（次）", 10000]);
  if (item.limits.deepAnswers !== undefined) available.push(["deepAnswers", "追加深答（次）", 10000]);
  if (item.budgetMicros !== undefined) available.push(["budgetCents", "追加大陆预算（美分）", 100]);
  for (const [name, title, max] of available) {
    const caption = document.createElement("label"), input = document.createElement("input");
    caption.textContent = title;
    Object.assign(input, { name, type: "number", min: "0", max: String(max), placeholder: "0" });
    caption.append(input);
    fields.append(caption);
  }
  adjustDialog.showModal();
}

function renderList(items) {
  const body = el("history");
  body.replaceChildren();
  for (const item of items) {
    const row = body.insertRow();
    const identifier = document.createElement("div"), shortId = document.createElement("small");
    identifier.textContent = item.label || "未备注";
    shortId.textContent = profiles[item.profile ?? "default"] + " · " + item.id.slice(-8);
    shortId.title = item.id;
    identifier.append(shortId);
    if (item.models) identifier.append(modelDetails(item));
    cell(row, "备注 / 档位", identifier);
    const status = document.createElement("span");
    status.textContent = states[item.status] || "未知";
    status.classList.add("state", "state-" + (Object.hasOwn(states, item.status) ? item.status : "unknown"));
    cell(row, "状态", status);
    cell(row, "使用量与费用", usageCell(item));
    cell(row, "签发时间", formatTime(item.issuedAt));
    cell(row, "激活时间", formatTime(item.activatedAt));
    cell(row, "到期时间", formatTime(item.expiresAt));
    const actions = document.createElement("div");
    if (item.status !== "revoked") {
      const adjust = document.createElement("button");
      adjust.type = "button"; adjust.textContent = "调整";
      adjust.addEventListener("click", () => showAdjustment(item));
      actions.append(adjust);
      const revoke = document.createElement("button");
      revoke.type = "button"; revoke.className = "revoke"; revoke.textContent = "撤销";
      revoke.addEventListener("click", () => {
        if (!confirm("撤销「" + (item.label || shortId.textContent) + "」的试用邀请？此操作会停止后续使用。")) return;
        void run(async () => {
          await api("invitations/" + encodeURIComponent(item.id) + "/revoke", {});
          if (issued.some(({ id }) => id === item.id)) {
            const remaining = issued.filter(({ id }) => id !== item.id);
            if (remaining.length) showIssued(remaining, "");
            else clearIssued();
          }
          notice.textContent = "已撤销邀请。";
          await loadPage(pages);
        });
      });
      actions.append(revoke);
    } else actions.textContent = "—";
    cell(row, "操作", actions).className = "row-actions";
  }
  el("empty").hidden = items.length > 0;
  el("empty").textContent = filters ? "没有符合条件的邀请。" : "暂无邀请。";
  el("pagination").hidden = pages.length === 1 && nextCursor == null;
  el("page-number").textContent = "第 " + pages.length + " 页";
}

async function loadPage(stack) {
  const before = stack.at(-1);
  const query = new URLSearchParams(filters);
  if (before != null) query.set("before", before);
  const [result, incoming, overview] = await Promise.all([
    api("invitations" + (query.size ? "?" + query : "")),
    applications ? api("applications") : null,
    api("overview").catch(() => null),
  ]);
  nextCursor = result.nextCursor;
  pages = stack;
  renderList(result.items);
  if (incoming) renderApplications(incoming.items);
  renderOverview(overview);
  password.value = "";
  el("loading").hidden = login.hidden = true;
  el("logout").hidden = dashboard.hidden = false;
}

function showIssued(items, remark) {
  clearIssued();
  issued = items;
  const single = items.length === 1;
  el("issued").hidden = false;
  el("issued-single").hidden = !single;
  el("issued-batch").hidden = single;
  el("issued-title").textContent = single ? (remark ? "已签发给 " + remark : "新邀请已签发") : `已签发 ${items.length} 份邀请`;
  if (single) {
    el("invite-link").value = items[0].invitation;
    el("invite-code").value = items[0].code;
  } else el("batch-links").value = items.map(item => item.invitation).join("\n");
}

el("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = password.value.trim();
  if (!value) return;
  void run(async () => {
    await api("login", { password: value });
    password.value = "";
    await loadPage([null]);
  });
});
el("logout").addEventListener("click", () => {
  void run(async () => {
    await api("logout", {});
    showLogin("已退出管理页面。");
  });
});
el("issue-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = label.value.trim();
  const profile = el("issue-profile").value || undefined;
  const count = el("issue-count").valueAsNumber;
  const limits = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, Number(value)]));
  const settings = { label: value, profile, count, limits };
  void run(async () => {
    const signature = JSON.stringify(settings);
    if (pendingIssue?.signature !== signature) pendingIssue = { signature, requestId: crypto.randomUUID() };
    const result = await api("invitations", { ...settings, requestId: pendingIssue.requestId });
    pendingIssue = null;
    label.value = "";
    el("issue-count").value = "1";
    showIssued(result.items ?? [result], value);
    notice.textContent = `已生成 ${issued.length} 份邀请。`;
    filter.reset(); filters = "";
    await loadPage([null]);
  });
});
filter.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = new URLSearchParams([...new FormData(filter)].filter(([, value]) => value.trim()));
  void run(async () => { filters = query.toString(); await loadPage([null]); });
});
el("cancel-adjust").addEventListener("click", () => adjustDialog.close());
adjustDialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
adjustDialog.addEventListener("close", () => { editing = null; });
el("adjust-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const target = editing;
  if (!target) return;
  const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, Number(value)]));
  const feedback = el("adjust-error");
  if (!Object.values(fields).some(value => value > 0)) { feedback.textContent = "请填写一项追加额度或延期天数。"; return; }
  feedback.textContent = "";
  void run(async () => {
    const signature = JSON.stringify(fields);
    if (target.pending?.signature !== signature) target.pending = { signature, requestId: crypto.randomUUID() };
    await api("invitations/" + encodeURIComponent(target.id) + "/adjust", { ...fields, requestId: target.pending.requestId });
    adjustDialog.close();
    notice.textContent = "已保存调整，原邀请仍可使用。";
    await loadPage([null]);
  }, feedback);
});
async function copyField(id, success) {
  const field = el(id);
  try { await navigator.clipboard.writeText(field.value); notice.textContent = success; }
  catch { field.focus(); field.select(); notice.textContent = "已选中内容，请使用浏览器的复制操作。"; }
}
el("copy-link").addEventListener("click", () => { void copyField("invite-link", "试用链接已复制。"); });
el("copy-code").addEventListener("click", () => { void copyField("invite-code", "邀请码已复制。"); });
el("copy-batch").addEventListener("click", () => { void copyField("batch-links", "已复制这批邀请链接。"); });
el("refresh").addEventListener("click", () => { void run(async () => { await loadPage([null]); notice.textContent = "列表已刷新。"; }); });
el("refresh-applications")?.addEventListener("click", () => {
  void run(async () => { await loadPage(pages); notice.textContent = "试用申请已刷新。"; });
});
el("previous").addEventListener("click", () => { if (pages.length > 1) void run(() => loadPage(pages.slice(0, -1))); });
el("next").addEventListener("click", () => { if (nextCursor != null) void run(() => loadPage([...pages, nextCursor])); });
window.addEventListener("pagehide", () => { showLogin(); password.value = ""; });
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
void run(async () => {
  try { await loadPage([null]); }
  catch (error) { showLogin(error.status === 401 ? "" : errorText(error)); }
});
