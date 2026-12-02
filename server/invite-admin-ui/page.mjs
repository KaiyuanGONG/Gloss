function applicationsPanel(issueProfile, mainlandEnabled) {
  return `<section class="panel listing" aria-labelledby="applications-title">
    <header class="section-head"><h2 id="applications-title">试用申请</h2><button id="refresh-applications" type="button">刷新</button></header>
    <table aria-labelledby="applications-title" id="applications-table" hidden>
      <thead><tr><th scope="col">邮箱</th><th scope="col">地区</th><th scope="col">提交时间</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
      <tbody id="applications" data-issue-profile="${issueProfile === "direct" ? "direct" : "default"}" data-mainland="${mainlandEnabled}"></tbody>
    </table>
    <p id="applications-empty" class="empty">暂无申请。</p>
  </section>`;
}

export function renderAdminPage({ mainlandEnabled = false, issueProfile, limits = {}, allowApplications = false } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>邀请管理 · Gloss</title>
  <link rel="stylesheet" href="/v1/admin/assets/styles.css">
  <script type="module" src="/v1/admin/assets/app.mjs"></script>
</head>
<body>
  <header class="topbar"><div class="topbar-inner">
    <span class="brand">Gloss</span><span class="product">邀请管理</span>
    <button id="logout" type="button" class="quiet" hidden>退出登录</button>
  </div></header>
  <main>
    <noscript><p>请启用 JavaScript 后重新打开邀请管理。</p></noscript>
    <p id="loading" role="status">正在检查管理员登录状态…</p>
    <section id="login" class="login panel" aria-labelledby="login-title" hidden>
      <h1 id="login-title">管理员登录</h1>
      <form id="login-form" method="post" action="/v1/admin/api/login">
        <label for="password">管理员登录码</label>
        <input id="password" type="password" required autocomplete="one-time-code" spellcheck="false">
        <p class="hint">使用管理员电脑上的「打开邀请管理」获取登录码。登录码 10 分钟内有效，可使用一次。</p>
        <button type="submit" class="primary">登录</button>
      </form>
      <p class="status-text" id="login-status" role="status"></p>
    </section>
    <div id="dashboard" hidden>
      <section class="panel" aria-labelledby="overview-title">
        <h1 id="overview-title">邀请总览</h1>
        <dl class="overview-metrics">
          <div><dt>活跃邀请</dt><dd id="active-count">—</dd><small id="issued-count"></small></div>
          <div><dt>累计已记录费用</dt><dd id="total-cost">—</dd><small id="cost-detail"></small></div>
          <div><dt>OpenRouter Key 剩余额度</dt><dd id="router-cap">—</dd><small id="router-note"></small></div>
        </dl>
        <p id="payment-alerts" class="status-text payment-alert" role="status"></p>
      </section>
      <section class="panel issuance" aria-labelledby="create-title">
        <h2 id="create-title">签发试用邀请</h2>
        <p class="hint">每人一份，首次激活后可使用 7 天。</p>
        <form id="issue-form" method="post" action="/v1/admin/api/invitations">
          <div class="issue-fields">
            <label>试用档位<select id="issue-profile">
              <option value="">${issueProfile === "direct" ? "7 天试用 · 直连优先" : "7 天试用 · 默认"}</option>
              ${mainlandEnabled ? '<option value="mainland">7 天试用 · 大陆</option>' : ""}
            </select></label>
            <label>签发份数<input id="issue-count" type="number" min="1" max="20" value="1" required></label>
            <label>受邀者备注 <span class="muted">（选填）</span>
              <input id="label" type="text" maxlength="80" autocomplete="off" placeholder="如：周一试用 · 小陈"></label>
          </div>
          <details class="trial-limits">
            <summary>试用额度</summary>
            <div class="limit-fields">
              <label>听写分钟<input name="speechMinutes" type="number" min="1" max="10000" value="${limits.speechMinutes ?? 120}" required></label>
              <label>普通问答次数<input name="answers" type="number" min="1" max="10000" value="${limits.answers ?? 60}" required></label>
              <label>深度问答次数<input name="deepAnswers" type="number" min="0" max="10000" value="${limits.deepAnswers ?? 10}" required></label>
              <label>总请求次数<input name="requests" type="number" min="1" max="${limits.requests ?? 6000}" value="${limits.requests ?? 6000}" required></label>
            </div>
          </details>
          <button type="submit" class="primary">生成邀请</button>
        </form>
        <div id="issued" class="issued" hidden>
          <h2 id="issued-title">新邀请</h2>
          <p class="hint">请复制给受邀者。链接和邀请码仅在本次签发后显示。</p>
          <div id="issued-single">
            <label for="invite-link">邀请链接</label>
            <div class="copy-row"><input id="invite-link" type="text" readonly spellcheck="false"><button id="copy-link" type="button">复制链接</button></div>
            <label for="invite-code">邀请码</label>
            <div class="copy-row"><input id="invite-code" type="text" readonly spellcheck="false"><button id="copy-code" type="button">复制邀请码</button></div>
          </div>
          <div id="issued-batch" hidden>
            <label for="batch-links">邀请链接，每行一份</label>
            <textarea id="batch-links" rows="4" readonly spellcheck="false"></textarea>
            <button type="button" id="copy-batch">复制全部链接</button>
          </div>
        </div>
      </section>
      <p id="notice" role="status" class="status-text"></p>
      ${allowApplications ? applicationsPanel(issueProfile, mainlandEnabled) : ""}
      <section class="panel listing" aria-labelledby="history-title">
        <header class="section-head"><div>
          <h2 id="history-title">已签发邀请</h2><p id="timezone" class="hint"></p>
        </div><button id="refresh" type="button">刷新</button></header>
        <form id="history-filter" class="filter-fields">
          <label>搜索邀请<input type="search" name="q" placeholder="备注或编号" maxlength="80"></label>
          <label>档位<select name="profile" aria-label="档位"><option value="">所有档位</option><option value="direct">直连优先</option>
            <option value="mainland">大陆</option><option value="default">默认</option></select></label>
          <label>状态<select name="status" aria-label="状态"><option value="">所有状态</option><option value="active">已激活</option>
            <option value="pending">未激活</option><option value="expired">已到期</option><option value="revoked">已撤销</option></select></label>
          <button type="submit">筛选</button>
        </form>
        <table aria-labelledby="history-title">
          <thead><tr><th scope="col">备注 / 档位</th><th scope="col">状态</th><th scope="col">使用量与费用</th><th scope="col">签发时间</th><th scope="col">激活时间</th><th scope="col">到期时间</th><th scope="col">操作</th></tr></thead>
          <tbody id="history"></tbody>
        </table>
        <p id="empty" class="empty" hidden>暂无邀请。</p>
        <nav id="pagination" aria-label="邀请列表翻页" hidden><button id="previous" type="button">上一页</button>
          <span id="page-number"></span><button id="next" type="button">下一页</button></nav>
      </section>
      <dialog id="adjust-dialog" aria-labelledby="adjust-title">
        <h2 id="adjust-title">调整邀请额度</h2>
        <p id="adjust-label" class="hint"></p>
        <form id="adjust-form" method="post">
          <div id="adjust-fields" class="limit-fields"></div>
          <p id="adjust-error" class="status-text payment-alert" role="status"></p>
          <div class="dialog-actions"><button id="cancel-adjust" type="button">取消</button><button type="submit" class="primary">保存调整</button></div>
        </form>
      </dialog>
    </div>
  </main>
</body>
</html>`;
}
