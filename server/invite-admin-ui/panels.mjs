// Static markup only. API values are rendered with textContent in the browser.
export function diagnosticsPanel(t, tabs) {
  return `<section class="panel" id="panel-diagnostics" ${tabs ? 'role="tabpanel" aria-labelledby="tab-diagnostics"' : 'aria-labelledby="diagnostic-title"'} hidden>
    <div class="section-title">
      <h2 id="diagnostic-title">${t("服务异常", "Service incidents")}</h2>
      <button type="button" class="secondary" id="diagnostic-reload">${t("重新读取", "Reload")}</button>
    </div>
    <p class="hint" id="diagnostic-summary"></p>
    <details class="day-history" id="diagnostic-days" hidden>
      <summary>${t("最近 30 天汇总（UTC）", "Last 30 days (UTC)")}</summary>
      <div id="diagnostic-day-list"></div>
    </details>
    <form class="filters compact-filters" id="diagnostic-filters">
      <label>${t("时间范围", "Period")}<select name="period">
        <option value="1">${t("最近一天", "Last day")}</option>
        <option value="hour">${t("最近一小时", "Last hour")}</option>
        <option value="today">${t("今天（UTC）", "Today (UTC)")}</option>
        <option value="">${t("全部记录", "All records")}</option>
      </select></label>
      <label>${t("类型", "Source")}<select name="kind">
        <option value="">${t("全部类型", "All sources")}</option>
        <option value="upstream">${t("上游服务", "Upstream")}</option>
        <option value="gate">${t("网关拦截", "Gateway")}</option>
        <option value="mail">${t("邮件投递", "Email")}</option>
      </select></label>
      <label>${t("结果", "Result")}<select name="outcome">
        <option value="">${t("全部结果", "All results")}</option>
        <option value="failed">${t("最终失败", "Failed")}</option>
        <option value="recovered">${t("已恢复", "Recovered")}</option>
      </select></label>
      <details class="advanced-filters">
        <summary>${t("按邀请、功能、服务商或原因查找", "Search by invitation, feature, provider or reason")}</summary>
        <div>
          <label>${t("邀请编号", "Invitation ID")}<input name="inviteId" type="search" maxlength="64" autocomplete="off"></label>
          <label>${t("功能", "Feature")}<input name="route" type="search" placeholder="stt / translate" maxlength="64"></label>
          <label>${t("服务商", "Provider")}<input name="provider" type="search" placeholder="OpenRouter" maxlength="64"></label>
          <label>${t("原因", "Reason")}<input name="reason" type="search" placeholder="timeout" maxlength="80"></label>
        </div>
      </details>
      <button type="submit" class="secondary">${t("筛选", "Filter")}</button><button type="reset" class="link">${t("重置", "Reset")}</button>
    </form>
    <p id="diagnostic-state" role="status" class="hint"></p>
    <div id="diagnostic-results" class="record-list"></div>
    <button id="diagnostic-more" class="secondary" type="button" hidden>${t("查看更多", "Load more")}</button>
  </section>`;
}

export function inviteDetails(t) {
  return `<dialog id="invite-details" aria-labelledby="invite-details-title">
    <div class="section-title"><h2 id="invite-details-title">${t("邀请详情", "Invitation details")}</h2>
      <button type="button" class="secondary" data-close>${t("关闭", "Close")}</button></div>
    <p class="hint" id="invite-details-status" role="status"></p>
    <div id="invite-detail-body"></div>
  </dialog>`;
}

export function adjustmentMail(t) {
  return `<div id="adjust-mail">
    <label class="check-line"><input id="adjust-notify" class="invite-checkbox" type="checkbox" disabled>
      ${t("同时发送邮件通知", "Also send an email notification")}</label>
    <p class="hint" id="adjust-mail-note"></p>
    <div id="notify-preview" hidden>
      <p class="hint" id="notify-recipient"></p>
      <div id="notify-content" class="mail-preview" aria-live="polite"></div>
      <button id="notify-reload" type="button" class="link" hidden>${t("重新预览", "Preview again")}</button>
    </div>
  </div>`;
}

export function mailPanel(t) {
  return `<section class="panel" id="panel-mail" role="tabpanel" aria-labelledby="tab-mail" hidden>
    <div class="section-title">
      <div class="switcher" role="group" aria-label="${t("邮件中心", "Email center")}">
        <button id="show-templates" aria-pressed="true" type="button">${t("邮件模板", "Templates")}</button>
        <button id="show-deliveries" aria-pressed="false" type="button">${t("发送记录", "Delivery history")}</button>
      </div>
      <button class="secondary" id="announcement-new" type="button">${t("写自由通知", "Write a notice")}</button>
      <button class="secondary" id="mail-sync" type="button" hidden>${t("同步投递状态", "Sync delivery status")}</button>
    </div>
    <div id="template-panel">
      <p id="template-state" class="hint" role="status"></p>
      <button id="template-reload" type="button" class="secondary" hidden>${t("重新载入模板", "Reload templates")}</button>
      <div id="template-workspace" hidden>
        <div class="template-options">
          <label>${t("用途", "Template")}<select id="template-kind"></select></label>
          <label>${t("邮件语言", "Email language")}<select id="template-language"><option value="zh">简体中文</option><option value="en">English</option></select></label>
          <label>${t("载入版本", "Load version")}<select id="template-version"></select></label>
          <button type="button" class="link" id="template-defaults">${t("恢复默认", "Restore default")}</button>
        </div>
        <div class="switcher mobile-modes" role="group" aria-label="${t("工作区", "Workspace")}">
          <button type="button" id="edit-mode" aria-pressed="true">${t("编辑", "Edit")}</button>
          <button type="button" id="preview-mode" aria-pressed="false">${t("预览", "Preview")}</button>
        </div>
        <div class="template-columns">
          <div class="editor card" id="template-editor">
            <div class="section-title"><h2 id="template-title"></h2><span class="hint" id="template-revision"></span></div>
            <p class="hint" id="template-rules"></p>
            <button type="button" class="link" id="announcement-copy" hidden>${t("转为自由通知", "Copy to a free-form notice")}</button>
            <div id="template-tokens"></div>
            <label>${t("主题", "Subject")}<input name="subject" autocomplete="off"></label>
            <label>${t("开头", "Opening")}<textarea name="intro" rows="2"></textarea></label>
            <label>${t("正文", "Message")}<textarea name="body" rows="4"></textarea></label>
            <details class="template-diff" id="notice-extension" hidden>
              <summary>${t("插入延期说明", "Insert an extension note")}</summary>
              <div class="notice-extension-fields">
                <label>${t("已实际增加的天数", "Days already granted")}<input type="number" min="1" step="1" inputmode="numeric" id="notice-days"></label>
                <button type="button" class="secondary" id="notice-insert">${t("插入正文", "Insert into message")}</button>
              </div>
              <p class="hint">${t("只插入文字。请先确认这些用户的体验已延期。", "Text only. Check that recipients have already received the extension.")}</p>
            </details>
            <label id="template-button-text">${t("按钮文字", "Button text")}<input name="button" autocomplete="off"></label>
            <label>${t("落款和回复说明", "Signature and reply instructions")}<textarea name="footer" rows="2"></textarea></label>
            <details class="template-diff"><summary>${t("与已发布版本对比", "Compare with live version")}</summary><div id="template-changes"></div></details>
          </div>
          <div class="card preview-column">
            <div class="section-title"><h2>${t("实时预览", "Live preview")}</h2>
              <select id="template-device" aria-label="${t("预览方式", "Preview format")}">
                <option value="desktop">${t("电脑", "Desktop")}</option>
                <option value="phone">${t("手机", "Mobile")}</option>
                <option value="plain">${t("纯文本", "Plain text")}</option>
              </select>
            </div>
            <p class="hint" id="template-preview-hint">${t("使用示例数据。编辑、预览和发布模板都不会发信。", "Uses sample values. Editing, previewing and publishing do not send email.")}</p>
            <div id="template-examples" class="section-title">
              <label id="example-days">${t("示例天数", "Sample days")}<input type="number" id="sample-days" min="1" max="30" value="7"></label>
              <label id="example-benefits">${t("示例权益", "Sample benefits")}<select id="sample-benefits">
                <option value="speechMinutes,deepAnswers">${t("语音转写、深度回答", "Transcription and in-depth answers")}</option>
                <option value="speechMinutes">${t("仅语音转写", "Transcription only")}</option>
                <option value="answers,webSearches">${t("问答、联网搜索", "Answers and web search")}</option>
              </select></label>
            </div>
            <p role="status" id="template-preview-state" class="hint"></p>
            <div class="mail-preview" id="template-preview"></div>
          </div>
        </div>
        <div class="template-actions">
          <span id="draft-status" class="hint" role="status"></span>
          <button type="button" id="template-save" class="secondary">${t("保存草稿", "Save draft")}</button>
          <button type="button" id="template-publish" class="primary">${t("发布模板", "Publish template")}</button>
          <button type="button" id="announcement-recipients" class="primary" hidden>${t("选择收件人", "Choose recipients")}</button>
        </div>
      </div>
    </div>
    <dialog id="announcement-dialog" aria-labelledby="announcement-heading">
      <div class="section-title">
        <h2 id="announcement-heading" tabindex="-1">${t("选择收件人", "Choose recipients")}</h2>
        <button type="button" class="link" data-close>${t("关闭", "Close")}</button>
      </div>
      <div id="announcement-pick" class="notice-step">
        <p class="hint">${t("按申请时间从新到旧排列。只列出已发邀请的用户，已撤销、退信和投诉的地址会被排除。", "Newest applications first. Only invited users are listed. Revocations, bounces and complaints are excluded.")}</p>
        <div class="notice-filters">
          <input type="search" id="announcement-search" autocomplete="off" placeholder="${t("搜索邮箱", "Search email")}" aria-label="${t("搜索邮箱", "Search email")}">
          <select id="announcement-filter" aria-label="${t("邀请状态", "Invitation status")}">
            <option value="">${t("全部状态", "Any status")}</option>
            <option value="pending">${t("未激活", "Not activated")}</option>
            <option value="active">${t("使用中", "Active")}</option>
            <option value="expired">${t("已到期", "Expired")}</option>
          </select>
          <select id="announcement-language" aria-label="${t("用户语言", "User language")}">
            <option value="">${t("全部语言", "All languages")}</option>
            <option value="zh">简体中文</option><option value="en">English</option>
          </select>
        </div>
        <div class="section-title">
          <label class="check-line"><input class="invite-checkbox" type="checkbox" id="announcement-all">${t("全选筛选结果", "Select matches")}</label>
          <button type="button" class="link" id="announcement-none">${t("清空选择", "Clear selection")}</button>
        </div>
        <div id="announcement-list"></div>
        <div class="section-title">
          <span id="announcement-count" class="hint" role="status"></span>
          <button type="button" id="announcement-review" class="primary" disabled>${t("核对通知", "Review notice")}</button>
        </div>
      </div>
      <div id="announcement-check" class="notice-step" hidden>
        <p class="hint" id="announcement-summary"></p>
        <div id="announcement-addresses"></div>
        <div class="mail-preview" id="announcement-message"></div>
        <p class="hint">${t("仅限试用服务通知，请勿发送推广邮件。系统会保存这版通知并逐封发送。发信不会调整权益，请核实文中的天数。", "For trial service notices only. No promotions. This version will be saved and sent individually. Sending does not change access, so check any days mentioned.")}</p>
        <div class="dialog-actions">
          <button type="button" id="announcement-back" class="secondary">${t("返回选择", "Back")}</button>
          <button type="button" id="announcement-send" class="primary">${t("确认发送", "Confirm send")}</button>
        </div>
      </div>
      <p class="hint" id="announcement-error" role="alert"></p>
      <p id="announcement-result" role="status"></p>
      <button type="button" class="secondary" id="announcement-history" hidden>${t("查看发送记录", "View delivery history")}</button>
    </dialog>
    <div id="delivery-panel" hidden>
      <form class="filters compact-filters" id="delivery-filters">
        <label>${t("用途", "Template")}<select name="kind"></select></label>
        <label>${t("投递状态", "Delivery status")}<select name="status"></select></label>
        <details class="advanced-filters">
        <summary>${t("按语言、时间或邀请查找", "Search by language, date or invitation")}</summary>
        <div>
        <label>${t("语言", "Language")}<select name="language"><option value="">${t("全部语言", "Any language")}</option><option value="zh">简体中文</option><option value="en">English</option></select></label>
        <label>${t("时间范围", "Period")}<select name="period">
          <option value="">${t("不限时间", "Any time")}</option>
          <option value="1">${t("最近一天", "Last day")}</option>
          <option value="7">${t("最近七天", "Last week")}</option>
        </select></label>
        <label>${t("邀请编号", "Invitation ID")}<input name="inviteId" type="search" maxlength="64" autocomplete="off"></label>
        </div>
        </details>
        <button type="submit" class="secondary">${t("筛选", "Filter")}</button>
        <button type="reset" class="link">${t("重置", "Reset")}</button>
      </form>
      <p class="hint" id="delivery-state" role="status"></p>
      <div id="delivery-results" class="record-list"></div>
      <button class="secondary" type="button" id="delivery-more" hidden>${t("查看更多", "Load more")}</button>
    </div>
  </section>`;
}
