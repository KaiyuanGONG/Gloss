import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Contrast,
  EyeOff,
  ListChecks,
  Maximize2,
  Minimize2,
  PanelTopOpen,
  Mic,
  MonitorPlay,
  MousePointerClick,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import { FloatingQuestionQueue, FloatingQuestionState } from "./floating-question-queue";
import { CompactFloatingView, FloatingLayerBadge } from "./compact-floating-view";
import { SlideCueCard } from "./slide-cues";
import { AnswerCard } from "./answer-card";
import { AskBox, useQuick } from "./ask-box";
import { voiceColor, voiceLabel } from "./speaker-chip";
import { TermText } from "./term-text";
import { StatusPill } from "./top-bar";
import { Segmented } from "@/components/ui/segmented";
import { useActions } from "@/hooks/meeting-context";
import { useUnavailableShortcuts } from "@/hooks/use-shortcuts";
import { macClicksHint, macHideHint, macKey, macShareHint } from "@/lib/desktop-ui";
import {
  clickThroughSupported,
  compactFloatingSupported,
  closeFloating,
  cycleOpacity,
  floatingAnswer,
  readingAway,
  registerFloatingScroller,
  setClickThrough,
  setFloatingLayout,
  unlockFloatingHeight,
  useFloating,
} from "@/lib/floating";
import { useTr } from "@/lib/i18n";
import { isElectron, isMacDesktop, native } from "@/lib/platform";
import { formatSpeakerDisplay } from "@/lib/speech/speaker-cluster.mjs";
import { currentScreen, meetingStarted, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { GlossMark } from "./gloss-mark";

/** Both native layouts share the same window and meeting. */
export function FloatingWindow({ onStart }: { onStart: () => void }) {
  const win = useFloating((s) => s.win);
  const layout = useFloating((s) => s.layout);
  const meetingId = useGlossStore(s => s.meetingId);
  const root = win?.document.getElementById("gloss-floating");
  if (!win || !root) return null;
  return createPortal(
    <FloatingQuestionState key={meetingId}>{compactFloatingSupported && layout === "compact"
      ? <CompactFloatingView header={<FloatingHeader onStart={onStart} compact />} />
      : <FloatingView onStart={onStart} />}</FloatingQuestionState>,
    root,
  );
}

function Captions() {
  const { lang, tr: t } = useTr();
  const utterances = useGlossStore((s) => s.utterances);
  const speakers = useGlossStore((s) => s.speakers);
  const farField = useGlossStore((s) => Boolean(s.config?.farField));
  const interim = useGlossStore((s) => s.cloudDraft || s.interim);
  const interimZh = useGlossStore((s) => s.cloudDraft ? s.cloudDraftZh : s.interimZh);
  const end = useRef<HTMLDivElement>(null);
  const recent = utterances.slice(-8);
  const empty = !recent.length && !interim;
  // New captions pull the view to the end, unless the reader scrolled up to
  // read: then it stays until they come back to the end themselves.
  const away = useRef(false);
  useEffect(() => {
    const box = end.current?.closest<HTMLElement>("[data-floating-captions]");
    if (!box) return;
    const onScroll = () => { away.current = readingAway(box); };
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      box.removeEventListener("scroll", onScroll);
      away.current = false;
    };
  }, [empty]);
  // Braces matter: newer Chromium returns a promise from scrollIntoView, and
  // an effect may only return a cleanup function.
  useEffect(() => {
    if (!away.current) end.current?.scrollIntoView({ block: "end" });
  }, [recent.length, interim, interimZh, utterances]);
  if (empty)
    return (
      <p className="px-4 py-8 text-center text-[13px] leading-6 text-faint">
        {t("开始后，原文和译文会出现在这里。", "Once you start, the original and its translation appear here.")}
      </p>
    );
  return (
    <ol className="flex flex-col gap-1 px-2 py-2">
      {recent.map((u, i) => {
        const isDraft = u.captionStatus === "partial" || u.captionStatus === "closed";
        const speakerShown = farField
          ? formatSpeakerDisplay(u.speakerRef, { farField: true, previous: recent[i - 1]?.speakerRef ?? null, ui: lang })
          : null;
        return (
          // Rows sharing one translation read as one passage: one label, the translation once at the end.
          <li key={u.id} data-caption-status={u.captionStatus ?? "final"} className={cn("rounded-xl px-2.5", u.translatedWithNext ? "pt-1.5 pb-0" : "py-1.5",
            u.joinedFrom && u.joinedFrom === recent[i - 1]?.id && "-mt-1 pt-0",
            u.isQuestion && "bg-warn/[0.07]", u.addressed && "bg-brand/[0.08]")}>
            <p className={cn("caption-source text-[15px]", isDraft ? "text-faint" : "text-muted", u.captionStatus === "partial" && "caret")}>
              {farField ? (
                <>
                  {speakerShown?.showSeparator && <span className="mr-1.5 text-[12px] text-faint">—</span>}
                  {speakerShown?.showLabel && (
                    <span className="mr-1.5 text-[12px] font-semibold" style={{ color: voiceColor(u.spk) }}>
                      {speakerShown.label}
                    </span>
                  )}
                </>
              ) : (
                (u.speaker || u.spk) && !(u.joinedFrom && u.joinedFrom === recent[i - 1]?.id) && (
                  <span
                    className="mr-1.5 text-[12px] font-semibold"
                    style={{ color: u.speaker === "me" ? "var(--muted)" : voiceColor(u.spk) }}
                  >
                    {voiceLabel(u, speakers)}
                  </span>
                )
              )}
              <TermText text={u.en} notes={u.notes} />
            </p>
            {u.zh && !u.translatedWithNext && (
              <p className={cn("caption-target", isDraft ? "text-fg/75" : "text-fg")}>{u.zh}</p>
            )}
          </li>
        );
      })}
      {interim && (
        <li className="px-2.5 py-1.5">
          <p className="caption-source caret text-muted">{interim}</p>
          {interimZh && <p className="caption-target text-fg/70">{interimZh}</p>}
        </li>
      )}
      <div ref={end} />
    </ol>
  );
}

function FloatingHeader({ onStart, compact = false }: { onStart: () => void; compact?: boolean }) {
  const { tr: t } = useTr();
  const unavailable = useUnavailableShortcuts();
  const busy = useGlossStore((s) => s.listening || s.starting);
  const clickThrough = useFloating((s) => s.clickThrough);
  const clickThroughBlocked = isMacDesktop && !macKey("clickthrough", unavailable);
  const opacity = useFloating((s) => s.opacity);
  const compactHeightLocked = useFloating((s) => s.compactHeightLocked);
  const layoutLabel = compact ? t("切换到完整视图", "Switch to full view") : t("切换到紧凑视图", "Switch to compact view");
  return (
    <>
      <header
        className={cn(
          "material flex shrink-0 items-center border-b border-line",
          compact ? "h-9 gap-1 px-2" : "h-11 gap-2 px-2.5",
          isElectron && "drag-region",
        )}
      >
        <span className="flex items-center gap-1.5 select-none">
          <GlossMark className="size-5" />
          {!compact && <span className="font-display text-[15px] font-semibold tracking-[-0.02em]">Gloss</span>}
        </span>
        <StatusPill compact />
        <div className="no-drag ml-auto flex items-center gap-0.5">
          {compact && <FloatingLayerBadge />}
          {compactFloatingSupported && compact && compactHeightLocked && (
            <button
              type="button"
              data-floating-reset-height
              onClick={unlockFloatingHeight}
              aria-label={t("恢复自动高度", "Reset auto height")}
              title={t("恢复自动高度", "Reset auto height")}
              className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-brand hover:bg-surface-2"
            >
              <RotateCcw className="size-3.5" />
              <span className="hidden min-[440px]:inline">{t("恢复自动高度", "Auto height")}</span>
            </button>
          )}
          {compactFloatingSupported && (
            <button type="button" onClick={() => setFloatingLayout(compact ? "full" : "compact")}
              aria-label={layoutLabel} title={layoutLabel}
              className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-muted hover:bg-surface-2 hover:text-fg">
              {compact ? <PanelTopOpen className="size-3.5" /> : <Minimize2 className="size-3.5" />}
              <span className="hidden min-[380px]:inline">{compact ? t("完整", "Full") : t("紧凑", "Compact")}</span>
            </button>
          )}
          {clickThroughSupported && (
            <>
              <button
                type="button"
                onClick={cycleOpacity}
                aria-label={t(`透明度 ${Math.round(opacity * 100)}%`, `Opacity ${Math.round(opacity * 100)}%`)}
                title={t(`透明度 ${Math.round(opacity * 100)}%（点击切换）`, `Opacity ${Math.round(opacity * 100)}% (click to cycle)`)}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Contrast className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setClickThrough(true)}
                disabled={clickThroughBlocked}
                aria-label={t("鼠标穿透", "Click-through")}
                title={clickThroughBlocked ? t(
                  "恢复操作的快捷键不可用，已禁用鼠标穿透。请释放 ⌘⌥⇧T 后重启 Gloss。",
                  "Click-through is disabled because its recovery shortcut is unavailable. Free ⌘⌥⇧T and restart Gloss.",
                ) : isMacDesktop ? macClicksHint(t, unavailable) : t(
                  "鼠标穿透：点击会落到下面的会议窗口。需要拖动或调整大小时按 Ctrl+Alt+Shift+T 恢复操作",
                  "Click-through: clicks pass to the window below. Press Ctrl+Alt+Shift+T to restore interaction when moving or resizing",
                )}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                <MousePointerClick className="size-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onStart}
            aria-label={busy ? t("停止聆听", "Stop listening") : t("开始聆听", "Start listening")}
            title={busy ? t("停止", "Stop") : t("开始", "Start")}
            className={cn(
              "inline-flex size-8 items-center justify-center rounded-md transition-colors",
              busy ? "bg-rec/12 text-rec" : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            {busy ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
          </button>
          <button
            type="button"
            aria-label={t("回到主窗口", "Focus main window")}
            title={t("回到主窗口", "Focus main window")}
            onClick={() => window.focus()}
            className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <Maximize2 className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("关闭悬浮窗", "Close floating window")}
            title={t("关闭悬浮窗", "Close floating window")}
            onClick={closeFloating}
            className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>
      {isMacDesktop && !clickThrough && (
        <div data-share-warning className="flex shrink-0 items-center justify-between gap-2 bg-warn/[0.08] px-2.5 text-[12px] leading-4 text-warn">
          <span title={macShareHint(t)}>{t("共享整屏时，别人可能看到此窗口", "This window may appear in screen shares")}</span>
          {native?.hideWindows && (
            <button type="button" className="no-drag inline-flex min-h-7 shrink-0 items-center gap-1 font-medium hover:underline"
              onClick={() => native?.hideWindows?.()} title={macHideHint(t, unavailable)}>
              <EyeOff className="size-3.5" />
              {t("隐藏 Gloss", "Hide Gloss")}
              <span className="hidden min-[440px]:inline">{macKey("hide", unavailable)}</span>
            </button>
          )}
        </div>
      )}
      {clickThrough && (
        <p data-click-through-banner className="shrink-0 bg-brand/10 px-3 py-1 text-center text-[13px] text-brand">
          {isMacDesktop
            ? <>{t("鼠标穿透中 · ", "Click-through active · ")}{macClicksHint(t, unavailable)}</>
            : t("鼠标穿透中 · 需要拖动或调整大小时按 Ctrl+Alt+Shift+T 恢复操作", "Click-through active · Press Ctrl+Alt+Shift+T to restore interaction when moving or resizing")}
        </p>
      )}
    </>
  );
}

function FloatingView({ onStart }: { onStart: () => void }) {
  const { ask } = useActions();
  const { tr: t } = useTr();
  const screens = useGlossStore((s) => s.screens);
  const activeAnswerId = useFloating((s) => s.activeAnswerId);
  const latest = useGlossStore((s) => floatingAnswer(s.answers, activeAnswerId));
  const started = useGlossStore(meetingStarted);
  const screen = currentScreen(screens.filter((s) => s.status === "ready"));
  const note = useGlossStore((s) =>
    [...s.checkpoints].reverse().find((c) => c.status === "ready"),
  );
  const quick = useQuick();
  const [tab, setTab] = useState<"captions" | "answer">("captions");
  // Stepping through the layers (the shortcut, or the badge) turns the page
  // here: captions, or the answer. New answers never turn it by themselves.
  useEffect(() => useFloating.subscribe((now, before) => {
    if (now.activeLayer !== before.activeLayer) setTab(now.activeLayer === "captions" ? "captions" : "answer");
  }), []);
  // Paging shortcuts move the part being read.
  const answerBox = useRef<HTMLDivElement>(null);
  const captionBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (tab === "answer") registerFloatingScroller(answerBox.current);
    else registerFloatingScroller(captionBox.current, "captions");
  }, [tab]);
  useEffect(() => () => registerFloatingScroller(null), []);
  const [screenOpen, setScreenOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  // Someone addressed the user: the whole window glows for a moment.
  const alert = useGlossStore((s) => s.alert);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!alert || Date.now() - alert.at > 5000) return;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2700);
    return () => clearTimeout(timer);
  }, [alert]);
  return (
    <div data-floating-layout="full" className={cn("flex h-[calc(100dvh/var(--ui-zoom,1))] flex-col bg-bg text-fg", flash && "attention-flash")}>
      <FloatingHeader onStart={onStart} />
      <div className="max-h-[40%] shrink-0 overflow-y-auto"><SlideCueCard floating /></div>
      {screen && (
        <button
          type="button"
          onClick={() => setScreenOpen(!screenOpen)}
          aria-expanded={screenOpen}
          className="shrink-0 border-b border-line px-3 py-1.5 text-left transition-colors hover:bg-surface-2/60"
        >
          <p className="flex items-center gap-1.5 truncate text-[13px] text-screen">
            <MonitorPlay className="size-3.5 shrink-0" />
            {t(`画面 ${screen.n}`, `Screen ${screen.n}`)} · <span className="truncate font-medium text-fg">{screen.title}</span>
          </p>
          {screenOpen && (
            <div className="mt-1 text-[13px] leading-5 text-muted">
              <p>{screen.summary}</p>
              <ul className="mt-1 list-disc pl-4">
                {screen.points.slice(0, 5).map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </button>
      )}
      {note && (
        <button
          type="button"
          onClick={() => setNoteOpen(!noteOpen)}
          aria-expanded={noteOpen}
          className="shrink-0 border-b border-line px-3 py-1.5 text-left transition-colors hover:bg-surface-2/60"
        >
          <p className="flex items-center gap-1.5 truncate text-[13px] text-muted">
            <ListChecks className="size-3.5 shrink-0" />
            {t("刚才在说", "Just now")} · <span className="truncate font-medium text-fg">{note.title}</span>
          </p>
          {noteOpen && (
            <ul className="mt-1 list-disc pl-4 text-[13px] leading-5 text-muted">
              {note.points.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
        </button>
      )}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2 py-1.5">
        <Segmented
          size="sm"
          label={t("悬浮窗视图", "Floating view")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "captions", label: t("字幕", "Captions") },
            { value: "answer", label: t("回答", "Answer") },
          ]}
        />
        <div className="fade-x ml-auto flex gap-1 overflow-x-auto [scrollbar-width:none]">
          {quick.slice(0, 3).map((q) => (
            <button
              key={q.id}
              type="button"
              aria-disabled={!started}
              title={started ? undefined : t("会议开始后可用", "Available once the meeting starts")}
              onClick={() => started && ask({ question: q.question(), mode: q.mode, attach: q.attach, asker: "typed" })}
              className={cn(
                "h-8 shrink-0 rounded-full bg-surface dark:bg-white/[0.04] px-3 text-[13px] shadow-[0_0_0_1px_var(--line)] transition-colors",
                started ? "text-fg/80 hover:text-fg" : "cursor-not-allowed text-faint",
              )}
            >
              {q.label()}
            </button>
          ))}
        </div>
      </div>
      <div ref={answerBox} className="min-h-0 max-h-[45%] overflow-y-auto">
        <FloatingQuestionQueue />
        {tab === "answer" && (latest ? (
          <div className="p-2">
            <AnswerCard card={latest} compact />
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-[13px] leading-6 text-faint">
            {t("还没有回答。在下面提问，或在主窗口打开「自动回答」。", "No answers yet. Ask below, or turn on Auto-answer in the main window.")}
          </p>
        ))}
      </div>
      <div ref={captionBox} data-floating-captions className="min-h-12 flex-1 overflow-y-auto"><Captions /></div>
      <AskBox floating />
    </div>
  );
}
