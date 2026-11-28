import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  ArrowRight,
  BookA,
  BookOpen,
  Brain,
  ChevronDown,
  CircleHelp,
  Download,
  Ellipsis,
  Headphones,
  History,
  Images,
  Info,
  Keyboard,
  Languages,
  LoaderCircle,
  Mic,
  MonitorPlay,
  MonitorUp,
  Moon,
  NotebookPen,
  PictureInPicture2,
  Play,
  Settings,
  ShieldCheck,
  Square,
  Sun,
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
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useActions } from "@/hooks/meeting-context";
import { resolvedTheme, useAppearance } from "@/lib/appearance";
import { saveConfig } from "@/lib/config-client";
import { formatCost } from "@/lib/ai";
import { downloadText, meetingMarkdown } from "@/lib/export";
import { floatingSupported, toggleFloating, useFloating } from "@/lib/floating";
import { useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, TARGET_LANGS, langLabel } from "@/lib/languages.mjs";
import { estimateTokens } from "@/lib/memory.mjs";
import { isElectron } from "@/lib/platform";
import { SCENE_IDS, sceneHint, sceneLabel } from "@/lib/scenes.mjs";
import { openSettings, showScreens, useGlossStore, type CaptureSource } from "@/lib/store";
import { cn } from "@/lib/utils";
import { GlossMark } from "./gloss-mark";

const SOURCES: { value: CaptureSource; zh: string; en: string; icon: typeof Mic }[] = [
  { value: "mic", zh: "麦克风", en: "Mic", icon: Mic },
  { value: "tab", zh: "电脑声音", en: "System", icon: MonitorUp },
  { value: "both", zh: "两路", en: "Both", icon: Headphones },
  { value: "demo", zh: "演示", en: "Demo", icon: Play },
];
const sourceLabel = (value: CaptureSource, lang: UiLang) => {
  const s = SOURCES.find((x) => x.value === value) ?? SOURCES[0];
  return lang === "en" ? s.en : s.zh;
};

/** Total spend of this meeting, from every request's usage. */
export function useSessionCost() {
  return useGlossStore((s) => {
    let total = 0;
    for (const list of [s.utterances, s.screens, s.answers, s.checkpoints])
      for (const item of list) total += item.usage?.cost ?? 0;
    return total + (s.minutes?.usage?.cost ?? 0);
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
  const state = starting ? "starting" : listening ? "live" : "idle";
  return (
    <span
      role="status"
      className={cn(
        "inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-[13px] font-medium transition-colors duration-300",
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
          {state === "starting" ? t("正在连接", "Starting") : state === "live" ? t("聆听中", "Listening") : t("未开始", "Idle")}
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

/** Hint under the audio source: what will be captured and how. */
function sourceHint(t: (zh: string, en: string) => string, source: CaptureSource, config: ReturnType<typeof useGlossStore.getState>["config"]) {
  if (source === "tab")
    return t(
      "共享时选「整个屏幕」并勾选共享系统音频；网页会议也可以只共享会议标签页。",
      "When sharing, pick Entire Screen and turn on system audio, or share just the browser tab of a web meeting.",
    );
  if (source === "both")
    return t(
      "电脑声音记为「对方」，麦克风记为「我」，只自动回答对方的问题。戴耳机效果最好。",
      "Computer audio is the other side, the microphone is you; only their questions are answered automatically. Works best with headphones.",
    );
  if (source === "demo")
    return t(
      "一场预设的英文销售会议和 5 页幻灯片。翻译、读屏和问答都是真实请求（一次约 1 美分）。",
      "A scripted English sales call with 5 slides. Translation, screen reading and answers are real requests (about 1 cent).",
    );
  if (config?.privacy) return t("在浏览器里用 Whisper 本机识别，不上传音频。", "Recognized in the browser with Whisper; no audio leaves this computer.");
  if (config?.meetingLang === "auto" || isElectron || config?.micEngine === "cloud")
    return t("麦克风音频发到云端识别。", "Microphone audio is recognized in the cloud.");
  return t("用浏览器的实时语音识别，有临时字幕。", "Uses the browser's live speech recognition, with interim captions.");
}

/**
 * What this meeting listens to and how it helps: audio source, languages,
 * scene, screen and auto-answer. Shown on the start screen and in the
 * toolbar's session popover.
 */
export function SessionForm({ preparing, compact = false }: { preparing: boolean; compact?: boolean }) {
  const { startScreen, stopScreen, toggleQa } = useActions();
  const { lang, tr: t } = useTr();
  const source = useGlossStore((s) => s.source),
    listening = useGlossStore((s) => s.listening),
    starting = useGlossStore((s) => s.starting),
    screenOn = useGlossStore((s) => s.screenOn),
    screenState = useGlossStore((s) => s.screenState),
    qaMode = useGlossStore((s) => s.qaMode),
    config = useGlossStore((s) => s.config);
  const busy = listening || starting || preparing;
  if (!config) return null;
  const save = (patch: Parameters<typeof saveConfig>[0]) =>
    saveConfig(patch).catch((e) => {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
      throw e;
    });
  const changeScene = (next: string) =>
    void save({ scene: next })
      .then(() => {
        // Interviews, client calls and presentations answer on their own; internal syncs don't.
        const auto =
          next === "interview" || next === "client" || next === "presentation"
            ? true
            : next === "internal"
              ? false
              : undefined;
        if (auto !== undefined && auto !== useGlossStore.getState().qaMode) toggleQa(auto);
      })
      .catch(() => {});
  const row = "grid gap-1.5 px-3.5 py-3";
  const label = "text-[13px] font-medium text-muted";
  const hint = "text-[13px] leading-[1.5] text-faint";
  return (
    <div className={cn("divide-y divide-line", !compact && "overflow-hidden rounded-2xl bg-surface dark:bg-white/[0.04] shadow-[0_0_0_1px_var(--line)]")}>
      <div className={row}>
        <div className="flex items-center justify-between gap-2">
          <span className={label}>{t("收音", "Audio")}</span>
          {busy && <span className="text-[12px] text-faint">{t("停止后可改", "Stop to change")}</span>}
        </div>
        <Segmented
          stretch
          label={t("收音方式", "Audio source")}
          value={source}
          disabled={busy}
          onChange={(v) => useGlossStore.getState().setSource(v)}
          options={SOURCES.map((s) => ({
            value: s.value,
            label: (
              <>
                <s.icon />
                {lang === "en" ? s.en : s.zh}
              </>
            ),
            title: s.value === "both" ? t("麦克风 + 电脑声音", "Microphone + computer audio") : undefined,
          }))}
        />
        <p className={hint}>{sourceHint(t, source, config)}</p>
      </div>
      <div className={row}>
        <span className={label}>{t("语言", "Languages")}</span>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
          <select
            aria-label={t("会议语言", "Meeting language")}
            title={busy ? t("停止后可切换会议语言", "Stop listening to change the meeting language") : undefined}
            disabled={busy}
            className={selectClass}
            value={config.meetingLang}
            onChange={(e) => void save({ meetingLang: e.target.value }).catch(() => {})}
          >
            {MEETING_LANGS.map((code) => (
              <option key={code} value={code}>
                {code === "auto"
                  ? t("自动识别", "Auto-detect")
                  : LANGUAGES[code].native === langLabel(code, lang)
                    ? LANGUAGES[code].native
                    : `${LANGUAGES[code].native} · ${langLabel(code, lang)}`}
              </option>
            ))}
          </select>
          <ArrowRight className="size-3.5 text-faint" aria-hidden />
          <select
            aria-label={t("翻译成", "Translate to")}
            className={selectClass}
            value={config.targetLang}
            onChange={(e) => void save({ targetLang: e.target.value }).catch(() => {})}
          >
            {TARGET_LANGS.map((code) => (
              <option key={code} value={code}>
                {langLabel(code, lang)}
              </option>
            ))}
          </select>
        </div>
        <p className={hint}>
          {t("左边是会上说的语言，右边是译文、要点和解释用的语言。", "Left: the language spoken in the meeting. Right: the language for translations, notes and explanations.")}
        </p>
      </div>
      <div className={row}>
        <span className={label}>{t("场景", "Scene")}</span>
        <select
          aria-label={t("会议场景", "Meeting scene")}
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
        <p className={hint}>{sceneHint(config.scene, lang)}</p>
      </div>
      <label className="flex items-center gap-3 px-3.5 py-3">
        <span className="grid flex-1 gap-0.5">
          <span className="text-[15px] text-fg">{t("识别屏幕", "Watch the screen")}</span>
          <span className={hint}>
            {t("共享会议画面后，每页幻灯片和文档会被读出来，写进会议记忆。", "Share the meeting window and each slide or document is read into the meeting memory.")}
          </span>
        </span>
        <Switch
          checked={screenOn || screenState !== "off"}
          disabled={screenState === "starting"}
          aria-label={t("识别屏幕", "Watch the screen")}
          onCheckedChange={(on) => {
            if (!on) stopScreen();
            else if (listening && source !== "demo") void startScreen();
            else useGlossStore.setState({ screenOn: true });
          }}
        />
      </label>
      <label className="flex items-center gap-3 px-3.5 py-3">
        <span className="grid flex-1 gap-0.5">
          <span className="text-[15px] text-fg">{t("自动回答对方的问题", "Answer their questions automatically")}</span>
          <span className={hint}>
            {t("听到对方提问时，自动起草要点和一句可以直接说的回复。关掉后只在你点「生成回复」时作答。", "When the other side asks something, draft key points and a reply you can say. Off: answers only when you ask.")}
          </span>
        </span>
        <Switch checked={qaMode} onCheckedChange={toggleQa} aria-label={t("自动回答对方的问题", "Answer their questions automatically")} />
      </label>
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
  const pair =
    config.meetingLang === "auto"
      ? `${t("自动", "Auto")} → ${langLabel(config.targetLang, lang)}`
      : `${langLabel(config.meetingLang, lang)} → ${langLabel(config.targetLang, lang)}`;
  return (
    <Popover open={open} onOpenChange={setOpen} className="min-w-0">
      <PopoverTrigger>
        <button
          type="button"
          className="group inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2.5 text-[15px] text-fg transition-colors hover:bg-surface-2 data-[open]:bg-surface-2"
        >
          <Languages className="size-4 shrink-0 text-muted" />
          <span className="truncate">
            {pair}
            <span className="text-faint"> · {sourceLabel(source, lang)}</span>
            <span className="hidden text-faint lg:inline"> · {sceneLabel(config.scene, lang)}</span>
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-faint transition-transform duration-200 group-data-[open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent label={t("会话设置", "Session")} className="w-[400px] max-w-[calc(100vw-24px)]">
        <SessionForm preparing={preparing} compact />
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
          `${utterances.length} lines · ${described} screens · ${answers} answers`,
        )}
      </p>
      <p
        className="text-[15px] text-muted tabular-nums"
        title={t("本场所有请求的费用合计（Anthropic 官方接口为估算）", "Total spend of this meeting (estimated for the Anthropic API)")}
      >
        {t("记忆", "Memory")} ≈ {tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens
        {cost > 0 ? ` · ${formatCost(cost)}` : ""}
      </p>
    </div>
  );
}

/** How to share so that the right thing is read, next to the button that shares. */
function ShareHelp() {
  const { tr: t } = useTr();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <button
          type="button"
          aria-label={t("怎么共享最合适", "How best to share")}
          title={t("怎么共享最合适", "How best to share")}
          className="-ml-1 inline-flex size-8 items-center justify-center rounded-lg text-faint transition-colors hover:bg-surface-2 hover:text-fg data-[open]:bg-surface-2 data-[open]:text-fg"
        >
          <CircleHelp className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent label={t("怎么共享最合适", "How best to share")} align="end" className="w-[380px] max-w-[calc(100vw-24px)]">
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
  const theme = useAppearance((s) => s.theme);
  const floating = useFloating((s) => !!s.win);
  const dark = resolvedTheme(theme) === "dark";
  const busy = listening || starting;
  const watching = screenOn || screenState !== "off";
  const toggleTheme = () => useAppearance.getState().set({ theme: dark ? "light" : "dark" });
  const toggleUiLang = () => useAppearance.getState().set({ uiLang: lang === "zh" ? "en" : "zh" });
  function exportMeeting() {
    downloadText(
      `Gloss-${new Date().toISOString().slice(0, 10)}.md`,
      meetingMarkdown(useGlossStore.getState()),
    );
  }
  const hint = "menu-hint ml-auto text-[13px] tabular-nums";
  return (
    <header className="material relative z-30 flex h-[52px] shrink-0 items-center gap-1.5 border-b border-line px-3 min-[860px]:gap-2 min-[860px]:px-4">
      <span className="flex items-center gap-1.5 select-none">
        <GlossMark className="size-[22px]" />
        <span className="font-display text-[15px] font-semibold tracking-[-0.02em]">Gloss</span>
      </span>
      {title && (
        <span className="hidden max-w-48 truncate text-[15px] text-muted lg:inline" title={title}>
          {title}
        </span>
      )}
      <StatusPill />
      {privacy && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => openSettings("privacy")}
              className="hidden h-8 items-center gap-1 rounded-full bg-live/10 px-2.5 text-[13px] font-medium text-live sm:inline-flex"
            >
              <ShieldCheck className="size-3.5" />
              {t("本机模式", "On-device")}
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {t("本地隐私模式：语音、模型和读屏都在这台电脑上，不发到云端。", "Privacy mode: speech, models and screen reading stay on this computer.")}
          </TooltipContent>
        </Tooltip>
      )}
      <div className="mx-1 hidden h-5 w-px bg-line min-[860px]:block" />
      <div className="hidden min-w-0 min-[860px]:flex">
        <SessionButton preparing={preparing} />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <BarButton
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
        <ShareHelp />
        {hasContent && (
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
            <DropdownMenuItem onSelect={() => useGlossStore.setState({ historyOpen: true })}>
              <History />
              {t("历史会议与会前简报", "History & brief")}
              {brief === "ready" && <span className={hint}>{t("简报已备", "Brief ready")}</span>}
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
            <DropdownMenuItem disabled={!hasContent} onSelect={onClear}>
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
          </DropdownMenuContent>
        </DropdownMenu>
        <BarButton label={t("设置", "Settings")} icon={<Settings />} onClick={() => openSettings()} />
        <Button
          className="ml-1.5 h-9 rounded-full px-4 text-[15px]"
          variant={busy ? "rec" : "brand"}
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
      </div>
    </header>
  );
}

/** Narrow windows: the session summary sits under the toolbar. */
export function CompactSession({ preparing }: { preparing: boolean }) {
  return (
    <div className="flex shrink-0 items-center border-b border-line px-2 py-1 min-[860px]:hidden">
      <SessionButton preparing={preparing} />
    </div>
  );
}

