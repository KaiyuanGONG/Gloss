import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Captions, ChevronDown, ChevronUp, Pin } from "lucide-react";
import { useThumb } from "./screen-panel";
import { TermText } from "./term-text";
import { splitAnswer, stripCitations } from "@/lib/answer-format.mjs";
import { useAppearance } from "@/lib/appearance";
import { setFloatingContentHeight, setFloatingDetailOpen } from "@/lib/floating";
import { useTr } from "@/lib/i18n";
import { describedScreen, useGlossStore, type AnswerCard, type ScreenCard } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
function openingLine(answer?: AnswerCard) {
  const { englishReply } = splitAnswer(answer?.raw ?? "");
  const spoken = stripCitations(englishReply).replace(/\*\*/g, "").trim();
  return sentences.segment(spoken).containing(0)?.segment.trim() ?? "";
}

function CurrentCaption() {
  const { tr: t } = useTr();
  const row = useGlossStore((s) => s.utterances.at(-1));
  const config = useGlossStore((s) => s.config);
  const display = useAppearance((s) => s.display);
  const interim = useGlossStore((s) => s.cloudDraft || s.interim);
  const interimTranslation = useGlossStore((s) => s.cloudDraft ? "" : s.interimZh);
  const listening = useGlossStore((s) => s.listening);
  const source = interim || row?.en;
  const mode = config?.translateMode ?? "full";
  const language = interim ? config?.meetingLang : row?.lang ?? config?.meetingLang;
  const translation = interim ? interimTranslation : row?.zh;
  const sameLanguage = !!language && language === config?.targetLang;
  const targetMatches = interim || !row?.tl || row.tl === config?.targetLang;
  const hasTranslation = translation && mode !== "off" && !sameLanguage && targetMatches;
  return (
    <div data-compact-caption className="px-3.5 py-2.5 [overflow-wrap:anywhere]">
      {source ? (
        <>
          {(display !== "target" || !hasTranslation) && <p data-asr-draft={interim ? "" : undefined} className={cn("caption-source", display === "both" && hasTranslation ? "text-muted" : "text-fg", interim && "caret")}>
            <TermText text={source} notes={!interim && mode !== "off" ? row?.notes : undefined} />
          </p>}
          {display !== "source" && hasTranslation && (
            <p className="caption-target mt-0.5 text-fg">{translation}</p>
          )}
        </>
      ) : (
        <p className="text-sm text-muted">
          {listening ? t("正在等第一句发言…", "Waiting for the first words…") : t("开始聆听后显示当前字幕。", "Start listening to see live captions.")}
        </p>
      )}
    </div>
  );
}

type Prompt = { id: string; question: string; answer?: AnswerCard };

function CompactSpeech() {
  const { tr: t } = useTr();
  const interview = useGlossStore((s) => s.config?.scene === "interview" && s.qaMode);
  const rows = useGlossStore((s) => s.utterances);
  const answers = useGlossStore((s) => s.answers);
  const draft = useGlossStore((s) => s.cloudDraft);
  const [pinned, setPinned] = useState<Prompt | null>(null);
  const [dismissed, setDismissed] = useState<string>();

  // Use recognition order for spoken questions. A slow answer finishing later
  // must never be shown against a different question.
  let spoken;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.speaker !== "me" && (row.addressed || (interview && row.isQuestion))) {
      spoken = row;
      break;
    }
  }
  const manual = answers.find((a) => a.typed && a.mode === "reply");
  let latest: Prompt | undefined;
  if (manual && (!spoken || manual.at >= spoken.at)) {
    latest = { id: manual.id, question: manual.question, answer: manual };
  } else if (spoken) {
    latest = { id: spoken.id, question: spoken.en };
  }
  const prompt = pinned ?? (latest?.id === dismissed ? undefined : latest);
  if (!prompt || (draft && !pinned)) return <CurrentCaption />;
  const answer = answers.find((a) => a.id === prompt.id ||
    (a.utteranceId === prompt.id && a.mode !== "explain")) ?? prompt.answer;
  const reply = openingLine(answer);
  const another = pinned && latest && latest.id !== pinned.id;
  return (
    <section className="px-3.5 py-2.5 [overflow-wrap:anywhere]">
      <div className="mb-1 flex items-center gap-2 text-xs">
        <span className="font-medium text-muted">{answer?.typed ? t("我的提问", "My question") : t("听到的问题", "Question heard")}</span>
        {another && <button type="button" className="font-medium text-brand" onClick={() => setPinned(null)}>
          {t("查看新问题", "Show new question")}
        </button>}
        <button type="button" className={cn("ml-auto inline-flex size-6 items-center justify-center rounded text-muted hover:bg-surface-2",
          pinned && "text-brand")} aria-pressed={!!pinned} aria-label={t("固定此题", "Pin this question")}
          title={t("固定此题", "Pin this question")} onClick={() => setPinned(pinned ? null : prompt)}><Pin className="size-3.5" /></button>
        <button type="button" className="inline-flex items-center gap-1 rounded px-1 text-muted hover:bg-surface-2"
          onClick={() => { setPinned(null); setDismissed(latest?.id); }}>
          <Captions className="size-3.5" />{t("回到字幕", "Captions")}
        </button>
      </div>
      <p data-compact-question className="text-[15px] leading-snug text-muted">{prompt.question}</p>
      <p data-compact-reply className={cn("mt-1 text-[17px] leading-snug", reply ? "font-semibold text-fg" : "text-sm text-faint")}>
        {reply || (answer && answer.status !== "pending"
          ? t("未生成可说的回答，可在完整视图查看。", "No spoken reply available. Open full view for details.")
          : t("等待开场句…", "Waiting for a reply…"))}
      </p>
    </section>
  );
}

function CompactScreen({ screens, latest, openId, setOpenId }: {
  screens: ScreenCard[]; latest: ScreenCard; openId?: string; setOpenId: (id?: string) => void;
}) {
  const { tr: t } = useTr();
  const selected = screens.find((s) => s.id === openId);
  const card = selected ?? latest;
  const shown = describedScreen(screens, card);
  const thumbnail = useThumb(shown);
  const [failedUrl, setFailedUrl] = useState<string>();
  const showImage = thumbnail && thumbnail !== failedUrl;
  const stamp = formatClock(card.at);
  const title = shown.title || t("画面总结", "Screen summary");
  return (
    <section data-compact-screen={card.id} className="border-t border-line bg-surface">
      <button type="button" data-compact-screen-toggle aria-expanded={!!selected}
        aria-label={selected ? t("收起画面总结", "Collapse screen summary") : t("展开画面总结", "Expand screen summary")}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-surface-2"
        onClick={() => setOpenId(selected ? undefined : card.id)}>
        {showImage && <img src={thumbnail} alt="" onError={() => setFailedUrl(thumbnail)}
          className="h-8 w-14 shrink-0 rounded border border-line bg-bg object-contain" />}
        <span className="min-w-0 flex-1">
          <span className="block text-xs leading-4 text-muted">{t(`画面 ${card.n}`, `Screen ${card.n}`)} · {stamp}</span>
          <span className="block truncate text-[13px] font-medium leading-tight text-fg">{title}</span>
        </span>
        {selected ? <ChevronUp className="size-4 text-muted" /> : <ChevronDown className="size-4 text-muted" />}
      </button>
      {selected && <div className="px-3.5 pb-3 text-sm text-fg">
        {card.id !== latest.id && <button type="button" className="mb-1.5 text-xs font-medium text-brand"
          onClick={() => setOpenId(latest.id)}>{t("查看新画面", "Show new screen")}</button>}
        {showImage && <img src={thumbnail} alt={title} onError={() => setFailedUrl(thumbnail)}
          className="mb-2 max-h-36 w-full rounded bg-bg object-contain" />}
        {shown.summary && <p>{shown.summary}</p>}
        {!!shown.points.length && <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted">
          {shown.points.slice(0, 3).map((point, index) => <li key={index}>{point}</li>)}
        </ul>}
      </div>}
    </section>
  );
}

export function CompactFloatingView({ header }: { header: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const screens = useGlossStore((s) => s.screens);
  const screenOn = useGlossStore((s) => s.screenOn);
  const meetingId = useGlossStore((s) => s.meetingId);
  const [openId, setOpenId] = useState<string>();
  let latest: ScreenCard | undefined;
  if (screenOn) {
    for (let i = screens.length - 1; i >= 0; i--) {
      if (screens[i].status === "ready") { latest = screens[i]; break; }
    }
  }
  const detailOpen = !!latest && !!openId && screens.some((s) => s.id === openId);
  useLayoutEffect(() => {
    if (!detailOpen) setOpenId(undefined);
    setFloatingDetailOpen(detailOpen);
    return () => setFloatingDetailOpen(false);
  }, [detailOpen]);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    const measure = () => setFloatingContentHeight(node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div data-floating-layout="compact" className="h-dvh overflow-y-auto bg-bg text-fg">
      <div ref={content} data-compact-content>
        {header}
        <div hidden={detailOpen}><CompactSpeech key={meetingId} /></div>
        {latest && <CompactScreen screens={screens} latest={latest} openId={openId} setOpenId={setOpenId} />}
      </div>
    </div>
  );
}
