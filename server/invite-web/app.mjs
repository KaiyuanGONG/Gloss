import { prepareMicrophone } from "./capture.mjs";
import { redeemInBrowser } from "./identity.mjs";
import { createMeeting } from "./meeting.mjs";
import { preparePhoto } from "./photo.mjs";

const el = (id) => document.getElementById(id);
const valid = (code) => /^glinv_[a-f0-9]{32}$/.test(code);
const fragmentCode = (hash) => new URLSearchParams(hash.slice(1)).get("invite") || "";
const codeInput = el("invite-input");
const webappLink = el("open-webapp");
const webappUrl = webappLink?.href;
const inviteLink = (code) => new URL("/v1#invite=" + code, location.origin).href;
function inviteCode() {
  if (el("manual-invite").hidden) return fragmentCode(location.hash);
  const value = codeInput.value.trim();
  if (valid(value)) return value;
  try {
    const url = new URL(value);
    if (url.origin === location.origin && !url.username && !url.password && !url.search && /^\/(?:v1\/?)?$/.test(url.pathname))
      return fragmentCode(url.hash);
  } catch { /* A partially typed code or link is not ready to use. */ }
  return "";
}
const entry = el("entry-status"), state = el("state");
const recordHint = el("record-hint");
const activeRecordHint = recordHint.textContent;
const draftDownload = document.createElement("small");
draftDownload.className = "status-text";
draftDownload.hidden = true;
state.after(draftDownload);
globalThis.addEventListener("gloss-live-preview-progress", ({ detail }) => {
  const { phase: progress, percent } = detail;
  draftDownload.textContent = progress === "loading" ? "正在载入英语即时草稿模型…"
    : progress === "preparing" ? "正在准备英语即时草稿模型 " + percent + "%"
    : progress === "downloading" ? "正在下载英语即时草稿模型 " + percent + "%"
    : progress === "unavailable" ? "英语即时草稿暂不可用，正式听写继续。" : "";
  draftDownload.hidden = !draftDownload.textContent || phase !== "active" || micState !== "listening";
});
const application = el("apply-trial");
const list = el("rows"), latestButton = el("latest-btn"), pauseButton = el("pause-btn");
let capture, meeting, rows = [], questions = [], expiryTimer, thumbs = [];
const meetingDraftKey = "gloss-trial-meeting-draft-v1";
const meetingDraftTextLimit = 128 * 1024;
let meetingDraft, recoveredDraft;
function showTrialQuota(usage) {
  const parts = [];
  if (Number.isFinite(usage?.speechMs)) parts.push("听写剩余 " + Math.floor(usage.speechMs / 60_000) + " 分钟");
  if (Number.isFinite(usage?.answers)) parts.push("问答剩余 " + usage.answers + " 次");
  if (Number.isFinite(usage?.requests)) parts.push("总请求剩余 " + usage.requests + " 次");
  el("trial-quota").textContent = parts.join(" · ");
}

function showTrialDeadline(flow, token, expiry, models) {
  const expiration = Date.parse(expiry);
  el("trial-models").textContent = ["到期 " + new Date(expiration).toLocaleString(), ...models].join("\n");
  expiryTimer = setTimeout(async () => {
    if (phase !== "active" || flow !== meeting) return;
    if (Date.now() < expiration) return showTrialDeadline(flow, token, expiry, models);
    let updated;
    try {
      const response = await fetch("/v1/invites/status", {
        headers: { Authorization: "Bearer " + token }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
      });
      if (response.ok) updated = await response.json();
    } catch { /* End normally if an extension could not be verified. */ }
    if (phase !== "active" || flow !== meeting) return;
    if (Date.parse(updated?.expiresAt) > Date.now()) {
      showTrialQuota(updated.remaining);
      showTrialDeadline(flow, token, updated.expiresAt, models);
    } else void end("试用已到期。");
  }, Math.min(Math.max(0, expiration - Date.now()), 2_147_483_647));
}
let phase = "ready", attempt = 0, dirty = false, endMessage = "";
let following = true, micState = "listening", micVersion = 0;
let screenWakeLock, wakeLockRequest;
const online = () => navigator.onLine !== false;
let resumeHint = "", photoBusy = false, answerBusy = false;
const articles = new Map();
const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight <= 3;

async function releaseScreenWakeLock(lock) {
  try { if (lock && !lock.released) await lock.release(); } catch { /* Optional browser feature. */ }
}

function clearScreenWakeLock() {
  const lock = screenWakeLock;
  screenWakeLock = wakeLockRequest = undefined;
  void releaseScreenWakeLock(lock);
}

async function syncScreenWakeLock() {
  if (phase !== "active" || micState !== "listening" || document.visibilityState !== "visible") {
    clearScreenWakeLock();
    return;
  }
  if ((screenWakeLock && !screenWakeLock.released) || wakeLockRequest) return;
  let request;
  try {
    request = navigator.wakeLock?.request("screen");
    if (!request) return;
    wakeLockRequest = request;
    const lock = await request;
    // A request can complete after the meeting stops listening or the tab is hidden.
    if (wakeLockRequest === request) screenWakeLock = lock;
    else await releaseScreenWakeLock(lock);
  } catch { /* Meeting controls still work if the browser denies the lock. */ }
  finally { if (wakeLockRequest === request) wakeLockRequest = undefined; }
}

function followLatest() {
  following = true;
  list.scrollTop = list.scrollHeight;
  latestButton.hidden = true;
}

list.addEventListener("scroll", () => {
  following = atBottom();
  latestButton.hidden = following;
}, { passive: true });
latestButton.addEventListener("click", () => {
  list.focus({ preventScroll: true });
  followLatest();
});
new ResizeObserver(() => {
  if (following || atBottom()) followLatest();
}).observe(list);

function readingAnchor() {
  // Keep the same line in view when an earlier row gains a translation.
  const top = list.getBoundingClientRect().top;
  let low = 0, high = list.children.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (list.children[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  const node = list.children[low];
  return node && { node, top: node.getBoundingClientRect().top };
}

function updateMicControls() {
  if (phase !== "active") return;
  const paused = micState === "paused", busy = micState === "pausing" || micState === "resuming";
  pauseButton.disabled = busy || !online();
  pauseButton.textContent = paused || micState === "resuming" ? "继续使用麦克风" : "暂停麦克风";
  const messages = {
    listening: rows.length ? "正在听麦克风" : "正在听麦克风 · 等待现场发言",
    pausing: "正在暂停麦克风…",
    paused: resumeHint || "麦克风已暂停",
    resuming: "正在连接麦克风…",
  };
  if (state.textContent !== messages[micState]) state.textContent = messages[micState];
  if (micState !== "listening") draftDownload.hidden = true;
  if (paused || !online()) updateExport();
}

function showEntry() {
  const code = inviteCode();
  const usable = valid(code);
  if (webappLink) webappLink.href = usable ? new URL("#invite=" + code, webappUrl).href : webappUrl;
  if (application) application.hidden = usable;
  el("start").disabled = !usable || !online() || phase === "starting";
  entry.textContent = !usable && codeInput.value.trim() ? "请输入完整邀请码，或粘贴本网站的完整邀请链接。" : "";
  codeInput.setAttribute("aria-invalid", String(Boolean(codeInput.value.trim()) && !usable));
  el("copy").hidden = !usable;
  el("copy-fallback").hidden = true;
  el("copy-status").textContent = "";
  const form = el("download");
  if (form) {
    form.elements.code.value = usable ? code : "";
    form.querySelector("button").disabled = !usable;
  }
}

function readLocation() {
  el("manual-invite").hidden = valid(fragmentCode(location.hash));
  codeInput.value = "";
  showEntry();
  if (location.hash && !el("manual-invite").hidden) entry.textContent = "链接中的邀请码不完整，请在上方输入邀请码。";
}

const clockTime = (at) => new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const shown = new Map();
const rowKey = (row) => row.kind === "photo"
  ? [row.status, row.title, (row.points || []).join("\n"), row.text, row.error].join("\u0001")
  : row.text + "\u0001" + (row.translation || "");
function paragraph(className, text) {
  const node = document.createElement("p");
  if (className) node.className = className;
  node.textContent = text;
  return node;
}
// A photo in the record: its thumbnail, and what the model read in it.
function fillPhoto(node, row) {
  const parts = [paragraph("photo-label", "照片 · " + clockTime(row.at))];
  if (row.status === "reading") parts.push(paragraph("hint photo-state", "正在识别照片…"));
  else if (row.status === "error") {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "photo-retry";
    retry.dataset.retry = row.id;
    retry.textContent = "重新识别";
    parts.push(paragraph("photo-error", "照片没能识别。" + (row.error || "")), retry);
  } else {
    if (row.title) parts.push(paragraph("photo-title", row.title));
    if (row.points?.length) {
      const points = document.createElement("ul");
      for (const point of row.points) points.append(Object.assign(document.createElement("li"), { textContent: point }));
      parts.push(points);
    }
    if (row.text) {
      const more = document.createElement("details");
      more.append(Object.assign(document.createElement("summary"), { textContent: "照片里的文字" }), paragraph("photo-text", row.text));
      parts.push(more);
    }
  }
  node.lastElementChild.replaceChildren(...parts);
}
function rowNode(row) {
  const node = document.createElement("article");
  if (row.kind === "photo") {
    node.className = "photo-row";
    node.dataset.photo = row.id;
    const image = document.createElement("img");
    image.alt = "会议照片";
    image.decoding = "async";
    image.src = row.thumb;
    node.append(image, document.createElement("div"));
  } else node.append(document.createElement("p"), document.createElement("p"));
  return node;
}

function renderRows(next) {
  const anchor = following ? null : readingAnchor();
  for (const [i, row] of next.entries()) {
    let node = articles.get(row.id);
    if (!node) {
      node = rowNode(row);
      articles.set(row.id, node);
    }
    const key = rowKey(row);
    if (shown.get(row.id) !== key) {
      shown.set(row.id, key);
      if (row.kind === "photo") fillPhoto(node, row);
      else {
        if (node.children[0].textContent !== row.text) node.children[0].textContent = row.text;
        node.children[1].textContent = row.translation || "";
        node.children[1].hidden = !row.translation;
      }
    }
    if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
  }
  rows = next;
  saveMeetingDraft();
  if (following) followLatest();
  else if (anchor) list.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
  updateMicControls();
  dirty = true;
}

function renderDraft(text) {
  let draft = list.querySelector("[data-asr-draft]");
  if (!text) { draft?.remove(); return; }
  if (!draft) {
    draft = document.createElement("p");
    draft.dataset.asrDraft = "";
    draft.setAttribute("aria-label", "临时字幕");
    list.append(draft);
  }
  draft.textContent = text;
  if (following) followLatest();
}

async function toggleMicrophone() {
  if (phase !== "active" || !online() || !["listening", "paused"].includes(micState)) return;
  const version = ++micVersion;
  const mic = capture;
  const resuming = micState === "paused";
  micState = resuming ? "resuming" : "pausing";
  void syncScreenWakeLock();
  updateMicControls();
  try {
    if (resuming) {
      await mic.resume();
      if (phase !== "active" || capture !== mic || version !== micVersion) return;
      meeting.resumeAudio();
      micState = "listening";
      resumeHint = "";
      el("export").hidden = true;
      recordHint.textContent = activeRecordHint;
      el("service-note").textContent = endMessage;
    } else {
      meeting.pauseAudio();
      await mic.pause();
      if (phase !== "active" || capture !== mic || version !== micVersion) return;
      micState = "paused";
    }
  } catch (error) {
    if (phase !== "active" || capture !== mic || version !== micVersion) return;
    if (!resuming) return void end("麦克风暂停遇到问题，会议已停止收音。");
    micState = "paused";
    el("service-note").textContent = error?.name === "NotAllowedError"
      ? "请在地址栏允许麦克风，再点「继续使用麦克风」。"
      : "无法恢复收音，请检查麦克风后重试。";
  }
  void syncScreenWakeLock();
  updateMicControls();
}

function interruptMicrophone(reason) {
  if (phase !== "active" || !capture) return;
  ++micVersion;
  resumeHint = reason;
  micState = "paused";
  clearScreenWakeLock();
  meeting.pauseAudio();
  // pause() releases the physical track synchronously. A later button click
  // may reopen the device while its final captured audio is still flushing.
  void capture.pause().catch(() => {});
  updateMicControls();
}

function networkChanged() {
  const note = el("network-status");
  if (!online()) {
    note.textContent = phase === "active"
      ? "网络已断开，收音已暂停。可以导出已有记录，联网后点「继续使用麦克风」。"
      : "网络已断开。联网后可以开始会议、识别照片和提问。";
    note.hidden = false;
    if (phase === "active") interruptMicrophone("麦克风已暂停");
  } else {
    note.hidden = true;
    if (phase === "active") updateMicControls();
  }
  el("photo-btn").disabled = photoBusy || !online();
  el("ask-form").querySelector("button").disabled = answerBusy || !online();
  el("again").disabled = phase === "starting" || !online();
  if (phase === "ready") showEntry();
}

function updateExport() {
  const hasRecord = rows.length > 0 || questions.length > 0;
  el("export").hidden = !hasRecord;
  el("again").classList.toggle("primary", !hasRecord);
  recordHint.textContent = hasRecord ? "可将本场记录导出为文本文件。" : "本场还没有可导出的记录。";
}

async function end(message = "") {
  if (message) endMessage = message;
  if (phase !== "active") return;
  phase = "ending";
  clearScreenWakeLock();
  clearTimeout(expiryTimer);
  el("stop").disabled = true;
  el("export").hidden = true;
  pauseButton.hidden = true;
  el("photo-btn").hidden = true;
  state.textContent = "正在整理最后一句…";
  try { await capture.stop(); } catch { endMessage ||= "麦克风中断，最后一个片段可能不完整。"; }
  capture = undefined;
  try { await meeting.finish(); } catch { endMessage ||= "部分字幕未能完成，可以导出已收到的内容。"; }
  phase = "ended";
  draftDownload.hidden = true;
  networkChanged();
  el("service-note").textContent = "";
  state.textContent = ["会议已结束。", endMessage].filter(Boolean).join(" ");
  el("stop").hidden = true;
  el("again").hidden = false;
  updateExport();
}

async function begin() {
  if (!online() || (phase !== "ready" && phase !== "ended")) return;
  const previous = phase;
  if (previous === "ended" && dirty && !confirm("开始下一场会清空本页记录。要继续吗？")) return;
  const code = inviteCode();
  if (!valid(code)) return showEntry();
  const initialHash = location.hash;
  const turn = ++attempt;
  const note = previous === "ended" ? state : entry;
  phase = "starting";
  codeInput.disabled = true;
  el("start").disabled = el("again").disabled = true;
  note.textContent = "请允许使用麦克风…";
  let mic, flow, startupError, redeeming = false;
  try {
    mic = await prepareMicrophone(
      (wav, info) => { if (turn === attempt) flow?.enqueue(wav, info); },
      (error) => {
        startupError = error?.message || "麦克风已断开。";
        if (turn === attempt && phase === "active") interruptMicrophone("麦克风已断开，请连接设备后点「继续使用麦克风」。");
      },
      text => { if (turn === attempt && phase === "active") flow?.displayDraft(text); },
    );
    if (turn !== attempt || startupError || initialHash !== location.hash) throw new Error(startupError || "会议已取消。");
    note.textContent = "正在连接邀请服务…";
    redeeming = true;
    const grant = await redeemInBrowser(code);
    redeeming = false;
    if (turn !== attempt || startupError || initialHash !== location.hash) throw new Error(startupError || "会议已取消。");
    if (!el("manual-invite").hidden) {
      history.replaceState(null, "", inviteLink(code));
      readLocation();
    }
    flow = createMeeting({
      token: grant.token, defaults: grant.defaults, target: el("target").value, spokenLanguage: el("spoken-language").value,
      onRows: renderRows,
      onDraft: renderDraft,
      onEnglishSpeech: () => { if (turn === attempt && phase === "active") mic.enableEnglishDrafts?.(); },
      onUsage: showTrialQuota,
      onStatus: (text) => { endMessage = text; el("service-note").textContent = text; },
      onAccessLost: (text) => { void end(text); },
    });
    mic.start();
    meeting?.abort();
    meeting = flow;
    capture = mic;
    rows = []; questions = []; dirty = false; endMessage = "";
    const startedAt = Date.now();
    meetingDraft = { id: `${startedAt}-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`, startedAt };
    articles.clear(); shown.clear(); list.replaceChildren(); followLatest(); el("answer").textContent = "";
    for (const thumb of thumbs.splice(0)) URL.revokeObjectURL(thumb);
    el("question").value = "";
    phase = "active";
    el("welcome").hidden = true; el("meeting").hidden = false;
    el("stop").hidden = false; el("stop").disabled = false;
    el("export").hidden = el("again").hidden = true;
    recordHint.textContent = activeRecordHint;
    el("service-note").textContent = "";
    const model = (role) => [grant.sources?.[role], grant.defaults?.[role]].filter(Boolean).join(" · ");
    showTrialDeadline(flow, grant.token, grant.expiresAt, ["听写 " + model("stt"),
      "翻译 " + model(grant.defaults.translate ? "translate" : "chat"), "回答 " + model("chat")]);
    showTrialQuota(grant.remaining);
    micState = "listening"; resumeHint = ""; photoBusy = false; answerBusy = false;
    draftDownload.hidden = true;
    pauseButton.hidden = false;
    el("photo-btn").hidden = false;
    el("photo-btn").disabled = false;
    networkChanged();
    void syncScreenWakeLock();
  } catch (error) {
    await mic?.stop().catch(() => {});
    if (turn !== attempt) return;
    if (capture === mic && capture) { meeting?.abort(); capture = undefined; }
    phase = previous;
    if (initialHash !== location.hash) readLocation();
    else if (redeeming && previous === "ready" && el("manual-invite").hidden) {
      el("manual-invite").hidden = false;
      codeInput.value = code;
      showEntry();
    }
    const micErrors = {
      NotAllowedError: "请在地址栏的网站权限里允许麦克风，再点「开始会议」。",
      NotFoundError: "未找到麦克风，请接入设备后重试。",
      NotReadableError: "无法读取麦克风，请检查设备是否被占用后重试。",
    };
    note.textContent = micErrors[error?.name] || error?.message || "会议启动失败，请重试。";
  } finally {
    if (turn === attempt) {
      codeInput.disabled = false;
      el("again").disabled = !online();
      el("start").disabled = !online() || !valid(inviteCode());
    }
  }
}

codeInput.addEventListener("input", showEntry);
el("apply-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector("button"), status = el("apply-status");
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = "正在提交申请…";
  try {
    const response = await fetch("/v1/invites/apply", {
      method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
      body: JSON.stringify({ email: el("apply-email").value.trim(), region: el("apply-region").value }),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 202) {
      form.reset();
      status.textContent = "申请已收到。审核通过后，邀请链接会发到你填写的邮箱。";
    } else {
      const errors = { 400: "请检查邮箱和使用地区。", 429: "今天的试用申请已满，请明天再试。" };
      status.textContent = errors[response.status] || "暂时无法提交申请，请稍后重试。";
    }
  } catch { status.textContent = "暂时无法连接，请稍后重试。"; }
  finally { button.disabled = false; }
});
el("start").addEventListener("click", begin);
el("again").addEventListener("click", begin);
el("stop").addEventListener("click", () => { void end(); });
pauseButton.addEventListener("click", () => { void toggleMicrophone(); });
el("copy").addEventListener("click", async () => {
  const code = inviteCode();
  if (!valid(code)) return;
  const link = inviteLink(code);
  const status = el("copy-status");
  try { await navigator.clipboard.writeText(link); status.textContent = "已复制邀请链接。"; }
  catch {
    const fallback = el("copy-fallback");
    fallback.value = link; fallback.hidden = false; fallback.select();
    status.textContent = "请复制选中的邀请链接。";
  }
});
el("ask-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, question = el("question").value.trim();
  const button = form.querySelector("button");
  if (!meeting || !online() || !question || button.disabled) return;
  const owner = meeting;
  answerBusy = button.disabled = true;
  el("answer").textContent = "正在回答…";
  try {
    const answer = await owner.ask(question, (text) => { if (meeting === owner) el("answer").textContent = text; });
    if (meeting !== owner) return;
    questions.push({ question, answer }); dirty = true;
    saveMeetingDraft();
    el("answer").textContent = answer;
    if (phase === "ended") updateExport();
  } catch (error) { if (meeting === owner) el("answer").textContent = error?.message || "暂时无法回答，请重试。"; }
  finally {
    if (meeting === owner) { answerBusy = false; button.disabled = !online(); }
  }
});
el("photo-btn").addEventListener("click", () => {
  if (phase === "active" && online()) el("photo-input").click();
});
el("photo-input").addEventListener("change", async (event) => {
  const input = event.currentTarget, file = input.files?.[0];
  input.value = "";
  const owner = meeting, button = el("photo-btn");
  if (!file || !owner || !online() || phase !== "active") return;
  const at = Date.now();
  photoBusy = button.disabled = true;
  try {
    const { image, blob } = await preparePhoto(file);
    if (meeting !== owner || phase !== "active") return;
    const thumb = URL.createObjectURL(blob);
    thumbs.push(thumb);
    void owner.addPhoto({ image, thumb, at }).catch(() => {});
  } catch (error) {
    if (meeting === owner) el("service-note").textContent = error?.message || "这张照片没能处理，请重新拍一张。";
  } finally {
    if (meeting === owner) { photoBusy = false; button.disabled = !online(); }
  }
});
list.addEventListener("click", (event) => {
  const id = event.target.closest?.("[data-retry]")?.dataset.retry;
  if (id && meeting && online()) void meeting.retryPhoto(id);
});
function photoLines(row) {
  const lines = ["[照片 " + clockTime(row.at) + "] " + (row.title || "")];
  for (const point of row.points || []) lines.push("- " + point);
  if (row.text) lines.push("照片里的文字：", row.text);
  if (row.status !== "ready") lines.push(row.status === "error" ? "（照片没能识别）" : "（照片还在识别）");
  return [...lines, ""];
}

function meetingRecordBody(recordRows, recordQuestions) {
  const lines = recordRows.flatMap(row => row.kind === "photo"
    ? photoLines(row) : [row.text, row.translation, ""].filter(value => value != null));
  for (const { question, answer } of recordQuestions) lines.push("", question, answer);
  return lines.join("\n");
}

function readMeetingDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(meetingDraftKey));
    if (typeof draft?.id === "string" && Number.isSafeInteger(draft.startedAt) &&
        Math.abs(draft.startedAt) <= 8.64e15 &&
        Number.isSafeInteger(draft.count) && draft.count > 0 &&
        typeof draft.text === "string" && draft.text.length <= meetingDraftTextLimit) return draft;
  } catch { /* Browser storage can be blocked or the saved value unreadable. */ }
}

function saveMeetingDraft() {
  if (!meetingDraft) return;
  // Keep the text export only. Interim subtitles, thumbnails and invite credentials stay out of the draft.
  const completedRows = rows.filter(row => row.kind !== "photo" || row.status === "ready");
  const count = completedRows.length + questions.length;
  if (!count) return;
  const previous = readMeetingDraft();
  if (previous?.startedAt > meetingDraft.startedAt) return;
  const body = meetingRecordBody(completedRows, questions);
  const partial = body.length > meetingDraftTextLimit;
  const text = body.slice(-meetingDraftTextLimit);
  if (previous?.id === meetingDraft.id && previous.count === count && previous.text === text && previous.partial === partial) return;
  try {
    localStorage.setItem(meetingDraftKey, JSON.stringify({ ...meetingDraft, count, text, partial }));
  } catch { /* Keep the in-page export available if browser storage is full or blocked. */ }
}

function clearMeetingDraft(id) {
  if (!id || readMeetingDraft()?.id !== id) return;
  try { localStorage.removeItem(meetingDraftKey); } catch { /* Browser storage can be blocked. */ }
}

function showDraftRecovery() {
  const draft = recoveredDraft = readMeetingDraft();
  el("draft-recovery").hidden = !draft;
  el("draft-status").textContent = draft
    ? `上次会议 · ${new Date(draft.startedAt).toLocaleString("zh-CN")} · ${draft.count} 条${draft.partial ? "（仅暂存部分）" : ""}` : "";
}

function downloadMeetingRecord(body, at) {
  const href = URL.createObjectURL(new Blob(["Gloss 会议记录\n\n", body], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = href; link.download = "Gloss-会议记录-" + new Date(at).toISOString().slice(0, 10) + ".txt";
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}

el("draft-export").addEventListener("click", () => {
  if (!recoveredDraft) return;
  const { text, startedAt, partial } = recoveredDraft;
  const note = partial ? "（草稿达到本机容量上限，以下为暂存的部分记录。）\n\n" : "";
  downloadMeetingRecord(note + text, startedAt);
});
el("draft-clear").addEventListener("click", () => {
  clearMeetingDraft(recoveredDraft?.id);
  showDraftRecovery();
});
window.addEventListener("storage", (event) => {
  if (event.key === meetingDraftKey || event.key === null) showDraftRecovery();
});
el("export").addEventListener("click", () => {
  downloadMeetingRecord(meetingRecordBody(rows, questions), Date.now());
  if (phase === "ended") clearMeetingDraft(meetingDraft?.id);
  dirty = false;
  recordHint.textContent = "已请求下载文本文件，可以再次导出。";
});
document.addEventListener("visibilitychange", syncScreenWakeLock);
window.addEventListener("hashchange", () => { if (phase === "ready") readLocation(); });
window.addEventListener("beforeunload", (event) => {
  if (phase === "active" || phase === "ending" || dirty) { event.preventDefault(); event.returnValue = ""; }
});
window.addEventListener("pagehide", () => {
  ++attempt; clearTimeout(expiryTimer);
  clearScreenWakeLock();
  for (const thumb of thumbs.splice(0)) URL.revokeObjectURL(thumb);
  meeting?.abort();
  void capture?.stop().catch(() => {});
});
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
readLocation();
showDraftRecovery();
window.addEventListener("online", networkChanged);
window.addEventListener("offline", networkChanged);
networkChanged();
// Installable on a phone's home screen; the worker keeps only this page's own files.
if ("serviceWorker" in navigator)
  addEventListener("load", () => { navigator.serviceWorker.register("/v1/sw.js", { scope: "/v1" }).catch(() => {}); });
