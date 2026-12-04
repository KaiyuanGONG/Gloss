import {
  BriefcaseBusiness,
  Check,
  EyeOff,
  GraduationCap,
  Handshake,
  Headphones,
  ImagePlus,
  MessagesSquare,
  Mic,
  Play,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { selectClass } from "@/components/ui/form-list";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { useActions } from "@/hooks/meeting-context";
import type { AiConfig } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { clickThroughSupported, compactFloatingSupported, openStealthWindow } from "@/lib/floating";
import { tr, useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, langLabel } from "@/lib/languages.mjs";
import { isElectron } from "@/lib/platform";
import { pickSttEngine } from "@/lib/providers.mjs";
import { SCENE_IDS, normalizeScene, sceneDefaults, sceneHint, sceneLabel, sceneSubtitle } from "@/lib/scenes.mjs";
import { speechSupported } from "@/lib/speech";
import { openSettings, useGlossStore, type CaptureSource, type MeetingSetup } from "@/lib/store";
import { cn } from "@/lib/utils";

// What is decided for each meeting, as pieces the start screen and the
// toolbar's session popover both use.

const SOURCE_LABELS = {
  mic: { zh: "麦克风", en: "Mic" },
  tab: { zh: "电脑声音", en: "System" },
  both: { zh: "两路", en: "Both" },
  demo: { zh: "示例会议", en: "Example meeting" },
};
export const sourceLabel = (value: CaptureSource, lang: UiLang) =>
  (SOURCE_LABELS[value] ?? SOURCE_LABELS.mic)[lang];

/** Saves a setting, saying so when it fails. */
export function saveSetting(patch: Partial<AiConfig>) {
  return saveConfig(patch).catch((e) => {
    toast.error(e instanceof Error ? e.message : tr("保存失败", "Failed to save"));
    throw e;
  });
}

type Translate = (zh: string, en: string) => string;
/** Hint under the audio source: what will be captured and how. */
function sourceHint(t: Translate, source: CaptureSource, config: AiConfig) {
  if (source === "tab" && isElectron)
    return t("在 Gloss 的共享选择器中选择会议窗口。桌面版会同时收录电脑播放的声音。", "Choose the meeting window in the Gloss picker. The desktop app also captures the audio playing on your computer.");
  if (source === "tab")
    return t(
      "浏览器会通过共享窗口取得电脑声音。请选择会议标签页，或选「整个屏幕」并勾选系统音频。",
      "The browser asks what to share to capture computer audio. Choose the meeting tab, or Entire Screen with system audio enabled.",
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
  const { mic } = pickSttEngine({
    setting: config.sttEngine,
    privacy: config.privacy,
    cloud: !!config.resolved.stt,
    browser: speechSupported(),
    desktop: isElectron,
    source,
    lang: config.meetingLang,
  });
  if (mic === "local") return t("在浏览器里用 Whisper 本机识别，不上传音频。", "Recognized in the browser with Whisper; no audio leaves this computer.");
  if (mic === "cloud") return t("麦克风音频发到云端识别。", "Microphone audio is recognized in the cloud.");
  return t("用浏览器的实时语音识别，有临时字幕。", "Uses the browser's live speech recognition, with interim captions.");
}

const hintClass = "text-[13px] leading-[1.5] text-faint";

/** An attendance choice configures audio and optional screen capture together. */
export function SourceField({ busy }: { busy: boolean }) {
  const { tr: t } = useTr();
  const { stopScreen } = useActions();
  const source = useGlossStore((s) => s.source);
  const screenOn = useGlossStore((s) => s.screenOn);
  const config = useGlossStore((s) => s.config);
  if (!config) return null;
  const online = source === "tab" || source === "both";
  const selected: MeetingSetup = online ? "online-audio" : source === "demo" ? "demo" : "in-person";
  function select(setup: MeetingSetup) {
    if (setup === selected) return;
    if (useGlossStore.getState().screenState !== "off") stopScreen();
    useGlossStore.getState().setMeetingSetup(setup);
  }
  return (
    <div className="grid gap-1.5">
      <Segmented
        stretch
        className="grid grid-cols-2"
        label={t("声音从哪来", "Audio source")}
        value={selected}
        disabled={busy}
        onChange={select}
        options={[
          { value: "in-person", label: <><Mic />{t("线下会议", "In person")}</> },
          { value: "online-audio", label: <><Headphones />{t("线上会议", "Online meeting")}</> },
        ]}
      />
      <button type="button" disabled={busy} aria-pressed={source === "demo"} onClick={() => select("demo")}
        className="inline-flex min-h-8 items-center gap-1.5 justify-self-start text-[13px] text-brand hover:underline disabled:opacity-50">
        <Play className="size-3.5" />{t("示例会议", "Example meeting")}
      </button>
      {online && (
        <label className="flex items-center justify-between gap-3 py-1.5 text-[14px]">
          {t("也收我的麦克风", "Include my microphone")}
          <Switch checked={source === "both"} disabled={busy} aria-label={t("也收我的麦克风", "Include my microphone")}
            onCheckedChange={(on) => useGlossStore.getState().setSource(on ? "both" : "tab")} />
        </label>
      )}
      <p className={hintClass}>
        {source === "mic" && (screenOn
          ? t("已为这场会议开启读屏。", "Screen reading is enabled for this meeting. ")
          : t("只听麦克风，无需共享屏幕。", "Microphone only. Screen sharing is off. "))}
        {sourceHint(t, source, config)}
      </p>
      {(online || source === "demo") && <ScreenSwitch />}
      <PhotoButton />
    </div>
  );
}

/** The language spoken in the meeting. */
export function MeetingLanguageSelect({ busy, className }: { busy: boolean; className?: string }) {
  const { lang, tr: t } = useTr();
  const meetingLang = useGlossStore((s) => s.config?.meetingLang);
  if (!meetingLang) return null;
  return (
    <select
      aria-label={t("会议语言", "Meeting language")}
      title={busy ? t("停止后可切换会议语言", "Stop listening to change the meeting language") : undefined}
      disabled={busy}
      className={cn(selectClass, className)}
      value={meetingLang}
      onChange={(e) => void saveSetting({ meetingLang: e.target.value }).catch(() => {})}
    >
      {MEETING_LANGS.map((code) => (
        <option key={code} value={code}>
          {!LANGUAGES[code]
            ? langLabel(code, lang)
            : LANGUAGES[code].native === langLabel(code, lang)
              ? LANGUAGES[code].native
              : `${LANGUAGES[code].native} · ${langLabel(code, lang)}`}
        </option>
      ))}
    </select>
  );
}

type Mode = AiConfig["translateMode"];
/** The three things that can be done with what is said, in the user's words. */
export function translateOptions(t: Translate, mine: string): { value: Mode; label: string; hint: string }[] {
  return [
    {
      value: "full",
      label: t(`翻译成${mine}`, `Translate into ${mine}`),
      hint: t("每句话下面给出译文。", "Every line gets its translation."),
    },
    {
      value: "gloss",
      label: t("只标难词", "Only gloss hard words"),
      hint: t("听得懂大部分：只在少见的词上标注意思。", "You follow most of it: only rare words get a note."),
    },
    {
      value: "off",
      label: t("不翻译", "No translation"),
      hint: t("只显示原话。", "Only what was said is shown."),
    },
  ];
}

/** Whether the meeting is in the user's own language, where nothing needs translating. */
export function useSameLanguage() {
  return useGlossStore((s) => !!s.config && s.config.meetingLang === s.config.targetLang);
}

/** Translate, gloss or neither, as a compact switch (the session popover). */
export function TranslateSwitch() {
  const { lang, tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const same = useSameLanguage();
  if (!config) return null;
  return (
    <div className="grid gap-1.5">
      <Segmented
        stretch
        label={t("翻译", "Translation")}
        value={config.translateMode}
        disabled={same}
        onChange={(v) => void saveSetting({ translateMode: v }).catch(() => {})}
        options={translateOptions(t, langLabel(config.targetLang, lang)).map((o) => ({ value: o.value, label: o.label, title: o.hint }))}
      />
      {same && <p className={hintClass}>{t("和你的语言相同，不需要翻译", "Same as your language; nothing to translate")}</p>}
    </div>
  );
}

/** "My language: 中文 · Change": shown where a meeting is set up, changed in the settings. */
export function MyLanguage({ className }: { className?: string }) {
  const { lang, tr: t } = useTr();
  const target = useGlossStore((s) => s.config?.targetLang);
  if (!target) return null;
  return (
    <p className={cn(hintClass, className)}>
      {t("我的语言：", "My language: ")}
      <span className="text-muted">{langLabel(target, lang)}</span>
      {" · "}
      <button
        type="button"
        onClick={() => openSettings("language")}
        className="-my-1.5 inline-flex h-8 items-center font-medium text-brand underline-offset-2 hover:underline"
      >
        {t("更改", "Change")}
      </button>
    </p>
  );
}

/**
 * Picks a session mode. It sets the mode's defaults for automatic answers and
 * the "you were addressed" alert (the question box follows on its own), and
 * nothing else: the translation stays as the user chose it, and every default
 * can be changed again before or during the meeting.
 */
export function useChangeScene() {
  const { toggleQa } = useActions();
  return (next: string) => {
    const scene = normalizeScene(next);
    const { autoAnswer, alertOn } = sceneDefaults(scene);
    const before = useGlossStore.getState().config;
    // Shown at once; the server's answer follows.
    if (before) useGlossStore.setState({ config: { ...before, scene, alertOn } });
    if (useGlossStore.getState().qaMode !== autoAnswer) toggleQa(autoAnswer);
    void saveSetting({ scene, alertOn }).catch(() => {
      if (before && useGlossStore.getState().config?.scene === scene) useGlossStore.setState({ config: before });
    });
  };
}

const SCENE_ICONS: Record<string, LucideIcon> = {
  general: MessagesSquare,
  interview: BriefcaseBusiness,
  business: Handshake,
  presentation: Presentation,
  lecture: GraduationCap,
};

/**
 * "What kind of session is this?": General across the top, then Interview
 * and Business, Presentation and Lecture. `compact` (the session popover)
 * shows the names only.
 */
export function SceneCards({ compact = false }: { compact?: boolean }) {
  const { lang, tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  const changeScene = useChangeScene();
  return (
    <div role="radiogroup" aria-label={t("这场是什么场景？", "What kind of session is this?")} className="grid grid-cols-2 gap-2">
      {SCENE_IDS.map((id) => {
        const Icon = SCENE_ICONS[id];
        const selected = scene === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-scene={id}
            title={compact ? sceneSubtitle(id, lang) : undefined}
            onClick={() => !selected && changeScene(id)}
            className={cn(
              "relative grid min-w-0 content-start gap-1 rounded-xl text-left outline-none transition-[box-shadow,background-color] duration-150 focus-visible:shadow-focus",
              id === "general" && "col-span-2",
              compact ? "px-3 py-2" : "px-3.5 py-3",
              selected
                ? "bg-brand/[0.07] shadow-[0_0_0_1.5px_var(--brand)]"
                : "bg-surface shadow-[0_0_0_1px_var(--line)] hover:shadow-[0_0_0_1px_var(--line-strong)] dark:bg-white/[0.04]",
            )}
          >
            <span className={cn("flex min-w-0 items-center gap-1.5 pr-5 font-medium text-fg", compact ? "text-[14px]" : "text-[15px]")}>
              <Icon className={cn("size-4 shrink-0", selected ? "text-brand" : "text-muted")} />
              <span className="truncate">{sceneLabel(id, lang)}</span>
            </span>
            {!compact && <span className="text-[13px] leading-[1.45] text-muted">{sceneSubtitle(id, lang)}</span>}
            {selected && <Check className={cn("absolute right-3 size-4 text-brand", compact ? "top-2.5" : "top-3")} />}
          </button>
        );
      })}
    </div>
  );
}

/** One line under the cards: what the chosen mode does (and a light tip for lectures). */
export function SceneHint({ className }: { className?: string }) {
  const { lang, tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  // A suggestion only: the translation itself is never changed by a mode.
  const glossTip = useGlossStore(
    (s) => !!s.config && s.config.translateMode === "full" && s.config.meetingLang !== s.config.targetLang,
  );
  return (
    <p data-scene-hint={scene} className={cn(hintClass, "text-muted", className)}>
      {sceneHint(scene, lang)}
      {scene === "lecture" && glossTip && t(
        " 外语尚可时，可以把翻译改成「只标难词」，配合课件术语纠正发音相近的词。",
        " If you follow the language well, switch translation to Only gloss hard words; course terms still correct sound-alike words.",
      )}
    </p>
  );
}

/** Interviews on the desktop app: the floating window, compact and click-through, under the webcam. */
export function StealthWindowTip() {
  const { tr: t } = useTr();
  if (!isElectron || !compactFloatingSupported || !clickThroughSupported) return null;
  return (
    <div data-tip="stealth-window" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-brand/[0.06] px-3.5 py-2.5 text-[13px] leading-[1.5]">
      <EyeOff className="size-4 shrink-0 text-brand" />
      <span className="min-w-0 flex-1 basis-56 text-fg/85">
        {t(
          "建议打开悬浮窗（紧凑视图 + 鼠标穿透）并移至摄像头正下方，共享整个屏幕时对方也看不见。",
          "Open the compact floating window with click-through right below your webcam — it stays invisible in screen shares.",
        )}
      </span>
      <Button
        size="xs"
        variant="secondary"
        onClick={() =>
          void openStealthWindow().catch((e) => toast.error(e instanceof Error ? e.message : t("无法打开悬浮窗", "Could not open floating window")))
        }
      >
        {t("打开隐身悬浮窗", "Open stealth window")}
      </Button>
    </div>
  );
}

/** Business talks across languages: interpretation in the headphones, and the pricing guardrail. */
export function InterpretationTip() {
  const { tr: t } = useTr();
  return (
    <p data-tip="interpretation" className="flex items-start gap-2 rounded-xl bg-surface-2/70 px-3.5 py-2.5 text-[13px] leading-[1.5] text-muted">
      <Headphones className="mt-0.5 size-4 shrink-0" />
      <span>
        {t(
          "跨语种洽谈可点左栏顶部耳机开启同传朗读；资料中未写明的价格与承诺，Gloss 会自动改为“会后核实确认”。",
          "Turn on headset interpretation in the transcript header for live audio; undocumented prices or terms automatically fall back to \"confirm after the call\".",
        )}
      </span>
    </p>
  );
}

/** The example tour demonstrates sharing, even when the real meeting uses only the mic. */
export function useScreenControls() {
  return useGlossStore((s) => s.source !== "mic" || s.sample || s.screenState !== "off");
}

const row = "flex items-center gap-3 px-3.5 py-3";

function ScreenSwitch() {
  const { startScreen, stopScreen } = useActions();
  const { tr: t } = useTr();
  const source = useGlossStore((s) => s.source),
    listening = useGlossStore((s) => s.listening),
    screenOn = useGlossStore((s) => s.screenOn),
    screenState = useGlossStore((s) => s.screenState);
  return (
    <>
      <label className={row}>
        <span className="grid flex-1 gap-0.5">
          <span className="text-[15px] text-fg">{t("读共享画面", "Read the shared screen")}</span>
          <span className={hintClass}>
            {t("共享会议画面后，每页幻灯片和文档会被读出来，写进会议记忆。", "Share the meeting window and each slide or document is read into the meeting memory.")}
          </span>
        </span>
        <Switch
          checked={screenOn || screenState !== "off"}
          disabled={screenState === "starting"}
          aria-label={t("读共享画面", "Read the shared screen")}
          onCheckedChange={(on) => {
            if (!on) stopScreen();
            else if (listening && source !== "demo") void startScreen();
            else useGlossStore.setState({ screenOn: true });
          }}
        />
      </label>
    </>
  );
}

export function PhotoButton({ compact = false }: { compact?: boolean } = {}) {
  const { addScreenImage } = useActions();
  const { tr: t } = useTr();
  return (
      <label title={t("拍照或添加图片", "Take or add a picture")} className={cn(compact ? "inline-flex size-8 items-center justify-center" : row, "relative cursor-pointer text-[14px] text-muted hover:text-fg focus-within:ring-2 focus-within:ring-inset focus-within:ring-brand")}>
        <ImagePlus className="size-4" />
        {!compact && t("拍照或添加图片", "Take or add a picture")}
        <input type="file" accept="image/*" aria-label={t("添加单张图片", "Add one picture")}
          className="absolute inset-0 w-full cursor-pointer opacity-0"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void addScreenImage(file);
          }} />
      </label>
  );
}

/**
 * How much Gloss does: captions only, a reply when the user is addressed, or
 * an answer to every question. A mode sets it; the user can always change it.
 */
export function AssistanceField() {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const qa = useGlossStore((s) => s.qaMode);
  const { toggleQa } = useActions();
  if (!config) return null;
  const mode = qa ? "all" : config.alertOn ? "addressed" : "captions";
  async function choose(next: string) {
    const alerts = next !== "captions";
    if (useGlossStore.getState().config?.alertOn !== alerts) {
      try { await saveSetting({ alertOn: alerts }); } catch { return; }
    }
    const auto = next === "all";
    if (useGlossStore.getState().qaMode !== auto) toggleQa(auto);
  }
  return <div className="grid gap-3">
    <Segmented stretch className="grid grid-cols-1 items-stretch" label={t("Gloss 帮到什么程度", "How Gloss helps")}
      value={mode} onChange={(v) => void choose(v)}
      options={[
        { value: "captions", label: t("只看字幕和翻译", "Captions and translations only") },
        { value: "addressed", label: t("点到我时提醒，并给一句回应", "Alert me and suggest a reply when addressed") },
        { value: "all", label: t("别人的每个问题都给回答", "Answer every question from others") },
      ]} />
  </div>;
}
