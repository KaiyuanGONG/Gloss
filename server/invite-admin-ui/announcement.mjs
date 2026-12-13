// The audience is read only after the administrator chooses to review a notice.
// Keep addresses in this dialog, out of the editor, saved drafts and previews.
export function createAnnouncement({ el, node, t, api, errorText, fail, when }, { displayPreview, language, completed, history }) {
  const dialog = el("announcement-dialog");
  const pick = el("announcement-pick"), check = el("announcement-check"), result = el("announcement-result");
  const heading = el("announcement-heading"), error = el("announcement-error"), list = el("announcement-list");
  const all = el("announcement-all"), review = el("announcement-review"), send = el("announcement-send");
  const search = el("announcement-search"), filter = el("announcement-filter"), locale = el("announcement-language");
  const addresses = el("announcement-addresses"), message = el("announcement-message");
  const states = { active: t("使用中", "Active"), pending: t("未激活", "Not activated"), expired: t("已到期", "Expired") };
  const selected = new Set();
  let audience = [], visible = [], snapshot, request, session = 0, busy = false;

  function reset() {
    session++;
    selected.clear();
    audience = visible = [];
    snapshot = request = null;
    busy = false;
    list.replaceChildren();
    addresses.replaceChildren();
    message.replaceChildren();
    search.value = filter.value = locale.value = "";
    error.textContent = result.textContent = "";
    el("announcement-count").textContent = el("announcement-summary").textContent = "";
    el("announcement-history").hidden = check.hidden = true;
    pick.hidden = false;
    send.disabled = false;
    el("announcement-back").disabled = false;
    all.checked = all.indeterminate = false;
    all.disabled = review.disabled = true;
  }
  function clear() {
    if (dialog.open) dialog.close();
    reset();
  }
  dialog.addEventListener("close", () => { if (!dialog.open) reset(); });
  function count() {
    const n = selected.size;
    const matched = visible.filter(row => selected.has(row.inviteId)).length;
    all.checked = visible.length > 0 && matched === visible.length;
    all.indeterminate = matched > 0 && matched < visible.length;
    all.disabled = !visible.length;
    el("announcement-none").disabled = !n;
    review.disabled = busy || !n || n > 500;
    el("announcement-count").textContent = n > 500 ? t("每批最多 500 人，请缩小选择范围。", "Choose up to 500 recipients at a time.") :
      t(`共选 ${n} 人，当前显示 ${matched}/${visible.length} 人已选`, `${n} selected · ${matched}/${visible.length} visible selected`);
  }
  function render() {
    request = null;
    const q = search.value.toLowerCase().trim();
    visible = audience.filter(row => row.email.toLowerCase().includes(q) &&
      (!filter.value || filter.value === row.status) && (!locale.value || locale.value === row.language));
    list.replaceChildren();
    if (!visible.length) list.append(node("p", "hint", t("没有符合条件的用户。", "No matching users.")));
    for (const row of visible) {
      const label = node("label", "check-line notice-contact");
      const box = node("input", "invite-checkbox");
      box.type = "checkbox";
      box.checked = selected.has(row.inviteId);
      box.onchange = () => {
        if (box.checked) selected.add(row.inviteId); else selected.delete(row.inviteId);
        count();
      };
      const caption = node("span", "", row.email);
      caption.append(node("span", "hint", [states[row.status], language(row.language), when(row.requestedAt)].join(" · ")));
      label.append(box, caption);
      list.append(label);
    }
    count();
  }
  for (const control of [search, filter, locale]) control.addEventListener("input", render);
  el("announcement-none").onclick = () => { selected.clear(); render(); };
  all.onchange = () => {
    for (const row of visible) {
      if (all.checked) selected.add(row.inviteId); else selected.delete(row.inviteId);
    }
    render();
  };
  function showStep(title) {
    heading.textContent = title;
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  const choose = t("选择收件人", "Choose recipients");
  async function open(item) {
    reset();
    const ticket = session;
    snapshot = { language: item.language, revision: item.revision };
    heading.textContent = choose;
    list.append(node("p", "hint", t("正在读取…", "Loading…")));
    dialog.showModal();
    search.focus();
    try {
      const data = await api("mail/announcements/recipients");
      if (ticket !== session || !dialog.open) return;
      audience = data.items;
      render();
    } catch (e) {
      if (ticket !== session || fail(e)) return;
      list.replaceChildren();
      error.textContent = errorText(e);
    }
  }
  review.onclick = async () => {
    if (busy || !selected.size || !snapshot) return;
    const ticket = session;
    const input = { ...snapshot, inviteIds: [...selected] };
    busy = true;
    review.disabled = true;
    error.textContent = "";
    try {
      const data = await api("mail/announcements/preview", input);
      if (ticket !== session || !dialog.open) return;
      if (JSON.stringify(input.inviteIds) !== JSON.stringify([...selected])) {
        error.textContent = t("选择已变化，请重新核对。", "Selection changed. Review it again.");
        return;
      }
      request = { ...input, previewToken: data.previewToken, expiresAt: data.expiresAt };
      const n = data.recipients.filter(row => !row.duplicate).length;
      const skip = data.recipients.length - n;
      el("announcement-summary").textContent = [language(input.language), t(`将单独发送给 ${n} 人`, `Sending individually to ${n}`),
        skip && t(`${skip} 人已有相同记录，已跳过。可到发送记录核实。`, `${skip} identical messages skipped. Check delivery history.`)].filter(Boolean).join(" · ");
      addresses.replaceChildren(...data.recipients.map(row => node("p", row.duplicate ? "hint" : "",
        [row.email, language(row.language), states[row.status], row.duplicate && t("跳过", "Skipped")].filter(Boolean).join(" · "))));
      displayPreview(message, data, null, true);
      pick.hidden = true;
      check.hidden = false;
      send.disabled = n === 0;
      send.textContent = t(`确认发送给 ${n} 人`, `Send to ${n}`);
      showStep(t("核对通知", "Review notice"));
    } catch (e) {
      if (ticket === session && !fail(e)) error.textContent = errorText(e);
    } finally { if (ticket === session) { busy = false; count(); } }
  };
  el("announcement-back").onclick = () => {
    if (busy) return;
    request = null;
    check.hidden = true;
    pick.hidden = false;
    error.textContent = "";
    showStep(choose);
  };
  send.onclick = async () => {
    if (busy || !request || send.disabled) return;
    const ticket = session;
    busy = true;
    send.disabled = el("announcement-back").disabled = true;
    error.textContent = "";
    send.textContent = t("正在提交…", "Submitting…");
    try {
      const data = await api("mail/announcements/send", request);
      if (ticket !== session || !dialog.open) return;
      completed(data.item);
      showStep(t("已提交通知", "Notice submitted"));
      result.textContent = t(`${data.queued} 封已加入发送队列，跳过 ${data.skipped} 封重复通知。请在发送记录中查看投递结果。`,
        `${data.queued} queued, ${data.skipped} duplicates skipped. Check delivery history for results.`);
    } catch (e) {
      if (ticket !== session || fail(e)) return;
      showStep(t("请核实发送状态", "Check delivery status"));
      error.textContent = e.status === 409 || e.status === 400 ? errorText(e) :
        t("未收到明确结果。请先查看发送记录，避免重复发送。", "The result is uncertain. Check delivery history before trying again.");
    } finally {
      if (ticket === session) {
        busy = false;
        request = null;
        check.hidden = true;
        el("announcement-history").hidden = false;
      }
    }
  };
  el("announcement-history").onclick = () => { clear(); history(); };
  return { open, clear };
}
