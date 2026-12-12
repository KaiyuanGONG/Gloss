const assets = "/invite-assets";
const repository = "https://github.com/KaiyuanGONG/Gloss";
const githubInstaller = repository + "/releases/latest/download/Gloss.Setup.1.2.0.exe";
const githubPortable = repository + "/releases/latest/download/Gloss-1.2.0-portable.exe";

const icons = {
  theme: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42"/>',
  moon: '<path d="M20.9 13.35A9 9 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z"/>',
  web: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18m-14-2.2h.01m3 0h.01m3 0h.01"/>',
  windows: '<path d="M3.5 5.5 20.5 3v18l-17-2.5Zm0 6.5h17M11 4.4v15.2"/>',
  local: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  mac: '<rect x="4" y="4.5" width="16" height="12" rx="1.8"/><path d="M2.5 20h19"/>',
  check: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.4 2.4 4.5-4.8"/>',
};

function icon(name, attributes = "") {
  return `<svg ${attributes} aria-hidden="true" focusable="false" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

const escape = (text) => String(text).replace(/[&<>"]/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
})[char]);

// The Chinese copy renders before JavaScript, and each translated element keeps its attributes.
function label(tag, zh, en, attributes = "") {
  return `<${tag}${attributes ? " " + attributes : ""} data-en="${escape(en)}">${escape(zh)}</${tag}>`;
}

function card(id, iconName, heading, content, featured = false) {
  return `<section class="entry-card${featured ? " featured" : ""}" aria-labelledby="${id}-title">
    <div class="card-icon">${icon(iconName)}</div>
    ${label("h2", ...heading, `id="${id}-title"`)}
    ${content}
  </section>`;
}

function renderApplicationForm({ douyin, xiaohongshu } = {}) {
  const socials = [douyin, xiaohongshu].filter(Boolean).join(" · ");
  const watchHint = socials
    ? `<p class="hint">${label("span", "等待审核期间可先看实机演示：", "Watch quick demos while waiting: ")}${socials}</p>`
    : "";
  return `<details id="apply-trial" class="application">
  ${label("summary", "还没有邀请？免费申请 7 天体验", "No invitation yet? Apply for 7 days of free access")}
  <form id="apply-form" method="post" action="/v1/invites/apply">
    <div>
      ${label("label", "邮箱", "Email", 'for="apply-email"')}
      <input id="apply-email" type="email" name="email" autocomplete="email" maxlength="254" required>
    </div>
    <div>
      ${label("label", "使用地区", "Region of use", 'for="apply-region"')}
      <select id="apply-region" name="region" required>
        ${label("option", "请选择", "Select a region", 'value="" selected disabled')}
        ${label("option", "中国大陆", "Mainland China", 'value="mainland"')}
        ${label("option", "其他地区", "Other regions", 'value="other"')}
      </select>
    </div>
    ${label("button", "提交申请", "Submit application", 'type="submit" class="button secondary"')}
    ${label("a", "申请隐私说明", "Trial application privacy notice", 'id="apply-privacy" class="text-link" href="https://meetgloss.com/privacy" target="_blank" rel="noreferrer"')}
  </form>
  <p id="apply-status" class="feedback" role="status"></p>
  ${watchHint}
</details>`;
}

export function renderInvitePage({
  downloadFormat,
  webappUrl,
  allowApplications = false,
  showGitHub = false,
  douyinUrl,
  xiaohongshuUrl,
  contactEmail = "trial@meetgloss.com",
} = {}) {
  const webAction = webappUrl
    ? label("a", "打开在线网页版", "Open Web App", `id="open-webapp" class="button primary" href="${escape(webappUrl)}" rel="noreferrer"`)
    : label("p", "在线网页版入口暂未开放。", "The Web App link is currently unavailable.", 'class="hint"');
  const downloadButton = downloadFormat === "exe"
    ? ["下载 Windows 桌面版（.exe）", "Download Windows Desktop App (.exe)"]
    : ["下载 Windows 桌面版（.zip）", "Download Windows Desktop App (.zip)"];
  const publicDownload = downloadFormat && showGitHub
    ? label("a", "下载 Windows 安装版（.exe）", "Download Windows Installer (.exe)", `id="download-public" class="button primary" href="${githubInstaller}" rel="noreferrer"`) +
      label("a", "下载免安装便携版", "Download Portable (.exe)", `id="download-portable" class="button secondary" href="${githubPortable}" rel="noreferrer"`)
    : "";
  const download = downloadFormat ? `<form id="download" method="post" action="/v1/download/windows"${showGitHub ? " hidden" : ""}>
    <input type="hidden" name="code" autocomplete="off">
    ${label("button", ...downloadButton, 'type="submit" class="button primary" disabled')}
  </form>` : label("p", "Windows 安装包暂不可下载。", "The Windows installer is currently unavailable.", 'class="hint"');
  const smartScreen = downloadFormat
    ? label("p",
      "Windows x64 体验包尚未签名。若 SmartScreen 拦截，确认来源后可选「更多信息 → 仍要运行」。",
      "This Windows x64 build is unsigned. If SmartScreen appears, verify the source, then choose More info → Run anyway.",
      'class="hint"')
    : "";

  const contact = contactEmail
    ? `<a href="mailto:${encodeURIComponent(contactEmail).replace("%40", "@")}">${escape(contactEmail)}</a>` : "";
  const douyin = douyinUrl
    ? label("a", "抖音 · 演示视频", "Douyin · Demo videos", `href="${escape(douyinUrl)}" rel="noreferrer"`) : "";
  const xiaohongshu = xiaohongshuUrl
    ? label("a", "小红书 · 使用指南", "Xiaohongshu · Guides", `href="${escape(xiaohongshuUrl)}" rel="noreferrer"`) : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>开始使用 Gloss</title>
  <link rel="icon" href="${assets}/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${assets}/styles.css">
  <script type="module" src="${assets}/app.mjs"></script>
</head>
<body>
  <header class="topbar"><div class="shell topbar-inner">
    <div class="brand"><img src="${assets}/favicon.svg" width="32" height="32" alt="">Gloss</div>
    <div class="preferences">
      <button type="button" class="preference theme-toggle" id="theme-toggle" aria-label="切换到深色模式">
        ${icon("theme", 'class="sun-icon"')}${icon("moon", 'class="moon-icon"')}
      </button>
      <button type="button" class="preference language-toggle" id="language-toggle" aria-label="Switch to English">
        <span lang="en" aria-hidden="true">EN</span><span class="divider" aria-hidden="true">/</span><span lang="zh-CN" aria-hidden="true">中文</span>
      </button>
    </div>
  </div></header>
  <main class="shell">
    <header class="intro">
      ${label("h1", "开始使用 Gloss", "Get started with Gloss")}
      ${label("p",
        "不用先注册 API Key，打开就能试 7 天。同一份邀请可在在线网页版和 Windows 桌面版通用，从首次激活起计时。用顺手后，也可以随时换用自己的 API Key。",
        "Try Gloss for 7 days without setting up an API Key. The same invitation works in the Web App and on Windows, and your 7 days start with the first activation. You can switch to your own API Key whenever you like.")}
    </header>
    <noscript><p class="feedback">请启用 JavaScript 以使用邀请码。 Enable JavaScript to use your invitation.</p></noscript>
    <div class="invitation">
      <div id="invite-ready" class="invite-ready" hidden>
        <div>${icon("check")}${label("strong", "邀请码已就绪", "Invitation code ready")}</div>
        ${label("button", "更换邀请码", "Change invitation code", 'id="change-invite" type="button" class="text-button"')}
      </div>
      <div id="manual-invite">
        ${label("label", "邀请码或邀请链接", "Invitation code or link", 'for="invite-input"')}
        <input type="text" id="invite-input" autocomplete="off" autocapitalize="none" spellcheck="false"
          maxlength="2048" placeholder="粘贴邀请码或完整邀请链接" aria-describedby="entry-status">
        <p id="entry-status" class="feedback" role="status"></p>
      </div>
      ${allowApplications ? renderApplicationForm({ douyin, xiaohongshu }) : ""}
    </div>
    <div class="entry-choices">
      ${card("web", "web", ["在线网页版（PWA）", "Web App (PWA)"], `
        ${label("p",
          "手机与电脑浏览器打开即用，也可添加到主屏幕。支持五种场景模式、只标难词、上传课件或简历提取术语、上传讲稿提词、手机拍照读白板，以及浏览器本地会议库。",
          "Use Gloss on your phone or computer without installing anything, or add it to your home screen. Get all five modes, difficult-word glosses, terminology from uploaded materials, speaker cues from your script, whiteboard photos, and a meeting library stored in your browser.")}
        <div class="actions">${webAction}</div>`, true)}
      ${card("windows", "windows", ["Windows 桌面版", "Windows Desktop App"], `
        ${label("p",
          "包含全部功能，还能收录任意软件的电脑声音（系统音频），并使用全局快捷键和 Windows 原生文字识别。",
          "Includes all features, plus system audio from any app, global shortcuts, and native Windows OCR.")}
        <p>${label("strong", "共享屏幕防入画。", "Screen share exclusion.")}
          ${label("span", "在 Windows 10 2004 及以上版本，支持捕获保护的共享方式可排除主窗口与悬浮窗。",
            "On Windows 10 version 2004 or later, capture protection can exclude the main window and floating window in supported screen-sharing setups.")}</p>
        <div class="actions">
          ${publicDownload}
          ${download}
          ${label("button", "复制邀请链接", "Copy invitation link", `id="copy" type="button" class="button secondary"${downloadFormat && showGitHub ? " hidden" : ""} disabled`)}
        </div>
        <input id="copy-fallback" aria-label="完整邀请链接" readonly hidden>
        <p id="copy-status" class="feedback" role="status"></p>
        ${label("p",
          "在首次启动的第 2 步，或在「设置 → AI 服务 → 添加服务 → 使用邀请码」中粘贴邀请链接。",
          "Paste your invitation link at step 2 of setup or under Settings → AI Services → Add Service → Use an invitation code.",
          'class="hint"')}
        ${smartScreen}`, true)}
      ${card("local", "local", showGitHub ? ["开源本机版", "Open-Source Local Build"] : ["本机自部署版", "Local Self-Hosted Build"], `
        ${label("p",
          "在 Windows、macOS 或 Linux 本机运行 Node.js 服务，会议记录可存为本机磁盘上的 Markdown。配置相应的本机模型后可离线使用。",
          "Run a Node.js service on Windows, macOS, or Linux, save your meetings as Markdown on disk, and configure compatible local models for offline use.")}
        <div class="actions">${showGitHub
          ? label("a", "查看 GitHub 仓库", "View GitHub repository", `class="text-link" href="${repository}" rel="noreferrer"`)
          : label("p", "源码公开筹备中。", "Public source release is in preparation.", 'class="hint"')}</div>`)}
      ${card("macos", "mac", ["macOS 桌面版 · 规划中", "macOS Desktop App · Planned"], `
        ${label("p",
          "原生系统音频与公证安装包在规划中。目前在 Mac 上可以使用在线网页版或本机版。",
          "Native system audio and a notarized installer are planned. On your Mac, you can already use the Web App or the local build.")}`)}
    </div>
  </main>
  <footer class="shell footer">
    <span>Gloss</span>
    <div class="footer-links">
      ${douyin}
      ${xiaohongshu}
      ${showGitHub ? `<a href="${repository}" rel="noreferrer">GitHub</a>` : ""}
      ${contact}
    </div>
  </footer>
</body>
</html>`;
}
