import { Headphones, Mic, MonitorUp, Play } from "lucide-react";
import { toast } from "sonner";
import { selectClass } from "@/components/ui/form-list";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { useActions } from "@/hooks/meeting-context";
import type { AiConfig } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { tr, useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, langLabel } from "@/lib/languages.mjs";
import { isElectron } from "@/lib/platform";
import { pickSttEngine } from "@/lib/providers.mjs";
import { SCENES } from "@/lib/scenes.mjs";
import { speechSupported } from "@/lib/speech";
import { openSettings, useGlossStore, type CaptureSource } from "@/lib/store";
import { cn } from "@/lib/utils";

// What is decided for each meeting, as pieces the start screen and the
// toolbar's session popover both use.

export const SOURCES: { value: CaptureSource; zh: string; en: string; icon: typeof Mic }[] = [
  { value: "mic", zh: "麦克风", en: "Mic", icon: Mic },
  { value: "tab", zh: "电脑声音", en: "System", icon: MonitorUp },
  { value: "both", zh: "两路", en: "Both", icon: Headphones },
  { value: "demo", zh: "演示", en: "Demo", icon: Play },
];
export const sourceLabel = (value: CaptureSource, lang: UiLang) => {
  const s = SOURCES.find((x) => x.value === value) ?? SOURCES[0];
  return lang === "en" ? s.en : s.zh;
};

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

/** What to listen to: the microphone, the computer's sound, both, or the demo. */
export function SourceField({ busy }: { busy: boolean }) {
  const { lang, tr: t } = useTr();
  const source = useGlossStore((s) => s.source);
  const config = useGlossStore((s) => s.config);
  if (!config) return null;
  return (
    <div className="grid gap-1.5">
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
      <p className={hintClass}>{sourceHint(t, source, config)}</p>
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
          {code === "auto"
            ? t("自动识别", "Auto-detect")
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

/** Picks a meeting type; some types turn automatic answers on or off. */
export function useChangeScene() {
  const { toggleQa } = useActions();
  return (next: string) =>
    void saveSetting({ scene: next })
      .then(() => {
        const auto = SCENES[next]?.autoAnswer;
        if (auto !== undefined && auto !== useGlossStore.getState().qaMode) toggleQa(auto);
      })
      .catch(() => {});
}

/** "Read the shared screen" and "Answer automatically". */
export function SessionSwitches({ className }: { className?: string }) {
  const { startScreen, stopScreen, toggleQa } = useActions();
  const { tr: t } = useTr();
  const source = useGlossStore((s) => s.source),
    listening = useGlossStore((s) => s.listening),
    screenOn = useGlossStore((s) => s.screenOn),
    screenState = useGlossStore((s) => s.screenState),
    qaMode = useGlossStore((s) => s.qaMode);
  const row = "flex items-center gap-3 px-3.5 py-3";
  return (
    <div className={cn("divide-y divide-line", className)}>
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
      <label className={row}>
        <span className="grid flex-1 gap-0.5">
          <span className="text-[15px] text-fg">{t("自动回答", "Answer automatically")}</span>
          <span className={hintClass}>
            {t("听到对方提问时，自动起草要点和一句可以直接说的回复。关掉后只在你点「生成回复」时作答。", "When the other side asks something, draft key points and a reply you can say. Off: answers only when you ask.")}
          </span>
        </span>
        <Switch checked={qaMode} onCheckedChange={toggleQa} aria-label={t("自动回答对方的问题", "Answer their questions automatically")} />
      </label>
    </div>
  );
}
