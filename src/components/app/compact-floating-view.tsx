import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useThumb } from "./screen-panel";
import { TermText } from "./term-text";
import { FloatingQuestionQueue } from "./floating-question-queue";
import { SlideCueCard } from "./slide-cues";
import { useAppearance } from "@/lib/appearance";
import { setFloatingContentHeight, useFloating } from "@/lib/floating";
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

export function CompactFloatingView({ header }: { header: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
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
    const observer = new ResizeObserver(measure);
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
          <div data-compact-body className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <SlideCueCard floating />
            <FloatingQuestionQueue />
            {latest && <CompactScreen screens={screens} latest={latest} openId={openId} setOpenId={setOpenId} />}
            <CurrentCaption locked />
          </div>
        ) : (
          <>
            <SlideCueCard floating />
            <FloatingQuestionQueue />
            {latest && <div className="max-h-44 shrink overflow-y-auto"><CompactScreen screens={screens} latest={latest} openId={openId} setOpenId={setOpenId} /></div>}
            <div className="shrink-0"><CurrentCaption /></div>
          </>
        )}
      </div>
    </div>
  );
}
