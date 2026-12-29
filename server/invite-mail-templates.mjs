import { inviteError } from "./invite-store.mjs";

const names = {
  speechMinutes: ["语音转写", "transcription"], answers: ["问答", "answers"],
  deepAnswers: ["深度回答", "in-depth answers"], webSearches: ["联网搜索", "web search"],
};
const inviteKinds = ["approval", "resend"];
const adjustmentKinds = ["extend", "restore", "benefits", "extendBenefits", "restoreBenefits"];
export const templateKinds = [...inviteKinds, ...adjustmentKinds, "application", "quota", "announcement"];
export const isAdjustment = kind => adjustmentKinds.includes(kind);
const hasDays = kind => isAdjustment(kind) && kind !== "benefits";
const hasBenefits = kind => isAdjustment(kind) && /benefits/i.test(kind);
const keys = ["subject", "intro", "body", "button", "footer"];
const htmlEscape = value => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const paragraph = value => value ? `<p>${htmlEscape(value).replace(/\n/g, "<br>")}</p>` : "";

export function templateDefaults(kind, language) {
  if (!templateKinds.includes(kind) || !["zh", "en"].includes(language))
    throw inviteError(400, "模板类型或语言无效。 / Invalid template or language.");
  const en = language === "en";
  if (kind === "announcement") return en ? {
    subject: "Gloss v2.0.0 is here",
    intro: "",
    body: "Hi everyone,\n\nGloss v2.0.0 is now available. You can ask about a shared screen and switch between the explanation, code and captions in the floating window. On Windows you can also customize global shortcuts and use a phone on the same network as a second screen.\n\nWe’ve improved meeting minutes and stopped repeated requests when a trial runs out. Thank you for your feedback. Please reply if you have any questions.\n\nEnjoy!",
    button: "Open Gloss", footer: "The Gloss team",
  } : {
    subject: "Gloss v2.0.0 已上线",
    intro: "",
    body: "大家好，Gloss 已升级至 v2.0.0！\n\n现在可以根据共享画面提问，在悬浮窗里切换思路、代码和字幕。Windows 桌面版还可以自定义全局快捷键，把同一局域网内的手机用作副屏。\n\n这次也改进了会议纪要，修复了试用额度用完后仍反复请求的问题。感谢大家的反馈，有任何问题都可以直接回复这封邮件。\n\nEnjoy!",
    button: "打开 Gloss", footer: "Gloss 团队",
  };
  if (inviteKinds.includes(kind)) return en ? {
    subject: "Your 7-day Gloss trial invitation", intro: "Your Gloss trial invitation is ready.",
    body: "Your 7 days start with the first activation. Use the same invitation in the Web App (PWA) and the Windows Desktop App.",
    button: "Open Gloss and activate your trial",
    footer: "If you did not request this invitation, you can ignore this email. Reply here if you need help.",
  } : {
    subject: "你在 Gloss 申请的 7 天免费体验已开通", intro: "这是你在 meetgloss.com 提交申请后收到的专属 7 天体验邀请。",
    body: "体验从首次激活起计 7 天，在线网页版（PWA）和 Windows 桌面版可共用这一邀请。",
    button: "打开 Gloss 开始体验", footer: "如非本人申请，请直接忽略此邮件。有疑问可直接回复本邮件联系我们。",
  };
  if (kind === "application") return {
    subject: en ? "New Gloss trial application" : "Gloss 收到新的试用申请",
    intro: en ? "Please review this application in Gloss." : "请打开 Gloss 邀请管理查看这份试用申请。",
    body: "", button: "", footer: "",
  };
  if (kind === "quota") return {
    subject: en ? "Gloss trial usage reached 80%" : "Gloss 试用额度提醒（已达 80%）",
    intro: en ? "An invitation has reached the usage threshold." : "有试用邀请的额度使用已达到 80%。",
    body: "", button: "",
    footer: en ? "Limits are unchanged. Search for this invitation in Gloss to review it." :
      "系统未自动调整该邀请额度。同一邀请的同一项额度仅提醒一次。如需查看或调整，请打开 Gloss 邀请管理搜索上述编号。",
  };
  const restored = kind.startsWith("restore");
  const subject = !hasDays(kind) ? (en ? "Your Gloss trial benefits have increased" : "恭喜你，Gloss 体验权益已增加！")
    : restored ? (en ? "Welcome back to Gloss" : "欢迎回来，你的 Gloss 体验已恢复！")
    : en ? "Your Gloss trial has been extended by {{daysAdded}} days" : "恭喜你，Gloss 体验已延长 {{daysAdded}} 天！";
  const duration = restored
    ? (en ? "Your trial is active again for {{daysAdded}} days." : "你的 Gloss 体验已恢复，可以继续使用 {{daysAdded}} 天。")
    : (en ? "We’ve extended your Gloss trial by {{daysAdded}} days." : "你的 Gloss 体验已延长 {{daysAdded}} 天。");
  const benefits = en ? "We’ve increased your allowance for {{benefits}}." : "我们已为你增加了{{benefits}}的可用额度。";
  return {
    subject, intro: en ? (restored ? "Welcome back!" : "Good news!") : (restored ? "欢迎回来！" : "恭喜你！"),
    body: [hasDays(kind) && duration, hasBenefits(kind) && benefits].filter(Boolean).join(en ? " " : ""),
    button: en ? "Open Gloss" : "打开 Gloss",
    footer: en ? "If you have any questions, just reply to this email.\n\nThe Gloss team" : "有疑问可以直接回复这封邮件。\n\nGloss 团队",
  };
}

// Grant values come only from the adjustment. Check for private details in
// surrounding prose without treating release numbers, dates or ordinary counts
// as account data. This is a guard against accidental disclosure, not a parser.
const privateField = /分钟|分鐘|次数|次數|小时|小時|预算|預算|費用|费用|余额|餘額|剩余|剩餘|价格|價格|單價|单价|模型|不限|无限|标识符|邀请码|请求数|到期日|百分之|翻倍|通义|文心|豆包|深度求索|[\p{Sc}%]/u;
const privateTerms = /\b(?:minutes?|hours?|tokens?|quota|budget|balance|price|costs?|models?|unlimited|doubled?|tripled?|quadrupled?|(?:openai|chat)?gpt\w*|claude|deepseek|gemini|qwen|openrouter|grok|usd|eur|cny)\b/i;
const numeric = String.raw`[\p{N}零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁參肆伍陆陸柒捌玖拾佰仟廿卅卌俩倆仨]+`;
const quantity = String.raw`(?:${numeric}|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|dozen|score|hundred|thousand|million|[ivxlcdm]+)\b)`;
const unit = String.raw`(?:问答|回答|提问|请求|搜索|转写|权益|额度|(?:answers?|questions?|requests?|searches|transcriptions?|credits?|benefits?)\b)`;
const amountBefore = new RegExp(String.raw`${quantity}\s*(?:次|个|個|条|次深度|次联网|次语音|(?:of|extra|more|additional|api|deep|web|in-depth)\s+){0,3}\s*${unit}`, "iu");
const amountAfter = new RegExp(String.raw`${unit}\s*(?:[+:=]|增加|新增|共计|为|剩下|of)?\s*${quantity}`, "iu");
const countOnly = new RegExp(String.raw`(?:^|[\s:+]|(?:加|增|赠|送|可用|已用|共计|额外|获得)[了送]?\s*)${numeric}\s*次(?=$|[\s。,.!，！、])`, "u");

function containsPrivateDetails(value) {
  const prose = value.replaceAll("{{benefits}}", "权益").replaceAll("{{daysAdded}}", " ");
  return privateField.test(prose) || privateTerms.test(prose) || countOnly.test(prose)
    || amountBefore.test(prose) || amountAfter.test(prose);
}

export function validateTemplate(kind, language, fields, draft = false) {
  const defaults = templateDefaults(kind, language);
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).some(key => !keys.includes(key)))
    throw inviteError(400, "请检查邮件字段。 / Invalid template fields.");
  const clean = {};
  for (const key of keys) {
    const optional = kind === "announcement" && key !== "subject" && key !== "body";
    const value = optional && fields[key] === undefined ? "" : fields[key];
    const fail = (zh, en) => { throw inviteError(400, `${key} · ${zh} / ${en}`); };
    if (typeof value !== "string" || value.length > (key === "subject" ? 160 : key === "button" ? 60 : 1600))
      fail("内容过长或格式有误。", "Invalid text or length.");
    const normalized = value.normalize("NFKC");
    if (/[\p{Cf}\p{Zl}\p{Zp}\r\u0000-\u0009\u000b-\u001f\u007f<>@]/u.test(normalized) ||
        (["subject", "button"].includes(key) && /\n/.test(value)))
      fail("不允许插入标签、邮件头或地址。", "Markup, headers and addresses are not allowed.");
    if (!draft && !optional && defaults[key] && !value.trim()) fail("请填写此项。", "Required field.");
    if (!draft && kind === "announcement" && /【填写(?:天数|权益名称)】|\[Enter (?:days|benefits)\]/.test(value))
      fail("请将方括号中的提示改为实际天数或权益名称。", "Replace the marked text with the actual days or benefit names.");
    if (!defaults.button && key === "button" && value) fail("管理通知不使用按钮。", "No button for admin mail.");
    if (isAdjustment(kind) && !draft && /{{daysAdded}}(?!\s*(?:天|days?\b))/.test(value))
      fail("新增天数后必须标明天。", "Follow the added days with an explicit day unit.");
    const literal = value.replaceAll("{{daysAdded}}", hasDays(kind) ? " " : "{}")
      .replaceAll("{{benefits}}", hasBenefits(kind) ? " " : "{}").normalize("NFKC");
    const safeHost = inviteKinds.includes(kind) ? literal.replace(/\bmeetgloss\.com\b/g, "") : literal;
    // “大家好。Gloss” is a sentence break, not a link.
    if (/[{}]|:\/\/|www\.|(?:[\p{L}\p{N}]\.|[a-z\d]。)[a-z]{2,}\b/iu.test(safeHost))
      fail("请移除外部链接或无效变量。", "Remove links or unknown variables.");
    if (isAdjustment(kind) && containsPrivateDetails(normalized))
      fail("调整通知中，权益信息只能透露新增天数和权益名称。请移除具体用量、金额或模型名称。单独发公告可选“自由通知”。",
        "Only added days and benefit names may describe the grant. Remove usage figures, prices or model names. For separate updates, choose “Free-form notice”.");
    clean[key] = value.trim();
  }
  if (!draft && isAdjustment(kind)) {
    const text = clean.intro + clean.body;
    if ((hasDays(kind) && !text.includes("{{daysAdded}}")) || (hasBenefits(kind) && !text.includes("{{benefits}}")))
      throw inviteError(400, "自动通知的正文须保留本次调整的变量。想手写天数，请点「转为自由通知」。 / Keep the automatic placeholders or copy to a free-form notice to enter days yourself.");
  }
  return clean;
}

export function adjustmentVariables(additions) {
  const benefits = Object.keys(names).filter(key => additions[key] > 0);
  return { daysAdded: additions.days || 0, benefits };
}

export function renderMail({ language, kind, fields }, variables = {}) {
  const en = language === "en";
  const values = isAdjustment(kind) || kind === "announcement" ? validateTemplate(kind, language, fields) : { ...fields };
  let link;
  let extra = "";
  let socialText = "";
  let socialHtml = "";
  if (kind === "announcement") {
    // Announcements never inherit invitation links, sample data or account details.
    if (values.button) link = "https://app.meetgloss.com/";
  } else if (isAdjustment(kind)) {
    const { daysAdded, benefits, pending } = variables;
    if ((hasDays(kind) && (!Number.isSafeInteger(daysAdded) || daysAdded < 1 || daysAdded > 30)) ||
        (hasBenefits(kind) && (!Array.isArray(benefits) || !benefits.length || benefits.length > 4 ||
          benefits.some(key => typeof key !== "string" || !Object.hasOwn(names, key)))))
      throw inviteError(400, "预览示例无效。 / Invalid preview example.");
    const label = hasBenefits(kind)
      ? new Intl.ListFormat(en ? "en" : "zh-CN").format([...new Set(benefits)].map(key => names[key][Number(en)])) : "";
    for (const [key, value] of Object.entries(values)) {
      let text = value.replaceAll("{{benefits}}", label);
      if (en) text = text.replace(/{{daysAdded}}\s*days?\b/g, daysAdded === 1 ? "{{daysAdded}} day" : "{{daysAdded}} days");
      values[key] = text.replaceAll("{{daysAdded}}", String(daysAdded));
    }
    extra = pending ? (en ? "Use your original invitation to activate your trial." : "使用原来的邀请即可激活体验。")
      : en ? "Keep using your existing invitation. There’s no need to apply again." : "继续使用原来的邀请即可，无需重新申请。";
    link = "https://app.meetgloss.com/";
  } else if (inviteKinds.includes(kind)) {
    link = variables.link ?? "https://app.meetgloss.com/";
    const social = [
      [en ? "Douyin" : "抖音", variables.douyinUrl], [en ? "Xiaohongshu" : "小红书", variables.xiaohongshuUrl],
    ].filter(([, url]) => url);
    if (social.length) {
      const prefix = en ? "Demo videos & guides" : "实机演示与使用指南";
      socialText = prefix + (en ? ":\n" : "：\n") + social.map(([name, url]) => name + " " + url).join("\n");
      socialHtml = `<p>${htmlEscape(prefix)} · ${social.map(([name, url]) =>
        `<a href="${htmlEscape(url)}" style="color:#2454a0">${name}</a>`).join(" · ")}</p>`;
    }
  } else {
    extra = variables.details ?? (kind === "application" ? "example@example.test" : en ? "Demo · 80%" : "示例 · 80%");
    if (kind === "quota" && variables.suffix) values.subject += " · " + variables.suffix;
  }
  const { subject, intro, button, body, footer } = values;
  const url = link && htmlEscape(link);
  const cta = link ? `<p><a href="${url}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#2454a0;color:#fff;text-decoration:none">${htmlEscape(button)}</a></p>` : "";
  const fallback = inviteKinds.includes(kind) ? `<p>${en ? "If the button doesn’t open, copy this link." : "如果按钮无法打开，请复制完整链接。"}<br><span style="overflow-wrap:anywhere">${url}</span></p>` : "";
  const text = [intro, body, extra, link && button + "\n" + link, socialText, footer].filter(Boolean).join("\n\n");
  const html = `<!doctype html><html lang="${en ? "en" : "zh-CN"}"><head><meta charset="utf-8"></head><body style="font:16px/1.6 sans-serif;color:#20242a">
<main style="max-width:560px;margin:24px auto;padding:0 16px">
${paragraph(intro)}${paragraph(body)}${paragraph(extra)}${cta}${fallback}${socialHtml}${paragraph(footer)}
</main></body></html>`;
  return { subject, text, html };
}
