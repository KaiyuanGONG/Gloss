import { splitAnswer } from "./answer-format.mjs";
import { tr } from "./i18n";
import { resolvedUiLang } from "./appearance";
import { langLabel } from "./languages.mjs";
import { minutesMarkdown } from "./minutes.mjs";
import {
  describedScreen,
  type AnswerCard,
  type Checkpoint,
  type Minutes,
  type ScreenCard,
  type Speakers,
  type Utterance,
} from "./store";
import { formatClock } from "./utils";

/** The whole meeting as Markdown: notes, screens, transcript and answers. */
export function meetingMarkdown({
  utterances,
  screens,
  answers,
  checkpoints = [],
  minutes = null,
  speakers = {},
}: {
  utterances: Utterance[];
  screens: ScreenCard[];
  answers: AnswerCard[];
  checkpoints?: Checkpoint[];
  minutes?: Minutes | null;
  speakers?: Speakers;
}) {
  const ui = resolvedUiLang();
  const en = ui === "en";
  const who = (u: Utterance) =>
    u.spk
      ? speakers[u.spk]?.name || `${u.speaker === "them" ? tr("对方", "Other") : tr("说话人", "Speaker")} ${u.spk}`
      : u.speaker
        ? u.speaker === "me"
          ? tr("我", "Me")
          : tr("对方", "Other")
        : "";
  const date = new Date(utterances[0]?.at ?? screens[0]?.at ?? Date.now());
  const notes = checkpoints
    .filter((c) => c.status === "ready")
    .map(
      (c) =>
        `### ${formatClock(c.from).slice(0, 5)}–${formatClock(c.to).slice(0, 5)} · ${c.title}\n${c.points.map((p) => `- ${p}`).join("\n")}`,
    )
    .join("\n\n");
  const shown = screens
    .filter((s) => s.status === "ready")
    .map((s) => {
      const d = describedScreen(screens, s);
      if (s.repeatOf)
        return en
          ? `- ${formatClock(s.at)} Back to Screen ${d.n}: "${d.title}"`
          : `- ${formatClock(s.at)} 回到画面 ${d.n}「${d.title}」`;
      return `### ${tr("画面", "Screen")} ${s.n} · ${s.title}${en ? ` (${formatClock(s.at)})` : `（${formatClock(s.at)}）`}\n${s.summary}\n${s.points.map((p) => `- ${p}`).join("\n")}`;
    })
    .join("\n\n");
  const transcript = utterances
    .map(
      (u) =>
        `**${formatClock(u.at)}${who(u) ? ` · ${who(u)}` : ""}**  \n${u.en}${u.zh ? `  \n${u.zh}` : ""}${u.error ? (en ? `  \n(${u.error})` : `  \n（${u.error}）`) : ""}`,
    )
    .join("\n\n");
  const qa = [...answers]
    .reverse()
    .map((a) => {
      const { chineseText, englishReply } = splitAnswer(a.raw);
      const kind = a.mode === "explain" ? tr("帮我理解", "Explain") : tr("帮我回答", "Help me reply");
      return `### ${a.question}\n*${kind}${a.deep ? ` · ${tr("深度思考", "Deep")}` : ""}${a.screenN ? ` · ${tr("画面", "Screen")} ${a.screenN}` : ""}*\n\n${chineseText}${englishReply ? `\n\n**${tr("可以这样说：", "Suggested reply:")}**\n\n${englishReply}` : ""}${a.sources.length ? `\n\n${tr("参考：", "Sources: ")}${a.sources.map((s) => s.title).join(en ? ", " : "、")}` : ""}`;
    })
    .join("\n\n");
  const langs = utterances[0]
    ? `${langLabel(utterances[0].lang ?? "en", ui)} → ${langLabel(utterances[0].tl ?? "zh", ui)}`
    : "";
  return [
    `# ${tr("Gloss 会议记录", "Gloss Meeting Record")} · ${date.toLocaleDateString(en ? "en-US" : "zh-CN")}`,
    langs && `${tr("语言：", "Languages: ")}${langs}`,
    minutes?.data && `## ${tr("会后整理", "Minutes")}\n\n${minutesMarkdown(minutes.data, ui)}`,
    notes && `## ${tr("小结", "Notes")}\n\n${notes}`,
    shown && `## ${tr("画面", "Screens")}\n\n${shown}`,
    `## ${tr("转写", "Transcript")}\n\n${transcript || tr("（无）", "(none)")}`,
    qa && `## ${tr("问答", "Q&A")}\n\n${qa}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function downloadText(name: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
