// Minutes after a meeting: summary, decisions, action items and a follow-up
// email. Shared by the server (to check the model's JSON) and the browser (to
// show, copy and export them). The fields are the same in every session mode;
// their titles follow the mode (src/lib/scenes.mjs).
import { minutesHeadings, normalizeScene } from "./scenes.mjs";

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

/** Render model speaker tokens only in derived text. Verbatim transcripts keep the original words. */
export function speakerText(text, speakers = {}, ui = "zh") {
  const fallback = ui === "en" ? "the other speaker" : "对方";
  const resolve = (rawId) => {
    const entry = speakers?.[rawId] ?? speakers?.[String(rawId).toUpperCase()];
    if (typeof entry?.name === "string" && entry.name.trim() && entry.confirmed !== false) {
      return entry.name.trim();
    }
    return fallback;
  };
  return String(text ?? "")
    .replace(/(?<![a-z0-9_])(?:THEM|SPEAKER)-([A-H]|S[1-9]\d*)(?![a-z0-9_])/gi, (_, id) => resolve(id))
    .replace(/(?<![\p{L}\p{N}_])说话人\s*([A-H])(?![A-Za-z0-9_])/gu, (_, id) => resolve(id))
    .replace(/(?<![a-z0-9_])Speaker\s+([A-H])(?![A-Za-z0-9_])/g, (_, id) => resolve(id));
}

export function displayMinutes(minutes, speakers = {}, ui = "zh") {
  const m = cleanMinutes(minutes);
  const show = s => speakerText(s, speakers, ui);
  const letter = e => ({ subject: show(e.subject), body: show(e.body) });
  return { ...m, title: show(m.title), summary: m.summary.map(show), decisions: m.decisions.map(show), open: m.open.map(show),
    actions: m.actions.map(a => ({ ...a, owner: show(a.owner), task: show(a.task) })), email: letter(m.email), emailTranslation: letter(m.emailTranslation) };
}

export function ownerLabel(owner, ui = "zh", speakers = {}) {
  owner = speakerText(owner, speakers, ui);
  if (ui === "en") {
    if (/^me$/i.test(owner)) return "Me";
    if (/^them$/i.test(owner)) return "Other";
    return owner || "TBD";
  }
  if (/^me$/i.test(owner)) return "我";
  if (/^them$/i.test(owner)) return "对方";
  return owner || "未定";
}

/** The minutes as Markdown, for copying and for the meeting export, titled for the session mode. */
export function minutesMarkdown(m, ui = "zh", scene = "general") {
  const bullets = (items) => items.map((x) => `- ${x}`).join("\n");
  const en = ui === "en";
  const head = minutesHeadings(normalizeScene(scene), ui);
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
    m.summary.length && `**${head.summary}**\n\n${bullets(m.summary)}`,
    m.decisions.length && `**${head.decisions}**\n\n${bullets(m.decisions)}`,
    actions && `**${head.actions}**\n\n${actions}`,
    m.open.length && `**${head.open}**\n\n${bullets(m.open)}`,
    m.email.body && `**${head.email}**\n\n${en ? "Subject: " : "主题："}${m.email.subject}\n\n${m.email.body}`,
    m.emailTranslation.body &&
      m.emailTranslation.body !== m.email.body &&
      `**${en ? "Email translation" : "邮件对照"}**\n\n${en ? "Subject: " : "主题："}${m.emailTranslation.subject}\n\n${m.emailTranslation.body}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
