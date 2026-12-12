// Deliberately render only the gateway's structured fields, never vendor bodies.
const day = 86_400_000;
export function records({ id, endpoint, render, api, el, t, when, fail, loaded, unavailable, prepare }) {
  const form = el(id + "-filters"), list = el(id + "-results"), more = el(id + "-more"), state = el(id + "-state");
  const advanced = form.querySelector(".advanced-filters");
  let generation = 0, cursor = null, lastRead = null, query = "";
  function clear(reset = true) {
    generation++;
    cursor = lastRead = null;
    more.hidden = true;
    list.replaceChildren();
    state.textContent = "";
    state.classList.remove("stale");
    query = "";
    if (reset) {
      for (const control of form.querySelectorAll("input,select")) {
        if (control.tagName === "SELECT") control.selectedIndex = 0;
        else control.value = "";
      }
      advanced.open = false;
    }
  }
  async function read(append = false, auto = false) {
    const params = new URLSearchParams([...new FormData(form)].filter(([, value]) => value.trim()));
    const period = params.get("period");
    if (prepare) prepare(params);
    const signature = params.toString();
    if (auto && query && query !== signature) return;
    if (query !== signature) clear(false);
    query = signature;
    if (auto && (more.disabled || list.children.length > 50)) return;
    if (period) params.set("since", String(period === "today" ? Math.floor(Date.now() / day) * day
      : Date.now() - (period === "hour" ? 3_600_000 : Number(period) * day)));
    params.delete("period");
    if (append && cursor != null) params.set("before", String(cursor));
    const ticket = ++generation;
    more.disabled = true;
    state.textContent = t("正在读取…", "Loading…");
    try {
      const result = await api(endpoint + (params.size ? "?" + params : ""));
      if (ticket !== generation) return;
      if (result?.available === false || !Array.isArray(result?.items)) throw new Error(t("暂时读不到记录", "Records are unavailable"));
      if (!append) list.replaceChildren();
      list.append(...result.items.map(render));
      cursor = result.nextCursor;
      more.hidden = cursor == null;
      lastRead = when(Date.now());
      state.classList.remove("stale");
      state.textContent = list.children.length ? t(`显示 ${list.children.length} 条 · 读取于 ${lastRead}`, `Showing ${list.children.length} · Loaded ${lastRead}`)
        : t("当前筛选范围内暂无记录。", "No records match these filters.");
      loaded?.(result);
    } catch (error) {
      if (ticket !== generation || fail(error)) return;
      state.classList.add("stale");
      state.textContent = t("记录暂时不可用，请重试。", "Records unavailable. Try again.") +
        (lastRead ? t(` 上次成功读取于 ${lastRead}`, ` Last successful read ${lastRead}`) : "");
      unavailable?.();
    } finally { if (ticket === generation) more.disabled = false; }
  }
  more.addEventListener("click", () => void read(true));
  form.addEventListener("submit", (event) => { event.preventDefault(); void read(); });
  form.addEventListener("change", (event) => { if (event.target.tagName === "SELECT") void read(); });
  form.addEventListener("reset", () => {
    advanced.open = false;
    queueMicrotask(() => { if (!el("dashboard").hidden) void read(); });
  });
  return { read, clear, form };
}

export function createDiagnostics(ui) {
  const { t, el, when, node, api, fail, selectTab, button, openDetails } = ui;
  const types = { upstream: t("上游服务", "Upstream"), gate: t("网关拦截", "Gateway"), mail: t("邮件投递", "Email") };
  const features = {
    session: t("建立听写连接", "Transcription session"), mail: t("邮件通知", "Mail notification"), legacy: t("旧版请求", "Legacy request"),
    stt: t("语音识别", "Transcription"), translate: t("翻译", "Translation"), answer: t("问答", "Answers"),
    deep: t("深度回答", "In-depth answers"), screen: t("读屏", "Vision"), minutes: t("纪要", "Minutes"),
    chat: t("对话", "Chat"), search: t("联网搜索", "Search"), realtime: t("实时听写", "Live transcription"),
    notes: t("笔记", "Notes"), checkpoint: t("阶段小结", "Checkpoints"), status: t("状态检查", "Status check"),
  };
  const causes = {
    model_unavailable: t("模型暂不可用", "Model unavailable"),
    provider_region_unavailable: t("服务不支持该地区", "Region unavailable"),
    provider_endpoint_unavailable: t("服务接口暂不可用", "Endpoint unavailable"),
    unsupported_parameter: t("模型参数不兼容", "Unsupported parameter"),
    concurrent_limit: t("并发已满", "Concurrency limit"), rate_limit: t("请求过于频繁", "Rate limit"),
    invite_inactive: t("邀请失效", "Inactive invitation"), primary_timeout: t("首选服务超时", "Primary timed out"),
    network_error: t("连接失败", "Connection failed"), empty: t("返回为空", "Empty response"),
    timeout: t("超时", "Timeout"), incomplete: t("输出中断", "Incomplete output"),
    upstream_limit: t("上游限速", "Upstream rate limit"), billing: t("上游计费异常", "Upstream billing problem"),
    access: t("服务授权受限", "Access restricted"), request_error: t("请求失败", "Request failed"),
    delivery_failed: t("投递失败", "Delivery failed"), disconnected: t("连接中断", "Disconnected"),
    length: t("达到输出上限", "Output limit"), context_window: t("超出上下文长度", "Context limit"),
    circuit_open: t("暂跳首选", "Primary skipped"), refusal: t("模型拒绝", "Model refusal"),
    stream_error: t("流内错误", "Streaming error"),
    INVITE_SPEECH_QUOTA_EXHAUSTED: t("听写额度用完", "Transcription allowance exhausted"),
    INVITE_ANSWER_QUOTA_EXHAUSTED: t("问答额度用完", "Answer allowance exhausted"),
    INVITE_DEEP_QUOTA_EXHAUSTED: t("深答额度用完", "In-depth allowance exhausted"),
    INVITE_SEARCH_QUOTA_EXHAUSTED: t("搜索额度用完", "Search allowance exhausted"),
    INVITE_QUOTA_EXHAUSTED: t("请求或预算用完", "Request or budget allowance exhausted"),
  };
  function advice(item) {
    if (item.outcome === "recovered") return t("请求最终成功，无需追加额度。", "The request succeeded. No allowance change is needed.");
    if (item.kind === "mail") return t("请在邮件中心核对收件人和投递结果。", "Check the recipient and delivery status in the email center.");
    if (item.kind === "gate" && /quota|inactive/i.test(item.reason)) return t("查看该邀请的有效期和剩余权益。", "Review the invitation expiry and allowances.");
    if (item.retryAfterSec > 0) return t(`服务建议等待 ${item.retryAfterSec} 秒再试。`, `The service suggests retrying after ${item.retryAfterSec}s.`);
    if (item.status === 429 || item.reason === "concurrent_limit") return t("请稍后重试，频繁发生时检查并发与频率限制。", "Retry later. Check concurrent requests and rate limits if repeated.");
    if ([401, 402, 403].includes(item.status)) return t("请核查服务授权、可用地区和余额。", "Check service authorization, regional availability and balance.");
    return t("核对上游状态与连接情况。", "Check the service and its connection.");
  }
  function eventNode(item, compact = false) {
    const row = node("article", "record");
    const header = node("div", "record-top");
    const ok = item.outcome === "recovered";
    const original = [item.provider, item.model, item.status || null].filter(Boolean).join(" · ");
    const reason = Object.hasOwn(causes, item.reason) ? causes[item.reason] : item.reason;
    const route = Object.hasOwn(features, item.route) ? features[item.route] : item.route;
    header.append(node("span", ok ? "chip chip-active" : "chip chip-failed", ok ? t("已恢复", "Recovered") : t("失败", "Failed")),
      node("strong", "", [route, reason || types[item.kind]].filter(Boolean).join(" · ")),
      node("span", "hint record-time", when(item.at) ?? "—"));
    row.append(header, node("p", "hint", [types[item.kind], original, item.requestId && t(`请求 ${item.requestId}`, `Request ${item.requestId}`),
      item.attempts > 1 && t(`尝试 ${item.attempts} 次`, `${item.attempts} attempts`)].filter(Boolean).join(" · ")));
    row.append(node("p", "record-advice", advice(item)));
    if (!compact && item.inviteId) row.append(button(t("查看邀请 ", "Invitation ") + item.inviteId, "link",
      (opener) => openDetails(item.inviteId, opener)));
    return row;
  }
  const metric = el("incidents-metric");
  const unavailable = () => {
    el("diagnostic-days").hidden = true;
    metric.classList.add("warn");
    el("incident-note").textContent = t("监控数据暂不可用", "Monitoring unavailable");
    el("incident-count").textContent = "—";
    el("diagnostic-summary").textContent = t("总览暂不可用。可单独查询已保存的异常记录。", "Overview unavailable. You can still search stored incidents.");
  };
  const history = records({ ...ui, id: "diagnostic", endpoint: "diagnostics", render: (item) => eventNode(item), unavailable });
  const recent = new Map();
  function update(data) {
    if (!data?.available || !data.hour || !data.today) return unavailable();
    const { hour, today } = data;
    el("diagnostic-day-list").replaceChildren(...(data.days ?? []).map(({ day, kind, outcome, requests }) =>
      node("p", "hint", [new Date(day).toISOString().slice(0, 10), types[kind],
        outcome === "failed" ? t("失败", "Failed") : t("已恢复", "Recovered"), requests].join(" · "))));
    el("diagnostic-days").hidden = !data.days?.length;
    recent.clear();
    for (const item of data.recent ?? []) if (item.inviteId && item.outcome === "failed" && !recent.has(item.inviteId)) recent.set(item.inviteId, item);
    metric.classList.toggle("warn", hour.failed > 0);
    el("incident-count").textContent = String(hour.failed);
    el("incident-note").textContent = hour.failed || hour.recovered ?
      t(`已恢复 ${hour.recovered} · 涉及 ${hour.affected} 份邀请`, `${hour.recovered} recovered · ${hour.affected} affected`) : t("暂无异常", "No incidents");
    el("diagnostic-summary").textContent = [
      t(`今天（UTC）失败 ${today.failed} · 已恢复 ${today.recovered} · 涉及 ${today.affected} 份邀请`, `Today (UTC) · ${today.failed} failed · ${today.recovered} recovered · ${today.affected} affected`),
      data.lastAt && t("最近一次 ", "Latest ") + when(data.lastAt),
      data.since && t("记录始于 ", "Recording since ") + when(data.since),
    ].filter(Boolean).join(" · ");
  }
  function open(inviteId = "", period = "") {
    history.form.reset();
    history.form.elements.inviteId.value = inviteId;
    history.form.querySelector(".advanced-filters").open = Boolean(inviteId);
    history.form.elements.period.value = period;
    selectTab("diagnostics", true, false);
    // The form's reset handler reads all fields in a microtask.
  }
  async function perInvite(id, target) {
    target.textContent = t("正在读取…", "Loading…");
    try {
      const data = await api("diagnostics?inviteId=" + encodeURIComponent(id) + "&limit=3");
      if (!target.isConnected) return;
      if (!data?.available) throw new Error();
      target.replaceChildren(...data.items.map((item) => eventNode(item, true)));
      if (!data.items.length) target.textContent = t("没有相关记录。", "No matching records.");
    } catch (error) {
      if (!fail(error)) target.textContent = t("暂时读不到异常记录。", "Incident history unavailable.");
    }
  }
  metric.addEventListener("click", () => open("", "hour"));
  el("diagnostic-reload").addEventListener("click", () => { void history.read(); ui.refresh(); });
  return { update, unavailable, recent, open, perInvite, read: history.read, clear() { history.clear(); recent.clear(); unavailable(); } };
}
