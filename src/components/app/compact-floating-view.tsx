import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { AnswerDetailBody, CopyCodeButton, readAnswer } from "./answer-card";
import { AnswerMarkdown } from "./answer-markdown";
import { useThumb } from "./screen-panel";
import { TermText } from "./term-text";
import { FloatingQuestionQueue, useQuestionCardShown, withoutQueuedLeadSentence } from "./floating-question-queue";
import { SlideCueCard } from "./slide-cues";
import { useAppearance } from "@/lib/appearance";
import {
  FLOATING_LAYER_LABELS,
  answerHasDetail,
  cycleFloatingLayer,
  floatingAnswer,
  registerFloatingScroller,
  setFloatingContentHeight,
  showFloatingAnswer,
  shownFloatingLayer,
  useFloating,
} from "@/lib/floating";
import { useTr } from "@/lib/i18n";
import { describedScreen, useGlossStore, type ScreenCard } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

function CurrentCaption({ locked = false }: { locked?: boolean }) {
  const { tr: t } = useTr();
  const row = useGlossStore((s) => s.utterances.at(-1));
  const config = useGlossStore((s) => s.config);
  const display = useAppearance((s) => s.display);
  const interim = useGlossStore((s) => s.cloudDraft || s.interim);
  const interimTranslation = useGlossStore((s) => s.cloudDraft ? s.cloudDraftZh : s.interimZh);
  const listening = useGlossStore((s) => s.listening);
  // A row sharing the translation of the rows before it shows their words too, so both sides match.
  const source = interim || (row?.joinedFrom && row.translationLead ? row.translationLead + " " + row.en : row?.en);
  const mode = config?.translateMode ?? "full";
  const language = interim ? config?.meetingLang : row?.lang ?? config?.meetingLang;
  const translation = interim ? interimTranslation : row?.zh;
  const sameLanguage = !!language && language === config?.targetLang;
  const targetMatches = interim || !row?.tl || row.tl === config?.targetLang;
  const hasTranslation = translation && mode !== "off" && !sameLanguage && targetMatches;
  const isDraft = !interim && (row?.captionStatus === "partial" || row?.captionStatus === "closed");
  return (
    <div data-compact-caption data-caption-status={interim ? "partial" : (row?.captionStatus ?? "final")} className="px-3.5 py-2.5 [overflow-wrap:anywhere]">
      {source ? (
        <>
          {(display !== "target" || !hasTranslation) && <p data-asr-draft={interim ? "" : undefined} className={cn("caption-source", !locked && "max-h-24 overflow-y-auto", isDraft ? "text-faint" : display === "both" && hasTranslation ? "text-muted" : "text-fg", (interim || row?.captionStatus === "partial") && "caret")}>
            <TermText text={source} notes={!interim && mode !== "off" ? row?.notes : undefined} />
          </p>}
          {display !== "source" && hasTranslation && (
            <p className={cn("caption-target mt-0.5", isDraft ? "text-fg/75" : "text-fg", !locked && "max-h-24 overflow-y-auto")}>{translation}</p>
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

/**
 * Which layer the floating window is on, in its header. Shown once there is
 * an answer to read; a click steps to the next layer, as the shortcut does.
 */
export function FloatingLayerBadge() {
  const { tr: t } = useTr();
  const chosen = useFloating((s) => s.activeLayer);
  const activeAnswerId = useFloating((s) => s.activeAnswerId);
  // Two booleans, so the header is not drawn again for every word of an answer.
  const hasAnswer = useGlossStore((s) => !!floatingAnswer(s.answers, activeAnswerId));
  const hasDetail = useGlossStore((s) => {
    const card = floatingAnswer(s.answers, activeAnswerId);
    return !!card && answerHasDetail(card);
  });
  if (!hasAnswer) return null;
  const layer = shownFloatingLayer(chosen, hasAnswer, hasDetail);
  // Keep the 36px header clean during ordinary spoken conversations: show the
  // layer pill only when there is a code/steps layer or captions-only is active.
  if (!hasDetail && layer === "reply") return null;
  const name = t(...FLOATING_LAYER_LABELS[layer]);
  const label = t(`悬浮窗内容：${name}。点击切换`, `Floating content: ${name}. Click to switch`);
  return (
    <button
      type="button"
      data-floating-layer={layer}
      onClick={cycleFloatingLayer}
      aria-label={label}
      title={label}
      className="inline-flex h-6 items-center rounded-full bg-surface-2 px-2 text-[12px] font-medium text-muted transition-colors hover:text-fg"
    >
      {name}
    </button>
  );
}

/**
 * The answer in front, readable in place: all of what to say, or its code
 * and steps. The view stays where the reader left it while text arrives;
 * paging shortcuts move it.
 */
function CompactAnswerLayer({ locked }: { locked: boolean }) {
  const { tr: t } = useTr();
  const answers = useGlossStore((s) => s.answers);
  const activeAnswerId = useFloating((s) => s.activeAnswerId);
  const chosen = useFloating((s) => s.activeLayer);
  const scroller = useRef<HTMLDivElement>(null);
  const card = floatingAnswer(answers, activeAnswerId);
  const queuedAbove = typeof useQuestionCardShown === "function" ? useQuestionCardShown(card?.id) : false;
  const parts = card ? readAnswer(card.raw, { citations: card.sources.length > 0, explain: card.mode === "explain" }) : undefined;
  const layer = shownFloatingLayer(chosen, !!card, !!parts?.detail);
  const rawReply = parts ? (parts.englishReply || parts.chineseText) : "";
  const replyText = queuedAbove && typeof withoutQueuedLeadSentence === "function"
    ? withoutQueuedLeadSentence(rawReply)
    : rawReply;
  const text = !parts || layer === "captions" ? "" : layer === "detail" ? parts.detail : replyText;
  // With a height set by hand the whole body scrolls (registered by the view).
  useLayoutEffect(() => {
    if (!locked) registerFloatingScroller(scroller.current);
  });
  useLayoutEffect(() => () => {
    if (!locked) registerFloatingScroller(null);
  }, [locked]);
  if (!card || !text || layer === "captions") return null;
  const pending = card.status === "pending";
  const older = card.id !== answers[0]?.id;
  return (
    <section
      data-compact-layer={layer}
      data-compact-answer={card.id}
      aria-label={layer === "detail" ? t("代码与步骤", "Code & steps") : t("可以这样说", "You could say")}
      className={cn("border-b border-line bg-surface [overflow-wrap:anywhere]", !locked && "flex min-h-0 shrink flex-col")}
    >
      {(older || layer === "detail") && (
        <div className="flex min-h-8 shrink-0 items-center gap-1 pr-1.5 pl-3.5">
          {older && (
            <button type="button" data-compact-latest className="text-xs font-medium text-brand" onClick={() => showFloatingAnswer(undefined, "reply")}>
              {t("查看新回答", "Show new answer")}
            </button>
          )}
          {layer === "detail" && <CopyCodeButton detail={parts!.detail} raw={card.raw} className="-my-1 ml-auto" />}
        </div>
      )}
      {/* A new answer or layer starts from its first line. */}
      <div
        key={card.id + layer}
        ref={scroller}
        data-compact-layer-scroll
        className={cn(
          "px-3.5 pb-2.5",
          !(older || layer === "detail") && "pt-2",
          !locked && "min-h-0 overflow-y-auto overscroll-contain",
          !locked && (layer === "detail" ? "max-h-64" : "max-h-44"),
        )}
      >
        {layer === "detail" ? (
          <AnswerDetailBody detail={text} pending={pending} />
        ) : (
          <AnswerMarkdown text={text} pending={pending} className="text-[16px] leading-[1.55] text-fg" />
        )}
      </div>
    </section>
  );
}

export function CompactFloatingView({ header }: { header: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const screens = useGlossStore((s) => s.screens);
  const screenOn = useGlossStore((s) => s.screenOn);
  const locked = useFloating((s) => s.compactHeightLocked);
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
  }, [detailOpen]);
  useLayoutEffect(() => {
    if (!locked) return;
    registerFloatingScroller(body.current);
    return () => registerFloatingScroller(null);
  }, [locked]);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    if (locked) {
      node.style.removeProperty("--floating-limit");
      return;
    }
    const view = node.ownerDocument.defaultView;
    const measure = () => {
      node.style.setProperty("--floating-limit", (view?.screen.availHeight || 800) + "px");
      setFloatingContentHeight(node.getBoundingClientRect().height);
    };
    measure();
    // The floating window's own observer: one made in the main window reports
    // only when the main window draws, and that window may be idle or covered
    // while a shortcut changes what is shown here.
    const observer = new (view?.ResizeObserver ?? ResizeObserver)(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [locked]);
  return (
    <div
      data-floating-layout="compact"
      data-compact-height-locked={locked ? "" : undefined}
      className={cn(
        "overflow-hidden bg-bg text-fg",
        locked && "flex h-[calc(100dvh/var(--ui-zoom,1))] flex-col",
      )}
    >
      <div
        ref={content}
        data-compact-content
        style={locked ? undefined : { maxHeight: "calc(var(--floating-limit, 600px) / var(--ui-zoom, 1))" }}
        className={cn("flex flex-col", locked && "min-h-0 flex-1")}
      >
        {header}
        {locked ? (
          <div ref={body} data-compact-body className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <SlideCueCard floating />
            <FloatingQuestionQueue />
            <CompactAnswerLayer locked />
            {latest && <CompactScreen screens={screens} latest={latest} openId={openId} setOpenId={setOpenId} />}
            <CurrentCaption locked />
          </div>
        ) : (
          <>
            <SlideCueCard floating />
            <FloatingQuestionQueue />
            <CompactAnswerLayer locked={false} />
            {latest && <div className="max-h-44 shrink overflow-y-auto"><CompactScreen screens={screens} latest={latest} openId={openId} setOpenId={setOpenId} /></div>}
            <div className="shrink-0"><CurrentCaption /></div>
          </>
        )}
      </div>
    </div>
  );
}
