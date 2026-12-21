import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronUp, ShieldAlert, Unplug, X } from "lucide-react";
import { toast } from "sonner";
import { CompanionDialog } from "./companion-dialog";
import { CropDialog } from "./crop-dialog";
import { dropMeetingDocuments, refreshDocuments } from "./document-actions";
import { EndMeetingDialog, type SaveOutcome } from "./end-meeting-dialog";
import { FloatingWindow } from "./floating-window";
import { GlossaryDialog } from "./glossary-dialog";
import { BriefDialog } from "./brief-dialog";
import { KnowledgeDialog } from "./knowledge-dialog";
import { LibraryView } from "./library-view";
import { MemoryDialog } from "./memory-dialog";
import { PreflightList } from "./preflight-list";
import { MinutesDialog } from "./minutes-dialog";
import { PageStrip } from "./page-strip";
import { QaPanel } from "./qa-panel";
import { ReadyPanel } from "./ready-panel";
import { ScreenPanel } from "./screen-panel";
import { SharedAudioNotice } from "./shared-audio-notice";
import { SlideCuesDialog } from "./slide-cues";
import { screenCaptureSupported, useScreenControls } from "./session-fields";
import { CompactSession, TopBar } from "./top-bar";
import { SettingsDialog } from "./settings-dialog";
import { SourcePicker } from "./source-picker";
import { StatusBar } from "./status-bar";
import { TranscriptPanel } from "./transcript-panel";
import { Welcome } from "./welcome";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/segmented";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MeetingContext, useActions } from "@/hooks/meeting-context";
import { useMeeting } from "@/hooks/use-meeting";
import { useWakeLock } from "@/hooks/use-wake-lock";
import {
  globalShortcutsList,
  useUnavailableShortcuts,
  shortcutsList,
  useGlobalShortcuts,
  useMediaQuery,
  useShortcuts,
  useWindowWidth,
} from "@/hooks/use-shortcuts";
import { RIGHT_MIN, SCREENS_MIN, THREE_COLUMN_MIN, columnWidths } from "@/lib/columns.mjs";
import { api } from "@/lib/ai";
import { useAppearance, watchAppearance } from "@/lib/appearance";
import { macHideHint } from "@/lib/desktop-ui";
import { tr, useTr } from "@/lib/i18n";
import { interpreter } from "@/lib/interpreter";
import { isMacDesktop, native } from "@/lib/platform";
import { usePresentationTracker } from "@/lib/presentation";
import { SAMPLE_DOC_NAME, SAMPLE_DOC_TEXT } from "@/lib/sample-knowledge";
import { addService, openSettings, showMeeting, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

// The online version has no Gloss service on this computer to watch.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";
const LazyMacDeviceCheck = isWebOnly ? null : lazy(() => import("./mac-device-check"));
// Clear of a phone's rounded corners, notch and home indicator (iOS with viewport-fit=cover).
const safeArea =
  "pb-[calc(env(safe-area-inset-bottom)/var(--ui-zoom,1))] pl-[calc(env(safe-area-inset-left)/var(--ui-zoom,1))] pr-[calc(env(safe-area-inset-right)/var(--ui-zoom,1))]";

export function MeetingApp() {
  const meeting = useMeeting();
  const app = useRef<HTMLDivElement>(null);
  const { tr: t } = useTr();
  const [preparing, setPreparing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [help, setHelp] = useState(false);
  const [macCheckOpen, setMacCheckOpen] = useState(false);
  const library = useGlossStore((s) => s.view === "library");
  const listening = useGlossStore((s) => s.listening);
  const captureActive = useGlossStore((s) => s.listening || s.starting || s.screenState !== "off");
  const canOpenMacCheck = Boolean(LazyMacDeviceCheck && isMacDesktop && native?.previewDevice);

  useEffect(() => watchAppearance(), []);
  useEffect(() => (canOpenMacCheck ? native?.onOpenMacCheck?.(() => setMacCheckOpen(true)) : undefined), [canOpenMacCheck]);
  useEffect(() => {
    const frame = app.current;
    const viewport = window.visualViewport;
    if (!frame || !viewport) return;
    // Some mobile browsers shrink only the visual viewport for the keyboard.
    const resize = () => {
      if (viewport.scale === 1) frame.style.setProperty("--visual-height", `${viewport.height}px`);
      else frame.style.removeProperty("--visual-height");
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, []);
  useServiceWatch();
  // A phone on the table stays awake while it listens; paused, ended or in the background, it may sleep.
  useWakeLock(listening);
  usePhoneSource();
  useEffect(() => interpreter.watch(), []);
  // Presenting: the cues follow the slides and what is said.
  usePresentationTracker();

  const start = useCallback(async () => {
    const { listening, starting, source, docs, sample } = useGlossStore.getState();
    if (sample || confirmClear) return;
    // Starting or stopping from the library goes back to the meeting it acts on.
    showMeeting();
    if (listening || starting) {
      meeting.stop();
      return;
    }
    setPreparing(true);
    try {
      if (source === "demo" && docs.length === 0) {
        await api("/api/documents", {
          method: "POST",
          body: JSON.stringify({
            name: SAMPLE_DOC_NAME,
            text: SAMPLE_DOC_TEXT,
            builtin: true,
          }),
        });
        await useGlossStore.getState().reloadDocs();
      }
      await meeting.start();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("启动失败", "Could not start"));
    } finally {
      setPreparing(false);
    }
  }, [meeting, confirmClear]);
  const onStart = useCallback(() => void start(), [start]);
  // The documents added for the meeting that ends go with it: a saved
  // meeting's were taken out by the server as it was saved.
  const newMeeting = useCallback(async (saved = false) => {
    if (saved) {
      meeting.clear();
      void refreshDocuments();
      return true;
    }
    if (!await dropMeetingDocuments()) return false;
    meeting.clear();
    return true;
  }, [meeting]);
  // Cleared only once the server says it is saved. Screenshots or a recording
  // that could not be kept keep the meeting here; the end dialog says so and
  // offers the retry, with or without them.
  const saveAndStartNew = useCallback(
    async (saveScreens: boolean, skipMinutes = false, forcePartial = false, saveAudio = false): Promise<SaveOutcome> => {
      const result = await meeting.save(saveScreens, skipMinutes, forcePartial, saveAudio);
      if (result === "saved") return true;
      if (typeof result === "object" && result.status === "pictures") return { pictures: result.failed };
      if (typeof result === "object" && result.status === "audio") return { audio: true };
      return false;
    },
    [meeting],
  );
  const showHelp = useCallback(() => setHelp(true), []);
  useShortcuts(meeting, onStart, showHelp);
  useGlobalShortcuts(meeting, onStart);

  return (
    <MeetingContext.Provider value={meeting}>
      <TooltipProvider>
        <div
          ref={app}
          className={cn(
            "flex h-[calc(100dvh/var(--ui-zoom,1))] min-h-0 flex-col bg-bg text-fg",
            "max-sm:h-[calc(min(100dvh,var(--visual-height,100dvh))/var(--ui-zoom,1))]",
            safeArea,
          )}
        >
          <TopBar
            onStart={onStart}
            preparing={preparing}
            onClear={() => setConfirmClear(true)}
          />
          {!isWebOnly && <CompanionDialog />}
          {!library && <CompactSession preparing={preparing} />}
          {!library && <SharedAudioNotice />}
          <Banners onStart={onStart} />
          {/* The meeting stays mounted and goes on under the library. */}
          <div className={cn("flex min-h-0 flex-1 flex-col", library && "hidden")} inert={library}>
            <Workspace onStart={onStart} preparing={preparing} />
          </div>
          {library && <LibraryView />}
          {!library && <StatusBar />}
          <KnowledgeDialog />
          <GlossaryDialog />
          <MinutesDialog />
          <SettingsDialog
            onHelp={showHelp}
            onMacCheck={canOpenMacCheck ? () => {
              useGlossStore.setState({ settingsOpen: false });
              setMacCheckOpen(true);
            } : undefined}
          />
          <MemoryDialog />
          <CropDialog />
          <ShortcutsDialog open={help} onOpenChange={setHelp} />
          {canOpenMacCheck && LazyMacDeviceCheck && (
            <Dialog open={macCheckOpen} onOpenChange={setMacCheckOpen}>
              <DialogContent className="max-w-[780px] p-0">
                <DialogHeader className="sr-only">
                  <DialogTitle>{t("检查这台 Mac", "Check this Mac")}</DialogTitle>
                  <DialogDescription>{t("在本机检测系统版本、组件状态与两路音频电平。", "Check macOS version, components and audio input levels on this Mac.")}</DialogDescription>
                </DialogHeader>
                <Suspense fallback={null}>
                  <LazyMacDeviceCheck
                    embedded
                    captureActive={captureActive}
                    onContinue={() => setMacCheckOpen(false)}
                  />
                </Suspense>
              </DialogContent>
            </Dialog>
          )}
          <EndMeetingDialog
            open={confirmClear}
            onOpenChange={setConfirmClear}
            onSave={saveAndStartNew}
            onCancelSave={meeting.cancelSave}
            onDiscard={newMeeting}
          />
          <BriefDialog />
          <SlideCuesDialog />
          <Welcome />
          <SourcePicker />
          <FloatingWindow onStart={onStart} />
        </div>
      </TooltipProvider>
    </MeetingContext.Provider>
  );
}

/** A strip under the toolbar for something that needs the user. */
function Banner({
  tone,
  icon,
  children,
  onDismiss,
}: {
  tone: "warn" | "danger";
  icon: ReactNode;
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const { tr: t } = useTr();
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "arrive flex shrink-0 items-center gap-2.5 overflow-hidden border-b px-4 text-[13px] [&>svg]:size-4 [&>svg]:shrink-0",
        tone === "danger" ? "border-danger/15 bg-danger/8 text-danger" : "border-warn/15 bg-warn/8 text-warn",
      )}
    >
      {icon}
      <div className="min-w-0 flex-1 py-1.5">{children}</div>
      {onDismiss && (
        <button
          type="button"
          aria-label={t("关闭提示", "Dismiss")}
          onClick={onDismiss}
          className="flex size-8 shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function SpeechNotice() {
  const { tr: t } = useTr();
  const notices = useGlossStore(s => s.speechNotices);
  const both = useGlossStore(s => s.source === "both");
  const [now, setNow] = useState(Date.now);
  const which = (["mic", "system"] as const).find(k => notices[k] && !notices[k]?.recovered)
    ?? (["mic", "system"] as const).find(k => notices[k]);
  const notice = which && notices[which];
  const deadline = notice?.retryAt;
  useEffect(() => {
    if (!deadline) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= deadline) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  if (!which || !notice) return null;
  const wait = Math.max(0, Math.ceil(((deadline ?? 0) - now) / 1000));
  const since = notice.missedAt && new Date(notice.missedAt).toLocaleTimeString([], { hour12: false });
  const label = !both ? "" : which === "mic" ? t("麦克风 · ", "Mic · ") : t("电脑声音 · ", "Computer audio · ");
  const text = notice.recovered ? t("听写已恢复。", "Transcription resumed. ")
    : notice.reason === "rate" && wait
      ? t(`听写限流，${wait} 秒后自动重试。`, `Transcription rate limited. Retrying in ${wait}s. `)
      : notice.reason === "unclear"
        ? t("没听清，请检查音量和会议语言。", "Check the volume and meeting language. ")
        : t("听写暂时中断，正在重试。", "Transcription interrupted. Retrying. ");
  return <Banner tone="warn" icon={<AlertTriangle />} onDismiss={() => useGlossStore.setState(s => ({
    speechNotices: { ...s.speechNotices, [which]: undefined },
  }))}>
    <span data-speech-notice={notice.reason}>{label}{text}
      {since ? t(`${since} 附近有漏句。`, `Some speech around ${since} was missed.`) : null}
    </span>
  </Banner>;
}

function Banners({ onStart }: { onStart: () => void }) {
  const { tr: t } = useTr();
  const error = useGlossStore((s) => s.error);
  const config = useGlossStore((s) => s.config);
  const serviceDown = useGlossStore((s) => s.serviceDown);
  const sample = useGlossStore((s) => s.sample);
  const link = "mx-0.5 font-medium underline underline-offset-2";
  const dismiss = () => useGlossStore.getState().setError(null);
  // The next step depends on what went wrong.
  const action = !error
    ? null
    : error.kind === "config"
      ? {
          label: t("打开设置", "Open Settings"),
          run: () => {
            dismiss();
            openSettings(config?.privacy ? "privacy" : "ai");
          },
        }
      : error.kind === "network" || error.kind === "provider"
        ? {
            label: t("重试", "Retry"),
            run: () => {
              const s = useGlossStore.getState();
              dismiss();
              if (!s.loaded) location.reload();
              else if (!s.listening && !s.starting) onStart();
            },
          }
        : error.kind === "internal"
          ? {
              label: t("复制错误详情", "Copy error details"),
              run: () =>
                void navigator.clipboard
                  .writeText(error.detail || error.message)
                  .then(() => toast.success(t("已复制错误详情", "Error details copied")))
                  .catch(() => toast.error(t("复制失败", "Could not copy"))),
            }
          : null;
  return (
    <>
      {!sample && <SpeechNotice />}
      {serviceDown && (
        <Banner tone="warn" icon={<Unplug />}>
          {t(
            "本机的 Gloss 服务没有响应，这段时间的记录存不下来，翻译和回答也会失败。请确认它还在运行；恢复后这条提示会自己消失。",
            "The Gloss service on this computer is not responding: nothing is being saved, and translations and answers will fail. Check that it is still running; this notice goes away when it is back.",
          )}
        </Banner>
      )}
      {error && (
        <Banner tone="danger" icon={<AlertTriangle />} onDismiss={dismiss}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0">{error.message}</span>
            {action && (
              <button
                type="button"
                onClick={action.run}
                className="h-8 shrink-0 rounded-md bg-danger/12 px-2.5 font-medium transition-colors hover:bg-danger/20"
              >
                {action.label}
              </button>
            )}
          </span>
        </Banner>
      )}
      {/* Not over the example the tour is showing. */}
      {config && !config.available && !sample && (
        <Banner tone="warn" icon={<AlertTriangle />}>
          {t("还没有连接 AI 服务，翻译和回答都用不了。", "No AI service is connected yet, so translation and answers cannot work.")}
          <button type="button" data-action="add-first-service" className={cn(link, "ml-1.5")} onClick={addService}>
            {t("添加一个 AI 服务", "Add an AI service")}
          </button>
        </Banner>
      )}
      {/* What the jobs resolve to counts, whichever local service it is. */}
      {config?.privacy && !config.resolved.translate && !config.resolved.answer && (
        <Banner tone="warn" icon={<ShieldAlert />}>
          {t("本地隐私模式已开启，但还没有选本机模型。到", "Privacy mode is on but no local model is chosen. Pick one in")}
          <button type="button" className={link} onClick={() => openSettings("privacy")}>
            {t("设置 → 隐私", "Settings → Privacy")}
          </button>
          {t("选一个，否则翻译和问答会失败。", "or translations and answers will fail.")}
        </Banner>
      )}
    </>
  );
}

// The right-hand columns follow the window until dragged, and are worked
// out again for every window size (src/lib/columns.mjs).
/** Drag handle on the left edge of a right-hand column; double-click restores its default width. */
function Resizer({ pref }: { pref: "rightWidth" | "screensWidth" }) {
  const { tr: t } = useTr();
  const [active, setActive] = useState(false);
  const min = pref === "rightWidth" ? RIGHT_MIN : SCREENS_MIN;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("拖动调整宽度，双击还原", "Drag to resize, double-click to reset")}
      className="group relative z-10 w-px cursor-col-resize bg-line"
      onDoubleClick={() => useAppearance.getState().set(pref === "rightWidth" ? { rightWidth: null } : { screensWidth: 360 })}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setActive(true);
        const startX = e.clientX;
        // Widths are kept in the page's own pixels; the pointer moves in the window's.
        const scale = useAppearance.getState().uiScale;
        // The column this handle belongs to is the next element.
        const startWidth = (e.currentTarget.nextElementSibling as HTMLElement | null)?.offsetWidth ?? min;
        const max = Math.max(min, (window.innerWidth / scale) * 0.5);
        const move = (ev: PointerEvent) => {
          const next = Math.round(Math.min(max, Math.max(min, startWidth - (ev.clientX - startX) / scale)));
          useAppearance.getState().set({ [pref]: next });
        };
        const up = () => {
          setActive(false);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
    >
      <span
        className={cn(
          "absolute inset-y-0 -left-[3px] w-[7px] transition-colors duration-200 group-hover:bg-brand/25",
          active && "bg-brand/40",
        )}
      />
    </div>
  );
}

/** The transcript, or the start screen before anything has been said. */
function Stage({ onStart, preparing, showStrip = true, captionFocus, toggleFocus }: {
  onStart: () => void;
  preparing: boolean;
  showStrip?: boolean;
  captionFocus?: boolean;
  toggleFocus?: () => void;
}) {
  // Stays on the start screen while starting up and its checks run, and
  // comes back to it when a check fails before anything was heard.
  const idle = useGlossStore(
    (s) => !s.listening && !s.interim && s.utterances.length + s.screens.length === 0,
  );
  const checking = useGlossStore((s) => !!s.preflight);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {showStrip && !captionFocus && <PageStrip />}
      <div key={idle ? "ready" : "live"} className="swap-in relative min-h-0 flex-1">
        {idle ? <ReadyPanel onStart={onStart} preparing={preparing} /> :
          <TranscriptPanel captionFocus={captionFocus} toggleFocus={toggleFocus} />}
        {/* Restarting in the middle of a meeting: the checks float over the transcript. */}
        {!idle && checking && (
          <div className="enter-pop absolute top-3 right-3 z-10 w-80 max-w-[calc(100%-24px)] rounded-xl bg-elevated p-3 shadow-elev-2">
            <PreflightList />
          </div>
        )}
      </div>
    </div>
  );
}

/** Every screen of the meeting, over the answers (or over the transcript on narrow windows). */
function ScreensDrawer() {
  const close = useCallback(() => useGlossStore.setState({ screensOpen: false }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Dialogs (the large screenshot) handle their own Escape.
      if (e.key === "Escape" && !(e.target as Element | null)?.closest?.("[role='dialog']")) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  return (
    <div className="swap-in absolute inset-0 z-20 bg-bg shadow-elev-2" data-screens-drawer>
      <ScreenPanel onClose={close} />
    </div>
  );
}

/** "What should I do": the answers and the question box. */
function RightPane() {
  return (
    <div data-tour="answers" className="relative h-full min-h-0 min-w-0 bg-bg">
      <div className="absolute inset-0">
        <QaPanel />
      </div>
    </div>
  );
}

/**
 * Narrow windows: the answers are a sheet under the transcript. Folded, it is
 * a 44px bar with the count and a question box; a new answer brings it up.
 */
function AnswerSheet({ captionFocus }: { captionFocus: boolean }) {
  const { ask } = useActions();
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.answersOpen);
  const count = useGlossStore((s) => s.answers.length);
  const newest = useGlossStore((s) => s.answers[0]);
  const [draft, setDraft] = useState("");
  // In focus mode only explicit questions open the sheet. The folded count
  // still updates for automatic replies without displacing the current line.
  useEffect(() => {
    if (!captionFocus && newest && Date.now() - newest.at < 10_000) useGlossStore.setState({ answersOpen: true });
  }, [newest?.id]);
  return (
    <div
      data-tour="answers"
      data-answer-sheet={open ? "open" : "folded"}
      className={cn(
        "shrink-0 overflow-hidden border-t border-line bg-bg transition-[height] duration-300 ease-[var(--ease-sheet)] motion-reduce:transition-none",
        // Keep room for the transcript until the workspace needs to prioritize the question box.
        open ? "h-[min(100%,clamp(10.25rem,calc(100%-8.5rem),55%))]" : "h-11",
      )}
    >
      {/* Stays mounted while folded, so a question being typed is kept. */}
      <div className={cn(
        "h-full",
        // In a short workspace, compact the composer and hide quick questions while typing.
        "[@container_(max-height:24rem)]:[&>section>header]:h-10",
        "[@container_(max-height:24rem)]:[&>section>.overflow-y-auto]:overscroll-contain",
        "[@container_(max-height:24rem)]:[&>section>div:last-child]:max-h-[calc(100%-2.5rem)]",
        "[@container_(max-height:24rem)]:[&>section>div:last-child]:overflow-y-auto",
        "[@container_(max-height:24rem)]:[&>section>div:last-child]:py-1.5",
        "[@container_(max-height:24rem)]:[&_.overflow-x-auto]:mb-1",
        "[@container_(max-height:24rem)]:[&>section>div:has(textarea:focus)>.overflow-x-auto]:hidden",
        "[@container_(max-height:24rem)]:[&_textarea]:max-h-14",
        !open && "hidden",
      )}>
        <QaPanel onCollapse={() => useGlossStore.setState({ answersOpen: false })} />
      </div>
      {!open && (
        <form
          className="flex h-11 items-center gap-2 px-3"
          onSubmit={(e) => {
            e.preventDefault();
            const question = draft.trim();
            if (!question) return;
            ask({ question, mode: "reply", asker: "typed" });
            setDraft("");
            useGlossStore.setState({ answersOpen: true });
          }}
        >
          <button
            type="button"
            aria-expanded={false}
            onClick={() => useGlossStore.setState({ answersOpen: true })}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg pr-2 pl-1 text-[15px] font-medium text-fg transition-colors hover:bg-surface-2 pointer-coarse:h-10"
          >
            <ChevronUp className="size-4 text-muted" />
            {t("回答", "Answers")}
            <span className="text-faint tabular-nums">· {count}</span>
          </button>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={t("向 Gloss 提问", "Ask Gloss")}
            placeholder={t("问 Gloss…", "Ask Gloss…")}
            enterKeyHint="send"
            className="h-8 min-w-0 flex-1 rounded-full bg-surface-2 px-3.5 text-[15px] text-fg outline-none placeholder:text-faint focus-visible:shadow-focus pointer-coarse:h-9 pointer-coarse:text-[16px]"
          />
        </form>
      )}
    </div>
  );
}

export function Workspace({ onStart, preparing }: { onStart: () => void; preparing: boolean }) {
  const two = useMediaQuery("(min-width: 860px)");
  const [captionFocus, setCaptionFocus] = useState(false);
  const meetingId = useGlossStore((s) => s.meetingId);
  useEffect(() => setCaptionFocus(false), [meetingId]);
  function toggleFocus() {
    if (!captionFocus) useGlossStore.setState({ answersOpen: false });
    setCaptionFocus(!captionFocus);
  }
  const area = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  useEffect(() => {
    if (!two || !area.current) return;
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [two]);
  const rightWidth = useAppearance((s) => s.rightWidth);
  const screensWidth = useAppearance((s) => s.screensWidth);
  const screenControls = useScreenControls();
  const hasScreens = useGlossStore((s) => s.screens.length > 0);
  const forced = useAppearance(s => s.screensColumn);
  const dismissed = useAppearance(s => s.screensColumnHidden);
  const screenOn = useGlossStore(s => s.screenOn);
  const screensOpen = useGlossStore((s) => s.screensOpen);
  const windowWidth = useWindowWidth();
  const width = available ?? windowWidth;
  const pinned = width >= THREE_COLUMN_MIN && (screensOpen || (!dismissed && (hasScreens || screenOn || forced && screenControls)));
  useEffect(() => {
    if (!pinned || !screensOpen) return;
    if (dismissed) useAppearance.getState().set({ screensColumn: true });
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as Element | null)?.closest?.("[role='dialog'],[role='menu']")) return;
      useGlossStore.setState({ screensOpen: false });
      useAppearance.getState().set({ screensColumn: false });
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [pinned, screensOpen, dismissed]);
  const columns = columnWidths({ width, right: rightWidth, screens: screensWidth, pinned });

  if (two)
    return (
      <div
        ref={area}
        className="grid min-h-0 flex-1 bg-surface"
        style={{
          gridTemplateColumns: pinned
            ? `minmax(0,1fr) 1px ${columns.screens}px 1px ${columns.right}px`
            : `minmax(0,1fr) 1px ${columns.right}px`,
        }}
      >
        <div className="relative min-h-0 min-w-0">
          <Stage onStart={onStart} preparing={preparing} showStrip={!pinned} />
          {screensOpen && !pinned && <ScreensDrawer />}
        </div>
        {pinned && (
          <>
            <Resizer pref="screensWidth" />
            <div data-screens-column className="min-h-0 min-w-0 bg-bg">
              <ScreenPanel onClose={() => {
                useGlossStore.setState({ screensOpen: false });
                useAppearance.getState().set({ screensColumn: false });
              }} />
            </div>
          </>
        )}
        <Resizer pref="rightWidth" />
        <RightPane />
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface [container-type:size]">
      <div data-mobile-stage className="relative min-h-0 flex-1 overflow-hidden">
        <Stage onStart={onStart} preparing={preparing} captionFocus={captionFocus} toggleFocus={toggleFocus} />
        {screensOpen && <ScreensDrawer />}
      </div>
      <AnswerSheet captionFocus={captionFocus} />
    </div>
  );
}

/**
 * A phone cannot capture a tab or the computer's sound. A meeting set up that
 * way on a computer and opened here listens through the microphone instead
 * of failing when it starts.
 */
function usePhoneSource() {
  const unavailable = useGlossStore(
    (s) => !screenCaptureSupported && !s.listening && !s.starting && (s.source === "tab" || s.source === "both"),
  );
  useEffect(() => {
    if (unavailable) useGlossStore.getState().setMeetingSetup("in-person");
  }, [unavailable]);
}

/** Says so when the local server stops answering, and when it is back. */
function useServiceWatch() {
  useEffect(() => {
    // Online, everything runs in this page: there is no local server to lose.
    if (isWebOnly) return;
    let failures = 0;
    const timer = setInterval(async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(4000) });
        if (!res.ok) throw new Error(String(res.status));
        failures = 0;
        if (useGlossStore.getState().serviceDown) useGlossStore.setState({ serviceDown: false });
      } catch {
        // One slow answer is not an outage.
        if (++failures >= 2 && !useGlossStore.getState().serviceDown) useGlossStore.setState({ serviceDown: true });
      }
    }, 8000);
    return () => clearInterval(timer);
  }, []);
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { lang, tr: t } = useTr();
  const overrides = useGlossStore((s) => s.config?.globalShortcuts);
  const unavailable = useUnavailableShortcuts(open, overrides);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh/var(--ui-zoom,1)-2rem)] max-w-lg grid-rows-[auto_minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{t("快捷键", "Keyboard shortcuts")}</DialogTitle>
          <DialogDescription>
            {t("焦点不在输入框时可用，在悬浮窗里也有效。", "Work when you are not typing in a field, in the floating window too.")}
            {isMacDesktop && <span className="mt-1 block">{macHideHint(t, unavailable)}</span>}
          </DialogDescription>
        </DialogHeader>
        <dl className="divide-y divide-line overflow-y-auto rounded-xl bg-surface dark:bg-white/[0.04] text-[15px] shadow-[0_0_0_1px_var(--line)]">
          {[...shortcutsList(lang), ...globalShortcutsList(lang, overrides, unavailable)].map(([key, label]) => (
            <div key={`${key}-${label}`} className="flex items-center gap-4 px-3.5 py-2">
              <dt className="order-2 flex max-w-[60%] shrink-0 flex-wrap justify-end gap-1">
                {key.split("+").map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </dt>
              <dd className="min-w-0 flex-1 text-fg">{label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
