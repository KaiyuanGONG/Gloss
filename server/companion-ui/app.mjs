let pairCode = new URLSearchParams(location.hash.slice(1)).get("pair");
history.replaceState(null, "", "/");

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const labels = Array.from(document.querySelectorAll("[data-en]"), (el) => [el, el.textContent, el.dataset.en]);
const statuses = {
  ready: ["待连接", "Ready"],
  pending: ["等待确认", "Pending"],
  connecting: ["连接中", "Connecting"],
  live: ["已连接", "Live"],
  waiting: ["等待会议", "Waiting for meeting"],
  retry: ["重新连接中", "Reconnecting"],
  ended: ["未连接", "Offline"],
};
const messages = {
  sent: ["请求已发送", "Request sent"],
  busy: ["操作频繁，请稍后再试", "Too many requests. Try again shortly."],
  stale: ["会议内容已更新，请重新操作", "The meeting has changed. Please try again."],
  failed: ["操作未确认，请查看电脑端", "Action unconfirmed. Check your computer."],
};
const running = new Set(["streaming", "pending", "generating", "thinking"]);
const t = (zh, en) => lang === "en" ? en : zh;
let lang = navigator.language.startsWith("zh") ? "zh" : "en";
let manualLanguage = false;
let size = 1;
let sessionToken, snapshot, connection, wakeLock, feedbackTimer, message;
const lifetime = new AbortController();
const device = "Gloss-" + (1000 + crypto.getRandomValues(new Uint16Array(1))[0] % 9000);
$("device").value = device;

function translate() {
  root.lang = lang === "en" ? "en" : "zh-CN";
  document.title = t("Gloss · 手机副屏", "Gloss · Companion");
  for (const [el, zh, en] of labels) el.textContent = t(zh, en);
  $("language").textContent = t("EN", "中文");
  $("smaller").setAttribute("aria-label", t("缩小字号", "Decrease text size"));
  $("larger").setAttribute("aria-label", t("增大字号", "Increase text size"));
  $("mode").setAttribute("aria-label", t("回答方式", "Answer mode"));
  $("question").placeholder = t("输入问题", "Type your question");
  $("question").setAttribute("aria-label", $("question").placeholder);
  $("feedback").textContent = message ? t(...messages[message]) : "";
  showStatus(root.dataset.state);
  if (snapshot) render(snapshot, true);
}

function showStatus(state) {
  root.dataset.state = state;
  $("status").textContent = t(...statuses[state]);
  $("pair").hidden = state !== "ready";
  $("pairing").hidden = state === "live";
  $("controls").hidden = $("live").hidden = state !== "live";
  $("pair-title").textContent = state === "waiting"
    ? t("等待会议开始", "Waiting for the meeting")
    : t("连接手机副屏", "Connect your phone");
  if (state === "ready") {
    $("guide").textContent = t("请在电脑上核对设备名称并确认连接。", "Confirm the matching device name on your computer.");
  } else if (state === "pending") {
    $("guide").textContent = t("请在电脑上允许连接 ", "Approve this device on your computer — ") + $("device").value;
  } else if (state === "ended") {
    $("guide").textContent = t("请在电脑上生成新的二维码，再用手机扫码连接。", "Generate a new QR code on your computer and scan it to connect.");
  } else if (state === "waiting") {
    $("guide").textContent = t("已连接。电脑端开始会议后，字幕和回答会显示在这里。", "Connected. Captions and answers will appear when the meeting starts.");
  } else {
    $("guide").textContent = t("正在同步会议内容…", "Syncing with your computer…");
  }
}

function adjustSize(delta) {
  size = Math.max(0, Math.min(3, size + delta));
  root.dataset.size = size;
  $("smaller").disabled = size === 0;
  $("larger").disabled = size === 3;
}
$("smaller").onclick = () => adjustSize(-1);
$("larger").onclick = () => adjustSize(1);
$("language").onclick = () => {
  manualLanguage = true;
  lang = t("en", "zh");
  translate();
};

function renderCaptions(captions) {
  const box = $("captions");
  const follow = box.scrollHeight - box.clientHeight - box.scrollTop < 28;
  const lines = captions.map(({ speaker, en, zh }) => {
    const p = document.createElement("p");
    for (const [tag, text] of [["small", speaker], ["span", en], ["span", zh]]) {
      if (!text) continue;
      const line = document.createElement(tag);
      line.dir = "auto";
      line.textContent = text;
      p.append(line);
    }
    return p;
  });
  box.replaceChildren(...lines);
  if (!lines.length) box.textContent = t("等待字幕…", "Waiting for captions…");
  if (follow) box.scrollTop = box.scrollHeight;
}

function render(next, refresh = false) {
  const { answer, currentCue: cue, captions, screenTitle } = next;
  const prev = snapshot;
  snapshot = next;
  if (next.sessionEpoch !== prev?.sessionEpoch || answer?.id !== prev?.answer?.id) {
    $("steps").open = false;
    $("main").scrollTop = 0;
  }
  $("screen").hidden = !screenTitle;
  $("screen").textContent = screenTitle || "";
  $("stop").hidden = !answer?.id || !running.has(answer.status);
  $("reply").textContent = answer?.reply || (running.has(answer?.status)
    ? t("正在思考…", "Thinking…")
    : t("提问或抓屏后，回答会显示在这里。", "Ask a question or capture the screen to see a reply here."));
  $("steps").hidden = !answer?.detail;
  $("detail").textContent = answer?.detail || "";
  if (refresh || JSON.stringify(prev?.answer?.followups) !== JSON.stringify(answer?.followups)) {
    const prompts = (answer?.followups || []).map((question) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = question;
      button.onclick = () => {
        const answerId = snapshot?.answer?.id;
        act({ type: "ask", question, mode: "reply", ...(answerId && { answerId }) });
      };
      return button;
    });
    $("next").hidden = !prompts.length;
    $("followups").replaceChildren(...prompts);
  }
  $("cue").hidden = !cue;
  $("cue-title").hidden = !cue?.title;
  $("cue-title").textContent = cue?.title || "";
  $("cue-text").textContent = cue?.text || "";
  $("page").textContent = cue ? cue.index + " / " + cue.total : "";
  $("previous").disabled = !cue || cue.index <= 1;
  $("forward").disabled = !cue || cue.index >= cue.total;
  if (refresh || JSON.stringify(prev?.captions) !== JSON.stringify(captions)) renderCaptions(captions);
}

function clearMeeting() {
  snapshot = message = null;
  clearTimeout(feedbackTimer);
  $("question").value = "";
  $("steps").open = false;
  for (const id of ["feedback", "reply", "screen", "detail", "followups", "cue-title", "cue-text", "page", "captions"]) {
    $(id).replaceChildren();
  }
}

async function keepAwake() {
  if (!sessionToken || document.hidden || (wakeLock && !wakeLock.released)) return;
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
    if (!sessionToken) await wakeLock?.release();
  } catch { /* Power-saving mode or the browser may refuse a wake lock. */ }
}

function end() {
  pairCode = sessionToken = null;
  lifetime.abort();
  connection?.abort();
  wakeLock?.release().catch(() => {});
  clearMeeting();
  $("device").value = "";
  showStatus("ended");
}
window.addEventListener("pagehide", end);

const request = { credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function post(path, body, signal = lifetime.signal) {
  return fetch("/api/companion/" + path, {
    ...request, method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(path === "action" && { Authorization: "Bearer " + sessionToken }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
}

$("pair").onsubmit = async (event) => {
  event.preventDefault();
  if (!pairCode || root.dataset.state !== "ready") return;
  $("device").value = $("device").value.trim() || device;
  showStatus("pending");
  try {
    const response = await post("pair", { pairCode, deviceName: $("device").value });
    pairCode = null;
    if (response.status !== 202) return end();
    const { requestId, pollToken } = await response.json();
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline && !lifetime.signal.aborted) {
      await delay(1100);
      const poll = await post("poll", { requestId, pollToken });
      if (poll.status === 202) continue;
      if (poll.status !== 200) break;
      const approval = await poll.json();
      if (approval.status !== "approved" || !approval.sessionToken || lifetime.signal.aborted) break;
      sessionToken = approval.sessionToken;
      keepAwake();
      return connect();
    }
  } catch { /* The pairing request cannot be reused. */ }
  end();
};

// A fetch stream keeps the bearer out of URLs and lets us stop on 204/401.
// Each connection begins with a full snapshot, so no event log is required.
async function readStream(controller) {
  let timer;
  const renew = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 45000);
  };
  renew();
  try {
    const response = await fetch("/api/companion/stream", {
      ...request, headers: { Authorization: "Bearer " + sessionToken }, signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    if ([204, 401, 403].includes(response.status)) return end();
    if (!response.ok) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done || controller.signal.aborted) return;
      renew();
      buffer += value;
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const line = frame.split("\n").find((part) => part.startsWith("data:"));
        if (!line) continue;
        const next = JSON.parse(line.slice(5));
        if (snapshot?.sessionEpoch === next.sessionEpoch && next.revision <= snapshot.revision) continue;
        if (snapshot && snapshot.sessionEpoch !== next.sessionEpoch) clearMeeting();
        if (!manualLanguage && lang !== next.uiLang) {
          lang = next.uiLang;
          translate();
        }
        if (next.sessionEpoch === null) {
          clearMeeting();
          showStatus("waiting");
          continue;
        }
        if (root.dataset.state !== "live") showStatus("live");
        render(next);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

async function connect() {
  connection?.abort();
  showStatus("connecting");
  for (let attempt = 0; sessionToken; attempt++) {
    const current = connection = new AbortController();
    try { await readStream(current); } catch { /* Interrupted stream. */ }
    if (!sessionToken || current !== connection) return;
    current.abort();
    // Mobile OSes suspend sockets while the screen is locked or the tab is in
    // the background. Hold the bearer token and wait for `visibilitychange`
    // instead of burning retries in the background and kicking the user out.
    if (document.hidden) {
      showStatus("retry");
      return;
    }
    if (["live", "waiting"].includes(root.dataset.state)) attempt = 0;
    clearMeeting();
    if (attempt >= 4) return end();
    showStatus("retry");
    await delay(600 * 2 ** attempt);
    if (current !== connection || document.hidden) return;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && sessionToken) {
    keepAwake();
    clearMeeting();
    connect();
  }
});

async function act(action) {
  if (!snapshot || root.dataset.state !== "live" || !sessionToken) return false;
  const { sessionEpoch } = snapshot;
  const current = connection;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const actionId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  let status;
  try {
    const result = await post("action", { actionId, sessionEpoch, ...action }, current.signal);
    status = result.status;
  } catch { /* Never replay an action on a connection failure. */ }
  if (current !== connection || snapshot?.sessionEpoch !== sessionEpoch) return false;
  if (status === 401) return end();
  message = status === 200 ? "sent" : status === 429 ? "busy" : status === 409 ? "stale" : "failed";
  $("feedback").textContent = t(...messages[message]);
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    message = null;
    $("feedback").textContent = "";
  }, 2500);
  return status === 200;
}

$("previous").onclick = () => act({ type: "slide_step", delta: -1 });
$("forward").onclick = () => act({ type: "slide_step", delta: 1 });
$("snap").onclick = () => act({ type: "snap_solve" });
$("stop").onclick = () => act({ type: "stop_answer", answerId: snapshot?.answer?.id });
$("ask").onsubmit = async (event) => {
  event.preventDefault();
  const question = $("question").value.trim();
  if (!question) return;
  const ok = await act({ type: "ask", question, mode: $("mode").value });
  if (ok && $("question").value.trim() === question) $("question").value = "";
};

root.dataset.state = pairCode ? "ready" : "ended";
translate();
