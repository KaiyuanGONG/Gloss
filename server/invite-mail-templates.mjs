import { inviteError } from "./invite-store.mjs";

const names = {
  speechMinutes: ["语音转写", "transcription"], answers: ["问答", "answers"],
  deepAnswers: ["深度回答", "in-depth answers"], webSearches: ["联网搜索", "web search"],
};
const inviteKinds = ["approval", "resend"];
const adjustmentKinds = ["extend", "restore", "benefits", "extendBenefits", "restoreBenefits"];
export const templateKinds = [...inviteKinds, ...adjustmentKinds, "application", "quota"];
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

// Only named, server-populated fields are accepted. Never interpolate an operator's
// notes, dates or raw additions into a user-facing adjustment message.
// Literal English words and Han characters are bounded to language for greetings,
// access, help and sign-offs. This also covers quantities with no decimal digits
// (e.g. 廿, 仨, a dozen), handwritten identifiers and provider/model names.
const english = new Set(`
  a aboard about access account activate activated activation active added additional after again all allowance
  allowances already also always an and announce another answers any anything anytime app apply appreciate
  are as assistance assistant at available back be been before being below benefit benefits
  best better bonus browser built button by call can caption captions care chance changes chat
  check cheers choosing class classes click colleagues community computer concerns congrats congratulations contact continue continued
  could customer d day days dear deep delighted depth desktop direct directly discover do don
  during email encounter enjoy especially everything excited existing experience experiences explore extended extending extension
  extra feature features feedback feel find for forward free friend friends from gave get give
  given giving glad gloss go good great greetings guides happy has have having hear hearing
  hello help helpful helps here hesitate hi hope how i ideas if improve improved improvement in
  included including increased increasing inform into invitation invite invitee is issues it join joining just
  keep kind kindly know latest learning let like link listen live ll longer looking love
  luck m made mail make meet meeting meetings message mobile more most much need needs
  new news next nice no notes now of on online open opens or original
  other our out part period phone place please pleased pleasure product productive pwa questions
  re reach read reader reading ready really recordings regards released renew renewed reply respond restored
  return returned right run s screen search see send sent service set settings share
  sharing sign simple simply sincerely slides smooth so some soon special start started student
  students study suggestions support surprise t take team tell thank thanks that the there think
  this thoughts time tips to today touch transcribing transcript transcription transcripts translation trial trust try
  trying unlocked upcoming update updated updates upgrade us use useful user using valid valued
  ve version very want warm warmest warmly we web welcome what whenever where will windows
  wish wishes with wonderful words work would write you your yours
`.trim().split(/\s+/));
const han = new Set(
  "你好您好大家亲爱的小伙伴朋友用户老师同学同事各位好久不见欢迎回来再次见到很高兴告诉分享这个好消息恭喜祝贺" +
  "您你们我咱的已有为是在和与也将了哦呢呀啦吧请就能又并还没不对如若可被来从后把给或及由此即更再多直接" +
  "非常特别真诚衷心感谢您的使用尝试选择支持信任鼓励喜欢认可厚爱陪伴热情关注加入参与耐心等待提供宝贵建议" +
  "体验试用已经延长延期加时增加新增追加赠送额外更多获得提升更新开通开好恢复生效继续正常可用时间天权益额度" +
  "现在您就可以直接打开进入前往返回收藏点击下方按钮开始继续原来的邀请激活无需重新申请操作同样登录使用" +
  "欢迎试试实时字幕语音转写问答深度回答联网搜索翻译双语记录会议纪要阶段总结分享内容功能查看整理探索轻松" +
  "在线网页版手机电脑桌面浏览器设备上切换日常学习工作生活课程课堂听课讲座沟通交流顺利高效带来帮助更好" +
  "如果在使用过程中遇到任何困难有疑问问题需要帮助了解更多或者想法意见建议反馈都欢迎随时联系我们也请不要客气" +
  "直接回复这封邮件即可来信告诉说明团队会尽快及时协助处理解决解答服务为提供支持非常愿意倾听期待看到收到" +
  "祝您使用愉快顺利开心快乐平安健康收获满满美好的时光今天接下来享受全新体验感谢阅读希望能对你有所帮助" +
  "此致敬礼顺颂商祺安好诚挚问候来自运营产品客服技术支持服务团队敬上致意敬祝查收再见辛苦了" +
  "再次多谢承蒙厚爱为了让大家更充分地体验特意准备惊喜放心免费账号您之前提交的建议已经收到在此期间" +
  "想听听你的真实感受是否方便聊聊效果如何还有哪些地方值得改进持续优化改进共同成长感谢长期以来的支持" +
  "点此快速访问查看详情了解新功能快捷设置用法指南小贴士例如开启切换模式运行适合不同场景可发现更多精彩"
);
const privateField = /分钟|分鐘|次数|次數|小时|小時|预算|費用|费用|余额|剩余|价格|單價|单价|模型|不限|无限|标识符|邀请码|请求数|到期日|百分之|翻倍|通义|文心|豆包|深度求索/iu;

function safeLiteral(value) {
  if (privateField.test(value) || /[^\p{Script=Han}a-z\s.,!?，。！？、：:“”‘’'()（ ）—–-]/iu.test(value)) return false;
  // Keep contractions such as "we’d" and "I’m", not standalone numerals.
  if (/(?<!['’])\b[dm]\b/iu.test(value)) return false;
  for (const word of value.toLowerCase().match(/[a-z]+/g) ?? []) if (!english.has(word)) return false;
  const prose = value.replace(/一起|一直|一切|一如既往|进一步|再一次|下一次|这一次|一封|参与|参加|双语|什么/g, "");
  if (/[参双什]/u.test(prose)) return false;
  for (const ch of prose.match(/\p{Script=Han}/gu) ?? []) if (!han.has(ch)) return false;
  return true;
}

export function validateTemplate(kind, language, fields, draft = false) {
  const defaults = templateDefaults(kind, language);
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).some(key => !keys.includes(key)))
    throw inviteError(400, "请检查邮件字段。 / Invalid template fields.");
  const clean = {};
  for (const key of keys) {
    const value = fields[key];
    const fail = (zh, en) => { throw inviteError(400, `${key} · ${zh} / ${en}`); };
    if (typeof value !== "string" || value.length > (key === "subject" ? 160 : key === "button" ? 60 : 1600))
      fail("内容过长或格式有误。", "Invalid text or length.");
    const normalized = value.normalize("NFKC");
    if (/[\p{Cf}\p{Zl}\p{Zp}\r\u0000-\u0009\u000b-\u001f\u007f<>@]/u.test(normalized) ||
        (["subject", "button"].includes(key) && /\n/.test(value)))
      fail("不允许插入标签、邮件头或地址。", "Markup, headers and addresses are not allowed.");
    if (!draft && defaults[key] && !value.trim()) fail("请填写此项。", "Required field.");
    if (!defaults.button && key === "button" && value) fail("管理通知不使用按钮。", "No button for admin mail.");
    if (isAdjustment(kind) && !draft && /{{daysAdded}}(?!\s*(?:天|days?\b))/.test(value))
      fail("新增天数后必须标明天。", "Follow the added days with an explicit day unit.");
    const literal = value.replaceAll("{{daysAdded}}", hasDays(kind) ? " " : "{}")
      .replaceAll("{{benefits}}", hasBenefits(kind) ? " " : "{}").normalize("NFKC");
    const safeHost = inviteKinds.includes(kind) ? literal.replace(/\bmeetgloss\.com\b/g, "") : literal;
    if (/[{}]|:\/\/|www\.|[\p{L}\p{N}][.。][a-z]{2,}\b/iu.test(safeHost))
      fail("请移除外部链接或无效变量。", "Remove links or unknown variables.");
    if (isAdjustment(kind) && (/\p{N}/u.test(value) || !safeLiteral(literal)))
      fail("调整通知只能透露新增天数和权益名称。请使用常用问候、使用建议或帮助说明，如“祝你使用愉快！”。",
        "Use the placeholders for added days and benefits. Try a short greeting or help note such as “Enjoy Gloss!”");
    clean[key] = value.trim();
  }
  if (!draft && isAdjustment(kind)) {
    const text = clean.intro + clean.body;
    if ((hasDays(kind) && !text.includes("{{daysAdded}}")) || (hasBenefits(kind) && !text.includes("{{benefits}}")))
      throw inviteError(400, "正文须保留本次调整的变量。 / Keep the required placeholders in the body.");
  }
  return clean;
}

export function adjustmentVariables(additions) {
  const benefits = Object.keys(names).filter(key => additions[key] > 0);
  return { daysAdded: additions.days || 0, benefits };
}

export function renderMail({ language, kind, fields }, variables = {}) {
  const en = language === "en";
  const values = isAdjustment(kind) ? validateTemplate(kind, language, fields) : { ...fields };
  let link;
  let extra = "";
  let socialText = "";
  let socialHtml = "";
  if (isAdjustment(kind)) {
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
