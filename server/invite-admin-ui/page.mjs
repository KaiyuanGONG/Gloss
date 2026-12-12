import { DEFAULT_MAINLAND_BUDGET_CENTS, DEFAULT_TRIAL_LIMITS, MAX_TRIAL_LIMITS } from "../invite-store.mjs";
import { adjustmentMail, diagnosticsPanel, inviteDetails, mailPanel } from "./panels.mjs";

// The owl of the main app (src/components/app/gloss-mark.tsx), coloured by the stylesheet.
const owl = `<svg class="owl" viewBox="0 0 200 120" aria-hidden="true">
  <g fill="none" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14 18 L20.76 46.43 A46 46 0 0 1 100.0 62.58" stroke="var(--logo-blue)"/>
    <path d="M186 18 L179.24 46.43 A46 46 0 0 0 100.0 62.58" stroke="var(--logo-orange)"/>
    <path d="M77.41 52.22 A32 32 0 1 0 88.0 76.0" stroke="var(--logo-blue)"/>
    <line x1="65" y1="76" x2="88.0" y2="76" stroke="var(--logo-blue)"/>
    <circle cx="144" cy="76" r="32" fill="none" stroke="var(--logo-orange)"/>
  </g>
  <circle cx="144" cy="76" r="10" fill="var(--logo-orange)"/>
  <path d="M92 72 L108 72 L100 85 Z" fill="var(--fg)" stroke="var(--fg)" stroke-width="3" stroke-linejoin="round"/>
</svg>`;

const profileName = (issueProfile) => (issueProfile === "direct" ? "7 天试用 · 直连优先" : "7 天试用 · 默认");
const adminLanguage = "zh-CN";
const t = (zh, en) => adminLanguage === "zh-CN" ? zh : en;

function applicationsPanel() {
  return `<section id="panel-applications" class="panel" role="tabpanel" aria-labelledby="tab-applications" hidden>
        <div class="applications-tools">
          <button type="button" class="secondary" id="sync-mail-status">同步投递状态</button>
          <a class="external-link" href="https://resend.com/emails" target="_blank" rel="noreferrer">打开 Resend 发信记录 ↗</a>
        </div>
        <p id="mail-status-note" class="hint mail-status-note" role="status" hidden></p>
        <div class="table-card">
          <table id="applications-table" aria-label="试用申请" hidden>
            <thead><tr><th scope="col">邮箱</th><th scope="col">地区</th><th scope="col">提交时间</th><th scope="col">状态</th><th scope="col" class="actions-head">操作</th></tr></thead>
            <tbody id="applications"></tbody>
          </table>
          <div id="applications-empty" class="empty-state" hidden>
            <p class="empty-title" id="applications-empty-title">还没有试用申请</p>
            <p class="hint" id="applications-empty-hint"></p>
          </div>
        </div>
        <nav class="pagination" aria-label="试用申请翻页">
          <button type="button" class="secondary" id="applications-previous" hidden>上一页</button>
          <span id="applications-page" aria-live="polite"></span>
          <button type="button" class="secondary" id="applications-next" hidden>下一页</button>
        </nav>
      </section>`;
}

function limitFields(limits, maxRequests = MAX_TRIAL_LIMITS.requests) {
  const requestMax = Math.max(MAX_TRIAL_LIMITS.requests, maxRequests);
  return `<label>听写（分钟）<input name="speechMinutes" type="number" inputmode="numeric" min="1" max="${MAX_TRIAL_LIMITS.speechMinutes}" value="${limits.speechMinutes ?? DEFAULT_TRIAL_LIMITS.speechMinutes}" required></label>
              <label>普通问答（次）<input name="answers" type="number" inputmode="numeric" min="1" max="${MAX_TRIAL_LIMITS.answers}" value="${limits.answers ?? DEFAULT_TRIAL_LIMITS.answers}" required></label>
              <label>深度问答（次）<input name="deepAnswers" type="number" inputmode="numeric" min="0" max="${MAX_TRIAL_LIMITS.deepAnswers}" value="${limits.deepAnswers ?? DEFAULT_TRIAL_LIMITS.deepAnswers}" required></label>
              <label>联网查询（次）<input name="webSearches" type="number" inputmode="numeric" min="0" max="${MAX_TRIAL_LIMITS.webSearches}" value="${limits.webSearches ?? DEFAULT_TRIAL_LIMITS.webSearches}" required></label>
              <label>总请求（次）<input name="requests" type="number" inputmode="numeric" min="1" max="${requestMax}" value="${limits.requests ?? 6000}" required></label>`;
}

function applicationDialogs(limits, mainlandDefaults, maxRequests) {
  return `<dialog id="approval-dialog" aria-labelledby="approval-title">
    <form id="approval-form" method="dialog" novalidate>
      <h2 id="approval-title">定制试用邀请</h2>
      <p class="hint" id="approval-email"></p>
      <p class="hint application-dialog-note" id="approval-note" hidden></p>
      <label>受邀者备注<input id="approval-label" type="text" autocomplete="off"></label>
      <label>试用路线<select id="approval-profile"></select></label>
      <div class="limit-fields">
        ${limitFields(limits, maxRequests)}
        <label id="approval-budget-field" hidden>大陆预算（美分）<input name="budgetCents" type="number" inputmode="numeric" min="1" max="${MAX_TRIAL_LIMITS.budgetCents}" value="${mainlandDefaults.budgetCents ?? DEFAULT_MAINLAND_BUDGET_CENTS}" required disabled></label>
      </div>
      <div class="limits-footer"><button type="button" class="secondary" id="approval-save-defaults">保存为默认</button></div>
      <div id="approval-cost-estimate" class="cost-estimate" aria-live="polite" hidden></div>
      <p id="approval-error" class="inline-error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-close>取消</button>
        <button type="submit" class="primary" id="approval-submit">通过并发送</button>
      </div>
    </form>
  </dialog>`;
}

export function renderAdminPage({ mainlandEnabled = false, issueProfile, limits = {}, defaultLimits, maxRequests = MAX_TRIAL_LIMITS.requests, allowApplications = false, recoverableLinks = false } = {}) {
  const defaultProfile = issueProfile === "direct" ? "direct" : "default";
  const activeLimits = defaultLimits?.[defaultProfile] ?? { ...DEFAULT_TRIAL_LIMITS, requests: 6000, ...limits };
  const mainlandDefaults = defaultLimits?.mainland ?? { ...DEFAULT_TRIAL_LIMITS, requests: activeLimits.requests ?? 6000, ...limits, budgetCents: DEFAULT_MAINLAND_BUDGET_CENTS };
  return `<!doctype html>
<html lang="${adminLanguage}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>邀请管理 · Gloss</title>
  <link rel="icon" href="/v1/admin/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/v1/admin/assets/styles.css">
  <script type="module" src="/v1/admin/assets/app.mjs"></script>
</head>
<body data-profile="${defaultProfile}" data-mainland="${mainlandEnabled}" data-applications="${allowApplications}" data-recoverable-links="${recoverableLinks}">
  <header class="topbar">
    <div class="bar">
      <span class="brand">${owl}<span class="brand-name">Gloss</span></span>
      <span class="product">邀请管理</span>
      <span class="bar-end">
        <span id="updated" class="updated" aria-live="off" hidden></span>
        <button id="refresh" type="button" class="ghost" hidden><svg class="refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span class="refresh-text">刷新</span></button>
        <button id="theme-toggle" type="button" class="ghost theme-toggle" aria-label="切换到深色模式">
          <svg id="theme-sun" viewBox="0 0 24 24" aria-hidden="true" hidden><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>
          <svg id="theme-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.9 13.35A8.99 8.99 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z"/></svg>
        </button>
        <button id="logout" type="button" class="ghost" hidden>退出登录</button>
      </span>
    </div>
  </header>
  <div id="alert-banner" class="alert-banner" role="alert" hidden></div>
  <main>
    <noscript><p class="card noscript">请启用 JavaScript 后重新打开邀请管理。</p></noscript>
    <section id="loading" class="loading" aria-live="polite" aria-busy="true">
      <span class="spinner" aria-hidden="true"></span><span>正在检查管理员登录状态…</span>
    </section>
    <section id="failed" class="card failed" hidden>
      <p class="empty-title">管理服务暂时连不上</p>
      <p id="failed-detail" class="hint"></p>
      <button id="retry-load" type="button" class="primary">重试</button>
    </section>
    <section id="login" class="login card" aria-labelledby="login-title" hidden>
      ${owl.replace('class="owl"', 'class="owl owl-large"')}
      <h1 id="login-title">管理员登录</h1>
      <form id="login-form" method="post" action="/v1/admin/api/login" novalidate>
        <label for="password">管理员登录码</label>
        <input id="password" type="password" required autocomplete="one-time-code" spellcheck="false">
        <p class="hint">在管理员电脑上双击「打开邀请管理」会自动登录。手动登录时，登录码 10 分钟内有效，只能用一次。</p>
        <button type="submit" class="primary wide">登录</button>
      </form>
      <p class="status-text" id="login-status" role="status"></p>
    </section>
    <div id="dashboard" hidden>
      <section class="metrics" aria-label="总览">
        <button type="button" class="metric metric-link" id="active-metric">
          <span class="metric-label">${t("进行中", "Active")}<span class="metric-extra">${t("的邀请", " invitations")}</span></span>
          <span class="metric-value" id="active-count">—</span>
          <span class="metric-note" id="issued-count"></span>
        </button>
        ${allowApplications ? `<button type="button" class="metric metric-link" id="applications-metric">
          <span class="metric-label">${t("待审核", "Pending")}<span class="metric-extra">${t("申请", " applications")}</span></span>
          <span class="metric-value" id="pending-count">—</span>
          <span class="metric-note" id="pending-note"></span>
        </button>` : ""}
        <button type="button" class="metric metric-link" id="incidents-metric">
          <span class="metric-label">${t("近", "Past ")}<span class="metric-extra">${t("一小时", "hour ")}</span><span class="metric-short">1h</span>${t("失败", "failures")}</span>
          <span class="metric-value" id="incident-count">—</span>
          <span class="metric-note" id="incident-note"></span>
        </button>
        ${allowApplications ? `<button type="button" class="metric metric-link" id="mail-metric">
          <span class="metric-label">${t("投递问题", "Delivery issues")}</span>
          <span class="metric-value" id="mail-count">—</span>
          <span class="metric-note" id="mail-note"></span>
        </button>` : ""}
        <div class="metric">
          <p class="metric-label">已记录费用</p>
          <p class="metric-value" id="total-cost">—</p>
          <p class="metric-note" id="cost-detail"></p>
        </div>
        <div class="metric" id="router-metric">
          <p class="metric-label">OpenRouter Key 剩余</p>
          <p class="metric-value" id="router-cap">—</p>
          <p class="metric-note" id="router-note"></p>
        </div>
      </section>
      <button id="overview-toggle" type="button" class="link" aria-expanded="false">${t("展开总览", "Show overview")}</button>
      <div id="overview-warning" class="notice-line" role="status" hidden>
        <span id="overview-warning-text"></span>
        <button type="button" id="overview-retry" class="link">${t("重新读取总览", "Reload overview")}</button>
      </div>
      <details class="card" id="upstream-errors" hidden>
        <summary>最近的上游错误</summary>
        <p id="route-recovery" class="hint"></p>
        <div class="route-table-scroll"><table id="route-outcomes"><caption id="route-since">本次网关启动以来</caption>
          <thead><tr><th>用途</th><th>首选失败</th><th>暂跳首选</th><th>备用成功</th><th>最终失败</th><th>客户端取消</th><th>输出截断</th><th>结束原因</th></tr></thead>
          <tbody id="route-outcome-list"></tbody>
        </table></div>
        <ol id="upstream-error-list" class="hint"></ol>
      </details>
      <details class="card" id="gateway-rejections" hidden>
        <summary id="gateway-rejections-summary">网关限流与额度拦截</summary>
        <p id="gateway-rejections-since" class="hint"></p>
        <p id="gateway-rejections-totals" class="hint"></p>
        <ol id="gateway-rejection-list" class="hint"></ol>
      </details>
      <div class="toolbar">
        ${allowApplications ? `<div class="tabs" role="tablist" aria-label="列表">
          <button type="button" role="tab" id="tab-invites" aria-selected="true" aria-controls="panel-invites">邀请</button>
          <button type="button" role="tab" id="tab-applications" aria-selected="false" aria-controls="panel-applications" tabindex="-1">试用申请<span id="applications-badge" class="badge" hidden></span></button>
          <button type="button" role="tab" id="tab-diagnostics" aria-selected="false" aria-controls="panel-diagnostics" tabindex="-1">${t("服务异常", "Incidents")}</button>
          <button type="button" role="tab" id="tab-mail" aria-selected="false" aria-controls="panel-mail" tabindex="-1">${t("邮件中心", "Email center")}</button>
        </div>` : `<h1 class="list-title">邀请</h1><button type="button" id="toggle-diagnostics" class="link" aria-controls="panel-diagnostics" aria-expanded="false">${t("服务异常", "Incidents")}</button>`}
        <button id="open-issue" type="button" class="primary">签发邀请</button>
      </div>
      <section id="panel-invites" class="panel" ${allowApplications ? 'role="tabpanel" aria-labelledby="tab-invites"' : 'aria-label="邀请"'}>
        <form id="history-filter" class="filters" role="search">
          <label class="filter-search"><span class="sr-only">搜索邀请</span><input type="search" name="q" placeholder="搜索备注或编号" maxlength="80" autocomplete="off"></label>
          <label><span class="sr-only">档位</span><select name="profile" aria-label="档位">
            <option value="">所有档位</option><option value="direct">直连优先</option><option value="default">默认</option><option value="mainland">大陆</option>
          </select></label>
          <label><span class="sr-only">状态</span><select name="status" aria-label="状态">
            <option value="">所有状态</option><option value="active">进行中</option><option value="pending">未激活</option><option value="expired">已到期</option><option value="revoked">已撤销</option>
          </select></label>
          <label><span class="sr-only">${t("需处理", "Needs attention")}</span><select name="attention">
            <option value="">${t("全部提醒", "All notices")}</option>
            <option value="expiring">${t("即将到期", "Expiring soon")}</option>
            <option value="low">${t("额度不足", "Low allowance")}</option>
          </select></label>
          <button type="submit" class="secondary">筛选</button>
          <button type="button" id="clear-filter" class="link" hidden>清除筛选</button>
        </form>
        <div id="invite-batch" class="invite-batch" role="group" aria-label="${t("批量处理已撤销邀请", "Manage revoked invitations in bulk")}" hidden>
          <label class="invite-select-page">
            <input id="invite-select-page" class="invite-checkbox" type="checkbox">
            <span>${t("全选本页已撤销邀请", "Select all revoked invitations on this page")}</span>
          </label>
          <button type="button" id="invite-select-results" class="link" hidden>${t("全选筛选结果", "Select all filtered results")}</button>
          <span id="invite-selected-count" class="hint" role="status"></span>
          <button type="button" id="invite-clear-selection" class="link" disabled>${t("取消选择", "Clear selection")}</button>
          <button type="button" id="invite-delete-selected" class="secondary batch-delete" disabled>${t("批量删除", "Delete selected")}</button>
        </div>
        <div class="table-card">
          <table id="invites-table" aria-label="已签发邀请">
            <thead><tr><th scope="col">备注 / 档位</th><th scope="col">状态</th><th scope="col">用量</th><th scope="col">有效期</th><th scope="col" class="actions-head">操作</th></tr></thead>
            <tbody id="history"></tbody>
          </table>
          <div id="empty" class="empty-state" hidden>
            <p class="empty-title" id="empty-title">还没有邀请</p>
            <p class="hint" id="empty-hint">点右上角的「签发邀请」生成第一份。</p>
          </div>
        </div>
        <nav id="pagination" class="pagination" aria-label="邀请列表翻页" hidden>
          <button id="previous" type="button" class="secondary">上一页</button>
          <span id="page-number"></span>
          <button id="next" type="button" class="secondary">下一页</button>
        </nav>
        <p class="hint footnote"><span id="timezone"></span> 橙色标出的邀请 24 小时内到期，或某项额度已用掉八成以上。</p>
      </section>
      ${allowApplications ? applicationsPanel() : ""}
      ${diagnosticsPanel(t, allowApplications)}
      ${allowApplications ? mailPanel(t) : ""}
    </div>
  </main>

  <dialog id="issue-dialog" aria-labelledby="issue-title">
    <form id="issue-form" method="dialog" novalidate>
      <h2 id="issue-title">签发试用邀请</h2>
      <p class="hint">每人一份。首次激活后可用 7 天。</p>
      <div class="field-grid">
        <label class="span-2">${t("服务方案", "Service profile")}<select id="issue-profile">
          <option value="">${mainlandEnabled ? t("默认 · ", "Default · ") : ""}${profileName(issueProfile)}</option>
          ${mainlandEnabled ? '<option value="mainland">7 天试用 · 大陆</option>' : ""}
        </select></label>
        <label>签发份数<input id="issue-count" type="number" inputmode="numeric" min="1" max="20" value="1" required></label>
        <label class="span-3"><span>受邀者备注 <span class="muted">（选填）</span></span><input id="label" type="text" maxlength="80" autocomplete="off" placeholder="如：周一试用 · 小陈"></label>
      </div>
      <p class="hint" id="issue-routing"></p>
      <details class="trial-limits">
        <summary>试用额度</summary>
        <div class="limit-fields">
          ${limitFields(activeLimits, maxRequests)}
          <label id="issue-budget-field" hidden>大陆预算（美分）<input name="budgetCents" type="number" inputmode="numeric" min="1" max="${MAX_TRIAL_LIMITS.budgetCents}" value="${mainlandDefaults.budgetCents ?? DEFAULT_MAINLAND_BUDGET_CENTS}" required disabled></label>
        </div>
        <div class="limits-footer"><button type="button" class="secondary" id="issue-save-defaults">保存为默认</button></div>
      </details>
      <div id="issue-cost-estimate" class="cost-estimate" aria-live="polite" hidden></div>
      <p id="issue-error" class="inline-error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-close>取消</button>
        <button type="submit" class="primary" id="issue-submit">生成邀请</button>
      </div>
    </form>
    <div id="issued" class="issued" hidden>
      <h2 id="issued-title">新邀请已签发</h2>
      <p class="notice-line">${recoverableLinks ? "可现在复制链接或邀请码；之后也可在邀请列表「⋯」中重新复制。" : "链接和邀请码只显示这一次，关闭前请先复制。"}</p>
      <div id="issued-single">
        <label for="invite-link">邀请链接</label>
        <div class="copy-row"><input id="invite-link" type="text" readonly spellcheck="false"><button id="copy-link" type="button" class="secondary">复制链接</button></div>
        <label for="invite-code">邀请码</label>
        <div class="copy-row"><input id="invite-code" type="text" readonly spellcheck="false"><button id="copy-code" type="button" class="secondary">复制邀请码</button></div>
      </div>
      <div id="issued-batch" hidden>
        <label for="batch-links">邀请链接，每行一份</label>
        <textarea id="batch-links" rows="6" readonly spellcheck="false"></textarea>
        <div class="copy-row end"><button type="button" id="copy-batch" class="secondary">复制全部链接</button></div>
      </div>
      <div class="dialog-actions">
        <button type="button" class="secondary" id="issue-another">再签发一份</button>
        <button type="button" class="primary" id="issued-done">完成</button>
      </div>
    </div>
  </dialog>

  <dialog id="adjust-dialog" aria-labelledby="adjust-title">
    <form id="adjust-form" method="dialog" novalidate>
      <h2 id="adjust-title">调整备注与额度</h2>
      <p id="adjust-label" class="hint"></p>
      <label>受邀者备注<input id="adjust-remark" name="label" type="text" autocomplete="off"></label>
      <p id="adjust-pending-note" class="hint" hidden>首次激活起计 7 天，激活后可延期</p>
      <div id="adjust-fields" class="limit-fields"></div>
      <p class="hint adjustment-summary" id="adjust-summary" aria-live="polite"></p>
      ${allowApplications ? adjustmentMail(t) : ""}
      <p id="adjust-error" class="inline-error" role="alert"></p>
      <div class="dialog-actions">
        <button id="cancel-adjust" type="button" class="secondary" data-close>取消</button>
        <button type="submit" class="primary" id="adjust-submit">保存调整</button>
      </div>
    </form>
  </dialog>

  ${allowApplications ? applicationDialogs(activeLimits, mainlandDefaults, maxRequests) : ""}
  ${inviteDetails(t)}

  <dialog id="application-link-dialog" aria-labelledby="application-link-title">
    <h2 id="application-link-title">试用邀请链接</h2>
    <div class="copy-row">
      <input id="application-link" aria-labelledby="application-link-title" type="text" readonly spellcheck="false">
      <button type="button" id="copy-application-link" class="secondary">复制链接</button>
    </div>
    <div class="dialog-actions"><button type="button" class="primary" data-close>完成</button></div>
  </dialog>

  <dialog id="models-dialog" aria-labelledby="models-title">
    <h2 id="models-title">模型配置</h2>
    <p id="models-label" class="hint"></p>
    <dl id="models-list" class="models-list"></dl>
    <div class="dialog-actions"><button type="button" class="primary" data-close>好</button></div>
  </dialog>

  <dialog id="confirm-dialog" class="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-message">
    <h2 id="confirm-title"></h2>
    <p id="confirm-message"></p>
    <div class="dialog-actions">
      <button type="button" class="secondary" id="confirm-cancel">取消</button>
      <button type="button" class="danger-button" id="confirm-ok">确定</button>
    </div>
  </dialog>

  <div id="menu" class="menu" role="menu" hidden></div>
  <div id="toasts" class="toasts" aria-live="polite" popover="manual"></div>
</body>
</html>`;
}
