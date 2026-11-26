// Minutes after a meeting: summary, decisions, action items and a follow-up
// email. Shared by the server (to check the model's JSON) and the browser (to
// show, copy and export them).

/**
 * @typedef {{ owner: string, task: string, due: string, dueText: string, at: string }} ActionItem
 * @typedef {{ subject: string, body: string }} Email
 * @typedef {{ title: string, summary: string[], decisions: string[], actions: ActionItem[],
 *   open: string[], email: Email, emailTranslation: Email }} MinutesData
 */

const str = (v, max = 2000) =>
  typeof v === "string" ? v.replace(/\r/g, "").trim().slice(0, max) : "";
const list = (v, max = 12) =>
  Array.isArray(v) ? v.map((x) => str(x, 600)).filter(Boolean).slice(0, max) : [];
const email = (v) => ({ subject: str(v?.subject, 300), body: str(v?.body, 6000) });

/**
 * The model's JSON in a safe, complete shape.
 * @returns {MinutesData}
 */
export function cleanMinutes(value) {
  const v = value && typeof value === "object" ? value : {};
  return {
    title: str(v.title, 160),
    summary: list(v.summary, 8),
    decisions: list(v.decisions, 12),
    actions: Array.isArray(v.actions)
      ? v.actions
          .map((a) => ({
            owner: str(a?.owner, 80),
            task: str(a?.task, 400),
            due: /^\d{4}-\d{2}-\d{2}$/.test(str(a?.due)) ? str(a.due) : "",
            dueText: str(a?.dueText, 80),
            at: /^\d{1,2}:\d{2}(:\d{2})?$/.test(str(a?.at)) ? str(a.at) : "",
          }))
          .filter((a) => a.task)
          .slice(0, 30)
      : [],
    open: list(v.open, 12),
    email: email(v.email),
    emailTranslation: email(v.emailTranslation),
  };
}

/** "ME" / "THEM" from the model, in the user's UI language. */
export function ownerLabel(owner, ui = "zh") {
  if (ui === "en") {
    if (/^me$/i.test(owner)) return "Me";
    if (/^them$/i.test(owner)) return "Other";
    return owner || "TBD";
  }
  if (/^me$/i.test(owner)) return "我";
  if (/^them$/i.test(owner)) return "对方";
  return owner || "未定";
}

/** The minutes as Markdown, for copying and for the meeting export. */
export function minutesMarkdown(m, ui = "zh") {
  const bullets = (items) => items.map((x) => `- ${x}`).join("\n");
  const en = ui === "en";
  const actions = m.actions
    .map(
      (a) =>
        `- [ ] **${ownerLabel(a.owner, ui)}**${en ? ": " : "："}${a.task}${
          a.due || a.dueText
            ? en
              ? ` (due ${[a.due, a.dueText].filter(Boolean).join(" · ")})`
              : `（截止 ${[a.due, a.dueText].filter(Boolean).join(" · ")}）`
            : ""
        }`,
    )
    .join("\n");
  return [
    m.title && `### ${m.title}`,
    m.summary.length && `**${en ? "Summary" : "概要"}**\n\n${bullets(m.summary)}`,
    m.decisions.length && `**${en ? "Decisions" : "决定"}**\n\n${bullets(m.decisions)}`,
    actions && `**${en ? "Action items" : "行动项"}**\n\n${actions}`,
    m.open.length && `**${en ? "Open questions" : "待解决"}**\n\n${bullets(m.open)}`,
    m.email.body && `**${en ? "Follow-up email" : "跟进邮件"}**\n\n${en ? "Subject: " : "主题："}${m.email.subject}\n\n${m.email.body}`,
    m.emailTranslation.body &&
      m.emailTranslation.body !== m.email.body &&
      `**${en ? "Email translation" : "邮件对照"}**\n\n${en ? "Subject: " : "主题："}${m.emailTranslation.subject}\n\n${m.emailTranslation.body}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
