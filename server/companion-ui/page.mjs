// Only static labels are rendered here. Meeting text is inserted with textContent.
export function renderCompanionPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="referrer" content="no-referrer">
  <title>Gloss · 手机副屏</title>
  <link rel="stylesheet" href="/companion-ui/styles.css">
  <script type="module" src="/companion-ui/app.mjs"></script>
</head>
<body>
  <header>
    <strong>Gloss</strong>
    <span id="status" role="status"></span>
    <button id="smaller" type="button">A−</button>
    <button id="larger" type="button">A+</button>
    <button id="language" type="button">EN</button>
  </header>
  <main id="main">
    <section id="pairing">
      <svg aria-hidden="true" viewBox="0 0 124 72" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="6" width="79" height="49" rx="6"/><path d="M43 56v9m-17 1h34M24 25h39m-39 9h25"/>
        <rect x="92" y="19" width="28" height="48" rx="5"/><path d="M103 61h6m-9-26h12m-12 8h7"/>
      </svg>
      <h1 id="pair-title"></h1>
      <p id="guide" role="status"></p>
      <form id="pair" autocomplete="off" hidden>
        <label for="device" data-en="Device name">设备名称</label>
        <input id="device" maxlength="32" required spellcheck="false">
        <button class="primary" data-en="Request connection">请求连接副屏</button>
      </form>
    </section>
    <article id="live" hidden>
      <p id="screen" hidden></p>
      <section id="answer">
        <div class="row">
          <h1><b>1</b><span data-en="What to say">可以这样说</span></h1>
          <button type="button" id="stop" data-en="Stop" hidden>停止生成</button>
        </div>
        <p id="reply" dir="auto"></p>
        <details id="steps">
          <summary><b>2</b><span data-en="Code and steps">代码与步骤</span></summary>
          <pre id="detail" dir="auto"></pre>
        </details>
        <section id="next">
          <h2><b>3</b><span data-en="Likely follow-ups">预测追问</span></h2>
          <div id="followups"></div>
        </section>
      </section>
      <section id="cue">
        <div class="row">
          <button id="previous" type="button" data-en="Back">上一页</button>
          <strong id="page"></strong>
          <button id="forward" type="button" data-en="Next">下一页</button>
        </div>
        <h2 id="cue-title" dir="auto"></h2>
        <p id="cue-text" dir="auto"></p>
      </section>
      <h2 id="captions-title" data-en="Live captions">实时字幕</h2>
      <div id="captions" tabindex="0" role="log" aria-labelledby="captions-title"></div>
    </article>
  </main>
  <footer hidden id="controls">
    <output id="feedback" aria-live="polite"></output>
    <div class="row">
      <button id="snap" type="button" class="primary">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M8 12h8"/>
        </svg>
        <span data-en="Capture and solve">抓屏解题</span>
      </button>
      <select id="mode">
        <option value="reply" data-en="Reply">帮我回答</option>
        <option value="explain" data-en="Explain">帮我解释</option>
      </select>
    </div>
    <form id="ask" class="row" autocomplete="off">
      <input id="question" maxlength="1000" required enterkeyhint="send" spellcheck="false" dir="auto">
      <button class="primary" data-en="Ask">提问</button>
    </form>
  </footer>
</body>
</html>`;
}
