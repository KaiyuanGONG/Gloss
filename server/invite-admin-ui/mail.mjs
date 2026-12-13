import { records } from "./diagnostics.mjs";
import { createAnnouncement } from "./announcement.mjs";

const dayKinds = new Set(["extend", "restore", "extendBenefits", "restoreBenefits"]);
const benefitKinds = new Set(["benefits", "extendBenefits", "restoreBenefits"]);
const staffKinds = new Set(["application", "quota"]);
const keys = ["subject", "intro", "body", "button", "footer"];
const dayMarker = language => language === "en" ? "[Enter days]" : "【填写天数】";
const same = (left, right) => keys.every((key) => (left?.[key] ?? "") === (right?.[key] ?? ""));

export function createMail(ui) {
  const { t, el, api, node, fail, when, selectTab, button, openDetails, ask, toast, errorText } = ui;
  const kinds = {
    announcement: t("自由通知", "Free-form notice"),
    approval: t("试用开通", "New invitation"), resend: t("重发邀请", "Resend invitation"),
    extend: t("体验延期", "Extension"), restore: t("到期恢复", "Reactivation"),
    benefits: t("增加权益", "More benefits"), extendBenefits: t("延期并增加权益", "Extension and benefits"),
    restoreBenefits: t("恢复并增加权益", "Reactivation and benefits"),
    application: t("新申请提醒", "Application alert"), quota: t("用量预警", "Usage alert"),
  };
  const labels = {
    subject: t("主题", "Subject"), intro: t("开头", "Opening"), body: t("正文", "Message"),
    button: t("按钮", "Button"), footer: t("落款", "Signature"),
  };
  const states = {
    queued: t("等待发送", "Queued"), sending: t("发送中", "Sending"), accepted: t("服务已接收", "Accepted"),
    sent: t("已发出", "Sent"), delivered: t("已送达", "Delivered"), delivery_delayed: t("投递延迟", "Delayed"),
    bounced: t("退信", "Bounced"), complained: t("投诉拦截", "Complaint"), failed: t("发送失败", "Failed"),
    suppressed: t("阻止投递", "Suppressed"), opened: t("已打开", "Opened"), clicked: t("已点击", "Clicked"),
    unknown: t("状态未知", "Unknown"),
  };
  const language = (code) => code === "en" ? "English" : t("简体中文", "Chinese");
  const kindLabel = (kind) => Object.hasOwn(kinds, kind) ? kinds[kind] : t("未知用途", "Unknown template");
  const statusLabel = (status) => Object.hasOwn(states, status) ? states[status] : states.unknown;
  const filter = el("delivery-filters").elements;
  const picker = el("template-kind"), lang = el("template-language"), version = el("template-version");
  for (const [label, group] of [
    [t("申请人", "Applicants"), ["approval", "resend"]],
    [t("用户通知", "User notices"), ["announcement"]],
    [t("权益调整", "Changes to access"), ["extend", "restore", "benefits", "extendBenefits", "restoreBenefits"]],
    [t("管理员", "Administrators"), ["application", "quota"]],
  ]) {
    const category = node("optgroup");
    category.label = label;
    for (const kind of group) category.append(new Option(kinds[kind], kind));
    picker.append(category);
  }
  filter.kind.append(new Option(t("全部用途", "Any template"), ""), ...[...picker.children].map((c) => c.cloneNode(true)));
  filter.status.append(new Option(t("全部状态", "Any status"), ""), new Option(t("投递问题", "Delivery issues"), "issues"));
  for (const [value, label] of Object.entries(states)) filter.status.append(new Option(label, value));

  // Preview with inert text and an imitation CTA. Real HTML, links and remote resources
  // are intentionally never injected into the signed-in administration origin.
  function displayPreview(target, result, cta, plain = false) {
    target.replaceChildren(node("strong", "preview-subject", result.subject));
    if (plain) target.append(node("pre", "plain-mail", result.text));
    else for (const line of result.text.split(/\r?\n\s*\r?\n/)) {
      if (!line.trim()) continue;
      const [first, ...others] = line.split(/\r?\n/);
      if (cta && first.trim() === cta.trim()) {
        target.append(node("span", "sample-cta", first));
        if (others.length) target.append(node("p", "hint", others.join("\n")));
      } else target.append(node("p", "", line));
    }
  }

  let epoch = 0, pendingRead = 0, choice = 0;
  let cache = null, current = null, previewTimer, draftTimer, latestPreview = 0;
  let signedRevision = null, currentPreview, saveTask, publishing = false, conflict = false;
  const workspace = el("template-workspace"), editor = el("template-editor");
  const defaultHint = el("template-preview-hint").textContent;
  const field = (name) => editor.querySelector('[name="' + name + '"]');
  const fields = () => Object.fromEntries(keys.map((key) => [key, field(key).value]));
  const status = (id, value, warning = false) => {
    el(id).textContent = value;
    el(id).classList.toggle("stale", warning);
  };
  const workspaceMode = (preview, scroll = false) => {
    workspace.classList.toggle("previewing", preview);
    el("edit-mode").setAttribute("aria-pressed", String(!preview));
    el("preview-mode").setAttribute("aria-pressed", String(preview));
    if (scroll && matchMedia("(max-width: 760px)").matches && !el("panel-mail").hidden)
      requestAnimationFrame(() => { if (!workspace.hidden) el("edit-mode").parentElement.scrollIntoView({ block: "start" }); });
  };
  el("edit-mode").addEventListener("click", () => workspaceMode(false, true));
  el("preview-mode").addEventListener("click", () => workspaceMode(true, true));
  function updateButtons() {
    const ready = current && !saveTask && !publishing && !conflict;
    el("template-save").disabled = !ready;
    el("template-publish").disabled = !ready || !signedRevision || signedRevision !== JSON.stringify(fields()) || same(current.fields, fields());
    el("announcement-recipients").disabled = !current || publishing || conflict || !signedRevision || signedRevision !== JSON.stringify(fields());
    el("announcement-new").disabled = publishing;
    for (const control of [picker, lang, version, el("template-defaults"), ...editor.querySelectorAll("input,textarea,button")])
      control.disabled = publishing;
  }
  function showChanges() {
    const changeList = el("template-changes");
    changeList.replaceChildren();
    for (const [key, value] of Object.entries(fields())) {
      const was = current.fields[key] ?? "";
      if (was !== value) changeList.append(node("strong", "", labels[key]),
        node("del", "", was || "—"), node("ins", "", value || "—"));
    }
    if (!changeList.children.length) changeList.textContent = t("与已发布版本一致。", "No changes.");
  }
  function drawPreview() {
    if (!currentPreview) return;
    const target = el("template-preview");
    const mode = el("template-device").value;
    target.classList.toggle("phone-preview", mode === "phone");
    displayPreview(target, currentPreview, field("button").value, mode === "plain");
  }
  el("template-device").addEventListener("change", drawPreview);
  function refreshPreview(wait = 240) {
    const ticket = ++latestPreview;
    clearTimeout(previewTimer);
    signedRevision = currentPreview = null;
    el("template-preview").replaceChildren();
    status("template-preview-state", t("正在生成预览…", "Preparing preview…"));
    showChanges();
    updateButtons();
    previewTimer = setTimeout(async () => {
      if (!current) return;
      const { kind, language, revision } = current;
      const input = fields();
      try {
        const daysAdded = el("sample-days").valueAsNumber;
        if (dayKinds.has(kind) && (!el("sample-days").checkValidity() || !Number.isInteger(daysAdded))) throw new Error(t("请填写 1 至 30 之间的整数。", "Enter an integer from 1 to 30."));
        const result = await api("mail/templates/preview", { kind, language, revision, fields: input,
          ...(dayKinds.has(kind) ? { daysAdded } : {}),
          ...(benefitKinds.has(kind) ? { benefits: el("sample-benefits").value.split(",") } : {}) });
        if (ticket !== latestPreview) return;
        currentPreview = result;
        signedRevision = JSON.stringify(input);
        drawPreview();
        status("template-preview-state", "");
      } catch (error) {
        if (ticket !== latestPreview || fail(error)) return;
        const message = errorText(error);
        status("template-preview-state", message, true);
        status("draft-status", message, true);
      } finally { if (ticket === latestPreview) updateButtons(); }
    }, wait);
  }
  el("template-examples").addEventListener("input", () => refreshPreview());
  function renderVersions() {
    version.replaceChildren(new Option(t("当前编辑内容", "Current edits"), ""), new Option(t("已发布", "Published") + " v" + current.version, "live"));
    for (const entry of current.history ?? []) {
      if (entry.version !== current.version) version.append(new Option(["v" + entry.version, when(entry.at), entry.operator].filter(Boolean).join(" · "), "v" + entry.version));
    }
    const live = current.history?.find((h) => h.version === current.version);
    el("template-revision").textContent = live ? [t("已发布", "Published") + " v" + live.version, when(live.at), live.operator].filter(Boolean).join(" · ") : t("系统默认", "System default");
  }
  function applyFields(values) {
    for (const key of keys) field(key).value = values?.[key] ?? "";
  }
  function activate(item) {
    clearTimeout(draftTimer);
    current = item;
    conflict = false;
    el("template-reload").hidden = true;
    const { kind } = item;
    picker.value = kind;
    lang.value = item.language;
    const days = dayKinds.has(kind), benefits = benefitKinds.has(kind);
    const notice = kind === "announcement";
    el("announcement-copy").hidden = !days && !benefits;
    el("notice-extension").hidden = !notice;
    el("notice-extension").open = false;
    el("notice-days").value = "";
    el("announcement-recipients").hidden = !notice;
    el("template-publish").hidden = notice;
    el("announcement-new").hidden = notice;
    el("template-preview-hint").textContent = notice ?
      t("选择收件人并确认后才会发送。不会改变任何用户的权益。", "Only sent after recipient selection and confirmation. No access changes.") : defaultHint;
    field("body").rows = notice ? 10 : 4;
    el("template-title").textContent = kinds[kind];
    el("template-button-text").hidden = staffKinds.has(kind);
    el("example-days").hidden = !days;
    el("example-benefits").hidden = !benefits;
    el("template-examples").hidden = !days && !benefits;
    el("template-rules").textContent = notice ?
      t("可直接写版本号、日期和天数。只需填写主题和正文，按钮留空即可隐藏。", "Write versions, dates and days directly. Only the subject and message are required. Leave the button blank to hide it.") :
      days || benefits ?
      t("可填写版本号和日期。实际调整请用下方变量，勿填写具体用量。只想发消息可转为自由通知。", "Versions and dates are welcome. Use the placeholders for actual changes and omit usage figures. For a separate message, copy to a notice.") :
      staffKinds.has(kind) ? t("仅发送给管理员。具体情况由系统补充。", "Administrators only. Details are added automatically.") :
        t("专属邀请链接由系统添加，预览使用示例。", "The invitation link is added automatically. Preview uses an example.");
    const tokens = el("template-tokens");
    tokens.replaceChildren();
    let target = field("body");
    for (const key of keys) field(key).onfocus = () => { target = field(key); };
    for (const token of [days && "{{daysAdded}}", benefits && "{{benefits}}"].filter(Boolean)) {
      tokens.append(button(token, "secondary", () => {
        const tail = target.value.slice(target.selectionEnd);
        const unit = token !== "{{daysAdded}}" || /^\s*(天|days?\b)/i.test(tail) ? "" : item.language === "zh" ? " 天" : " days";
        target.setRangeText(token + unit, target.selectionStart, target.selectionEnd, "end");
        target.focus();
        changed();
      }));
    }
    tokens.hidden = !tokens.children.length;
    renderVersions();
    applyFields(current.draft ?? current.fields);
    workspace.hidden = false;
    status("template-state", "");
    status("draft-status", current.draft ? t("已载入草稿", "Draft loaded") : t("修改后自动保存草稿", "Changes are saved as a draft"));
    refreshPreview(0);
  }
  function changed() {
    if (!current || publishing) return;
    version.value = "";
    clearTimeout(draftTimer);
    if (!conflict) {
      status("draft-status", t("草稿尚未保存", "Unsaved draft"));
      draftTimer = setTimeout(() => void save(false), 900);
    }
    refreshPreview();
  }
  editor.addEventListener("input", event => { if (event.target !== el("notice-days")) changed(); });
  el("notice-insert").addEventListener("click", () => {
    if (current?.kind !== "announcement" || publishing) return;
    const control = el("notice-days"), days = control.valueAsNumber;
    if (!Number.isSafeInteger(days) || days < 1) {
      control.focus();
      control.setCustomValidity(t("请填写实际增加的天数。", "Enter the number of days granted."));
      control.reportValidity();
      control.setCustomValidity("");
      return;
    }
    const body = field("body"), en = current.language === "en";
    const marker = dayMarker(current.language);
    if (keys.some(key => field(key).value.includes(marker))) {
      for (const key of keys) field(key).value = field(key).value.replaceAll(marker, String(days));
    } else {
      const line = en ?
        `To thank you for your early support, we’ve extended your Gloss trial by ${days} ${days === 1 ? "day" : "days"}. The extension is already active on your account.` :
        `为表歉意，也感谢你一直以来的支持，我们已将你的 Gloss 体验期延长 ${days} 天。延期已自动生效，无需额外操作。`;
      const paragraphs = body.value.trim() ? body.value.trim().split(/\n\s*\n/) : [];
      const at = body.value === current.defaults.body ? 3 : paragraphs.length;
      paragraphs.splice(at, 0, line);
      body.value = paragraphs.join("\n\n");
    }
    el("notice-extension").open = false;
    body.focus();
    changed();
  });
  el("template-defaults").addEventListener("click", () => { applyFields(current.defaults); changed(); });
  version.addEventListener("change", () => {
    const prior = version.value === "live" ? current.fields : current.history?.find((h) => "v" + h.version === version.value)?.fields;
    if (prior) { applyFields(prior); changed(); }
  });

  // One write in flight. A late draft response must never replace a newer local edit.
  async function save(publish) {
    clearTimeout(draftTimer);
    const item = current;
    if (!item || conflict) return false;
    while (saveTask) if (!await saveTask) return false;
    if (current !== item || conflict) return false;
    const values = fields();
    if (!publish && same(item.draft ?? item.fields, values)) {
      status("draft-status", item.draft ? t("草稿已保存", "Draft saved") : t("与已发布版本一致", "No changes"));
      return true;
    }
    if (publish && signedRevision !== JSON.stringify(values)) return false;
    status("draft-status", publish ? t("正在发布…", "Publishing…") : t("正在保存草稿…", "Saving draft…"));
    const request = api("mail/templates/" + (publish ? "publish" : "draft"),
      { kind: item.kind, language: item.language, revision: item.revision, fields: values }).then((updated) => {
      if (current !== item) return false;
      Object.assign(item, updated);
      renderVersions();
      if (same(fields(), values)) status("draft-status", publish ? t("模板已发布", "Template published") : t("草稿已保存", "Draft saved"));
      if (publish) refreshPreview(0);
      return true;
    }).catch((error) => {
      if (item !== current || fail(error)) return false;
      conflict = error.status === 409;
      el("template-reload").hidden = !conflict;
      status("draft-status", conflict ? t("其他管理员已修改模板，请保留当前文字后重新载入。", "This template changed. Copy your edits before reloading.") : errorText(error), true);
      return false;
    }).finally(() => { if (saveTask === request) { saveTask = null; updateButtons(); } });
    saveTask = request;
    updateButtons();
    return request;
  }
  el("template-save").addEventListener("click", () => void save(false));
  const announcement = createAnnouncement(ui, {
    displayPreview, language,
    completed(item) {
      if (current?.kind !== "announcement" || current.language !== item.language) return;
      Object.assign(current, item);
      activate(current);
      status("draft-status", t("已保存发送版本", "Sent version saved"));
    },
    history() {
      mode(true);
      deliveries.form.reset();
      filter.kind.value = "announcement";
      void deliveries.read();
    },
  });
  el("announcement-recipients").addEventListener("click", async () => {
    const item = current;
    if (item?.kind !== "announcement" || !signedRevision || publishing || conflict) return;
    if (!await save(false) || current !== item || signedRevision !== JSON.stringify(fields())) return;
    void announcement.open(item);
  });

  // Invalid adjustment copy cannot be auto-saved. Offer a way out that neither
  // publishes the adjustment nor silently replaces a different announcement draft.
  async function copyNotice() {
    const item = current;
    if (!item || publishing) return;
    const target = cache.find(row => row.kind === "announcement" && row.language === item.language);
    if (!target) return;
    clearTimeout(draftTimer);
    const ticket = ++choice;
    if (saveTask) await saveTask;
    if (item !== current || ticket !== choice) return;
    clearTimeout(draftTimer);
    const copy = fields();
    for (const key of ["subject", "intro", "button", "footer"]) {
      if (copy[key] === item.defaults[key]) copy[key] = target.defaults[key];
    }
    const marker = dayMarker(item.language);
    for (const key of keys) copy[key] = copy[key].replaceAll("{{daysAdded}}", marker)
      .replaceAll("{{benefits}}", item.language === "en" ? "[Enter benefits]" : "【填写权益名称】");
    if (target.draft && !same(target.draft, copy) && !await ask({
      title: t("替换自由通知草稿？", "Replace the notice draft?"),
      message: t("已有一份自由通知草稿。继续会用当前内容替换它，已发送的版本不受影响。", "This will replace the current notice draft. Sent versions are unchanged."),
      ok: t("替换草稿", "Replace draft"),
    })) {
      picker.value = item.kind;
      if (item === current && !conflict) void save(false);
      return;
    }
    if (item !== current) return;
    activate(target);
    applyFields(copy);
    el("notice-extension").open = keys.some(key => copy[key].includes(marker));
    workspaceMode(false);
    changed();
    field("body").focus();
  }
  el("announcement-copy").addEventListener("click", () => void copyNotice());
  el("template-publish").addEventListener("click", async () => {
    if (publishing || !current) return;
    publishing = true;
    clearTimeout(draftTimer);
    updateButtons();
    const item = current;
    const yes = await ask({ title: t("发布这个模板？", "Publish template?"),
      message: kinds[item.kind] + " · " + language(item.language) + t("。仅影响之后创建的邮件，不会立即发信。", ". Only future messages will use this version. No email will be sent now."),
      ok: t("确认发布", "Publish"), danger: false });
    if (item === current && yes) await save(true);
    publishing = false;
    updateButtons();
    if (!yes && current === item) void save(false);
  });

  async function choose(kind, language, targetVersion) {
    if (!cache) return;
    const ticket = ++choice;
    const item = cache.find((i) => i.kind === kind && i.language === language);
    if (!item) return status("template-state", t("此语言的模板尚不可用。", "Template unavailable for this language."), true);
    if (current) {
      const before = current, edits = fields();
      const saved = await save(false);
      if (ticket !== choice || current !== before) return;
      // An input event during a slow save has its own pending draft. Do not
      // cancel that timer or overwrite its text with the newly selected editor.
      if (!saved || !same(edits, fields())) {
        picker.value = before.kind;
        lang.value = before.language;
        if (!saved && kind === "announcement" && !el("announcement-copy").hidden) await copyNotice();
        return;
      }
    }
    if (ticket !== choice || !cache) return;
    activate(item);
    workspaceMode(false);
    if (targetVersion === 0 && item.version !== 0) {
      status("template-state", t("发信时使用系统默认模板。可点击“恢复默认”载入草稿。", "This message used the system default. Restore the default to load it as a draft."));
    } else if (targetVersion && targetVersion !== item.version) {
      const historic = item.history?.find((h) => h.version === targetVersion);
      if (historic) {
        status("template-state", t(`发信时使用 v${targetVersion}，可在“载入版本”中查看。`, `Sent with v${targetVersion}. View it in Load version.`));
      } else status("template-state", t("历史版本已过保留期。", "This version is no longer retained."));
    }
  }
  picker.addEventListener("change", () => void choose(picker.value, lang.value));
  el("announcement-new").addEventListener("click", () => {
    mode(false);
    void loadTemplates("announcement", lang.value);
  });
  lang.addEventListener("change", () => void choose(picker.value, lang.value));
  async function loadTemplates(kind, language, targetVersion) {
    if (cache) {
      if (kind) await choose(kind, language, targetVersion);
      return;
    }
    const ticket = ++pendingRead;
    status("template-state", t("正在读取模板…", "Loading templates…"));
    el("template-reload").hidden = true;
    try {
      const data = await api("mail/templates");
      if (ticket !== pendingRead) return;
      cache = data.items;
      await choose(kind || picker.value, language || lang.value, targetVersion);
    } catch (error) {
      if (ticket !== pendingRead || fail(error)) return;
      status("template-state", errorText(error), true);
      el("template-reload").hidden = false;
    }
  }
  el("template-reload").addEventListener("click", async () => {
    if (current && !await ask({ title: t("重新载入模板？", "Reload?"), message: t("将丢弃未保存的编辑。", "Unsaved edits will be discarded."),
      ok: t("重新载入", "Reload") })) return;
    clearTimeout(draftTimer);
    workspace.hidden = true;
    current = cache = null;
    await loadTemplates();
  });

  let latestCount = 0;
  function showCount({ issues }) {
    if (!Number.isFinite(issues)) return;
    el("mail-count").textContent = String(issues);
    el("mail-note").textContent = issues ? t("查看需处理的邮件", "Review issues") : t("暂无投递问题", "No delivery issues");
    el("mail-metric").classList.toggle("warn", issues > 0);
    el("mail-metric").title = t("读取于 ", "Loaded ") + when(Date.now());
  }
  async function count() {
    const ticket = ++latestCount;
    try {
      const result = await api("mail/deliveries?issues=1");
      if (ticket === latestCount) showCount(result);
    } catch (error) {
      if (ticket !== latestCount || fail(error)) return;
      el("mail-count").textContent = "—";
      el("mail-note").textContent = t("记录暂不可用", "History unavailable");
      el("mail-metric").classList.add("warn");
    }
  }
  const retried = new Set();
  async function retry(item, opener) {
    if (retried.has(item.id) || !item.canRetry || !await ask({ title: t("仅重试这封邮件？", "Retry this message only?"),
      message: [item.maskedEmail, kindLabel(item.kind), t("使用发送时的模板，不重复调整权益。", "Uses the original template without changing benefits.")].filter(Boolean).join(" · "),
      ok: t("确认重试", "Retry"), danger: false })) return;
    retried.add(item.id);
    opener.disabled = true;
    const session = epoch;
    try {
      const result = await api("mail/deliveries/" + encodeURIComponent(item.id) + "/retry", {});
      if (session !== epoch) return;
      toast(statusLabel(result.mail.status), { tone: result.mail.canRetry ? "error" : "info" });
    } catch (error) {
      if (session !== epoch || fail(error)) return;
      toast(errorText(error), { tone: "error" });
    } finally {
      retried.delete(item.id);
      if (epoch === session) { opener.disabled = false; void deliveries.read(); }
    }
  }
  function delivery(item, compact = false) {
    const row = node("article", "record"), header = node("div", "record-top");
    const tone = ["delivered", "opened", "clicked"].includes(item.status) ? "active"
      : ["failed", "complained", "bounced", "suppressed", "unknown"].includes(item.status) ? "failed" : "pending";
    header.append(node("span", "chip chip-" + tone, statusLabel(item.status)),
      node("strong", "", kindLabel(item.kind)), node("span", "hint record-time", when(item.updatedAt || item.createdAt) ?? "—"));
    row.append(header, node("p", "hint", [item.maskedEmail, language(item.language), item.version === 0 ? t("系统默认", "System default") : "v" + item.version, item.reason].filter(Boolean).join(" · ")));
    if (!compact) {
      const actions = node("div", "record-actions");
      if (item.inviteId) actions.append(button(t("查看邀请", "Invitation"), "link", (opener) => openDetails(item.inviteId, opener)));
      if (Number.isInteger(item.version) && Object.hasOwn(kinds, item.kind)) actions.append(button(t("查看模板", "Template"), "link", () => {
        mode(false);
        void loadTemplates(item.kind, item.language, item.version);
      }));
      if (item.canRetry) actions.append(button(t("仅重试邮件", "Retry email only"), "secondary", (opener) => retry(item, opener)));
      if (actions.children.length) row.append(actions);
    }
    return row;
  }
  const deliveries = records({ ...ui, id: "delivery", endpoint: "mail/deliveries", render: (item) => delivery(item), loaded: showCount,
    prepare(params) {
      if (params.get("status") === "issues") {
        params.delete("status");
        params.set("issues", "1");
      }
    },
  });
  async function perInvite(id, target) {
    target.textContent = t("正在读取…", "Loading…");
    try {
      const data = await api("mail/deliveries?inviteId=" + encodeURIComponent(id));
      if (!target.isConnected) return;
      target.replaceChildren(...data.items.slice(0, 3).map((item) => delivery(item, true)));
      if (!data.items.length) target.textContent = t("没有相关记录。", "No matching records.");
    } catch (error) {
      if (!fail(error)) target.textContent = t("暂时读不到投递记录。", "Delivery history unavailable.");
    }
  }
  function mode(history) {
    el("delivery-panel").hidden = el("mail-sync").hidden = !history;
    el("announcement-new").hidden = !history && current?.kind === "announcement";
    el("template-panel").hidden = history;
    el("show-templates").setAttribute("aria-pressed", String(!history));
    el("show-deliveries").setAttribute("aria-pressed", String(history));
  }
  function open(id, issues = false) {
    mode(true);
    deliveries.form.reset();
    deliveries.form.querySelector(".advanced-filters").open = Boolean(id);
    filter.inviteId.value = id;
    filter.status.value = issues ? "issues" : "";
    selectTab("mail", true, false);
  }
  el("mail-metric").addEventListener("click", () => open("", true));
  el("show-templates").addEventListener("click", () => { mode(false); void loadTemplates(); });
  el("show-deliveries").addEventListener("click", () => { mode(true); void deliveries.read(); });
  el("mail-sync").addEventListener("click", async (event) => {
    const control = event.currentTarget, session = epoch;
    control.disabled = true;
    try {
      const result = await api("mail/deliveries/sync", {});
      if (session !== epoch) return;
      if (result?.unavailable || result?.sendingOnly) toast(t("部分邮件状态暂时无法同步，请核查服务授权。", "Some statuses are unavailable. Check provider permissions."), { tone: "error" });
      else toast(t("已同步投递状态。", "Delivery status updated."));
      await deliveries.read();
    } catch (error) {
      if (session === epoch && !fail(error)) toast(errorText(error), { tone: "error" });
    } finally { control.disabled = false; }
  });
  function clear() {
    announcement.clear();
    epoch++; pendingRead++; latestPreview++; latestCount++; choice++;
    clearTimeout(previewTimer); clearTimeout(draftTimer);
    cache = current = saveTask = signedRevision = currentPreview = null;
    conflict = publishing = false;
    applyFields({});
    picker.selectedIndex = lang.selectedIndex = 0;
    for (const id of ["template-preview", "template-changes", "template-version", "notify-content", "notify-recipient", "draft-status", "mail-note", "template-state"]) el(id).replaceChildren();
    workspace.hidden = true;
    deliveries.clear();
    mode(false);
  }
  return {
    open, perInvite, clear, count, statusLabel, kindLabel, language, displayPreview,
    enter() { if (el("delivery-panel").hidden) void loadTemplates(); else void deliveries.read(); },
    refresh() { if (el("panel-mail").hidden || el("delivery-panel").hidden) void count(); else void deliveries.read(false, true); },
  };
}
