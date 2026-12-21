import { useEffect, useMemo, useState, type ReactNode } from "react";
import { recordingSize } from "@/lib/meeting-recorder";
import { hasSavableContent } from "@/lib/history";
import {
  Archive,
  BookA,
  BookOpen,
  Brain,
  ChevronDown,
  CircleHelp,
  Download,
  Ellipsis,
  EyeOff,
  LibraryBig,
  FileText,
  Images,
  Info,
  Languages,
  LoaderCircle,
  Mic,
  MonitorPlay,
  NotebookPen,
  PictureInPicture2,
  Settings,
  ShieldCheck,
  Smartphone,
  Square,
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { SmoothWidth } from "@/components/ui/smooth-width";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useActions } from "@/hooks/meeting-context";
import { useMediaQuery, useUnavailableShortcuts } from "@/hooks/use-shortcuts";
import { formatCost } from "@/lib/ai";
import { useAppearance } from "@/lib/appearance";
import { macHideHint, macKey, macShareHint } from "@/lib/desktop-ui";
import { downloadText, meetingMarkdown } from "@/lib/export";
import { floatingSupported, toggleFloating, useFloating } from "@/lib/floating";
import { useTr } from "@/lib/i18n";
import { activeGlossaryEntries } from "@/lib/glossary.mjs";
import { langLabel } from "@/lib/languages.mjs";
import { estimateTokens } from "@/lib/memory.mjs";
import { isElectron, isMacDesktop, native } from "@/lib/platform";
import { presetLabel } from "@/lib/scenes.mjs";
import { openSettings, showLibrary, showMeeting, showScreens, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useCompanion } from "./companion-dialog";
import { GlossMark } from "./gloss-mark";
import {
  MeetingLanguageSelect,
  MyLanguage,
  AssistanceField,
  AlbumButton,
  SceneCards,
  SceneHint,
  SourceField,
  PhotoButton,
  TranslateSwitch,
  cameraFirst,
  screenCaptureSupported,
  sourceLabel,
  useScreenControls,
} from "./session-fields";
import { enCount } from "@/lib/count.mjs";
import { activeInvite, describeMode } from "@/lib/data-routes.mjs";
import { daysLeft } from "@/lib/route-env";

const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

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

/**
 * Idle, connecting, or listening with the meeting clock; the width eases
 * between them. `dense` (the phone's bar) shows a live meeting as the red dot
 * and the clock, and says "Listening" to screen readers only.
 */
export function StatusPill({ compact = false, dense = false }: { compact?: boolean; dense?: boolean }) {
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
        <span key={state} className={cn("swap-in", dense && state === "live" && startedAt && "sr-only")}>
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
  const { tr: t } = useTr();
  const listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    config = useGlossStore((s) => s.config);
  const busy = listening || starting || preparing;
  if (!config) return null;
  const row = "grid gap-1.5 px-3.5 py-3";
  const label = "text-[13px] font-medium text-muted";
  return (
    <div className="divide-y divide-line">
      <div className={row}>
        <div className="flex items-center justify-between gap-2">
          <span className={label}>{t("声音从哪来", "Audio source")}</span>
          {busy && <span className="text-[12px] text-faint">{t("暂停后可改", "Pause to change")}</span>}
        </div>
        <SourceField busy={busy} />
        {/* Nothing to share from a phone. */}
        {screenCaptureSupported && <ShareHelp />}
      </div>
      <div className={row}>
        <span className={label}>{t("场景", "Session mode")}</span>
        <SceneCards compact />
        <SceneHint />
      </div>
      <div className={row}>
        <span className={label}>{t("Gloss 帮到什么程度", "How Gloss helps")}</span>
        <AssistanceField />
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
      <UsageSummary />
    </div>
  );
}

/**
 * "English → 中文 · Both · Sales": the session at a glance, opening its form.
 * `icon` (the phone's meeting bar) is the button alone; its panel then spans
 * the width of the bar, under it.
 */
function SessionButton({ preparing, icon = false }: { preparing: boolean; icon?: boolean }) {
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
  const summary = `${pair} · ${sourceLabel(source, lang)} · ${presetLabel(config.scene, lang)}`;
  return (
    // The icon's panel is placed against the bar, not the button.
    <Popover open={open} onOpenChange={setOpen} className={icon ? "static" : "min-w-0"}>
      <PopoverTrigger>
        {icon ? (
          <button
            type="button"
            aria-label={t("会话设置", "Session")}
            title={summary}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] text-muted transition-[color,background-color,scale] duration-150 hover:bg-surface-2 hover:text-fg active:scale-[0.95] data-[open]:bg-surface-2 data-[open]:text-fg"
          >
            <Languages className="size-[18px]" />
          </button>
        ) : (
          <button
            type="button"
            className="group inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2.5 text-[15px] text-fg transition-colors hover:bg-surface-2 data-[open]:bg-surface-2"
            // Cut short when the bar is crowded; the whole of it on hover.
            title={summary}
          >
            <Languages className="size-4 shrink-0 text-muted" />
            <span className="truncate">
              {pair}
              <span className="text-faint"> · {sourceLabel(source, lang)}</span>
              {/* Only where it fits whole; the session panel always names it. */}
              <span className="hidden text-faint 2xl:inline"> · {presetLabel(config.scene, lang)}</span>
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-faint transition-transform duration-200 group-data-[open]:rotate-180" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        label={t("会话设置", "Session")}
        className={
          icon
            ? "inset-x-2 max-h-[calc((100dvh_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom))/var(--ui-zoom,1)_-_128px)] w-auto overflow-y-auto overscroll-contain"
            : "max-h-[calc(100dvh/var(--ui-zoom,1)-80px)] w-[420px] max-w-[calc(100vw/var(--ui-zoom,1)-24px)] overflow-y-auto"
        }
      >
        <SessionForm preparing={preparing} />
      </PopoverContent>
    </Popover>
  );
}

/** What this meeting has used so far, shown in its session popover. */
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

/** Sharing guidance in the session popover at any window width. */
function ShareHelp() {
  const [open, setOpen] = useState(false);
  const { tr: t } = useTr();
  const unavailable = useUnavailableShortcuts();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <button
          type="button"
          aria-label={t("怎么共享最合适", "How best to share")}
          title={t("怎么共享最合适", "How best to share")}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg text-[13px] text-muted hover:text-fg"
        >
          <CircleHelp className="size-4" />{t("怎么共享最合适", "How best to share")}
        </button>
      </PopoverTrigger>
      <PopoverContent label={t("怎么共享最合适", "How best to share")} align="end" className="w-[380px] max-w-[calc(100vw/var(--ui-zoom,1)-24px)]">
        <div className="grid gap-2 px-3 py-2.5 text-[13px] leading-relaxed text-muted">
          <p className="text-[15px] font-semibold text-fg">{t("怎么共享最合适", "How best to share")}</p>
          <p>{t("只需共享画面时，可选择会议软件的窗口或网页会议的标签页。", "To share only the picture, choose the meeting app's window or the browser tab with the meeting.")}</p>
          <p>{isMacDesktop
            ? t("收录电脑声音时，请允许 macOS 录制系统音频。选择单个窗口也可能收录其他应用的声音。", "Allow system audio recording on macOS to capture computer audio. Selecting a window may still include audio from other apps.")
            : isElectron
            ? t("在 Gloss 选择会议窗口或屏幕，电脑播放的声音会一起收录。", "Choose the meeting window or screen in Gloss. Audio playing on the computer is included.")
            : t("需要声音时，在浏览器的共享选择框里选会议标签页或可分享系统音频的屏幕，勾选同时分享音频。", "For audio, choose the meeting tab or a screen that offers system audio in the browser picker, then enable audio sharing.")}</p>
          <p>{t("选好共享来源后可以框出幻灯片。会中点「改读屏范围」可以重选。", "After choosing a source, mark the slide area. Use Change area during the meeting to select it again.")}</p>
          <p>{t("画面停稳约 1 秒后识别；连续变化的视频和摄像头画面会被忽略，只有 Gloss 自己的界面时会自动跳过。", "A screen is read after it holds still for about a second; video and camera feeds are ignored, and a screen showing only Gloss is skipped.")}</p>
          <p className="flex items-start gap-1.5 text-fg/80">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            {isMacDesktop
              ? <span>{macShareHint(t)} {macHideHint(t, unavailable)}</span>
              : isElectron && native?.captureProtected
              ? t("Windows 桌面版支持共享屏幕防入画，主窗口与悬浮窗均不进入共享画面（Windows 10 2004 及以上）。", "In the Windows Desktop App, the main window and floating window stay out of your screen share (Windows 10 version 2004 and later).")
              : t("共享屏幕防入画仅适用于 Windows 桌面版。在线网页版（PWA）共享整屏时，悬浮窗会进入共享画面。", "Screen share exclusion is available only in the Windows Desktop App. Sharing your entire screen in the Web App (PWA) includes the floating window.")}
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
        <Button variant="ghost" size="sm" aria-label={label} className={cn("px-1.5 w480:px-2 xl:px-2.5", className)} {...props}>
          {icon}
          <span className="hidden min-[1440px]:inline">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{tip ?? label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Phones in a meeting: the bar takes two rows, the status and the menus on
 * top and the meeting's own actions (photo, end, minutes, pause) under them,
 * each the size of a thumb.
 */
export function useStackedBar() {
  const narrow = !useMediaQuery("(min-width: 480px)");
  const inMeeting = useGlossStore(
    (s) => s.view !== "library" && (s.listening || s.starting || s.utterances.length + s.screens.length + s.answers.length > 0),
  );
  return narrow && inMeeting;
}

// The bar stays under the notch and the status bar of a phone.
const topInset = "pt-[max(0.25rem,calc(env(safe-area-inset-top)/var(--ui-zoom,1)))]";
// Buttons on a phone: the menus (both bars), then the meeting's actions (its second row).
const menuSize = "size-9 px-0 [&_svg]:size-[18px]";
const actionSize = "size-10 px-0 [&_svg]:size-[18px]";

export function TopBar({
  onStart,
  preparing,
  onClear,
}: {
  onStart: () => void;
  preparing: boolean;
  onClear: () => void;
}) {
  const { startScreen, stopScreen } = useActions();
  const { lang, tr: t } = useTr();
  const listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    draining = useGlossStore((s) => s.captureDraining),
    loaded = useGlossStore((s) => s.loaded),
    title = useGlossStore((s) => s.title),
    source = useGlossStore((s) => s.source),
    screenOn = useGlossStore((s) => s.screenOn),
    screenState = useGlossStore((s) => s.screenState);
  const hasContent = useGlossStore(
    (s) => s.screens.length > 0 || s.answers.length > 0 || hasSavableContent(s),
  );
  const meetingId = useGlossStore((s) => s.meetingId);
  const [recordedMeeting, setRecordedMeeting] = useState<string>();
  useEffect(() => {
    if (!loaded || listening || hasContent || draining) return;
    let active = true;
    void recordingSize(meetingId).then(({ bytes }) => {
      if (active) setRecordedMeeting(bytes > 0 ? meetingId : undefined);
    });
    return () => { active = false; };
  }, [loaded, listening, draining, meetingId, hasContent]);
  const audioOnly = recordedMeeting === meetingId && !hasContent;
  const docs = useGlossStore((s) => s.docs.length),
    glossary = useGlossStore((s) => s.glossary),
    activePresetId = useGlossStore((s) => s.config?.activePresetId),
    terms = activeGlossaryEntries(glossary, activePresetId).length,
    brief = useGlossStore((s) => s.brief?.status),
    screenCount = useGlossStore((s) => s.screens.filter((c) => c.status === "ready").length);
  const minutesState = useGlossStore((s) => s.minutes?.status);
  const privacy = useGlossStore((s) => !!s.config?.privacy);
  const invite = useGlossStore((s) => (s.config ? activeInvite(s.config) : null));
  const sample = useGlossStore((s) => s.sample);
  const library = useGlossStore((s) => s.view === "library");
  const floating = useFloating((s) => !!s.win);
  const unavailable = useUnavailableShortcuts();
  const narrow = !useMediaQuery("(min-width: 480px)");
  const busy = listening || starting;
  const onReadyScreen = !library && !hasContent && !busy && !audioOnly && !draining;
  const stacked = narrow && !library && !onReadyScreen;
  const compactTools = !useMediaQuery("(min-width: 640px)") && !isWebOnly;
  const companionConnected = useCompanion((s) => s.connected);
  const watching = screenOn || screenState !== "off";
  const showScreen = useScreenControls();
  // A floating window floats over a desktop; a phone has none.
  const canFloat = !library && floatingSupported && screenCaptureSupported;
  function exportMeeting() {
    downloadText(
      `Gloss-${new Date().toISOString().slice(0, 10)}.md`,
      meetingMarkdown(useGlossStore.getState()),
    );
  }
  function toggleFloatingWindow() {
    void toggleFloating().catch((e) => toast.error(e instanceof Error ? e.message : t("无法打开悬浮窗", "Could not open the floating window")));
  }
  const hint = "menu-hint ml-auto text-[13px] tabular-nums";

  const brand = (
    <span className="flex shrink-0 items-center gap-1.5 select-none">
      <GlossMark className="size-[26px]" />
      {!compactTools && <span className="hidden font-display text-[15px] font-semibold tracking-[-0.02em] w460:inline">Gloss</span>}
    </span>
  );
  const libraryButton = (
    <BarButton className={cn("two:hidden", narrow && menuSize)} data-action="toggle-library" icon={<LibraryBig />}
      label={library ? t("回到当前会议", "Back to the current meeting") : t("会议库", "Meeting library")}
      onClick={() => library ? showMeeting() : showLibrary()} />
  );
  const badges = (
    <>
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
            {t("本机隐私模式已开启，语音、模型和读屏都不使用云端服务。", "Privacy mode is on. Speech, models and screen reading use no cloud services.")}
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
              return left + describeMode("trial", lang, invite);
            })()}
          </TooltipContent>
        </Tooltip>
      )}
    </>
  );
  // Pictures of what is shown, once the meeting is under way; touch first, the photo library too.
  const pictures = !library && !onReadyScreen && (
    <>
      <PhotoButton variant={stacked ? "pill" : "icon"} />
      {cameraFirst && <AlbumButton variant={stacked ? "large" : "icon"} />}
    </>
  );
  // Before a meeting a phone's bar keeps to what can be used: End and Minutes have nothing to act on yet.
  const idlePhone = narrow && onReadyScreen;
  const endButton = !library && !idlePhone && (
    <BarButton data-tour="end" label={t("结束", "End meeting")} icon={<Archive />} className={cn(stacked && actionSize)}
      tip={t("结束并保存会议", "End and save this meeting")} disabled={!hasContent && !listening && !audioOnly} onClick={onClear} />
  );
  const floatingButton = canFloat && (
    <BarButton label={floating ? t("关闭悬浮窗", "Close floating window") : t("悬浮窗", "Floating window")}
      tip={isMacDesktop && !floating ? macShareHint(t) : undefined}
      icon={<PictureInPicture2 />} aria-pressed={floating} onClick={toggleFloatingWindow} />
  );
  // The library and a replay have no live meeting to share a screen with or start.
  const shareButton = !library && showScreen && (screenCaptureSupported || !stacked) && (
    <BarButton
      data-tour="share"
      label={t("共享画面", "Share screen")}
      tip={watching ? t("停止读共享的画面", "Stop reading the shared screen") : t("读共享的画面", "Read the shared screen")}
      icon={<MonitorPlay />}
      aria-pressed={watching}
      disabled={screenState === "starting"}
      className={cn(stacked && actionSize, watching && "bg-screen/10 text-screen hover:bg-screen/15 hover:text-screen")}
      onClick={() => {
        if (watching) stopScreen();
        else if (listening && source !== "demo") void startScreen();
        else useGlossStore.setState({ screenOn: true });
      }}
    />
  );
  const minutesButton = !library && !idlePhone && (
    <BarButton
      label={t("会后整理", "Minutes")}
      disabled={!hasContent}
      icon={minutesState === "pending" ? <LoaderCircle className="animate-spin" /> : <NotebookPen />}
      className={cn(stacked && actionSize, minutesState === "ready" && "text-brand hover:text-brand")}
      onClick={() => useGlossStore.setState({ minutesOpen: true })}
    />
  );
  const moreMenu = (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" aria-label={t("更多", "More")} className={cn("px-1.5 w480:px-2 xl:px-2.5", narrow && menuSize)}>
              <Ellipsis />
              <span className="hidden min-[1440px]:inline">{t("更多", "More")}</span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{t("更多", "More")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-64">
        {isMacDesktop && native?.hideWindows && (
          <DropdownMenuItem onSelect={() => native?.hideWindows?.()} title={macHideHint(t, unavailable)}>
            <EyeOff />
            {t("隐藏 Gloss", "Hide Gloss")}
            <span className={hint}>{macKey("hide", unavailable) ?? t("点程序坞恢复", "Restore from Dock")}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => useAppearance.getState().set({ uiLang: lang === "en" ? "zh" : "en" })}>
          <Languages />
          {t("界面语言 · English", "Interface language · 中文")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => showScreens()}>
          <Images />
          {t("全部画面", "All screens")}
          <span className={hint}>{screenCount}</span>
        </DropdownMenuItem>
        {/* The phone's bar keeps its second row for the meeting; the floating window waits here. */}
        {(stacked || (compactTools && narrow)) && canFloat && (
          <DropdownMenuItem onSelect={toggleFloatingWindow}>
            <PictureInPicture2 />
            {floating ? t("关闭悬浮窗", "Close floating window") : t("悬浮窗", "Floating window")}
          </DropdownMenuItem>
        )}
        {narrow && !isWebOnly && (
          <DropdownMenuItem onSelect={() => useCompanion.setState({ open: true })}>
            <Smartphone />
            {t("手机副屏", "Companion")}
            {companionConnected && <span className={hint}>{t("已连接", "Connected")}</span>}
          </DropdownMenuItem>
        )}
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const companionButton = !isWebOnly && (
    <BarButton
      data-action="open-companion"
      label={t("手机副屏", "Companion")}
      tip={companionConnected ? t("手机副屏已连接", "Companion connected") : undefined}
      aria-haspopup="dialog"
      className={cn("relative", narrow && menuSize)}
      icon={<>
        <Smartphone />
        {companionConnected && <span role="img" aria-label={t("已连接", "Connected")} className="absolute top-1 right-1 size-2 rounded-full bg-live ring-2 ring-bg" />}
      </>}
      onClick={() => useCompanion.setState({ open: true })}
    />
  );
  const settingsButton = (
    <BarButton data-action="open-settings" label={t("设置", "Settings")} icon={<Settings />} className={cn(narrow && menuSize)} onClick={() => openSettings()} />
  );
  const startButton = !library && (
    <Button
      data-tour="start"
      className={cn("shrink-0 rounded-full text-[15px]", stacked ? "h-10 px-2 min-[380px]:px-4" : "ml-0.5 h-9 px-2.5 w480:ml-1.5 w480:px-4")}
      variant={busy ? "rec" : onReadyScreen ? "secondary" : "brand"}
      disabled={!loaded || preparing || draining}
      aria-label={draining ? t("正在处理上一段录音", "Finishing the last audio segment") : busy ? t("暂停聆听", "Pause listening") : t("开始聆听", "Start listening")}
      title={draining ? t("正在处理上一段录音", "Finishing the last audio segment") : busy ? t("暂停（L）", "Pause (L)") : t("开始（L）", "Start (L)")}
      onClick={onStart}
    >
      <SmoothWidth className="gap-1.5">
        {preparing || starting || draining ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : busy ? (
          <Square className="size-3 fill-current" />
        ) : (
          <Mic className="size-4" />
        )}
        {/* The phone's second row has room for the word, next to the photo. */}
        <span key={busy ? "stop" : "start"} className={cn("swap-in", !stacked && (compactTools ? "hidden" : "hidden w480:inline"))}>
          {draining ? t("收尾中", "Finishing") : busy ? t("暂停", "Pause") : t("开始", "Start")}
        </span>
      </SmoothWidth>
    </Button>
  );

  if (stacked)
    return (
      <header data-bar="stacked" className={cn("material relative z-30 grid shrink-0 gap-1 border-b border-line px-2 pb-1.5", topInset)}>
        <div className="flex min-h-11 min-w-0 items-center gap-1">
          {brand}
          {libraryButton}
          <StatusPill dense />
          {badges}
          <div className="ml-auto flex shrink-0 items-center">
            <SessionButton preparing={preparing} icon />
            {moreMenu}
            {settingsButton}
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-0.5 min-[380px]:gap-1.5" data-bar-actions>
          {pictures}
          <div className="ml-auto flex shrink-0 items-center min-[380px]:gap-1">
            {endButton}
            {shareButton}
            {minutesButton}
            {startButton}
          </div>
        </div>
      </header>
    );
  return (
    <header className={cn("material relative z-30 flex min-h-[48px] shrink-0 flex-wrap items-center gap-1 border-b border-line px-2 pb-1 w480:flex-nowrap w480:gap-1.5 w480:px-3 two:gap-2 two:px-4", topInset)}>
      {brand}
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
      {libraryButton}
      {title && !library && (
        <span className="hidden max-w-48 truncate text-[15px] text-muted w1180:inline" title={title}>
          {title}
        </span>
      )}
      <StatusPill dense={compactTools} />
      {badges}
      {!library && (
        <>
          <div className="mx-1 hidden h-5 w-px bg-line two:block" />
          <div className="hidden min-w-0 two:flex">
            <SessionButton preparing={preparing} />
          </div>
        </>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0 two:gap-0.5">
        {pictures}
        {endButton}
        {!(compactTools && narrow) && floatingButton}
        {shareButton}
        {minutesButton}
        {!narrow && companionButton}
        {moreMenu}
        {settingsButton}
        {startButton}
      </div>
    </header>
  );
}

/** Narrow windows: the session summary sits under the toolbar (the phone's meeting bar has it as a button). */
export function CompactSession({ preparing }: { preparing: boolean }) {
  const stacked = useStackedBar();
  if (stacked) return null;
  return (
    <div className="flex shrink-0 items-center border-b border-line px-2 py-1 two:hidden">
      <SessionButton preparing={preparing} />
    </div>
  );
}
