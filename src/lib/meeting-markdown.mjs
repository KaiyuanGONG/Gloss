// A meeting as Markdown: the export of the meeting in progress, and the
// files written into a saved meeting's folder. Works on the meeting as the
// browser holds it and as it is saved (the saved form has fewer fields).
import { splitAnswer } from "./answer-format.mjs";
import { langLabel } from "./languages.mjs";
import { displayMinutes, speakerText, minutesMarkdown as writtenMinutes } from "./minutes.mjs";
import { isKnownScene, minutesHeadings, normalizeScene } from "./scenes.mjs";

// Minutes read back from a file may lack a part; they are completed first.
const minutesMarkdown = (minutes, ui, speakers, scene) => writtenMinutes(displayMinutes(minutes, speakers, ui), ui, scene);
/** The session mode a meeting's minutes are titled for: the template they were written with, else the meeting's mode. */
export const minutesSceneOf = (meeting = {}) =>
  normalizeScene([meeting.minutesTemplate, meeting.scene].find((id) => isKnownScene(id)));

/** "14:03:27", in local time. */
export const clockOf = (ts) =>
  new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const pick = (ui, zh, en) => (ui === "en" ? en : zh);
const ready = (item) => item.status === undefined || item.status === "ready";

/** Who said a line: a named voice, "Other B", "Me", or "". */
export function speakerOf(u, speakers = {}, ui = "zh") {
  if (u.spk)
    return speakers[u.spk]?.name || `${u.speaker === "them" ? pick(ui, "对方", "Other") : pick(ui, "说话人", "Speaker")} ${u.spk}`;
  if (u.speaker) return u.speaker === "me" ? pick(ui, "我", "Me") : pick(ui, "对方", "Other");
  return "";
}

export function notesMarkdown(checkpoints = [], ui = "zh", speakers = {}) {
  return checkpoints
    .filter(ready)
    .map(
      (c) =>
        `### ${clockOf(c.from).slice(0, 5)}–${clockOf(c.to).slice(0, 5)} · ${c.title}\n${c.points.map((p) => `- ${p}`).join("\n")}`,
    )
    .map(note => speakerText(note, speakers, ui)).join("\n\n");
}

/** The screens in a few lines each; going back to an earlier one is one line. */
export function screensMarkdown(screens = [], ui = "zh") {
  const en = ui === "en";
  return screens
    .filter(ready)
    .map((s) => {
      if (s.repeatOf) {
        const d = screens.find((x) => x.id === s.repeatOf) ?? s;
        return en ? `- ${clockOf(s.at)} Back to Screen ${d.n}: "${d.title}"` : `- ${clockOf(s.at)} 回到画面 ${d.n}「${d.title}」`;
      }
      return `### ${pick(ui, "画面", "Screen")} ${s.n} · ${s.title}${en ? ` (${clockOf(s.at)})` : `（${clockOf(s.at)}）`}\n${s.summary}\n${s.points.map((p) => `- ${p}`).join("\n")}`;
    })
    .join("\n\n");
}

export function transcriptMarkdown(utterances = [], speakers = {}, ui = "zh") {
  const en = ui === "en";
  return utterances
    .map((u) => {
      const who = speakerOf(u, speakers, ui);
      const translation = u.zh || (u.draftZh ? pick(ui, "临时译文 · ", "Draft translation · ") + u.draftZh : "");
      return `**${clockOf(u.at)}${who ? ` · ${who}` : ""}**  \n${u.en}${translation && !u.translatedWithNext ? `  \n${translation}` : ""}${u.error ? (en ? `  \n(${u.error})` : `  \n（${u.error}）`) : ""}`;
    })
    .join("\n\n");
}

/** Questions and their answers, oldest first (they are kept newest first). */
export function answersMarkdown(answers = [], ui = "zh") {
  const en = ui === "en";
  return [...answers]
    .reverse()
    .map((a) => {
      const { chineseText, englishReply } = splitAnswer(a.raw);
      const kind = a.mode === "explain" ? pick(ui, "帮我理解", "Explain") : pick(ui, "帮我回答", "Help me reply");
      return `### ${a.question}\n*${kind}${a.deep ? ` · ${pick(ui, "深度思考", "Deep")}` : ""}${a.screenN ? ` · ${pick(ui, "画面", "Screen")} ${a.screenN}` : ""}*\n\n${chineseText}${englishReply ? `\n\n**${pick(ui, "可以这样说：", "Suggested reply:")}**\n\n${englishReply}` : ""}${a.sources?.length ? `\n\n${pick(ui, "参考：", "Sources: ")}${a.sources.map((s) => s.title).join(en ? ", " : "、")}` : ""}${a.web?.results?.length ? `\n\n${pick(ui, `联网来源（${a.web.service}，「${a.web.query}」）：`, `Web sources (${a.web.service}, "${a.web.query}"):`)}\n${a.web.results.map((r, i) => `- [W${i + 1}] [${r.title.replace(/[[\]]/g, "")}](${r.url})`).join("\n")}` : ""}`;
    })
    .join("\n\n");
}

/**
 * The whole meeting in one document: minutes, notes, screens, transcript,
 * answers. With a `title` the document is headed by it.
 * @param {{ utterances?: any[], screens?: any[], answers?: any[], checkpoints?: any[], minutes?: any, speakers?: Record<string, any>, title?: string, scene?: string, minutesTemplate?: string }} meeting
 */
export function meetingMarkdown({ utterances = [], screens = [], answers = [], checkpoints = [], minutes = null, speakers = {}, title, scene, minutesTemplate }, ui = "zh") {
  const en = ui === "en";
  // The meeting in progress knows the mode its minutes were written for.
  const minutesScene = minutes?.scene && isKnownScene(minutes.scene) ? normalizeScene(minutes.scene) : minutesSceneOf({ minutesTemplate, scene });
  const date = new Date(utterances[0]?.at ?? screens[0]?.at ?? Date.now());
  // The meeting in progress wraps its minutes; a saved one holds them directly.
  const written = minutes?.data ?? (minutes?.summary ? minutes : null);
  const notes = notesMarkdown(checkpoints, ui, speakers),
    shown = screensMarkdown(screens, ui),
    transcript = transcriptMarkdown(utterances, speakers, ui),
    qa = answersMarkdown(answers, ui);
  const langs = utterances[0]?.lang || utterances[0]?.tl ? `${langLabel(utterances[0].lang ?? "en", ui)} → ${langLabel(utterances[0].tl ?? "zh", ui)}` : "";
  return [
    `# ${title || pick(ui, "Gloss 会议记录", "Gloss Meeting Record")} · ${date.toLocaleDateString(en ? "en-US" : "zh-CN")}`,
    langs && `${pick(ui, "语言：", "Languages: ")}${langs}`,
    written && `## ${minutesHeadings(minutesScene, ui).title}\n\n${minutesMarkdown(written, ui, speakers, minutesScene)}`,
    notes && `## ${pick(ui, "小结", "Notes")}\n\n${notes}`,
    shown && `## ${pick(ui, "画面", "Screens")}\n\n${shown}`,
    `## ${pick(ui, "转写", "Transcript")}\n\n${transcript || pick(ui, "（无）", "(none)")}`,
    qa && `## ${pick(ui, "问答", "Q&A")}\n\n${qa}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const heading = (meeting, what, ui) =>
  `# ${meeting.title} · ${what}\n\n${new Date(meeting.startedAt).toLocaleDateString(ui === "en" ? "en-US" : "zh-CN")} ${clockOf(meeting.startedAt).slice(0, 5)}–${clockOf(meeting.endedAt).slice(0, 5)}`;

/**
 * One section per screen: when, its title, summary and key points, the text
 * read from it (folded), and its picture when the pictures were kept.
 * @param {{ title: string, startedAt: number, endedAt: number, screens: any[] }} meeting a saved meeting
 */
export function screensDocument(meeting, ui = "zh") {
  const sections = meeting.screens.map((s) => {
    // A page that filled in step by step is pictured by its last state.
    const image = s.image ?? meeting.screens.find((x) => x.n === s.imageOf)?.image;
    return [
      `## ${pick(ui, "画面", "Screen")} ${s.n} · ${s.title || pick(ui, "（无标题）", "(untitled)")}`,
      `${clockOf(s.at)}`,
      s.summary,
      s.points?.length ? s.points.map((p) => `- ${p}`).join("\n") : "",
      image ? `![${pick(ui, "画面", "Screen")} ${s.n}](${encodeURI(image)})` : "",
      s.ocr ? `<details>\n<summary>${pick(ui, "识别出的文字", "Recognized text")}</summary>\n\n\`\`\`text\n${s.ocr}\n\`\`\`\n\n</details>` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  });
  return `${heading(meeting, pick(ui, "画面", "Screens"), ui)}\n\n${sections.join("\n\n")}\n`;
}

/**
 * The Markdown files of a saved meeting, by file name; only those it has
 * something for.
 * @param {any} meeting a saved meeting (server/history.mjs)
 * @returns {Record<string, string>}
 */
export function meetingFiles(meeting, ui = "zh") {
  const files = {};
  const notes = notesMarkdown(meeting.checkpoints, ui, meeting.speakers);
  if (meeting.utterances.length)
    files["transcript.md"] = [
      heading(meeting, pick(ui, "转写", "Transcript"), ui),
      notes && `## ${pick(ui, "小结", "Notes")}\n\n${notes}`,
      `## ${pick(ui, "转写", "Transcript")}\n\n${transcriptMarkdown(meeting.utterances, meeting.speakers, ui)}`,
    ]
      .filter(Boolean)
      .join("\n\n")
      .concat("\n");
  if (meeting.minutes) {
    const scene = minutesSceneOf(meeting);
    files["minutes.md"] = `${heading(meeting, minutesHeadings(scene, ui).title, ui)}\n\n${minutesMarkdown(meeting.minutes, ui, meeting.speakers, scene)}\n`;
  }
  if (meeting.answers?.length) files["answers.md"] = `${heading(meeting, pick(ui, "问答", "Q&A"), ui)}\n\n${answersMarkdown(meeting.answers, ui)}\n`;
  if (meeting.screens.length) files["screens.md"] = screensDocument(meeting, ui);
  return files;
}
