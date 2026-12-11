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
export function speakerText(text, speakers = {}, ui = "zh", fallback = ui === "en" ? "the other speaker" : "对方") {
  const resolve = (rawId) => {
    const entry = speakers?.[rawId] ?? speakers?.[String(rawId).toUpperCase()];
    if (typeof entry?.name === "string" && entry.name.trim() && entry.confirmed !== false) {
      return entry.name.trim();
    }
    return fallback;
  };
  // A single pass avoids interpreting a resolved name or the English fallback as another token.
  return String(text ?? "").replace(
    /(?:(?<![a-z0-9_])(?:THEM|SPEAKER)-([A-H]|S[1-9]\d*)|(?:说话人\s*|(?<![a-z0-9_])speaker\s+)([A-H]))(?![a-z0-9_])/gi,
    (label, id, letter) => id || letter === letter.toUpperCase() ? resolve(id ?? letter) : label,
  );
}

export function displayMinutes(minutes, speakers = {}, ui = "zh", { ownerFallback = undefined, emailUi = ui } = {}) {
  const m = cleanMinutes(minutes);
  const show = s => speakerText(s, speakers, ui);
  const letter = (e, lang) => ({ subject: speakerText(e.subject, speakers, lang), body: speakerText(e.body, speakers, lang) });
  return { ...m, title: show(m.title), summary: m.summary.map(show), decisions: m.decisions.map(show), open: m.open.map(show),
    actions: m.actions.map(a => ({ ...a, owner: speakerText(a.owner, speakers, ui, ownerFallback).trim(), task: show(a.task), dueText: show(a.dueText) })),
    email: letter(m.email, emailUi), emailTranslation: letter(m.emailTranslation, ui) };
}

/** Resolve model-generated labels before storage or reuse. An unknown voice is not an assigned owner. */
export function generatedMinutes(value, speakers, config) {
  const ui = config.targetLang === "zh" ? "zh" : "en";
  const emailUi = config.meetingLang === "auto" ? ui : config.meetingLang === "zh" ? "zh" : "en";
  return displayMinutes(value, speakers, ui, { ownerFallback: "", emailUi });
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
