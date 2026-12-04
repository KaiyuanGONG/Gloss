import { resolvedUiLang } from "./appearance";
import { meetingMarkdown as markdown } from "./meeting-markdown.mjs";
import type { AiConfig } from "./ai";
import type { AnswerCard, Checkpoint, Minutes, ScreenCard, Speakers, Utterance } from "./store";

/** The whole meeting as Markdown: notes, screens, transcript and answers. */
export function meetingMarkdown({
  utterances,
  screens,
  answers,
  checkpoints,
  minutes,
  speakers,
  minutesTemplate,
  config,
}: {
  utterances: Utterance[];
  screens: ScreenCard[];
  answers: AnswerCard[];
  checkpoints?: Checkpoint[];
  minutes?: Minutes | null;
  speakers?: Speakers;
  minutesTemplate?: string;
  config?: AiConfig | null;
}) {
  return markdown(
    { utterances, screens, answers, checkpoints, minutes, speakers, minutesTemplate, scene: config?.scene },
    resolvedUiLang(),
  );
}

export function downloadText(name: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
