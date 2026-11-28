import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Keyboard, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "./confirm-dialog";
import { CropDialog } from "./crop-dialog";
import { FloatingWindow } from "./floating-window";
import { GlossaryDialog } from "./glossary-dialog";
import { HistoryDialog } from "./history-dialog";
import { KnowledgeDialog } from "./knowledge-dialog";
import { MemoryDialog } from "./memory-dialog";
import { PreflightList } from "./preflight-list";
import { MinutesDialog } from "./minutes-dialog";
import { QaPanel } from "./qa-panel";
import { ReadyPanel } from "./ready-panel";
import { ScreenPanel } from "./screen-panel";
import { CompactSession, TopBar, useSessionCost } from "./top-bar";
import { SettingsDialog } from "./settings-dialog";
import { SourcePicker } from "./source-picker";
import { TranscriptPanel } from "./transcript-panel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd, Segmented } from "@/components/ui/segmented";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MeetingContext } from "@/hooks/meeting-context";
import { useMeeting } from "@/hooks/use-meeting";
import {
  globalShortcutsList,
  shortcutsList,
  useGlobalShortcuts,
  useMediaQuery,
  useShortcuts,
} from "@/hooks/use-shortcuts";
import { api, formatCost } from "@/lib/ai";
import { useAppearance, watchAppearance, type InspectorTab } from "@/lib/appearance";
import { saveMeetingToHistory } from "@/lib/history";
import { useTr } from "@/lib/i18n";
import { interpreter } from "@/lib/interpreter";
import { estimateTokens } from "@/lib/memory.mjs";
import { SAMPLE_DOC_NAME, SAMPLE_DOC_TEXT } from "@/lib/sample-knowledge";
import { openSettings, useGlossStore, type MobileTab } from "@/lib/store";
import { cn } from "@/lib/utils";

export function MeetingApp() {
  const meeting = useMeeting();
  const { tr: t } = useTr();
  const [preparing, setPreparing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => watchAppearance(), []);
  useEffect(() => interpreter.watch(), []);

  const start = useCallback(async () => {
    const { listening, starting, source, docs } = useGlossStore.getState();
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
  }, [meeting]);
  const onStart = useCallback(() => void start(), [start]);
  const showHelp = useCallback(() => setHelp(true), []);
  useShortcuts(meeting, onStart, showHelp);
  useGlobalShortcuts(meeting, onStart);

  return (
    <MeetingContext.Provider value={meeting}>
      <TooltipProvider>
        <div className="flex h-dvh min-h-0 flex-col bg-bg text-fg">
          <TopBar
            onStart={onStart}
            preparing={preparing}
            onClear={() => setConfirmClear(true)}
            onHelp={showHelp}
          />
          <CompactSession preparing={preparing} />
          <Banners onStart={onStart} />
          <Workspace onStart={onStart} preparing={preparing} />
          <StatusBar onHelp={showHelp} />
          <KnowledgeDialog />
          <GlossaryDialog />
          <MinutesDialog />
          <SettingsDialog />
          <MemoryDialog />
          <CropDialog />
          <ShortcutsDialog open={help} onOpenChange={setHelp} />
          <ConfirmDialog
            open={confirmClear}
            onOpenChange={setConfirmClear}
            title={t("结束这场会议？", "End this meeting?")}
            description={t(
              "转写、画面文字、小结和会后整理会存入「历史会议」（截图不保存），之后可以搜索原话、跨会议提问。资料库、术语表和设置都会保留。",
              "The transcript, screen text, notes and minutes go to History (screenshots are not kept), where you can search them and ask across meetings. Documents, glossary and settings stay as they are.",
            )}
            confirm={t("保存并开始新会议", "Save and start new")}
            tone="brand"
            onConfirm={() =>
              void saveMeetingToHistory().then((saved) => saved && meeting.clear())
            }
            secondary={{ label: t("不保存，直接清空", "Discard"), onClick: meeting.clear }}
          />
          <HistoryDialog />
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
        "arrive flex shrink-0 items-center gap-2.5 overflow-hidden border-b px-4 text-[12.5px] [&>svg]:size-4 [&>svg]:shrink-0",
        tone === "danger" ? "border-danger/15 bg-danger/8 text-danger" : "border-warn/15 bg-warn/8 text-warn",
      )}
    >
      {icon}
      <div className="min-w-0 flex-1 py-2">{children}</div>
      {onDismiss && (
        <button
          type="button"
          aria-label={t("关闭提示", "Dismiss")}
          onClick={onDismiss}
          className="flex size-6 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function Banners({ onStart }: { onStart: () => void }) {
  const { tr: t } = useTr();
  const error = useGlossStore((s) => s.error);
  const config = useGlossStore((s) => s.config);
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
            openSettings(config?.privacy ? "privacy" : "keys");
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
      {error && (
        <Banner tone="danger" icon={<AlertTriangle />} onDismiss={dismiss}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0">{error.message}</span>
            {action && (
              <button
                type="button"
                onClick={action.run}
                className="shrink-0 rounded-md bg-danger/12 px-2 py-0.5 font-medium transition-colors hover:bg-danger/20"
              >
                {action.label}
              </button>
            )}
          </span>
        </Banner>
      )}
      {config && !config.available && (
        <Banner tone="warn" icon={<AlertTriangle />}>
          {t("还没有可用的模型服务。在", "No model service is set up yet. Add a key in")}
          <button type="button" className={link} onClick={() => openSettings("keys")}>
            {t("设置 → 密钥与服务", "Settings → Keys & services")}
          </button>
          {t(
            "里填写 OpenRouter、Anthropic 或自定义接口，或在「隐私」里改用本机模型。",
            "(OpenRouter, Anthropic or a custom endpoint), or switch to local models under Privacy.",
          )}
        </Banner>
      )}
      {config?.privacy && !config.localModel && (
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

const MIN_PANE = 300;
/** Drag handle on the left edge of a right-hand pane; the pane's width is stored in px. */
function Resizer({ pref }: { pref: "inspectorWidth" | "screensWidth" }) {
  const { tr: t } = useTr();
  const [active, setActive] = useState(false);
  const fallback = pref === "inspectorWidth" ? 420 : 360;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("拖动调整宽度，双击还原", "Drag to resize, double-click to reset")}
      className="group relative z-10 w-px cursor-col-resize bg-line"
      onDoubleClick={() => useAppearance.getState().set({ [pref]: fallback })}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setActive(true);
        const startX = e.clientX;
        const startWidth = useAppearance.getState()[pref];
        const max = Math.max(MIN_PANE, window.innerWidth * 0.5);
        const move = (ev: PointerEvent) => {
          const next = Math.round(Math.min(max, Math.max(MIN_PANE, startWidth - (ev.clientX - startX))));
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
function Stage({ onStart, preparing }: { onStart: () => void; preparing: boolean }) {
  // Stays on the start screen while starting up and its checks run, and
  // comes back to it when a check fails before anything was heard.
  const idle = useGlossStore(
    (s) => !s.listening && !s.interim && s.utterances.length + s.screens.length === 0,
  );
  const checking = useGlossStore((s) => !!s.preflight);
  return (
    <div key={idle ? "ready" : "live"} className="swap-in relative h-full min-h-0 min-w-0">
      {idle ? <ReadyPanel onStart={onStart} preparing={preparing} /> : <TranscriptPanel />}
      {/* Restarting in the middle of a meeting: the checks float over the transcript. */}
      {!idle && checking && (
        <div className="enter-pop absolute top-3 right-3 z-10 w-80 max-w-[calc(100%-24px)] rounded-xl bg-elevated p-3 shadow-elev-2">
          <PreflightList />
        </div>
      )}
    </div>
  );
}

/** Answers and screens; they share it with a switch unless screens have their own column. */
function Inspector({ shared }: { shared: boolean }) {
  const { tr: t } = useTr();
  const tab = useAppearance((s) => s.inspectorTab);
  const answers = useGlossStore((s) => s.answers.length);
  const screens = useGlossStore((s) => s.screens.filter((c) => c.status === "ready").length);
  const watching = useGlossStore((s) => s.screenState === "on");
  const showing: InspectorTab = shared ? tab : "answers";
  const count = (n: number) => (n ? <span className="text-faint tabular-nums">{n}</span> : null);
  const switcher = shared ? (
    <Segmented
      size="sm"
      label={t("右侧显示", "Inspector")}
      value={tab}
      onChange={(v) => useAppearance.getState().set({ inspectorTab: v })}
      options={[
        { value: "answers", label: <>{t("回答", "Answers")}{count(answers)}</> },
        {
          value: "screens",
          label: (
            <>
              {watching && <span className="live-dot size-1.5 rounded-full bg-screen" />}
              {t("画面", "Screens")}
              {count(screens)}
            </>
          ),
        },
      ]}
    />
  ) : undefined;
  // Both stay mounted (the question being typed, the live preview); the
  // hidden one keeps its layout so nothing replays its entrance.
  const pane = (on: boolean) =>
    cn("absolute inset-0", on ? "swap-in" : "invisible pointer-events-none");
  return (
    <div className="relative h-full min-h-0 min-w-0 bg-bg">
      <div className={pane(showing === "answers")} inert={showing !== "answers"}>
        <QaPanel chrome={switcher} />
      </div>
      {shared && (
        <div className={pane(showing === "screens")} inert={showing !== "screens"}>
          <ScreenPanel chrome={switcher} />
        </div>
      )}
    </div>
  );
}

function Workspace({ onStart, preparing }: { onStart: () => void; preparing: boolean }) {
  const { tr: t } = useTr();
  const wide = useMediaQuery("(min-width: 1024px)");
  const mid = useMediaQuery("(min-width: 760px)");
  const ultra = useMediaQuery("(min-width: 1560px)");
  const inspectorWidth = useAppearance((s) => s.inspectorWidth);
  const screensWidth = useAppearance((s) => s.screensWidth);
  const showScreen = useAppearance((s) => s.showScreen);
  const tab = useGlossStore((s) => s.mobileTab);
  const answers = useGlossStore((s) => s.answers.length);
  const screenCount = useGlossStore((s) => s.screens.filter((c) => c.status === "ready").length);

  if (mid) {
    const split = ultra && showScreen;
    const inspector = wide ? inspectorWidth : Math.min(inspectorWidth, 360);
    return (
      <div
        className="grid min-h-0 flex-1 bg-surface"
        style={{
          gridTemplateColumns: split
            ? `minmax(0,1fr) 1px ${screensWidth}px 1px ${inspectorWidth}px`
            : `minmax(0,1fr) 1px ${inspector}px`,
        }}
      >
        <Stage onStart={onStart} preparing={preparing} />
        {wide ? <Resizer pref={split ? "screensWidth" : "inspectorWidth"} /> : <div className="bg-line" />}
        {split && (
          <>
            <div className="min-h-0 min-w-0 bg-bg">
              <ScreenPanel />
            </div>
            <Resizer pref="inspectorWidth" />
          </>
        )}
        <Inspector shared={!split} />
      </div>
    );
  }
  const label = (text: string, n?: number) => (
    <>
      {text}
      {n ? <span className="text-faint tabular-nums">{n}</span> : null}
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="shrink-0 px-3 pt-2.5 pb-1">
        <Segmented
          stretch
          label={t("视图", "View")}
          value={tab}
          onChange={(v: MobileTab) => useGlossStore.getState().setMobileTab(v)}
          options={[
            { value: "transcript", label: label(t("转写", "Transcript")) },
            { value: "qa", label: label(t("回答", "Answers"), answers) },
            { value: "screen", label: label(t("画面", "Screens"), screenCount) },
          ]}
        />
      </div>
      <div key={tab} className="swap-in min-h-0 flex-1">
        {tab === "transcript" ? (
          <Stage onStart={onStart} preparing={preparing} />
        ) : tab === "qa" ? (
          <div className="h-full bg-bg">
            <QaPanel />
          </div>
        ) : (
          <div className="h-full bg-bg">
            <ScreenPanel />
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBar({ onHelp }: { onHelp: () => void }) {
  const { tr: t } = useTr();
  const loaded = useGlossStore((s) => s.loaded);
  const utterances = useGlossStore((s) => s.utterances);
  const screens = useGlossStore((s) => s.screens);
  const answers = useGlossStore((s) => s.answers.length);
  const cost = useSessionCost();
  const described = screens.filter((s) => s.status === "ready").length;
  const tokens = useMemo(
    () =>
      estimateTokens(
        utterances.map((u) => u.en).join("\n") +
          screens.map((s) => `${s.title}${s.summary}${s.points.join("")}`).join("\n"),
      ),
    [utterances, screens],
  );
  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-line bg-bg px-3 text-[11px] text-faint md:px-4">
      <span className="inline-flex items-center gap-1.5 truncate">
        <span className={cn("size-1.5 rounded-full", loaded ? "bg-live" : "bg-warn")} />
        {loaded ? t("本机服务已连接 · 自动保存", "Local service connected · Saved automatically") : t("正在连接本机服务…", "Connecting to the local service…")}
      </span>
      <span className="ml-auto hidden tabular-nums sm:inline">
        {t(
          `${utterances.length} 句 · ${described} 个画面 · ${answers} 次回答`,
          `${utterances.length} lines · ${described} screens · ${answers} answers`,
        )}
      </span>
      <button
        type="button"
        className="tabular-nums transition-colors hover:text-muted"
        title={t("查看提问时交给模型的会议记忆", "See the meeting memory sent with each question")}
        onClick={() => useGlossStore.setState({ memoryOpen: true })}
      >
        {t("记忆", "Memory")} ≈ {tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens
      </button>
      {cost > 0 && (
        <span className="tabular-nums" title={t("本场所有请求的费用合计（Anthropic 直连为估算）", "Total spend of this meeting (Anthropic direct is estimated)")}>
          {formatCost(cost)}
        </span>
      )}
      <button
        type="button"
        className="hidden items-center gap-1 transition-colors hover:text-muted md:inline-flex"
        onClick={onHelp}
      >
        <Keyboard className="size-3.5" />
        {t("快捷键", "Shortcuts")}
      </button>
    </footer>
  );
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { lang, tr: t } = useTr();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("快捷键", "Keyboard shortcuts")}</DialogTitle>
          <DialogDescription>
            {t("焦点不在输入框时可用，在悬浮窗里也有效。", "Work when you are not typing in a field, in the floating window too.")}
          </DialogDescription>
        </DialogHeader>
        <dl className="divide-y divide-line overflow-hidden rounded-xl bg-surface dark:bg-white/[0.04] text-[13px] shadow-[0_0_0_1px_var(--line)]">
          {[...shortcutsList(lang), ...globalShortcutsList(lang)].map(([key, label]) => (
            <div key={key} className="flex items-center gap-4 px-3.5 py-2">
              <dt className="order-2 flex shrink-0 gap-1">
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
