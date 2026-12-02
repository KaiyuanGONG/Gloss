import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  BookA,
  BookOpen,
  Brain,
  ChevronDown,
  CircleHelp,
  Compass,
  Download,
  Ellipsis,
  LibraryBig,
  FileText,
  Images,
  Info,
  Keyboard,
  Languages,
  LoaderCircle,
  Mic,
  MonitorPlay,
  Moon,
  NotebookPen,
  PictureInPicture2,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  Ticket,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { selectClass } from "@/components/ui/form-list";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Kbd, Segmented } from "@/components/ui/segmented";
import { SmoothWidth } from "@/components/ui/smooth-width";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useActions } from "@/hooks/meeting-context";
import { resolvedTheme, useAppearance } from "@/lib/appearance";
import { formatCost } from "@/lib/ai";
import { downloadText, meetingMarkdown } from "@/lib/export";
import { floatingSupported, toggleFloating, useFloating } from "@/lib/floating";
import { useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { estimateTokens } from "@/lib/memory.mjs";
import { isElectron } from "@/lib/platform";
import { SCENE_IDS, sceneHint, sceneLabel } from "@/lib/scenes.mjs";
import { openSettings, showLibrary, showMeeting, showScreens, useGlossStore } from "@/lib/store";
import { startTour } from "@/lib/tour";
import { cn } from "@/lib/utils";
import { GlossMark } from "./gloss-mark";
import {
  MeetingLanguageSelect,
  MyLanguage,
  SessionSwitches,
  SourceField,
  TranslateSwitch,
  sourceLabel,
  useChangeScene,
  useScreenControls,
} from "./session-fields";
import { enCount } from "@/lib/count.mjs";
import { activeInvite } from "@/lib/data-routes.mjs";
import { daysLeft } from "@/lib/route-env";

/** Known costs for this meeting, including cloud transcription. */
export function useSessionCost() {
  return useGlossStore((s) => {
    let total = 0;
    for (const list of [s.utterances, s.screens, s.answers, s.checkpoints])
      for (const item of list) total += item.usage?.cost ?? 0;
    return total + (s.minutes?.usage?.cost ?? 0) + (s.brief?.usage?.cost ?? 0) + s.speechUsage.cost;
  });
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const hh = Math.floor(s / 3600),
    mm = Math.floor((s % 3600) / 60),
    ss = s % 60;
  return (
    <span className="font-mono text-[12px] tabular-nums">
      {hh ? `${hh}:` : ""}
      {String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}
    </span>
  );
}

/** Idle, connecting, or listening with the meeting clock; the width eases between them. */
export function StatusPill({ compact = false }: { compact?: boolean }) {
  const { tr: t } = useTr();
  const listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    startedAt = useGlossStore((s) => s.startedAt),
    screenState = useGlossStore((s) => s.screenState);
  // Stopped with something already heard or shown: paused, not "not started".
  const begun = useGlossStore((s) => s.utterances.length + s.screens.length + s.answers.length > 0);
  const state = starting ? "starting" : listening ? "live" : begun ? "paused" : "idle";
  return (
    <span
      role="status"
      data-status={state}
      className={cn(
        "inline-flex h-8 shrink-0 items-center rounded-full px-2.5 text-[14px] font-medium transition-colors duration-300",
        state === "live" ? "bg-rec/10 text-rec" : "bg-surface-2 text-muted",
      )}
    >
      <SmoothWidth className="gap-1.5">
        {state === "starting" ? (
          <LoaderCircle className="size-3 animate-spin" />
        ) : (
          <span
            className={cn(
              "size-[7px] rounded-full transition-colors",
              state === "live" ? "live-dot bg-rec" : "bg-faint/70",
            )}
          />
        )}
        <span key={state} className="swap-in">
          {state === "starting"
            ? t("正在连接", "Starting")
            : state === "live"
              ? t("聆听中", "Listening")
              : state === "paused"
                ? t("已暂停", "Paused")
                : t("未开始", "Idle")}
        </span>
        {state === "live" && startedAt && <Elapsed since={startedAt} />}
        {!compact && screenState === "on" && (
          <span className="inline-flex items-center gap-1 text-screen" title={t("正在识别屏幕", "Watching the screen")}>
            <MonitorPlay className="size-3.5" />
          </span>
        )}
      </SmoothWidth>
    </span>
  );
}

/**
 * The session popover: what this meeting listens to and how it helps, for a
 * change in the middle of a meeting. The start screen has the full version.
 */
function SessionForm({ preparing }: { preparing: boolean }) {
  const { lang, tr: t } = useTr();
  const listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    config = useGlossStore((s) => s.config);
  const changeScene = useChangeScene();
  const busy = listening || starting || preparing;
  if (!config) return null;
  const row = "grid gap-1.5 px-3.5 py-3";
  const label = "text-[13px] font-medium text-muted";
  return (
    <div className="divide-y divide-line">
      <div className={row}>
        <div className="flex items-center justify-between gap-2">
          <span className={label}>{t("参会方式", "How you are attending")}</span>
          {busy && <span className="text-[12px] text-faint">{t("停止后可改", "Stop to change")}</span>}
        </div>
        <SourceField busy={busy} />
      </div>
      <div className={row}>
        <span className={label}>{t("会上说什么语言", "Language spoken in the meeting")}</span>
        <MeetingLanguageSelect busy={busy} />
      </div>
      <div className={row}>
        <span className={label}>{t("翻译", "Translation")}</span>
        <TranslateSwitch />
        <MyLanguage />
      </div>
      <div className={row}>
        <span className={label}>{t("会议类型", "Meeting type")}</span>
        <select
          aria-label={t("会议类型", "Meeting type")}
          className={selectClass}
          value={config.scene}
          onChange={(e) => changeScene(e.target.value)}
        >
          {SCENE_IDS.map((id) => (
            <option key={id} value={id}>
              {sceneLabel(id, lang)}
            </option>
          ))}
        </select>
        <p className="text-[13px] leading-[1.5] text-faint">{sceneHint(config.scene, lang)}</p>
      </div>
      <SessionSwitches />
    </div>
  );
}

/** "English → 中文 · Both · Sales": the session at a glance, opening its form. */
function SessionButton({ preparing }: { preparing: boolean }) {
  const { lang, tr: t } = useTr();
  const [open, setOpen] = useState(false);
  const config = useGlossStore((s) => s.config);
  const source = useGlossStore((s) => s.source);
  if (!config) return null;
  const spoken = config.meetingLang === "auto" ? t("自动", "Auto") : langLabel(config.meetingLang, lang);
  // "English → 中文" only when it is translated.
  const pair =
    config.meetingLang === config.targetLang || config.translateMode === "off"
      ? spoken
      : config.translateMode === "gloss"
        ? `${spoken} · ${t("标难词", "glosses")}`
        : `${spoken} → ${langLabel(config.targetLang, lang)}`;
  return (
    <Popover open={open} onOpenChange={setOpen} className="min-w-0">
      <PopoverTrigger>
        <button
          type="button"
          className="group inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2.5 text-[15px] text-fg transition-colors hover:bg-surface-2 data-[open]:bg-surface-2"
          // Cut short when the bar is crowded; the whole of it on hover.
          title={`${pair} · ${sourceLabel(source, lang)} · ${sceneLabel(config.scene, lang)}`}
        >
          <Languages className="size-4 shrink-0 text-muted" />
          <span className="truncate">
            {pair}
            <span className="text-faint"> · {sourceLabel(source, lang)}</span>
            {/* Only where it fits whole; the session panel always names it. */}
            <span className="hidden text-faint 2xl:inline"> · {sceneLabel(config.scene, lang)}</span>
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-faint transition-transform duration-200 group-data-[open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent label={t("会话设置", "Session")} className="max-h-[calc(100dvh/var(--ui-zoom,1)-80px)] w-[420px] max-w-[calc(100vw/var(--ui-zoom,1)-24px)] overflow-y-auto">
        <SessionForm preparing={preparing} />
      </PopoverContent>
    </Popover>
  );
}

/** What this meeting has used so far; shown at the top of the More menu. */
function UsageSummary() {
  const { tr: t } = useTr();
  const utterances = useGlossStore((s) => s.utterances);
  const screens = useGlossStore((s) => s.screens);
  const answers = useGlossStore((s) => s.answers.length);
  const speech = useGlossStore((s) => s.speechUsage);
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
    <div className="px-2.5 pt-1.5 pb-2" data-usage>
      <p className="text-[13px] font-medium text-faint">{t("本场用量", "This meeting")}</p>
      <p className="mt-0.5 text-[15px] text-fg tabular-nums">
        {t(
          `${utterances.length} 句 · ${described} 个画面 · ${answers} 次回答`,
          `${enCount(utterances.length, "line")} · ${enCount(described, "screen")} · ${enCount(answers, "answer")}`,
        )}
      </p>
      <p
        className="text-[15px] text-muted tabular-nums"
        title={t("本场所有请求的费用合计（服务不报费用时按标价估算，或不计入）", "Total spend of this meeting (estimated from list prices, or left out, where a service does not report it)")}
      >
        {t("记忆", "Memory")} ≈ {tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens
        {cost > 0 ? ` · ${formatCost(cost)}` : ""}
      </p>
      {speech.requests > 0 && (
        <p className="text-[13px] text-muted tabular-nums">
          {t(`云听写 ${speech.requests} 段 · ${Math.round(speech.seconds)} 秒`, `Cloud transcription · ${speech.requests} clips · ${Math.round(speech.seconds)} s`)}
          {speech.unpriced > 0 && t(` · ${speech.unpriced} 段未返回费用`, ` · ${speech.unpriced} without a reported price`)}
        </p>
      )}
    </div>
  );
}

/**
 * How to share so that the right thing is read: next to the button that
 * shares on wide windows; on narrow ones it opens from More, anchored to the
 * share button, so the bar keeps its room.
 */
function ShareHelp({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const { tr: t } = useTr();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <button
          type="button"
          aria-label={t("怎么共享最合适", "How best to share")}
          title={t("怎么共享最合适", "How best to share")}
          className="-ml-1 inline-flex size-8 items-center justify-center rounded-lg text-faint transition-colors hover:bg-surface-2 hover:text-fg data-[open]:bg-surface-2 data-[open]:text-fg one:pointer-events-none one:-ml-0 one:w-0 one:overflow-hidden one:opacity-0"
        >
          <CircleHelp className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent label={t("怎么共享最合适", "How best to share")} align="end" className="w-[380px] max-w-[calc(100vw/var(--ui-zoom,1)-24px)]">
        <div className="grid gap-2 px-3 py-2.5 text-[13px] leading-relaxed text-muted">
          <p className="text-[15px] font-semibold text-fg">{t("怎么共享最合适", "How best to share")}</p>
          <p>{t("只需要画面：共享会议软件的窗口，或网页会议的标签页。Gloss 自己不会被拍进去。", "Picture only: share the meeting app's window or the web meeting's tab. Gloss itself stays out of the picture.")}</p>
          <p>{t("还要电脑声音：Windows 上要选「整个屏幕」才能带系统音频。这时 Gloss 的窗口也在画面里，建议用悬浮窗，或在「这一页」的 ⋯ 菜单里选「只读这一块」，只看幻灯片的区域。", "With computer audio: on Windows only Entire Screen carries system audio, so Gloss is in the picture too. Use the floating window, or choose Read only this part in the ⋯ menu of This page to read just the slide area.")}</p>
          <p>{t("画面停稳约 1 秒后识别；连续变化的视频和摄像头画面会被忽略，只有 Gloss 自己的界面时会自动跳过。", "A screen is read after it holds still for about a second; video and camera feeds are ignored, and a screen showing only Gloss is skipped.")}</p>
          <p className="flex items-start gap-1.5 text-fg/80">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            {isElectron
              ? t("桌面版的所有窗口都对屏幕共享隐藏：别人看不到，Gloss 读屏时也不会读到自己。共享单个窗口时也能收录电脑声音。", "Every desktop-app window is hidden from screen sharing: others can't see it and Gloss never reads itself. A single shared window carries computer audio too.")
              : t("网页版的悬浮窗会出现在整屏共享里；桌面版可以对共享隐藏。", "In the browser, the floating window shows up in an entire-screen share; the desktop app can hide it.")}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A toolbar button: icon and text on wide windows, the icon with a tooltip otherwise. */
function BarButton({
  label,
  tip,
  icon,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children"> & { label: string; tip?: ReactNode; icon: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={label} className={cn("px-2 xl:px-2.5", className)} {...props}>
          {icon}
          <span className="hidden xl:inline">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{tip ?? label}</TooltipContent>
    </Tooltip>
  );
}

export function TopBar({
  onStart,
  preparing,
  onClear,
  onHelp,
}: {
  onStart: () => void;
  preparing: boolean;
  onClear: () => void;
  onHelp: () => void;
}) {
  const { startScreen, stopScreen } = useActions();
  const { lang, tr: t } = useTr();
  const listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    loaded = useGlossStore((s) => s.loaded),
    title = useGlossStore((s) => s.title),
    source = useGlossStore((s) => s.source),
    screenOn = useGlossStore((s) => s.screenOn),
    screenState = useGlossStore((s) => s.screenState);
  const hasContent = useGlossStore(
    (s) => s.utterances.length + s.screens.length + s.answers.length > 0,
  );
  const docs = useGlossStore((s) => s.docs.length),
    terms = useGlossStore((s) => s.glossary.length),
    brief = useGlossStore((s) => s.brief?.status),
    screenCount = useGlossStore((s) => s.screens.filter((c) => c.status === "ready").length);
  const minutesState = useGlossStore((s) => s.minutes?.status);
  const privacy = useGlossStore((s) => !!s.config?.privacy);
  const invite = useGlossStore((s) => (s.config ? activeInvite(s.config) : null));
  const sample = useGlossStore((s) => s.sample);
  const library = useGlossStore((s) => s.view === "library");
  const theme = useAppearance((s) => s.theme);
  const floating = useFloating((s) => !!s.win);
  const dark = resolvedTheme(theme) === "dark";
  const busy = listening || starting;
  const onReadyScreen = !library && !hasContent && !busy;
  const watching = screenOn || screenState !== "off";
  const showScreen = useScreenControls();
  const toggleTheme = () => useAppearance.getState().set({ theme: dark ? "light" : "dark" });
  const toggleUiLang = () => useAppearance.getState().set({ uiLang: lang === "zh" ? "en" : "zh" });
  function exportMeeting() {
    downloadText(
      `Gloss-${new Date().toISOString().slice(0, 10)}.md`,
      meetingMarkdown(useGlossStore.getState()),
    );
  }
  const hint = "menu-hint ml-auto text-[13px] tabular-nums";
  const [shareHelp, setShareHelp] = useState(false);
  return (
    <header className="material relative z-30 flex h-[52px] shrink-0 items-center gap-1 border-b border-line px-2 w480:gap-1.5 w480:px-3 two:gap-2 two:px-4">
      <span className="flex shrink-0 items-center gap-1.5 select-none">
        <GlossMark className="size-[26px]" />
        <span className="hidden font-display text-[15px] font-semibold tracking-[-0.02em] w460:inline">Gloss</span>
      </span>
      <Segmented
        size="bar"
        className="ml-1 hidden shrink-0 two:inline-flex"
        label={t("视图", "View")}
        value={library ? "library" : "meeting"}
        onChange={(v) => (v === "library" ? showLibrary() : showMeeting())}
        options={[
          { value: "meeting", label: t("当前会议", "Current meeting") },
          { value: "library", label: t("会议库", "Library") },
        ]}
      />
      {title && !library && (
        <span className="hidden max-w-48 truncate text-[15px] text-muted w1180:inline" title={title}>
          {title}
        </span>
      )}
      <StatusPill />
      {sample && (
        <span className="hidden h-7 shrink-0 items-center rounded-full bg-brand/10 px-2.5 text-[13px] font-medium text-brand sm:inline-flex" data-sample>
          {t("示例会议", "Example meeting")}
        </span>
      )}
      {privacy && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Always in view; narrow windows keep the shield alone. */}
            <button
              type="button"
              data-privacy-badge
              aria-label={t("本机模式", "On-device")}
              onClick={() => openSettings("privacy")}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-live/10 px-2 text-[13px] font-medium text-live sm:px-2.5"
            >
              <ShieldCheck className="size-3.5" />
              <span className="hidden sm:inline">{t("本机模式", "On-device")}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {t("本地隐私模式：语音、模型和读屏都在这台电脑上，不发到云端。", "Privacy mode: speech, models and screen reading stay on this computer.")}
          </TooltipContent>
        </Tooltip>
      )}
      {invite && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Like the privacy badge: the mode is in view at every width. */}
            <button
              type="button"
              data-trial-badge
              aria-label={t("Gloss 试用", "Gloss trial")}
              onClick={() => openSettings("routes")}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-warn/10 px-2 text-[13px] font-medium text-warn sm:px-2.5"
            >
              <Ticket className="size-3.5" />
              <span className="hidden sm:inline">{t("试用", "Trial")}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {(() => {
              const days = daysLeft(invite.inviteExpiresAt);
              const left = days === null ? "" : days < 0 ? t("已结束。", "It has ended. ") : days === 0 ? t("剩不到 1 天。", "Less than a day left. ") : t(`剩 ${days} 天。`, `${days} ${days === 1 ? "day" : "days"} left. `);
              return t(`邀请试用，${left}会议内容经 Gloss 试用网关转发，网关不保存内容。`, `Invitation trial. ${left}Meeting content goes through the Gloss trial gateway, which keeps none of it.`);
            })()}
          </TooltipContent>
        </Tooltip>
      )}
      {!library && (
        <>
          <div className="mx-1 hidden h-5 w-px bg-line two:block" />
          <div className="hidden min-w-0 two:flex">
            <SessionButton preparing={preparing} />
          </div>
        </>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {/* The library and a replay have no live meeting to share a screen with or start. */}
        {!library && showScreen && (
          <>
            <BarButton
              data-tour="share"
              label={t("共享画面", "Share screen")}
              tip={watching ? t("停止读共享的画面", "Stop reading the shared screen") : t("读共享的画面", "Read the shared screen")}
              icon={<MonitorPlay />}
              aria-pressed={watching}
              disabled={screenState === "starting"}
              className={cn(watching && "bg-screen/10 text-screen hover:bg-screen/15 hover:text-screen")}
              onClick={() => {
                if (watching) stopScreen();
                else if (listening && source !== "demo") void startScreen();
                else useGlossStore.setState({ screenOn: true });
              }}
            />
            <ShareHelp open={shareHelp} setOpen={setShareHelp} />
          </>
        )}
        {hasContent && !library && (
          <BarButton
            label={t("会后整理", "Minutes")}
            icon={minutesState === "pending" ? <LoaderCircle className="animate-spin" /> : <NotebookPen />}
            className={cn(minutesState === "ready" && "text-brand hover:text-brand")}
            onClick={() => useGlossStore.setState({ minutesOpen: true })}
          />
        )}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={t("更多", "More")} className="px-2 xl:px-2.5">
                  <Ellipsis />
                  <span className="hidden xl:inline">{t("更多", "More")}</span>
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t("更多", "More")}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="min-w-64">
            <UsageSummary />
            <DropdownMenuSeparator />
            {floatingSupported && (
              <DropdownMenuItem
                onSelect={() =>
                  void toggleFloating().catch((e) =>
                    toast.error(e instanceof Error ? e.message : t("无法打开悬浮窗", "Could not open the floating window")),
                  )
                }
              >
                <PictureInPicture2 />
                {floating ? t("关闭悬浮窗", "Close floating window") : t("悬浮窗", "Floating window")}
                <Kbd className="ml-auto">P</Kbd>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => showScreens()}>
              <Images />
              {t("全部画面", "All screens")}
              <span className={hint}>{screenCount}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => useGlossStore.getState().setKnowledgeOpen(true)}>
              <BookOpen />
              {t("资料库", "Documents")}
              <span className={hint}>{docs}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => useGlossStore.setState({ glossaryOpen: true })}>
              <BookA />
              {t("术语表", "Glossary")}
              <span className={hint}>{terms}</span>
            </DropdownMenuItem>
            {/* Narrow windows have no room for the help beside the share button. */}
            {!library && (
              <DropdownMenuItem className="two:hidden" onSelect={() => setTimeout(() => setShareHelp(true), 0)}>
                <CircleHelp />
                {t("怎么共享最合适", "How best to share")}
              </DropdownMenuItem>
            )}
            {/* Narrow windows have no room for the switch next to the logo. */}
            <DropdownMenuItem className="two:hidden" data-action="toggle-library" onSelect={() => (library ? showMeeting() : showLibrary())}>
              <LibraryBig />
              {library ? t("回到当前会议", "Back to the current meeting") : t("会议库", "Meeting library")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => useGlossStore.setState({ briefOpen: true })}>
              <FileText />
              {t("会前简报", "Pre-meeting brief")}
              {brief === "ready" && <span className={hint}>{t("已备", "Ready")}</span>}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => useGlossStore.setState({ memoryOpen: true })}>
              <Brain />
              {t("会议记忆", "Meeting memory")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!hasContent} onSelect={exportMeeting}>
              <Download />
              {t("导出 Markdown", "Export Markdown")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!hasContent && !listening} onSelect={onClear}>
              <Archive />
              {t("结束并保存…", "End and save…")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={toggleTheme}>
              {dark ? <Sun /> : <Moon />}
              {dark ? t("浅色外观", "Light appearance") : t("深色外观", "Dark appearance")}
              <Kbd className="ml-auto">T</Kbd>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleUiLang}>
              <Languages />
              {lang === "zh" ? "English interface" : "中文界面"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onHelp}>
              <Keyboard />
              {t("快捷键", "Keyboard shortcuts")}
              <Kbd className="ml-auto">?</Kbd>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => void startTour()}
            >
              <Compass />
              {t("新手引导", "Guided tour")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <BarButton label={t("设置", "Settings")} icon={<Settings />} onClick={() => openSettings()} />
        {!library && (
        <Button
          data-tour="start"
          className="ml-1 h-10 shrink-0 rounded-full px-3.5 text-[15px] w480:ml-1.5 w480:px-4"
          variant={busy ? "rec" : onReadyScreen ? "secondary" : "brand"}
          disabled={!loaded || preparing}
          aria-label={busy ? t("停止聆听", "Stop listening") : t("开始聆听", "Start listening")}
          title={busy ? t("停止（L）", "Stop (L)") : t("开始（L）", "Start (L)")}
          onClick={onStart}
        >
          <SmoothWidth className="gap-1.5">
            {preparing || starting ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : busy ? (
              <Square className="size-3 fill-current" />
            ) : (
              <Mic className="size-4" />
            )}
            <span key={busy ? "stop" : "start"} className="swap-in">
              {busy ? t("停止", "Stop") : t("开始", "Start")}
            </span>
          </SmoothWidth>
        </Button>
        )}
      </div>
    </header>
  );
}

/** Narrow windows: the session summary sits under the toolbar. */
export function CompactSession({ preparing }: { preparing: boolean }) {
  return (
    <div className="flex shrink-0 items-center border-b border-line px-2 py-1 two:hidden">
      <SessionButton preparing={preparing} />
    </div>
  );
}

