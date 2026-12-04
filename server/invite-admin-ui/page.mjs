// The owl of the main app (src/components/app/gloss-mark.tsx), coloured by the stylesheet.
const owl = `<svg class="owl" viewBox="0 0 32 32" aria-hidden="true">
  <path class="owl-blue" d="M3 3.5 L4.2 11.2 Q9.25 4.8 16 11.2"/>
  <path class="owl-orange" d="M29 3.5 L27.8 11.2 Q22.75 4.8 16 11.2"/>
  <path class="owl-blue owl-thick" d="M12.21 14.98 A4.6 4.6 0 1 0 13.85 18.5"/>
  <line class="owl-blue owl-thick" x1="10.45" y1="18.5" x2="13.85" y2="18.5"/>
  <circle class="owl-eye" cx="22.75" cy="18.5" r="5.85"/>
  <path class="owl-beak" d="M14.2 21.7 L17.8 21.7 L16 25.1 Z"/>
</svg>`;

const profileName = (issueProfile) => (issueProfile === "direct" ? "7 天试用 · 直连优先" : "7 天试用 · 默认");

function applicationsPanel() {
  return `<section id="panel-applications" class="panel" role="tabpanel" aria-labelledby="tab-applications" hidden>
        <div class="table-card">
          <table id="applications-table" aria-label="试用申请" hidden>
            <thead><tr><th scope="col">邮箱</th><th scope="col">地区</th><th scope="col">提交时间</th><th scope="col">状态</th><th scope="col" class="actions-head">操作</th></tr></thead>
            <tbody id="applications"></tbody>
          </table>
          <div id="applications-empty" class="empty-state" hidden>
            <p class="empty-title">还没有试用申请</p>
            <p class="hint">有人在试用页提交邮箱后会出现在这里。通过后，邀请会直接发到对方邮箱。</p>
          </div>
        </div>
      </section>`;
}

function limitFields(limits) {
  return `<label>听写（分钟）<input name="speechMinutes" type="number" inputmode="numeric" min="1" max="10000" value="${limits.speechMinutes ?? 120}" required></label>
              <label>普通问答（次）<input name="answers" type="number" inputmode="numeric" min="1" max="10000" value="${limits.answers ?? 60}" required></label>
              <label>深度问答（次）<input name="deepAnswers" type="number" inputmode="numeric" min="0" max="10000" value="${limits.deepAnswers ?? 10}" required></label>
              <label>联网查询（次）<input name="webSearches" type="number" inputmode="numeric" min="0" max="10000" value="${limits.webSearches ?? 20}" required></label>
              <label>总请求（次）<input name="requests" type="number" inputmode="numeric" min="1" max="${limits.requests ?? 6000}" value="${limits.requests ?? 6000}" required></label>`;
}

export function renderAdminPage({ mainlandEnabled = false, issueProfile, limits = {}, allowApplications = false } = {}) {
  const defaultProfile = issueProfile === "direct" ? "direct" : "default";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>邀请管理 · Gloss</title>
  <link rel="icon" href="/v1/admin/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/v1/admin/assets/styles.css">
  <script type="module" src="/v1/admin/assets/app.mjs"></script>
</head>
<body data-profile="${defaultProfile}" data-mainland="${mainlandEnabled}" data-applications="${allowApplications}">
  <header class="topbar">
    <div class="bar">
      <span class="brand">${owl}<span class="brand-name">Gloss</span></span>
      <span class="product">邀请管理</span>
      <span class="bar-end">
        <span id="updated" class="updated" aria-live="off" hidden></span>
        <button id="refresh" type="button" class="ghost" hidden><svg class="refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span class="refresh-text">刷新</span></button>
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
        <div class="metric">
          <p class="metric-label">进行中的邀请</p>
          <p class="metric-value" id="active-count">—</p>
          <p class="metric-note" id="issued-count"></p>
        </div>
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
        ${allowApplications ? `<button type="button" class="metric metric-link" id="applications-metric">
          <span class="metric-label">待审核申请</span>
          <span class="metric-value" id="pending-count">—</span>
          <span class="metric-note" id="pending-note"></span>
        </button>` : ""}
      </section>
      <details class="card" id="upstream-errors" hidden>
        <summary>最近的上游错误</summary>
        <p id="route-recovery" class="hint"></p>
        <div class="route-table-scroll"><table id="route-outcomes"><caption>本次网关启动以来</caption>
          <thead><tr><th>用途</th><th>首选失败</th><th>暂跳首选</th><th>备用成功</th><th>最终失败</th><th>输出截断</th><th>结束原因</th></tr></thead>
          <tbody id="route-outcome-list"></tbody>
        </table></div>
        <ol id="upstream-error-list" class="hint"></ol>
      </details>
      <div class="toolbar">
        ${allowApplications ? `<div class="tabs" role="tablist" aria-label="列表">
          <button type="button" role="tab" id="tab-invites" aria-selected="true" aria-controls="panel-invites">邀请</button>
          <button type="button" role="tab" id="tab-applications" aria-selected="false" aria-controls="panel-applications" tabindex="-1">试用申请<span id="applications-badge" class="badge" hidden></span></button>
        </div>` : `<h1 class="list-title">邀请</h1>`}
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
          <button type="submit" class="secondary">筛选</button>
          <button type="button" id="clear-filter" class="link" hidden>清除筛选</button>
        </form>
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
    </div>
  </main>

  <dialog id="issue-dialog" aria-labelledby="issue-title">
    <form id="issue-form" method="dialog" novalidate>
      <h2 id="issue-title">签发试用邀请</h2>
      <p class="hint">每人一份。首次激活后可用 7 天。</p>
      <div class="field-grid">
        <label class="span-2">试用档位<select id="issue-profile">
          <option value="">${profileName(issueProfile)}</option>
          ${mainlandEnabled ? '<option value="mainland">7 天试用 · 大陆</option>' : ""}
        </select></label>
        <label>签发份数<input id="issue-count" type="number" inputmode="numeric" min="1" max="20" value="1" required></label>
        <label class="span-3"><span>受邀者备注 <span class="muted">（选填）</span></span><input id="label" type="text" maxlength="80" autocomplete="off" placeholder="如：周一试用 · 小陈"></label>
      </div>
      <details class="trial-limits">
        <summary>试用额度</summary>
        <div class="limit-fields">
          ${limitFields(limits)}
        </div>
      </details>
      <p id="issue-error" class="inline-error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-close>取消</button>
        <button type="submit" class="primary" id="issue-submit">生成邀请</button>
      </div>
    </form>
    <div id="issued" class="issued" hidden>
      <h2 id="issued-title">新邀请已签发</h2>
      <p class="notice-line">链接和邀请码只显示这一次，关闭前请先复制。</p>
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
      <h2 id="adjust-title">调整邀请额度</h2>
      <p id="adjust-label" class="hint"></p>
      <div id="adjust-fields" class="limit-fields"></div>
      <p id="adjust-error" class="inline-error" role="alert"></p>
      <div class="dialog-actions">
        <button id="cancel-adjust" type="button" class="secondary" data-close>取消</button>
        <button type="submit" class="primary" id="adjust-submit">保存调整</button>
      </div>
    </form>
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
