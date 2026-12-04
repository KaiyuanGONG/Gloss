import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Circle, CircleCheck, ListChecks, PencilLine, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { useActions } from "@/hooks/meeting-context";
import { useTr } from "@/lib/i18n";
import {
  NOTICE_MS,
  currentSlide,
  isPresenting,
  stepSlide,
  toggleCovered,
  useDeck,
} from "@/lib/presentation";
import { coverKey, deckFromDocs, formatOutline, noticeLines, parseOutline } from "@/lib/slide-cues.mjs";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { IconButton } from "./icon-button";

// Presenting: the cues of the slide on screen, which of them were said, the
// phase (presenting or taking questions), and a quiet line when the talk moves
// on with key points unsaid or slides skipped. Never a popup, never a sound.

const openEditor = () => useGlossStore.setState({ cuesOpen: true });

/** The notice about the slide left behind, while it is fresh. */
function useNotice() {
  const notice = useGlossStore((s) => s.slideNotice);
  const [, wake] = useState(0);
  const left = notice ? notice.at + NOTICE_MS - Date.now() : 0;
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => wake((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [left]);
  return left > 0 ? notice : null;
}

/** Before the meeting: where the cues come from, and the way to write or change them. */
export function SlideCuesSetup() {
  const { tr: t } = useTr();
  const deck = useDeck();
  const n = deck.slides.length;
  return (
    <div data-tip="slide-cues" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface-2/70 px-3.5 py-2.5 text-[13px] leading-[1.5] text-muted">
      <ListChecks className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 basis-56">
        {!n
          ? t(
              "上传 PPT 或 PDF 后会自动按页提取标题、要点和演讲者备注，也可以自己写每页要点。",
              "Add your PowerPoint or PDF to get each slide's title, points and speaker notes, or write the cues yourself.",
            )
          : deck.edited
            ? t(`已按你写的提纲准备 ${n} 页讲稿要点。`, `${n} slides of cues from your outline.`)
            : t(`已从「${deck.source}」提取 ${n} 页讲稿要点。`, `${n} slides of cues from "${deck.source}".`)}
      </span>
      <Button size="xs" variant="secondary" data-action="edit-slide-cues" onClick={openEditor}>
        <PencilLine />
        {t("编辑每页讲稿要点", "Edit slide cues")}
      </Button>
    </div>
  );
}

/**
 * The cue card: at the top of the answers, and in the floating window
 * (`floating`), where it is tighter.
 */
export function SlideCueCard({ floating = false }: { floating?: boolean }) {
  const { lang, tr: t } = useTr();
  const { toggleQa } = useActions();
  const presenting = useGlossStore((s) => isPresenting(s.config?.scene));
  const qaMode = useGlossStore((s) => s.qaMode);
  const presentation = useGlossStore((s) => s.presentation);
  const deck = useDeck();
  const notice = useNotice();
  const [open, setOpen] = useState(true);
  // Taking questions, the cues fold away to leave room for the answers.
  useEffect(() => setOpen(!qaMode), [qaMode]);
  const covered = useMemo(() => new Set(presentation.covered ?? []), [presentation.covered]);
  if (!presenting) return null;
  const slide = currentSlide(deck, presentation);
  const index = slide ? deck.slides.indexOf(slide) : -1;
  const lines = noticeLines(notice, lang);
  const phase = (
    <Segmented
      size="sm"
      label={t("汇报阶段", "Phase")}
      value={qaMode ? "qa" : "presenting"}
      onChange={(v) => toggleQa(v === "qa")}
      options={[
        { value: "presenting", label: t("正在主讲", "Presenting"), title: t("专注跟页提词，不自动回答", "Follows your slides; no automatic answers") },
        { value: "qa", label: t("答辩问答", "Taking Q&A"), title: t("为听众的提问自动准备简短回应", "Drafts short replies to audience questions") },
      ]}
    />
  );
  return (
    <section
      data-slide-cues={slide?.n ?? "none"}
      aria-label={t("讲稿要点", "Slide cues")}
      className={cn(floating ? "border-b border-line bg-surface px-3 py-2" : "mb-3 rounded-2xl bg-surface px-4 py-3 shadow-elev-1")}
    >
      <div className="flex items-center gap-1.5">
        <ListChecks className="size-3.5 shrink-0 text-muted" />
        <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold">
          {slide ? t(`当前第 ${slide.n} 页 · 要点`, `Slide ${slide.n} · Cues`) : t("讲稿要点", "Slide cues")}
          {deck.slides.length > 0 && <span className="ml-1.5 font-normal text-faint tabular-nums">{index + 1}/{deck.slides.length}</span>}
        </h3>
        {deck.slides.length > 1 && (
          <>
            <IconButton label={t("上一页", "Previous slide")} size="icon-xs" disabled={index <= 0} onClick={() => stepSlide(-1)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label={t("下一页", "Next slide")} size="icon-xs" disabled={index >= deck.slides.length - 1} onClick={() => stepSlide(1)}>
              <ChevronRight />
            </IconButton>
          </>
        )}
        {!floating && (
          <IconButton label={t("编辑每页讲稿要点", "Edit slide cues")} size="icon-xs" onClick={openEditor}>
            <PencilLine />
          </IconButton>
        )}
        {slide && (
          <IconButton label={open ? t("收起要点", "Hide the cues") : t("展开要点", "Show the cues")} size="icon-xs" onClick={() => setOpen(!open)}>
            <ChevronDown className={cn("transition-transform duration-200", !open && "-rotate-90")} />
          </IconButton>
        )}
      </div>
      <div className={cn("flex items-center gap-2", floating ? "mt-1" : "mt-2")}>{phase}</div>
      {lines.length > 0 && (
        <div role="status" data-slide-notice className="mt-2 flex items-start gap-2 rounded-lg bg-warn/[0.08] px-2.5 py-1.5 text-[13px] leading-[1.45] text-warn">
          <div className="min-w-0 flex-1">
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          <button
            type="button"
            aria-label={t("知道了", "Dismiss")}
            onClick={() => useGlossStore.setState({ slideNotice: null })}
            className="-my-0.5 -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md opacity-70 hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {!deck.slides.length ? (
        <p className="mt-2 text-[13px] leading-[1.5] text-muted">
          {t("上传 PPT 或 PDF，或者", "Add a PowerPoint or PDF, or ")}
          <button type="button" onClick={openEditor} className="font-medium text-brand underline-offset-2 hover:underline">
            {t("编辑每页讲稿要点", "edit slide cues")}
          </button>
          {t("，这里会按页提示要点。", ", to see the cues of each slide here.")}
        </p>
      ) : (
        open &&
        slide && (
          <div className={floating ? "mt-1.5" : "mt-2.5"}>
            {slide.title && <p className={cn("font-medium text-fg", floating ? "text-[13px]" : "text-[15px]")}>{slide.title}</p>}
            {slide.points.length ? (
              <ul className={cn("grid", floating ? "mt-1 gap-0.5" : "mt-1.5 gap-1")}>
                {(floating ? slide.points.slice(0, 5) : slide.points).map((point) => {
                  const done = covered.has(coverKey(slide.n, point));
                  return (
                    <li key={point.text}>
                      <button
                        type="button"
                        aria-pressed={done}
                        data-cue-covered={done || undefined}
                        title={done ? t("点一下取消「已提及」", "Click to mark as not said") : t("点一下标为「已提及」", "Click to mark as said")}
                        onClick={() => toggleCovered(slide, point)}
                        className="flex w-full items-start gap-2 rounded-md px-1 py-0.5 text-left text-[13px] leading-[1.5] hover:bg-surface-2"
                      >
                        {done ? (
                          <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-live" />
                        ) : point.key ? (
                          <Star className="mt-0.5 size-3.5 shrink-0 text-warn" />
                        ) : (
                          <Circle className="mt-0.5 size-3.5 shrink-0 text-faint" />
                        )}
                        <span className={cn("min-w-0 flex-1", done ? "text-muted" : "text-fg/90")}>{point.text}</span>
                        {done && <span className="shrink-0 text-[12px] font-medium text-live">{t("已提及", "Covered")}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1 text-[13px] text-faint">{t("这页没有讲稿要点。", "No cues for this slide.")}</p>
            )}
          </div>
        )
      )}
    </section>
  );
}

/** The outline of every slide: written, pasted or changed by the user. */
export function SlideCuesDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.cuesOpen);
  const docs = useGlossStore((s) => s.docs);
  const deck = useDeck();
  const [text, setText] = useState("");
  // Each time it opens, it starts from the cues in use.
  useEffect(() => {
    if (open) setText(formatOutline(deck.slides));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const parsed = useMemo(() => parseOutline(text), [text]);
  const points = parsed.reduce((n, s) => n + s.points.length, 0);
  const fromDocs = useMemo(() => (open ? deckFromDocs(docs) : { source: "", slides: [] }), [open, docs]);
  const close = () => useGlossStore.setState({ cuesOpen: false });
  function save() {
    // Unchanged cues of the deck stay the deck's (they follow it when it is replaced).
    if (!deck.edited && text === formatOutline(deck.slides)) return close();
    // A slide keeps the text it shows, so the screen can still be matched to it.
    const shows = new Map([...deck.slides, ...fromDocs.slides].filter((s) => s.match).map((s) => [s.n, s.match]));
    useGlossStore.setState((s) => ({
      presentation: parsed.length
        ? {
            ...s.presentation,
            cues: parsed.map((cue) => (shows.has(cue.n) ? { ...cue, match: shows.get(cue.n) } : cue)),
            source: deck.source || fromDocs.source || undefined,
          }
        : // An empty outline: back to the deck in the documents.
          { ...s.presentation, cues: undefined, source: undefined },
      cuesOpen: false,
    }));
  }
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.setState({ cuesOpen: v })}>
      <DialogContent className="flex max-h-[calc(88dvh/var(--ui-zoom,1))] max-w-2xl flex-col overflow-hidden" data-slide-cues-editor>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PencilLine className="size-5 text-muted" />
            {t("编辑每页讲稿要点", "Edit slide cues")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "每页以「# 页码 标题」开头，下面一行一个要点；以 * 开头的是重点，翻到下一页时如果还没讲到，会在要点卡上温和提示。也可以直接粘贴提纲，用空行分隔各页。",
              "Start each slide with \"# number title\", then one point per line. Points starting with * are key points: if you move on without saying one, the cue card says so, quietly. You can also paste an outline with a blank line between slides.",
            )}
          </DialogDescription>
        </DialogHeader>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={16}
          spellCheck={false}
          aria-label={t("每页讲稿要点", "Cues for each slide")}
          placeholder={t(
            "# 1 研究背景\n* 现有方法在小样本下准确率只有 71%\n- 我们的问题：能否用元学习提升\n\n# 2 方法\n- 三个模块：编码、适配、预测",
            "# 1 Background\n* Current methods reach only 71% accuracy with few samples\n- Our question: can meta-learning help?\n\n# 2 Method\n- Three parts: encoder, adapter, predictor",
          )}
          className="min-h-56 w-full flex-1 resize-y rounded-[8px] bg-surface px-3 py-2 font-mono text-[13px] leading-6 text-fg shadow-[0_0_0_1px_var(--line-strong)] outline-none placeholder:text-faint focus-visible:shadow-focus"
        />
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className="text-[13px] text-muted tabular-nums">
            {t(`识别出 ${parsed.length} 页 · ${points} 个要点`, `${parsed.length} slides · ${points} points`)}
          </span>
          {fromDocs.slides.length > 0 && (
            <Button size="xs" variant="quiet" onClick={() => setText(formatOutline(fromDocs.slides))}>
              {t(`从「${fromDocs.source}」重新提取`, `Extract again from "${fromDocs.source}"`)}
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="secondary" onClick={close}>
              {t("取消", "Cancel")}
            </Button>
            <Button size="sm" variant="brand" data-action="save-slide-cues" onClick={save}>
              {t("保存", "Save")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
