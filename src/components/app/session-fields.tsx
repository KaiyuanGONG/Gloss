import {
  BriefcaseBusiness,
  Camera,
  Check,
  GraduationCap,
  Handshake,
  Headphones,
  ImagePlus,
  Images,
  MessagesSquare,
  Mic,
  PictureInPicture2,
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
import type { AiConfig, AiConfigPatch } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { macShareHint } from "@/lib/desktop-ui";
import { clickThroughSupported, compactFloatingSupported, openFloating, openTopmostOverlay, setFloatingLayout } from "@/lib/floating";
import { tr, useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, TARGET_LANGS, langLabel } from "@/lib/languages.mjs";
import { isElectron, isMacDesktop, native, screenCaptureSupported } from "@/lib/platform";
import { pickSttEngine } from "@/lib/providers.mjs";
import { v2SpeechRoutes } from "@/lib/speech/v2-pipeline.mjs";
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

export { screenCaptureSupported };

/** Touch first (phones, tablets): the picture button opens the camera, and the photo library sits next to it. */
export const cameraFirst =
  !screenCaptureSupported || (typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches);

/** Saves a setting, saying so when it fails. */
export function saveSetting(patch: AiConfigPatch) {
  return saveConfig(patch).catch((e) => {
    toast.error(e instanceof Error ? e.message : tr("保存失败", "Failed to save"));
    throw e;
  });
}

type Translate = (zh: string, en: string) => string;
/** Hint under the audio source: what will be captured and how. */
function sourceHint(t: Translate, source: CaptureSource, config: AiConfig) {
  if (isMacDesktop && source === "tab")
    return t(
      "选择会议窗口，并在 macOS 提示时允许录制屏幕和系统音频。电脑声音可能包含其他应用的声音。",
      "Choose the meeting window and allow screen and system audio recording when macOS asks. Audio may include other apps.",
    );
  if (source === "tab" && isElectron)
    return t("在 Gloss 的共享选择器中选择会议窗口。Windows 桌面版可同时收录电脑声音（任意软件系统音频）。", "Choose the meeting window in the Gloss picker. The Windows Desktop App can also capture system audio from any app.");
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
  if (config.speechPipeline === "v2") {
    const { plan, primary, refine } = v2SpeechRoutes(config);
    if (plan.mode === "local") return t("Whisper 在本机识别，不上传音频。", "Whisper recognizes speech on this device. No audio is uploaded.");
    if (!primary) return t("请先在设置中选择可用的听写服务。", "Choose an available speech service in Settings.");
    return refine
      ? t(`麦克风音频发给 ${primary.name} 生成草稿，再分段发给 ${refine.name} 定稿。`, `Microphone audio goes to ${primary.name} for drafts and to ${refine.name} in clips for refinement.`)
      : t(`麦克风音频发给 ${primary.name} 识别。`, `Microphone audio goes to ${primary.name} for transcription.`);
  }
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
  if (!screenCaptureSupported) return <PhoneSourceField busy={busy} />;
  return <DesktopSourceField busy={busy} />;
}

function DesktopSourceField({ busy }: { busy: boolean }) {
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

/** Pre-meeting / listening speaker cap (`speakerMax`) and far-field (`farField`) options. */
export function ListeningOptionsRow({ busy }: { busy: boolean }) {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  if (!config) return null;
  const diarize = config.diarize !== false;
  return (
    <div className="mt-2.5 grid gap-2 border-t border-line pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[14px]">
        <span className="text-fg">{t("人数上限", "Speaker limit")}</span>
        <select
          aria-label={t("人数上限", "Speaker limit")}
          data-premeeting="speakerMax"
          disabled={busy || !diarize}
          className={cn(selectClass, "h-8 w-auto min-w-28 max-w-full")}
          value={config.speakerMax ?? 0}
          onChange={(e) => void saveSetting({ speakerMax: Number(e.target.value) }).catch(() => {})}
        >
          <option value={0}>{t("自动", "Automatic")}</option>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <label className="flex items-center justify-between gap-3 py-0.5 text-[14px]">
        <span className="min-w-0">
          {t("会议室远场模式", "Conference room far-field mode")}
        </span>
        <Switch
          checked={Boolean(config.farField)}
          disabled={busy}
          aria-label={t("会议室远场模式", "Conference room far-field mode")}
          data-premeeting="farField"
          onCheckedChange={(on) => void saveSetting({ farField: on }).catch(() => {})}
        />
      </label>
    </div>
  );
}

/**
 * Phones and tablets: no screen to share and no computer sound to capture, so
 * the meeting is heard through the microphone. Where a computer would read the
 * shared screen, photos of the slides, a handout or the whiteboard do.
 */
function PhoneSourceField({ busy }: { busy: boolean }) {
  const { tr: t } = useTr();
  const { stopScreen } = useActions();
  const source = useGlossStore((s) => s.source);
  const config = useGlossStore((s) => s.config);
  if (!config) return null;
  const demo = source === "demo";
  function select(setup: MeetingSetup) {
    if (useGlossStore.getState().screenState !== "off") stopScreen();
    useGlossStore.getState().setMeetingSetup(setup);
  }
  return (
    <div className="grid gap-1.5 sm:gap-2.5" data-source-field="phone">
      <div className="flex items-start gap-2 sm:gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand sm:size-9">
          {demo ? <Play className="size-4" /> : <Mic className="size-4" />}
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5 sm:gap-1">
          <span className="text-[15px] font-medium text-fg">{demo ? t("示例会议", "Example meeting") : t("麦克风收音", "Microphone")}</span>
          {!demo && (
            <span className={hintClass}>
              {t(
                "手机浏览器不能共享屏幕，也收不到其他 App 的声音，Gloss 直接用麦克风听现场。线上会议请在电脑上打开 Gloss。",
                "A phone browser can't share its screen or hear other apps, so Gloss listens through the microphone. For an online meeting, open Gloss on a computer.",
              )}
            </span>
          )}
          <span className={hintClass}>{sourceHint(t, source, config)}</span>
        </span>
      </div>
      <button
        type="button"
        disabled={busy}
        aria-pressed={demo}
        onClick={() => select(demo ? "in-person" : "demo")}
        className="inline-flex min-h-11 items-center gap-1.5 justify-self-start text-[13px] text-brand hover:underline disabled:opacity-50 sm:min-h-10"
      >
        {demo ? <Mic className="size-3.5" /> : <Play className="size-3.5" />}
        {demo ? t("改回麦克风收音", "Back to the microphone") : t("示例会议", "Example meeting")}
      </button>
      {demo && <ScreenSwitch />}
      <PhotoTip />
    </div>
  );
}

/** Phones: a photo of what is shown takes the place of reading a shared screen. */
function PhotoTip() {
  const { tr: t } = useTr();
  return (
    <div data-tip="photo" className="grid gap-1.5 rounded-xl bg-screen/[0.07] px-2.5 py-2 sm:gap-2.5 sm:px-3.5 sm:py-3">
      <p className="flex items-start gap-2 text-[13px] leading-[1.4] text-fg/85 sm:gap-2.5 sm:leading-[1.55]">
        <Camera className="mt-0.5 size-4 shrink-0 text-screen" />
        <span>
          {t(
            "会中随时点顶栏「拍照」，拍下投影课件、讲义或白板，识别出的要点会按时间插入本场记录。",
            "During the meeting, tap Photo in the top bar to snap projected slides, a handout or the whiteboard. What Gloss reads from it goes into this meeting's record at that moment.",
          )}
        </span>
      </p>
      <div className="flex flex-wrap gap-1.5 sm:gap-2 sm:pl-[26px]">
        <PhotoButton variant="chip" />
        <AlbumButton variant="chip" />
      </div>
    </div>
  );
}

/** "Français · 法语", or just "English" / "自动识别" when native and localized match. */
export function langOption(code: string, lang: UiLang) {
  const native = LANGUAGES[code]?.native;
  const label = langLabel(code, lang);
  return !native || native === label ? label : `${native} · ${label}`;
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
          {langOption(code, lang)}
        </option>
      ))}
    </select>
  );
}

/** The user's language: translations, glosses and explanations use it. */
export function TargetLanguageSelect({ busy, className }: { busy: boolean; className?: string }) {
  const { lang, tr: t } = useTr();
  const targetLang = useGlossStore((s) => s.config?.targetLang);
  if (!targetLang) return null;
  return (
    <select
      aria-label={t("我的语言", "My language")}
      title={busy ? t("停止后可切换我的语言", "Stop listening to change your language") : undefined}
      disabled={busy}
      className={cn(selectClass, className)}
      value={targetLang}
      onChange={(e) => void saveSetting({ targetLang: e.target.value }).catch(() => {})}
    >
      {TARGET_LANGS.map((code) => (
        <option key={code} value={code}>
          {langOption(code, lang)}
        </option>
      ))}
    </select>
  );
}

/** Multi-select chips for languages the user understands (only glossed in auto mode). */
export function UnderstoodLanguageChips({
  value,
  targetLang,
  disabled = false,
  onChange,
}: {
  value: string[];
  targetLang: string;
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const { lang } = useTr();
  return (
    <div className="flex flex-wrap gap-1.5">
      {TARGET_LANGS.filter((code) => code !== targetLang).map((code) => {
        const on = value.includes(code);
        return (
          <button
            key={code}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((c) => c !== code) : [...value, code])}
            className={cn(
              "min-h-8 rounded-full px-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-200 disabled:opacity-50 max-sm:min-h-10",
              on ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
            )}
          >
            {langLabel(code, lang)}
          </button>
        );
      })}
    </div>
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
    if (before) useGlossStore.setState({ config: { ...before, scene, alertOn, askMode: undefined } });
    if (useGlossStore.getState().qaMode !== autoAnswer) toggleQa(autoAnswer);
    void saveSetting({ scene, alertOn, askMode: null }).catch(() => {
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
 * shows the names only. On a phone the cards are names too, each a full
 * thumb's height, and the chosen one is described under them.
 */
export function SceneCards({ compact = false }: { compact?: boolean }) {
  const { lang, tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  const changeScene = useChangeScene();
  const cards = (
    <div role="radiogroup" aria-label={t("这场是什么场景？", "What kind of session is this?")} className={cn("grid grid-cols-2 gap-2", !compact && "max-sm:gap-1.5")}>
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
              "relative grid min-w-0 rounded-xl text-left outline-none transition-[box-shadow,background-color,scale] duration-150 focus-visible:shadow-focus",
              id === "general" && "col-span-2",
              compact
                ? "min-h-11 content-center gap-1 px-3 py-2 active:scale-[0.98]"
                : "min-h-11 content-center px-3 py-2 sm:min-h-12 sm:content-start sm:gap-1 sm:px-3.5 sm:py-3 sm:active:scale-[0.98]",
              selected
                ? "bg-brand/[0.07] shadow-[0_0_0_1.5px_var(--brand)]"
                : "bg-surface shadow-[0_0_0_1px_var(--line)] hover:shadow-[0_0_0_1px_var(--line-strong)] dark:bg-white/[0.04]",
            )}
          >
            <span
              className={cn(
                "flex min-w-0 items-center font-medium",
                compact ? "gap-1.5 pr-5 text-[14px] text-fg" : "gap-2 text-[15px] sm:gap-1.5 sm:pr-5",
                !compact && (selected ? "text-brand sm:text-fg" : "text-fg"),
              )}
            >
              <Icon className={cn("size-4 shrink-0", selected ? "text-brand" : "text-muted")} />
              <span className={compact ? "truncate" : "min-w-0 sm:truncate"}>{sceneLabel(id, lang)}</span>
            </span>
            {!compact && <span className="hidden text-[13px] leading-[1.45] text-muted sm:block">{sceneSubtitle(id, lang)}</span>}
            {selected && <Check className={cn("absolute right-3 size-4 text-brand", compact ? "top-2.5" : "top-3 hidden sm:block")} />}
          </button>
        );
      })}
    </div>
  );
  if (compact) return cards;
  return (
    <div className="grid gap-1.5 sm:gap-2.5">
      {cards}
      <p data-scene-subtitle={scene} className="px-1 text-[13px] leading-[1.4] text-fg/80 sm:hidden">
        {sceneSubtitle(scene, lang)}
      </p>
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

/** Keep the Mac overlay interactive until the user chooses click-through. */
export function InterviewOverlayTip() {
  const { tr: t } = useTr();
  if (!compactFloatingSupported || !clickThroughSupported || (!isMacDesktop && !native?.captureProtected)) return null;
  function showOverlay() {
    if (!isMacDesktop) return openTopmostOverlay();
    setFloatingLayout("compact");
    return openFloating({ nearCamera: true });
  }
  return (
    <div data-tip="interview-overlay" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-brand/[0.06] px-3.5 py-2.5 text-[13px] leading-[1.5]">
      <PictureInPicture2 className="size-4 shrink-0 text-brand" />
      <span className="min-w-0 flex-1 basis-56 text-fg/85">
        {isMacDesktop ? macShareHint(t) : t(
          "Windows 桌面版的主窗口与悬浮窗不进入共享画面。可在摄像头下方打开紧凑悬浮窗，开启鼠标穿透，边看要点边操作会议软件。",
          "The main window and floating window of the Windows Desktop App stay out of your screen share. Open a compact, click-through overlay below your webcam to glance at notes while using your meeting app.",
        )}
      </span>
      <Button
        size="xs"
        variant="secondary"
        onClick={() =>
          void showOverlay().catch((e) => toast.error(e instanceof Error ? e.message : t("无法打开悬浮窗", "Could not open floating window")))
        }
      >
        {t("打开置顶悬浮窗", "Open top-most overlay")}
      </Button>
    </div>
  );
}

/** Business talks across languages: interpretation in the headphones, and the pricing guardrail. */
export function InterpretationTip() {
  const { tr: t } = useTr();
  return (
    <p data-tip="interpretation" className="flex items-start gap-2 rounded-xl bg-surface-2/70 px-3.5 py-2.5 text-[13px] leading-[1.5] text-muted max-sm:px-2.5 max-sm:py-2">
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

/** One picture into the meeting, from the camera (`camera`) or chosen from photos and files. */
function PictureInput({ camera, label }: { camera: boolean; label: string }) {
  const { addScreenImage } = useActions();
  return (
    <input
      type="file"
      accept="image/*"
      // Straight to the back camera on phones; desktop browsers ignore it and offer files.
      capture={camera ? "environment" : undefined}
      aria-label={label}
      className="absolute inset-0 w-full cursor-pointer opacity-0"
      onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (file) void addScreenImage(file);
      }}
    />
  );
}

const chipClass =
  "relative inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[14px] font-medium whitespace-nowrap transition-[background-color,scale] duration-150 focus-within:shadow-focus active:scale-[0.97]";
const tipChipClass = "max-sm:h-11 max-sm:px-2.5";

/**
 * A picture of what is shown (slides, a handout, the whiteboard); what is read
 * from it goes into the meeting. Touch first, it opens the camera, and the
 * photo library is the button next to it (AlbumButton). `row` is the line in
 * the audio settings, `icon` the toolbar button, `pill` the phone's meeting
 * bar, `chip` the photo tip of the new meeting page.
 */
export function PhotoButton({ variant = "row" }: { variant?: "row" | "icon" | "pill" | "chip" }) {
  const { tr: t } = useTr();
  if (variant === "row")
    return (
      <label title={t("拍照或添加图片", "Take or add a picture")} className={cn(row, "relative cursor-pointer text-[14px] text-muted hover:text-fg focus-within:ring-2 focus-within:ring-inset focus-within:ring-brand")}>
        <ImagePlus className="size-4" />
        {t("拍照或添加图片", "Take or add a picture")}
        <PictureInput camera={false} label={t("添加单张图片", "Add one picture")} />
      </label>
    );
  const label = cameraFirst ? t("拍照", "Take a photo") : t("添加单张图片", "Add one picture");
  const tip = cameraFirst
    ? t("拍下课件、讲义或白板，要点按时间记进本场", "Snap slides, a handout or the whiteboard into this meeting")
    : t("拍照或添加图片", "Take or add a picture");
  const Icon = cameraFirst ? Camera : ImagePlus;
  if (variant === "icon")
    return (
      <label title={tip} data-photo={cameraFirst ? "camera" : "file"} className="relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-muted hover:text-fg focus-within:ring-2 focus-within:ring-inset focus-within:ring-brand">
        <Icon className="size-4" />
        <PictureInput camera={cameraFirst} label={label} />
      </label>
    );
  return (
    <label
      title={tip}
      data-photo={cameraFirst ? "camera" : "file"}
      className={cn(
        chipClass,
        "bg-screen/12 text-screen hover:bg-screen/18",
        variant === "pill" ? "px-4 text-[15px]" : tipChipClass,
      )}
    >
      <Icon className="size-[18px]" />
      {variant === "chip"
        ? cameraFirst ? t("现在拍一张", "Take one now") : t("添加图片", "Add a picture")
        : cameraFirst ? t("拍照", "Photo") : t("图片", "Picture")}
      <PictureInput camera={cameraFirst} label={label} />
    </label>
  );
}

/**
 * Touch first: a picture already taken, from the photo library (or files).
 * `icon` sits in the toolbar, `large` in the phone's meeting bar, `chip` in the photo tip.
 */
export function AlbumButton({ variant = "icon" }: { variant?: "icon" | "large" | "chip" }) {
  const { tr: t } = useTr();
  const tip = t("从相册或文件里选一张", "Choose one from your photos or files");
  const input = <PictureInput camera={false} label={t("添加单张图片", "Add one picture")} />;
  if (variant === "chip")
    return (
      <label title={tip} data-photo="album" className={cn(chipClass, tipChipClass, "bg-surface text-fg shadow-[0_0_0_1px_var(--line)] hover:bg-surface-2 dark:bg-white/[0.04]")}>
        <Images className="size-[18px] text-muted" />
        {t("从相册选", "From photos")}
        {input}
      </label>
    );
  return (
    <label
      title={tip}
      data-photo="album"
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center text-muted transition-[background-color,scale] duration-150 hover:text-fg focus-within:shadow-focus active:scale-[0.95]",
        variant === "large" ? "size-10 rounded-full hover:bg-surface-2" : "size-8 rounded-[10px]",
      )}
    >
      <Images className={variant === "large" ? "size-[18px]" : "size-4"} />
      {input}
    </label>
  );
}

/**
 * How much Gloss does: captions only, a reply when the user is addressed, or
 * an answer to every question. A mode sets it; the user can always change it.
 */
export function AssistanceField({ compactOnMobile = false }: { compactOnMobile?: boolean }) {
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
  const options = [
    { value: "captions", short: t("字幕与翻译", "Captions"), label: t("只看字幕和翻译", "Captions and translations only") },
    { value: "addressed", short: t("被点名时", "If addressed"), label: t("点到我时提醒，并给一句回应", "Alert me and suggest a reply when addressed") },
    { value: "all", short: t("每个问题", "Every question"), label: t("别人的每个问题都给回答", "Answer every question from others") },
  ];
  return (
    <div className={cn("grid gap-3", compactOnMobile && "max-sm:gap-1.5")}>
      <Segmented
        stretch
        className={cn(
          "grid grid-cols-1 items-stretch",
          compactOnMobile && "max-sm:grid-cols-3 max-sm:[&>button]:min-h-11 max-sm:[&>button]:px-1 max-sm:[&>button]:whitespace-normal",
        )}
        label={t("Gloss 帮到什么程度", "How Gloss helps")}
        value={mode}
        onChange={(v) => void choose(v)}
        options={options.map(({ value, short, label }) => ({
          value,
          label: compactOnMobile ? (
            <>
              <span aria-hidden className="sm:hidden">{short}</span>
              <span className="max-sm:sr-only">{label}</span>
            </>
          ) : label,
        }))}
      />
      {compactOnMobile && (
        <p className={cn(hintClass, "px-1 sm:hidden")}>{options.find((option) => option.value === mode)?.label}</p>
      )}
    </div>
  );
}
