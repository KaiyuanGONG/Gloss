// The small owl is the same mark used by the desktop meeting header.
const brand = `<span class="brand">
  <svg aria-hidden="true" focusable="false" width="36" height="36" viewBox="0 0 32 32">
    <g fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 3.5 L4.2 11.2 Q9.25 4.8 16 11.2" stroke="var(--logo-blue)" stroke-width="2.2"/>
      <path d="M29 3.5 L27.8 11.2 Q22.75 4.8 16 11.2" stroke="var(--logo-orange)" stroke-width="2.2"/>
      <path d="M12.21 14.98 A4.6 4.6 0 1 0 13.85 18.5 M10.45 18.5 H13.85" stroke="var(--logo-blue)" stroke-width="2.5"/>
      <circle cx="22.75" cy="18.5" r="5.85" fill="var(--logo-orange)"/>
      <path d="M14.2 21.7 L17.8 21.7 L16 25.1 Z" fill="currentColor" stroke="currentColor" stroke-width="1.2"/>
    </g>
  </svg>Gloss</span>`;

const windowsDownload = `<form id="download" method="post" action="/v1/download/windows">
  <input type="hidden" name="code" autocomplete="off">
  <button type="submit" class="choice-action" disabled>下载 Windows 版</button>
</form>`;

const trialApplication = `<details id="apply-trial">
  <summary>申请试用</summary>
  <form id="apply-form" method="post" action="/v1/invites/apply">
    <div><label for="apply-email">邮箱</label>
      <input id="apply-email" type="email" autocomplete="email" maxlength="254" required></div>
    <div><label for="apply-region">使用地区</label>
      <select id="apply-region" required>
        <option value="" selected disabled>请选择</option>
        <option value="mainland">中国大陆</option>
        <option value="other">其他地区</option>
      </select></div>
    <button type="submit">提交申请</button>
  </form>
  <p id="apply-status" class="status-text" role="status"></p>
</details>`;

const escapeHtml = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderInvitePage(offerDownload, providerLabel = "OpenRouter", webappUrl, allowApplications = false) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="renderer" content="webkit">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#141416" media="(prefers-color-scheme: dark)">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Gloss">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <title>Gloss · 会议邀请</title>
  <link rel="manifest" href="/v1/manifest.webmanifest">
  <link rel="icon" href="/v1/web/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/v1/web/apple-touch-icon.png">
  <link rel="stylesheet" href="/v1/web/styles.css">
  <script type="module" src="/v1/web/app.mjs"></script>
</head>
<body>
  <header class="topbar"><div class="topbar-inner">${brand}</div></header>
  <main>
    <noscript><p class="notice">请启用浏览器的 JavaScript，再打开此邀请链接。</p></noscript>
    <p id="network-status" class="notice" role="status" hidden></p>
    <section id="welcome" aria-labelledby="welcome-title">
      <header class="intro">
        <h1 id="welcome-title">选择参会方式</h1>
        <p>同一张码可用于快速试用和完整版。首次激活起共用 7 天有效期和试用额度。</p>
      </header>
      <div id="manual-invite">
        <label for="invite-input">邀请码</label>
        <input type="text" id="invite-input" autocomplete="off" autocapitalize="none" spellcheck="false"
          maxlength="2048" placeholder="粘贴邀请码或完整邀请链接" aria-describedby="entry-status">
      </div>
      <p id="entry-status" class="status-text" role="status"></p>
      ${allowApplications ? trialApplication : ""}
      <div class="entry-choices">
        <section class="entry-card" aria-labelledby="web-title">
          <h2 id="web-title">快速试用</h2>
          <p class="choice-description">用这台设备的麦克风听同一房间里的发言，查看实时字幕和翻译。</p>
          <label for="spoken-language">会议语言</label>
          <select id="spoken-language"><option value="auto">自动识别</option><option value="en-fr">英语＋法语</option></select>
          <label for="target">字幕翻译</label>
          <select id="target">
            <option value="zh" selected>翻译成中文</option>
            <option value="en">翻译成英文</option>
            <option value="off">只显示原文</option>
          </select>
          <button type="button" class="primary choice-action" disabled id="start">开始会议</button>
          <p class="hint">允许麦克风后会在此浏览器激活。音频、照片及翻译、问答所需文字经邀请方网关发送至 ${escapeHtml(providerLabel)}。</p>
        </section>
        <section class="entry-card" aria-labelledby="windows-title">
          <h2 id="windows-title">使用完整版</h2>
          <p class="choice-description">试用完整会议功能。Windows 版可收听电脑音频，并在浮窗显示字幕和回答。</p>
          ${webappUrl ? `<a class="choice-action" href="${escapeHtml(webappUrl)}" rel="noreferrer">打开完整 WebApp</a>` : '<button type="button" class="choice-action" disabled>打开完整 WebApp · 待开放</button>'}
          ${offerDownload ? windowsDownload : '<p class="hint">请向邀请方索取 Windows 客户端。</p>'}
          ${offerDownload ? '<p class="hint">适用于 Windows x64。下载后解压 ZIP，运行 Gloss.exe（试用包未签名）。</p>' : ''}
          <p class="hint">在完整版「设置 → AI 服务 → 使用邀请码」粘贴同一条邀请链接。</p>
          <a class="setup-link" href="https://github.com/KaiyuanGONG/Gloss" rel="noreferrer">GitHub 上的 WebApp 部署说明</a>
          <button type="button" class="copy-link" id="copy" hidden>复制邀请链接</button>
          <input id="copy-fallback" aria-label="完整邀请链接" readonly hidden>
          <p id="copy-status" class="hint" role="status"></p>
        </section>
      </div>
    </section>
    <section id="meeting" aria-labelledby="meeting-title" hidden>
      <div class="session-header">
        <div><h1 id="meeting-title">线下会议</h1><p id="state" class="status-text" role="status"></p></div>
        <div class="actions">
          <button type="button" id="photo-btn" class="photo-btn" hidden aria-describedby="photo-hint">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M4 8h3l1.6-2.4h6.8L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.6"/></svg>拍照
          </button>
          <button type="button" id="pause-btn" hidden>暂停麦克风</button>
          <button type="button" id="stop">结束会议</button>
          <button type="button" id="export" class="primary" hidden>导出记录</button>
          <button type="button" id="again" hidden>再开一场</button>
        </div>
        <input type="file" id="photo-input" accept="image/*" capture="environment" hidden>
        <p id="photo-hint" class="sr-only">拍下幻灯片、白板或文件，识别出的标题和要点按拍摄时间插进字幕。</p>
      </div>
      <div class="meeting-grid">
        <section class="panel" aria-labelledby="transcript-title">
          <div class="transcript-heading">
            <h2 id="transcript-title">会议字幕</h2>
            <button type="button" id="latest-btn" aria-controls="rows" hidden>回到最新</button>
          </div>
          <p id="record-hint" class="hint">会议记录保留在本页，结束后可导出。</p>
          <p id="service-note" class="status-text" role="status"></p>
          <div id="rows" class="transcript" tabindex="0" role="region" aria-labelledby="transcript-title"></div>
        </section>
        <section class="panel" aria-labelledby="qa-title">
          <h2 id="qa-title">会议问答</h2>
          <form id="ask-form">
            <label class="sr-only" for="question">关于本场会议的问题</label>
            <input id="question" type="text" placeholder="针对本场会议提问…" required autocomplete="off">
            <button type="submit">提问</button>
          </form>
          <div id="answer"></div>
        </section>
      </div>
      <details class="trial-info">
        <summary>试用模型与额度</summary>
        <p id="trial-models" class="hint"></p>
        <p id="trial-quota" class="hint"></p>
      </details>
    </section>
  </main>
</body>
</html>`;
}
