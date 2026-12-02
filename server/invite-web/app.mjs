import { prepareMicrophone } from "./capture.mjs";
import { redeemInBrowser } from "./identity.mjs";
import { createMeeting } from "./meeting.mjs";

const el = (id) => document.getElementById(id);
const valid = (code) => /^glinv_[a-f0-9]{32}$/.test(code);
const fragmentCode = (hash) => new URLSearchParams(hash.slice(1)).get("invite") || "";
const codeInput = el("invite-input");
const inviteLink = (code) => new URL("/v1#invite=" + code, location.origin).href;
function inviteCode() {
  if (el("manual-invite").hidden) return fragmentCode(location.hash);
  const value = codeInput.value.trim();
  if (valid(value)) return value;
  try {
    const url = new URL(value);
    if (url.origin === location.origin && !url.username && !url.password && !url.search && /^\/v1\/?$/.test(url.pathname))
      return fragmentCode(url.hash);
  } catch { /* A partially typed code or link is not ready to use. */ }
  return "";
}
const entry = el("entry-status"), state = el("state");
const application = el("apply-trial");
const list = el("rows"), latestButton = el("latest-btn"), pauseButton = el("pause-btn");
let capture, meeting, rows = [], questions = [], expiryTimer;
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
let following = true, micState = "listening";
const articles = new Map();
const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight <= 3;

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
  pauseButton.disabled = busy;
  pauseButton.textContent = paused || micState === "resuming" ? "继续使用麦克风" : "暂停麦克风";
  const messages = {
    listening: rows.length ? "正在听麦克风" : "正在听麦克风 · 等待现场发言",
    pausing: "正在暂停麦克风…",
    paused: "麦克风已暂停",
    resuming: "正在连接麦克风…",
  };
  if (state.textContent !== messages[micState]) state.textContent = messages[micState];
}

function showEntry() {
  const code = inviteCode();
  const usable = valid(code);
  if (application) application.hidden = usable;
  el("start").disabled = !usable || phase === "starting";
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

function renderRows(next) {
  const anchor = following ? null : readingAnchor();
  for (const [i, row] of next.entries()) {
    const previous = rows[i];
    if (previous?.id === row.id && previous.text === row.text && previous.translation === row.translation) continue;
    let node = articles.get(row.id);
    if (!node) {
      node = document.createElement("article");
      node.append(document.createElement("p"), document.createElement("p"));
      articles.set(row.id, node);
    }
    if (node.children[0].textContent !== row.text) node.children[0].textContent = row.text;
    node.children[1].textContent = row.translation || "";
    node.children[1].hidden = !row.translation;
    if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
  }
  rows = next;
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
  if (phase !== "active" || !["listening", "paused"].includes(micState)) return;
  const mic = capture;
  const resuming = micState === "paused";
  micState = resuming ? "resuming" : "pausing";
  updateMicControls();
  try {
    if (resuming) {
      await mic.resume();
      if (phase !== "active" || capture !== mic) return;
      meeting.resumeAudio();
      micState = "listening";
      el("service-note").textContent = endMessage;
    } else {
      meeting.pauseAudio();
      await mic.pause();
      if (phase !== "active" || capture !== mic) return;
      micState = "paused";
    }
  } catch (error) {
    if (phase !== "active" || capture !== mic) return;
    if (!resuming) return void end("麦克风暂停遇到问题，会议已停止收音。");
    micState = "paused";
    el("service-note").textContent = error?.name === "NotAllowedError"
      ? "请在地址栏允许麦克风，再点「继续使用麦克风」。"
      : "无法恢复收音，请检查麦克风后重试。";
  }
  updateMicControls();
}

function updateExport() {
  const hasRecord = rows.length > 0 || questions.length > 0;
  el("export").hidden = !hasRecord;
  el("again").classList.toggle("primary", !hasRecord);
  el("record-hint").textContent = hasRecord ? "记录保留在本页，关闭前请导出。" : "本场还没有可导出的记录。";
}

async function end(message = "") {
  if (message) endMessage = message;
  if (phase !== "active") return;
  phase = "ending";
  clearTimeout(expiryTimer);
  el("stop").disabled = true;
  pauseButton.hidden = true;
  state.textContent = "正在整理最后一句…";
  try { await capture.stop(); } catch { endMessage ||= "麦克风中断，最后一个片段可能不完整。"; }
  capture = undefined;
  try { await meeting.finish(); } catch { endMessage ||= "部分字幕未能完成，可以导出已收到的内容。"; }
  phase = "ended";
  el("service-note").textContent = "";
  state.textContent = ["会议已结束。", endMessage].filter(Boolean).join(" ");
  el("stop").hidden = true;
  el("again").hidden = false;
  updateExport();
}

async function begin() {
  if (phase !== "ready" && phase !== "ended") return;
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
        startupError = error?.message || "麦克风已断开，请重新开始。";
        if (turn === attempt && phase === "active") void end(startupError);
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
      token: grant.token, defaults: grant.defaults, target: el("target").value,
      onRows: renderRows,
      onDraft: renderDraft,
      onUsage: showTrialQuota,
      onStatus: (text) => { endMessage = text; el("service-note").textContent = text; },
      onAccessLost: (text) => { void end(text); },
    });
    mic.start();
    meeting?.abort();
    meeting = flow;
    capture = mic;
    rows = []; questions = []; dirty = false; endMessage = "";
    articles.clear(); list.replaceChildren(); followLatest(); el("answer").textContent = "";
    el("question").value = "";
    phase = "active";
    el("welcome").hidden = true; el("meeting").hidden = false;
    el("stop").hidden = false; el("stop").disabled = false;
    el("export").hidden = el("again").hidden = true;
    el("record-hint").textContent = "会议记录保留在本页，结束后可导出。";
    el("service-note").textContent = "";
    const model = (role) => [grant.sources?.[role], grant.defaults?.[role]].filter(Boolean).join(" · ");
    showTrialDeadline(flow, grant.token, grant.expiresAt, ["听写 " + model("stt"),
      "翻译 " + model(grant.defaults.translate ? "translate" : "chat"), "回答 " + model("chat")]);
    showTrialQuota(grant.remaining);
    micState = "listening";
    pauseButton.hidden = false;
    updateMicControls();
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
      el("again").disabled = false;
      el("start").disabled = !valid(inviteCode());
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
  if (!meeting || !question || button.disabled) return;
  const owner = meeting;
  button.disabled = true;
  el("answer").textContent = "正在回答…";
  try {
    const answer = await owner.ask(question, (text) => { if (meeting === owner) el("answer").textContent = text; });
    if (meeting !== owner) return;
    questions.push({ question, answer }); dirty = true;
    el("answer").textContent = answer;
    if (phase === "ended") updateExport();
  } catch (error) { if (meeting === owner) el("answer").textContent = error?.message || "暂时无法回答，请重试。"; }
  finally { button.disabled = false; }
});
el("export").addEventListener("click", () => {
  const lines = ["Gloss 会议记录", "", ...rows.flatMap(r => [r.text, r.translation, ""].filter(v => v != null))];
  for (const q of questions) lines.push("", q.question, q.answer);
  const href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = href; link.download = "Gloss-会议记录-" + new Date().toISOString().slice(0, 10) + ".txt";
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000); dirty = false;
  el("record-hint").textContent = "已请求下载文本文件，可以再次导出。";
});
window.addEventListener("hashchange", () => { if (phase === "ready") readLocation(); });
window.addEventListener("beforeunload", (event) => {
  if (phase === "active" || phase === "ending" || dirty) { event.preventDefault(); event.returnValue = ""; }
});
window.addEventListener("pagehide", () => {
  ++attempt; clearTimeout(expiryTimer);
  meeting?.abort();
  void capture?.stop().catch(() => {});
});
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
readLocation();
