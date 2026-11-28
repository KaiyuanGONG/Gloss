import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BellRing,
  Cpu,
  Info,
  KeyRound,
  Languages,
  ListChecks,
  LoaderCircle,
  MonitorPlay,
  Palette,
  RotateCcw,
  ShieldCheck,
  Users,
  Volume2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Callout, Group, Row, selectClass } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ModelPicker, modelName } from "./model-picker";
import {
  api,
  streamRequest,
  formatCost,
  type AiConfig,
  type Effort,
  type ModelCatalog,
} from "@/lib/ai";
import { CAPTION_SCALES, useAppearance, type ThemePref, type UiLangPref } from "@/lib/appearance";
import { chime, flashTitle } from "@/lib/attention";
import { interpreter, speechSupported, useInterpreter, voicesFor } from "@/lib/interpreter";
import { DEMO_SLIDES } from "@/lib/demo-slides";
import { bitmapFromSvg, blobToBase64, encodeJpeg } from "@/lib/image";
import { useTr, type UiLang } from "@/lib/i18n";
import { LANGUAGES, MEETING_LANGS, TARGET_LANGS, langLabel, sttModelFor } from "@/lib/languages.mjs";
import { isElectron } from "@/lib/platform";
import { SCENE_IDS, sceneHint, sceneLabel } from "@/lib/scenes.mjs";
import { saveConfig } from "@/lib/config-client";
import { LOCAL_STT_MODELS, loadLocalStt, useLocalStt } from "@/lib/local-stt";
import { useGlossStore } from "@/lib/store";
import { warmOnDeviceTranslator } from "@/lib/on-device-translate";
import { cn } from "@/lib/utils";

// Models measured in 测速与验收.md.
const TESTED_CHAT = [
  "google/gemini-2.5-flash-lite",
  "google/gemini-3.5-flash-lite",
  "openai/gpt-4.1-mini",
  "meta-llama/llama-3.3-70b-instruct",
  "google/gemini-3.1-flash-lite",
  "google/gemini-2.5-flash",
  "openai/gpt-4.1-nano",
  "qwen/qwen3-30b-a3b-instruct-2507",
];
const SCREEN_SUGGESTED = [
  "google/gemini-3.1-flash-lite",
  "google/gemini-2.5-flash-lite",
  "google/gemini-2.5-flash",
  "anthropic/claude-haiku-5.5",
  "qwen/qwen3-vl-30b-a3b-instruct",
];
const DEEP_SUGGESTED = [
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-5.5",
  "google/gemini-3.5-flash",
  "openai/gpt-5.1",
];
const TESTED_STT = [
  "nvidia/parakeet-tdt-0.6b-v3",
  "openai/gpt-4o-mini-transcribe",
  "qwen/qwen3-asr-0.6b",
  "openai/whisper-large-v3-turbo",
];
const HF_MIRROR = "https://hf-mirror.com";
const DEFAULT_OPENROUTER = "https://openrouter.ai/api/v1";
// Common OpenAI-compatible endpoints; any other works the same way.
const PRESETS: { zh: string; en: string; url: string }[] = [
  { zh: "DeepSeek", en: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { zh: "硅基流动", en: "SiliconFlow", url: "https://api.siliconflow.cn/v1" },
  { zh: "通义千问", en: "Qwen (DashScope)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { zh: "Groq", en: "Groq", url: "https://api.groq.com/openai/v1" },
  { zh: "OneAPI", en: "OneAPI", url: "http://127.0.0.1:3000/v1" },
];
// A sentence to try the interpreter voice with, in the language it reads.
const VOICE_SAMPLE: Record<string, string> = {
  zh: "这是同传朗读的试听：如果价格合适，我们可以先签两百个席位。",
  en: "This is a preview: if the price works, we can start with two hundred seats.",
  fr: "Ceci est un aperçu : si le prix convient, nous pouvons commencer avec deux cents postes.",
  de: "Das ist eine Hörprobe: Wenn der Preis passt, starten wir mit zweihundert Plätzen.",
  es: "Esta es una prueba: si el precio encaja, podemos empezar con doscientas licencias.",
  it: "Questa è un'anteprima: se il prezzo va bene, possiamo partire con duecento postazioni.",
  pt: "Isto é uma pré-visualização: se o preço for bom, podemos começar com duzentos lugares.",
  nl: "Dit is een voorbeeld: als de prijs goed is, beginnen we met tweehonderd plekken.",
  ru: "Это пробное прослушивание: если цена подойдёт, начнём с двухсот мест.",
  ja: "これは試聴です。価格が合えば、まず二百席から始められます。",
  ko: "미리 듣기입니다. 가격이 맞으면 먼저 이백 석으로 시작할 수 있습니다.",
};

type Role = "translateModel" | "qaModel" | "deepModel" | "screenModel" | "notesModel" | "sttModel";
type TestKind = "translate" | "qa" | "deep" | "screen";
type Section =
  | "language"
  | "meeting"
  | "alert"
  | "notes"
  | "screen"
  | "models"
  | "keys"
  | "privacy"
  | "look";
type SetDraft = (patch: Partial<AiConfig>) => void;
type T = (zh: string, en: string) => string;

const SECTIONS: { id: Section; icon: typeof Languages; zh: string; en: string; group: 0 | 1 | 2 }[] = [
  { id: "language", icon: Languages, zh: "语言", en: "Languages", group: 0 },
  { id: "meeting", icon: Users, zh: "会议", en: "Meeting", group: 0 },
  { id: "alert", icon: BellRing, zh: "提醒", en: "Alerts", group: 0 },
  { id: "notes", icon: ListChecks, zh: "笔记", en: "Notes", group: 0 },
  { id: "screen", icon: MonitorPlay, zh: "屏幕", en: "Screen", group: 0 },
  { id: "models", icon: Cpu, zh: "模型", en: "Models", group: 1 },
  { id: "keys", icon: KeyRound, zh: "密钥与服务", en: "Keys & services", group: 1 },
  { id: "privacy", icon: ShieldCheck, zh: "隐私", en: "Privacy", group: 1 },
  { id: "look", icon: Palette, zh: "外观", en: "Appearance", group: 2 },
];
const isSection = (id: unknown): id is Section => SECTIONS.some((s) => s.id === id);

const efforts = (t: T): { value: Effort; label: string }[] => [
  { value: "none", label: t("最快", "Fastest") },
  { value: "low", label: t("低", "Low") },
  { value: "medium", label: t("中", "Medium") },
  { value: "high", label: t("高", "High") },
];

/** Section heading with one line on what it covers. */
function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid gap-1 pb-1">
      <h2 className="font-display text-[20px] leading-tight font-semibold tracking-[-0.015em]">{title}</h2>
      {children && <p className="text-[15px] leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

export function SettingsDialog() {
  const { lang, tr: t } = useTr();
  const open = useGlossStore((s) => s.settingsOpen);
  const requested = useGlossStore((s) => s.settingsSection);
  const onOpenChange = (v: boolean) => useGlossStore.setState({ settingsOpen: v, settingsSection: null });
  const config = useGlossStore((s) => s.config),
    [draft, setDraft] = useState<AiConfig | null>(config);
  const [models, setModels] = useState<ModelCatalog>({ chat: [], stt: [] });
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | string>("loading");
  const [picking, setPicking] = useState<Role | null>(null);
  const [testing, setTesting] = useState<TestKind | "">(""),
    [tested, setTested] = useState<TestKind | "">(""),
    [result, setResult] = useState(""),
    [saving, setSaving] = useState(false);
  const [section, setSection] = useState<Section>("language");
  const testAbort = useRef<AbortController | null>(null);
  const loadModels = useCallback(() => {
    setCatalogState("loading");
    api<ModelCatalog>("/api/models")
      .then((catalog) => {
        setModels(catalog);
        setCatalogState("ready");
      })
      .catch((error) => setCatalogState(error instanceof Error ? error.message : t("模型列表加载失败", "Could not load the model list")));
  }, [t]);
  useEffect(() => {
    if (open) {
      setDraft(config);
      loadModels();
      if (isSection(requested)) setSection(requested);
      else if (config && !config.available) setSection("keys");
    } else {
      testAbort.current?.abort();
      setTesting("");
      setPicking(null);
      setResult("");
    }
    // Only when the dialog opens; saving keys reloads the list itself.
  }, [open]);
  // A local server that isn't running only matters to someone who uses it.
  const usesLocal =
    !!draft &&
    (draft.privacy || (["translateModel", "qaModel", "deepModel", "screenModel", "notesModel"] as const).some((r) => draft[r].startsWith("local/")));
  const errors = useMemo(
    () =>
      [
        models.cloudError && { source: "OpenRouter", message: friendlyError(models.cloudError, t) },
        models.customError && { source: t("自定义接口", "Custom endpoint"), message: friendlyError(models.customError, t) },
        usesLocal && models.localError && { source: t("本机模型服务", "Local model server"), message: friendlyError(models.localError, t) },
        models.anthropicError && { source: "Anthropic", message: friendlyError(models.anthropicError, t) },
      ].filter(Boolean) as { source: string; message: string }[],
    [models, t, usesLocal],
  );
  if (!draft) return null;
  const set: SetDraft = (patch) => setDraft((d) => (d ? { ...d, ...patch } : d));

  async function save() {
    setSaving(true);
    try {
      const next = await api<AiConfig>("/api/config", { method: "PUT", body: JSON.stringify(draft) });
      useGlossStore.setState({ config: next, aiAvailable: next.available });
      onOpenChange(false);
      toast.success(t("设置已保存，之后的请求立即使用", "Settings saved; new requests use them right away"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
    } finally {
      setSaving(false);
    }
  }
  async function test(kind: TestKind) {
    if (!draft) return;
    const controller = new AbortController();
    testAbort.current?.abort();
    testAbort.current = controller;
    setTesting(kind);
    setTested(kind);
    setResult(t("正在连接模型…", "Connecting to the model…"));
    let content = "";
    const ttft = (ms?: number) => `${t("首字", "First token")} ${((ms || 0) / 1000).toFixed(2)}s`;
    try {
      let image: string | undefined;
      if (kind === "screen") {
        const bitmap = await bitmapFromSvg(DEMO_SLIDES[1]);
        image = await blobToBase64(await encodeJpeg(bitmap, 1568, 0.82));
        bitmap.close();
      }
      const model = { translate: draft.translateModel, qa: draft.qaModel, deep: draft.deepModel, screen: draft.screenModel }[kind];
      await streamRequest(
        "/api/model-test",
        { model, kind, image },
        (p) => {
          if (p.type === "reset") {
            content = "";
            setResult(t("输出异常，正在重新翻译…", "Odd output; translating again…"));
          }
          if (p.type === "delta") {
            content += p.delta || "";
            setResult(`${ttft(p.firstTokenMs)}\n\n${content}`);
          }
          if (p.type === "done")
            setResult(
              `${ttft(p.firstTokenMs)} · ${t("完整", "Total")} ${((p.totalMs || 0) / 1000).toFixed(2)}s${p.usage?.cost !== undefined ? ` · ${p.usage.estimated ? "≈" : ""}${formatCost(p.usage.cost)}` : ""}\n\n${content.replace(/---(REPLY|EN)---/, t("\n可以这样说：", "\nYou could say:"))}`,
            );
        },
        controller.signal,
      );
    } catch (e) {
      if (!controller.signal.aborted) setResult(e instanceof Error ? e.message : t("测试失败", "Test failed"));
    } finally {
      setTesting("");
    }
  }
  const chatNote = t(
    "价格为每百万 token 的输入 / 输出美元价。本机模型免费；「直连」走 Anthropic 官方接口；「自定义」走你配置的 OpenAI 兼容接口；其余经 OpenRouter。强制推理的模型首字更慢。",
    "Prices are USD per million input / output tokens. Local models are free; Direct uses the Anthropic API; Custom uses your OpenAI-compatible endpoint; the rest go through OpenRouter. Models that always reason are slower to start.",
  );
  const sttNote = t(
    "语音识别的计价方式因服务商而异（按音频时长或按 token），以服务商的模型页为准。",
    "Speech recognition is billed per audio minute or per token depending on the provider; see its model page.",
  );
  const picker = (role: Role, label: string, testedIds: string[], note: string, vision = false, tag?: string) => (
    <ModelPicker
      hideLabel
      tag={tag}
      label={label}
      value={draft[role]}
      onChange={(id) => set({ [role]: id })}
      options={role === "sttModel" ? models.stt : vision ? models.chat.filter((m) => m.vision) : models.chat}
      tested={testedIds}
      note={note}
      errors={errors}
      open={picking === role}
      onOpenChange={(next) => setPicking(next ? role : null)}
    />
  );
  const testButton = (kind: TestKind, label: string) => (
    <Button variant="secondary" size="sm" disabled={!!testing} onClick={() => void test(kind)}>
      {testing === kind && <LoaderCircle className="animate-spin" />}
      {label}
    </Button>
  );
  const testResult = (kind: TestKind) =>
    result && tested === kind ? (
      <div className="px-3.5 pb-3">
        <pre role="status" className="swap-in max-h-56 overflow-y-auto rounded-lg bg-bg p-3 font-sans text-[13px] leading-6 break-words whitespace-pre-wrap text-muted">
          {result}
        </pre>
      </div>
    ) : null;
  const effectiveStt = sttModelFor(draft.meetingLang, draft.sttModel);
  const groups = [t("会议", "Meeting"), t("AI 服务", "AI services"), "Gloss"];

  const content: Record<Section, ReactNode> = {
    language: (
      <>
        <Heading title={t("语言", "Languages")}>
          {t("会上说什么语言、翻成什么语言，以及哪些语言你听得懂。", "What is spoken in the meeting, what to translate into, and which languages you already follow.")}
        </Heading>
        <Group>
          <Row
            label={t("会议语言", "Meeting language")}
            hint={t("选「自动识别」会改用云端识别，每段话单独判断语言，适合几种语言混用的会议。", "Auto-detect uses cloud recognition and judges each segment separately, for meetings that mix languages.")}
          >
            <select className={cn(selectClass, "w-48")} value={draft.meetingLang} onChange={(e) => set({ meetingLang: e.target.value })}>
              {MEETING_LANGS.map((code) => (
                <option key={code} value={code}>
                  {code === "auto" ? t("自动识别", "Auto-detect") : langOption(code, lang)}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t("翻译成", "Translate into")} hint={t("也是要点和解释使用的语言。", "Also the language of notes and explanations.")}>
            <select className={cn(selectClass, "w-48")} value={draft.targetLang} onChange={(e) => set({ targetLang: e.target.value })}>
              {TARGET_LANGS.map((code) => (
                <option key={code} value={code}>
                  {langOption(code, lang)}
                </option>
              ))}
            </select>
          </Row>
        </Group>
        <Group
          title={t("听得懂的语言", "Languages you follow")}
          footer={t(
            "例如英语听得懂、法语跟不上：选英语后，英语句子只在少见词上方标一个小注释，法语照常整句翻译。每句旁边都可以点「翻译这句」。",
            "Say you follow English but not French: pick English and English lines only get small glosses over rare words, while French is translated in full. Any line can still be translated on request.",
          )}
        >
          <Row label={t("不整句翻译，只标难词", "Gloss hard words instead of translating")} stack>
            <div className="flex flex-wrap gap-1.5">
              {TARGET_LANGS.filter((code) => code !== draft.targetLang).map((code) => {
                const on = draft.understood.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set({ understood: on ? draft.understood.filter((c) => c !== code) : [...draft.understood, code] })
                    }
                    className={cn(
                      "h-8 rounded-full px-3 text-[13px] font-medium transition-colors duration-200",
                      on ? "bg-brand text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
                    )}
                  >
                    {langLabel(code, lang)}
                  </button>
                );
              })}
            </div>
          </Row>
          <Row label={t("难词标注多少", "How many words to gloss")}>
            <Segmented
              label={t("难词标注多少", "How many words to gloss")}
              value={draft.annotateLevel}
              disabled={!draft.understood.length}
              onChange={(v) => set({ annotateLevel: v })}
              options={[
                { value: "fewer", label: t("少：只标少见词", "Fewer: rare words") },
                { value: "more", label: t("多：中高级词也标", "More: advanced words too") },
              ]}
            />
          </Row>
        </Group>
        <Group title={t("语音识别", "Speech recognition")}>
          <Row
            label={t("麦克风识别方式", "Microphone recognition")}
            hint={
              isElectron
                ? t("桌面版没有浏览器语音服务，麦克风固定用云端识别。", "The desktop app has no browser speech service, so the microphone always uses cloud recognition.")
                : t("浏览器识别有临时字幕，但只支持选定的一种语言。", "Browser recognition shows interim captions but hears only the chosen language.")
            }
          >
            <select
              className={cn(selectClass, "w-48")}
              value={draft.micEngine}
              disabled={isElectron}
              onChange={(e) => set({ micEngine: e.target.value as "browser" | "cloud" })}
            >
              <option value="browser">{t("浏览器实时识别", "Browser, live")}</option>
              <option value="cloud">{t("云端识别", "Cloud")}</option>
            </select>
          </Row>
          <Row
            label={t("云端识别实际使用", "Cloud recognition uses")}
            hint={effectiveStt !== draft.sttModel ? t("所选模型听不懂这种语言，已自动替换。", "The chosen model can't hear this language, so another is used.") : undefined}
          >
            <span className="max-w-56 truncate font-mono text-[13px] text-muted">{effectiveStt}</span>
          </Row>
          <Row
            label={t("优先用浏览器本地翻译", "Prefer on-device translation")}
            hint={t("浏览器支持时更快；第一次可能要下载语言包。不支持时自动改用云端模型。", "Faster where the browser supports it; the first use may download a language pack. Falls back to the cloud model otherwise.")}
          >
            <Switch
              checked={draft.localTranslate}
              aria-label={t("优先用浏览器本地翻译", "Prefer on-device translation")}
              onCheckedChange={(checked) => {
                set({ localTranslate: checked });
                if (checked && draft.meetingLang !== "auto")
                  void warmOnDeviceTranslator(draft.meetingLang, draft.targetLang).then((ready) =>
                    toast.message(
                      ready
                        ? t("浏览器本地翻译已就绪", "On-device translation is ready")
                        : t("本地翻译暂不可用，会自动用云端模型", "On-device translation isn't available; the cloud model is used"),
                    ),
                  );
              }}
            />
          </Row>
        </Group>
        <InterpreterSettings targetLang={draft.targetLang} />
      </>
    ),
    meeting: (
      <>
        <Heading title={t("会议", "Meeting")}>
          {t("场景决定回复的语气和是否自动作答；背景会交给回答和会后整理。", "The scene sets the tone of replies and whether questions are answered on their own; the background goes to answers and minutes.")}
        </Heading>
        <Group>
          <Row label={t("会议场景", "Scene")} hint={sceneHint(draft.scene, lang)}>
            <select className={cn(selectClass, "w-44")} value={draft.scene} onChange={(e) => set({ scene: e.target.value })}>
              {SCENE_IDS.map((id) => (
                <option key={id} value={id}>
                  {sceneLabel(id, lang)}
                </option>
              ))}
            </select>
          </Row>
          <Row
            stack
            label={t("会议背景（可选）", "Background (optional)")}
            hint={t("你的角色、对方是谁、想达成什么。", "Your role, who the others are, what you want out of it.")}
          >
            <Textarea
              value={draft.sceneNote}
              maxLength={1500}
              rows={3}
              className="min-h-20"
              onChange={(e) => set({ sceneNote: e.target.value })}
              placeholder={t(
                "例如：我代表 Northline 和 Acme 谈 200 席位的企业版报价，底线是 19 万美元/年。",
                "e.g. I represent Northline, negotiating a 200-seat enterprise deal with Acme; our floor is $190k a year.",
              )}
            />
          </Row>
        </Group>
        <Group
          title={t("说话人", "Speakers")}
          footer={t(
            "按声纹在本机把电脑声音里的不同声音标成 A、B、C…，点名字可以改名、合并或改正；有人自我介绍时会自动起名。只对云端识别的声音有效，太短的句子不判断。",
            "Voices in the computer audio are told apart on this computer by voiceprint and labeled A, B, C…; click a name to rename, merge or correct it. Self-introductions name a voice automatically. Works on cloud-recognized audio; very short lines are skipped.",
          )}
        >
          <Row label={t("区分对方的不同说话人", "Tell their voices apart")}>
            <Switch checked={draft.diarize} onCheckedChange={(on) => set({ diarize: on })} aria-label={t("区分对方的不同说话人", "Tell their voices apart")} />
          </Row>
          <Row
            label={t("区分程度", "Separation")}
            hint={t("一个人被分成两个声音：选「少分」；两个人被当成一个：选「多分」。", "One person split into two voices: choose Fewer. Two people merged into one: choose More.")}
          >
            <Segmented
              label={t("区分程度", "Separation")}
              value={draft.separation}
              disabled={!draft.diarize}
              onChange={(v) => set({ separation: v })}
              options={[
                { value: "fewer", label: t("少分", "Fewer") },
                { value: "normal", label: t("标准", "Normal") },
                { value: "more", label: t("多分", "More") },
              ]}
            />
          </Row>
        </Group>
      </>
    ),
    alert: (
      <>
        <Heading title={t("提醒", "Alerts")}>
          {t("有人叫你或问你看法时，提醒你并给出最近 45 秒的回顾和一句可以说的回复。", "When someone says your name or asks your view, you get an alert with a recap of the last 45 seconds and a reply you can say.")}
        </Heading>
        <AlertSettings draft={draft} set={set} />
      </>
    ),
    notes: (
      <>
        <Heading title={t("笔记", "Notes")}>
          {t("会上的滚动小结、会后整理和术语表，都用笔记模型或深度模型在后台完成。", "Running notes, minutes and the glossary are written in the background by the notes or deep model.")}
        </Heading>
        <Group>
          <Row
            label={t("滚动小结", "Running notes")}
            hint={t("每隔几分钟、以及幻灯片翻页时，把刚才的讨论写成两三条要点插进转写。较早的内容在回答时用小结代替原文，更快也更省。", "Every few minutes and at slide changes, the discussion is summed up in two or three points in the transcript. Older parts are then sent as notes instead of verbatim, which is faster and cheaper.")}
          >
            <Switch checked={draft.checkpoints} onCheckedChange={(on) => set({ checkpoints: on })} aria-label={t("滚动小结", "Running notes")} />
          </Row>
          <Row label={t("多久一次", "How often")} hint={t("至少说了四句话才会小结；只有寒暄时跳过。", "Needs at least four lines; small talk is skipped.")}>
            <Segmented
              label={t("小结间隔", "Note interval")}
              value={String(draft.checkpointMinutes)}
              disabled={!draft.checkpoints}
              onChange={(v) => set({ checkpointMinutes: Number(v) as AiConfig["checkpointMinutes"] })}
              options={[1, 2, 3, 5].map((m) => ({ value: String(m), label: t(`${m} 分钟`, `${m} min`) }))}
            />
          </Row>
          <Row
            label={t("会后自动整理", "Minutes after the meeting")}
            hint={t(
              `停止聆听后，用深度模型（${draft.deepModel}）整理概要、决定、行动项和一封双语跟进邮件。会议至少 2 分钟、8 句话才会自动整理；随时可以在顶栏「会后整理」里手动生成。`,
              `When listening stops, the deep model (${draft.deepModel}) writes a summary, decisions, action items and a bilingual follow-up email. Needs at least 2 minutes and 8 lines; you can always make them from Minutes in the toolbar.`,
            )}
          >
            <Switch checked={draft.autoMinutes} onCheckedChange={(on) => set({ autoMinutes: on })} aria-label={t("会后自动整理", "Minutes after the meeting")} />
          </Row>
          <Row
            label={t("加入资料后自动提取术语", "Build the glossary from new documents")}
            hint={t("每份资料一次请求，通常不到 $0.01。", "One request per document, usually under $0.01.")}
          >
            <Switch checked={draft.autoGlossary} onCheckedChange={(on) => set({ autoGlossary: on })} aria-label={t("加入资料后自动提取术语", "Build the glossary from new documents")} />
          </Row>
        </Group>
      </>
    ),
    screen: (
      <>
        <Heading title={t("屏幕", "Screen")}>
          {t("共享的画面怎么读、多敏感，以及怎么共享最合适。", "How shared screens are read, how sensitive the change detection is, and how best to share.")}
        </Heading>
        <ScreenModeField draft={draft} set={set} />
        <Group>
          <Row label={t("变化灵敏度", "Change sensitivity")} hint={t("高：新增一行字也会识别；低：只在整页切换时识别，更省钱。", "High: a new line of text triggers a read. Low: only whole-page changes, cheaper.")}>
            <Segmented
              label={t("变化灵敏度", "Change sensitivity")}
              value={draft.screenSensitivity}
              onChange={(v) => set({ screenSensitivity: v })}
              options={[
                { value: "high", label: t("高", "High") },
                { value: "normal", label: t("标准", "Normal") },
                { value: "low", label: t("低", "Low") },
              ]}
            />
          </Row>
          <Row label={t("只读画面的一部分", "Read only part of the screen")} hint={t("例如只看幻灯片，不看聊天栏和摄像头。需要先共享屏幕。", "For example just the slides, not the chat or cameras. Share a screen first.")}>
            <Button
              variant="secondary"
              size="sm"
              disabled={useGlossStore.getState().screenState !== "on"}
              onClick={() => useGlossStore.setState({ cropOpen: true, settingsOpen: false })}
            >
              {t("框选区域", "Choose area")}
            </Button>
          </Row>
        </Group>
        <Group title={t("怎么共享最合适", "How to share")}>
          <div className="grid gap-2 px-3.5 py-3 text-[13px] leading-relaxed text-muted">
            <p>{t("只需要画面：共享会议软件的窗口，或网页会议的标签页。Gloss 自己不会被拍进去。", "Picture only: share the meeting app's window or the web meeting's tab. Gloss itself stays out of the picture.")}</p>
            <p>{t("还要电脑声音：Windows 上要选「整个屏幕」才能带系统音频。这时 Gloss 的窗口也在画面里，建议用悬浮窗，或框选只看幻灯片的区域。", "With computer audio: on Windows only Entire Screen carries system audio, so Gloss is in the picture too. Use the floating window, or choose just the slide area.")}</p>
            <p>{t("画面停稳约 1 秒后识别；连续变化的视频和摄像头画面会被忽略，只有 Gloss 自己的界面时会自动跳过。", "A screen is read after it holds still for about a second; video and camera feeds are ignored, and a screen showing only Gloss is skipped.")}</p>
            <p className="flex items-start gap-1.5 text-fg/80">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              {isElectron
                ? t("桌面版的所有窗口都对屏幕共享隐藏：别人看不到，Gloss 读屏时也不会读到自己。共享单个窗口时也能收录电脑声音。", "Every desktop-app window is hidden from screen sharing: others can't see it and Gloss never reads itself. A single shared window carries computer audio too.")
                : t("网页版的悬浮窗会出现在整屏共享里；桌面版可以对共享隐藏。", "In the browser, the floating window shows up in an entire-screen share; the desktop app can hide it.")}
            </p>
          </div>
        </Group>
      </>
    ),
    models: (
      <>
        <Heading title={t("模型", "Models")}>
          {t("每类任务用哪个模型。「测试」会发起一次真实请求，显示首字时间和费用。", "Which model does each job. Test sends one real request and shows the time to first token and the cost.")}
        </Heading>
        {(config?.privacy || draft.privacy) && (
          <Callout tone="ok">
            <ShieldCheck />
            <span>
              {t("本地隐私模式已开启：云端模型已停用，翻译、问答、读屏和笔记都使用本机模型", "Privacy mode is on: cloud models are off and every job uses the local model")}{" "}
              <span className="font-mono">{draft.localModel ? modelName({ id: draft.localModel, name: draft.localModel }) : t("（还没选）", "(none chosen)")}</span>
              {config?.privacy ? t("。", ".") : t("（保存后生效）。", " (after you save).")}
              <button type="button" className="ml-1 font-medium underline underline-offset-2" onClick={() => setSection("privacy")}>
                {t("去隐私设置", "Privacy settings")}
              </button>
            </span>
          </Callout>
        )}
        {catalogState === "loading" ? (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t("正在加载模型列表…", "Loading the model list…")}
          </p>
        ) : catalogState !== "ready" ? (
          <Callout tone="warn">
            <AlertCircle />
            <span className="min-w-0 flex-1">
              {t(`模型列表加载失败：${catalogState}。仍可在搜索框里直接输入完整的模型 ID。`, `Couldn't load the model list: ${catalogState}. You can still type a full model ID in the search box.`)}
            </span>
            <Button size="xs" variant="ghost" className="-my-1" onClick={loadModels}>
              <RotateCcw />
              {t("重试", "Retry")}
            </Button>
          </Callout>
        ) : errors.length ? (
          <Callout tone="warn">
            <AlertCircle />
            <span className="grid gap-0.5">
              {errors.map((e) => (
                <span key={e.source}>
                  <span className="font-medium">{e.source}</span>
                  {t("：", ": ")}
                  {e.message}
                </span>
              ))}
            </span>
          </Callout>
        ) : null}
        <Group title={t("翻译", "Translation")}>
          <Row stack label={t("翻译模型", "Translation model")}>
            {picker("translateModel", t("翻译模型", "Translation model"), TESTED_CHAT, chatNote)}
          </Row>
          <Row label={t("用一句会议原文试一下", "Try it with one meeting line")}>{testButton("translate", t("测试", "Test"))}</Row>
          {testResult("translate")}
        </Group>
        <Group title={t("回答", "Answers")} footer={t("自动作答和普通提问都用它。", "Used for automatic answers and your questions.")}>
          <Row stack label={t("问答模型", "Answer model")}>
            {picker("qaModel", t("问答模型", "Answer model"), TESTED_CHAT, chatNote)}
          </Row>
          <Row label={t("思考强度", "Reasoning effort")}>
            <Segmented size="sm" label={t("问答思考强度", "Answer reasoning effort")} value={draft.qaEffort} onChange={(v) => set({ qaEffort: v })} options={efforts(t)} />
            {testButton("qa", t("测试", "Test"))}
          </Row>
          {testResult("qa")}
        </Group>
        <Group title={t("深度思考", "Deep answers")} footer={t("提问框打开「深度」时，以及会后整理使用。", "Used when Deep is on in the question box, and for minutes.")}>
          <Row stack label={t("深度模型", "Deep model")}>
            {picker("deepModel", t("深度模型", "Deep model"), DEEP_SUGGESTED, chatNote, false, t("推荐", "Suggested"))}
          </Row>
          <Row label={t("思考强度", "Reasoning effort")}>
            <Segmented size="sm" label={t("深度思考强度", "Deep reasoning effort")} value={draft.deepEffort} onChange={(v) => set({ deepEffort: v })} options={efforts(t)} />
            {testButton("deep", t("测试", "Test"))}
          </Row>
          {testResult("deep")}
        </Group>
        <Group title={t("读屏", "Screen reading")} footer={t("需要能看图的模型。", "Needs a model that can see images.")}>
          <Row stack label={t("画面识别模型", "Screen model")}>
            {picker("screenModel", t("画面识别模型", "Screen model"), SCREEN_SUGGESTED, chatNote, true, t("推荐", "Suggested"))}
          </Row>
          <Row label={t("用示例幻灯片试一下", "Try it with a sample slide")}>{testButton("screen", t("测试", "Test"))}</Row>
          {testResult("screen")}
        </Group>
        <Group title={t("笔记", "Notes")} footer={t("术语表、滚动小结等后台整理。", "Glossary, running notes and other background work.")}>
          <Row stack label={t("笔记模型", "Notes model")}>
            {picker("notesModel", t("笔记模型", "Notes model"), TESTED_CHAT, chatNote)}
          </Row>
        </Group>
        <Group title={t("语音识别", "Speech recognition")} footer={t("电脑声音和云端麦克风识别使用。", "Used for computer audio and cloud microphone recognition.")}>
          <Row stack label={t("语音识别模型", "Speech model")}>
            {picker("sttModel", t("语音识别模型", "Speech model"), TESTED_STT, sttNote)}
          </Row>
        </Group>
      </>
    ),
    keys: (
      <>
        <Heading title={t("密钥与服务", "Keys & services")}>
          {t("Gloss 通过这些服务调用模型。至少配置一个，或在「隐私」里改用本机模型。", "Gloss reaches models through these services. Set up at least one, or use local models under Privacy.")}
        </Heading>
        <Keys draft={draft} set={set} catalog={models} catalogReady={catalogState === "ready"} onSaved={loadModels} />
      </>
    ),
    privacy: (
      <>
        <Heading title={t("隐私", "Privacy")}>
          {t("打开本地隐私模式后，语音、模型和读屏都留在这台电脑上。", "With privacy mode on, speech, models and screen reading stay on this computer.")}
        </Heading>
        <PrivacySettings draft={draft} set={set} />
      </>
    ),
    look: (
      <>
        <Heading title={t("外观", "Appearance")}>{t("这些设置立即生效，只保存在这个浏览器里。", "These apply right away and are kept in this browser only.")}</Heading>
        <Appearance />
      </>
    ),
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="h-[min(760px,calc(100dvh-2rem))] max-w-[920px] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:grid-cols-[208px_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)_auto]"
        onEscapeKeyDown={(e) => {
          // Esc closes an open model list before the whole dialog.
          if (picking) {
            e.preventDefault();
            setPicking(null);
          }
        }}
      >
        <aside className="flex gap-1 overflow-x-auto border-b border-line bg-bg px-3 py-2 [scrollbar-width:none] sm:row-span-2 sm:block sm:overflow-y-auto sm:border-r sm:border-b-0 sm:px-3 sm:pt-5 sm:pb-3">
          <DialogTitle className="hidden px-2.5 pb-3 text-[15px] sm:block">{t("设置", "Settings")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("语言、会议、提醒、笔记、屏幕、模型、密钥、隐私和外观。", "Languages, meeting, alerts, notes, screen, models, keys, privacy and appearance.")}
          </DialogDescription>
          {[0, 1, 2].map((g) => (
            <div key={g} className="flex gap-1 sm:mb-3 sm:grid sm:gap-0.5">
              <p className="hidden px-2.5 pb-1 text-[12px] font-semibold text-faint sm:block">{groups[g]}</p>
              {SECTIONS.filter((s) => s.group === g).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={section === s.id ? "page" : undefined}
                  onClick={() => {
                    setSection(s.id);
                    setPicking(null);
                  }}
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-[15px] whitespace-nowrap transition-colors duration-150",
                    section === s.id ? "bg-brand text-brand-fg" : "text-fg hover:bg-surface-2",
                  )}
                >
                  <s.icon className={cn("size-4", section === s.id ? "text-brand-fg" : "text-muted")} />
                  {lang === "en" ? s.en : s.zh}
                  {s.id === "keys" && config && !config.available && (
                    <span className="ml-auto size-1.5 rounded-full bg-warn" aria-label={t("需要配置", "Needs setup")} />
                  )}
                </button>
              ))}
            </div>
          ))}
        </aside>
        <div className="min-h-0 overflow-y-auto">
          <div key={section} className="swap-in mx-auto grid max-w-[640px] gap-5 px-5 py-6 sm:px-8 sm:pt-7">
            {content[section]}
          </div>
        </div>
        <footer className="flex items-center gap-2 border-t border-line bg-elevated px-5 py-3 sm:col-start-2">
          <p className="hidden min-w-0 flex-1 truncate text-[13px] text-faint md:block">
            {section === "look"
              ? t("外观已经生效；其余改动点「保存」后生效。", "Appearance has applied; other changes take effect when you save.")
              : t("改动点「保存」后生效，密钥和接口地址在各自的分组里保存。", "Changes apply when you save; keys and endpoints are saved in their own groups.")}
          </p>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              variant="brand"
              size="sm"
              disabled={saving || !draft.translateModel.trim() || !draft.qaModel.trim()}
              onClick={() => void save()}
            >
              {saving && <LoaderCircle className="animate-spin" />}
              {t("保存", "Save")}
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/** Network errors in words a person can act on. */
function friendlyError(message: string, t: T) {
  if (/fetch failed|ECONNREFUSED|ENOTFOUND/i.test(message)) return t("连接不上", "Can't connect");
  if (/timeout|timed out|aborted due to timeout/i.test(message)) return t("连接超时", "Timed out");
  return message;
}

/** "Français · 法语", or just "English" where both names are the same. */
function langOption(code: string, lang: UiLang) {
  const native = LANGUAGES[code]?.native ?? code;
  const label = langLabel(code, lang);
  return native === label ? native : `${native} · ${label}`;
}

type LocalStatus = { baseUrl: string; reachable: boolean; models: { id: string; vision?: boolean }[]; error?: string };

/** Privacy mode: the local model server, the local speech model, what stays local. */
function PrivacySettings({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const stt = useLocalStt();
  async function check() {
    setChecking(true);
    try {
      await saveConfig({ localBaseUrl: draft.localBaseUrl });
      setStatus(await api<LocalStatus>("/api/local"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("检测失败", "Check failed"));
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    void api<LocalStatus>("/api/local").then(setStatus).catch(() => {});
  }, []);
  const models = status?.models ?? [];
  const local = (id: string) => id.replace(/^local\//, "");
  return (
    <>
      <Group>
        <Row
          label={t("本地隐私模式", "Privacy mode")}
          hint={t(
            "打开后什么都不发到云端：语音在浏览器里用 Whisper 识别，翻译、回答、小结和会后整理都交给本机模型（Ollama、LM Studio 等），屏幕只用系统自带的文字识别，资料只用关键词或本机向量检索。效果和速度取决于你的电脑和所选的模型。",
            "Nothing goes to the cloud: speech is recognized in the browser with Whisper; translation, answers, notes and minutes use a local model (Ollama, LM Studio…); screens use the system's own text recognition; documents use keyword or local vector search. Quality and speed depend on your computer and model.",
          )}
        >
          <Switch checked={draft.privacy} onCheckedChange={(on) => set({ privacy: on })} aria-label={t("本地隐私模式", "Privacy mode")} />
        </Row>
      </Group>
      {draft.privacy && !draft.localModel && (
        <Callout tone="warn">
          <AlertCircle />
          {t("还没有选本机模型：翻译和回答会失败，屏幕只能显示识别出的文字。先启动本机模型服务，再在下面选一个模型。", "No local model chosen yet: translations and answers will fail, and screens only show their recognized text. Start the local model server, then pick a model below.")}
        </Callout>
      )}
      <Group
        title={t("本机模型服务", "Local model server")}
        footer={t("Ollama 默认 http://127.0.0.1:11434/v1，LM Studio 默认 http://127.0.0.1:1234/v1。只接受本机或局域网地址。", "Ollama listens on http://127.0.0.1:11434/v1 and LM Studio on http://127.0.0.1:1234/v1 by default. Only local or LAN addresses are accepted.")}
      >
        <Row stack label={t("服务地址（OpenAI 兼容接口）", "Address (OpenAI-compatible)")}>
          <div className="flex gap-2">
            <Input value={draft.localBaseUrl} onChange={(e) => set({ localBaseUrl: e.target.value })} spellCheck={false} />
            <Button variant="secondary" size="sm" className="h-9" disabled={checking} onClick={() => void check()}>
              {checking && <LoaderCircle className="animate-spin" />}
              {t("检测", "Check")}
            </Button>
          </div>
          {status && (
            <p className={cn("mt-1.5 text-[13px]", status.reachable ? "text-live" : "text-warn")}>
              {status.reachable
                ? t(`已连接，有 ${models.length} 个模型`, `Connected, ${models.length} model${models.length === 1 ? "" : "s"}`)
                : t(
                    `连接不上 ${status.baseUrl}${status.error ? `（${status.error}）` : ""}。请先启动 Ollama 或 LM Studio。`,
                    `Can't reach ${status.baseUrl}${status.error ? ` (${status.error})` : ""}. Start Ollama or LM Studio first.`,
                  )}
            </p>
          )}
        </Row>
        <Row
          label={t("本机模型", "Local model")}
          hint={t("所有任务都用它。建议 7B–14B 的指令模型，如 qwen3:8b、gemma3:12b；能看图的模型也会用来读图表。", "Used for every job. A 7B–14B instruct model works well, e.g. qwen3:8b or gemma3:12b; a vision model also reads charts.")}
        >
          <select className={cn(selectClass, "w-52")} value={draft.localModel} onChange={(e) => set({ localModel: e.target.value })}>
            <option value="">{models.length ? t("请选择", "Choose…") : t("（先检测服务）", "(check the server first)")}</option>
            {draft.localModel && !models.some((m) => m.id === draft.localModel) && (
              <option value={draft.localModel}>
                {local(draft.localModel)} {t("（未检测到）", "(not found)")}
              </option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {local(m.id)}
                {m.vision ? t(" · 能看图", " · vision") : ""}
              </option>
            ))}
          </select>
        </Row>
        <Row
          stack
          label={t("本机向量模型（可选）", "Local embedding model (optional)")}
          hint={t("隐私模式下给资料做语义检索，例如 nomic-embed-text、bge-m3（需先在 Ollama 里拉取）。留空则只用关键词检索。", "Gives documents semantic search in privacy mode, e.g. nomic-embed-text or bge-m3 (pull it in Ollama first). Empty: keyword search only.")}
        >
          <Input
            list="gloss-local-models"
            value={draft.localEmbedModel}
            placeholder="nomic-embed-text"
            spellCheck={false}
            onChange={(e) => set({ localEmbedModel: e.target.value.trim() })}
          />
          <datalist id="gloss-local-models">
            {models.map((m) => (
              <option key={m.id} value={local(m.id)} />
            ))}
          </datalist>
        </Row>
      </Group>
      <Group
        title={t("本机语音识别（Whisper）", "On-device speech (Whisper)")}
        footer={t("第一次使用时下载并缓存在浏览器里，之后断网也能用。有独立显卡时用 WebGPU，否则用 CPU。", "Downloaded on first use and cached in the browser, so it works offline afterwards. Uses WebGPU with a graphics card, otherwise the CPU.")}
      >
        <Row stack label={t("模型", "Model")}>
          <div className="flex flex-wrap gap-2">
            <select className={cn(selectClass, "h-9 min-w-0 flex-1")} value={draft.localStt} onChange={(e) => set({ localStt: e.target.value })}>
              {LOCAL_STT_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {t(m.label, m.labelEn)}
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              size="sm"
              className="h-9"
              disabled={stt.status === "loading"}
              onClick={() => void loadLocalStt(draft.localStt, draft.hfMirror).catch((e) => toast.error(e.message))}
            >
              {stt.status === "loading" && <LoaderCircle className="animate-spin" />}
              {stt.status === "ready" && stt.model === draft.localStt ? t("已就绪", "Ready") : t("下载并加载", "Download and load")}
            </Button>
          </div>
          {stt.status === "loading" && (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${stt.progress}%` }} />
            </div>
          )}
          {stt.status === "ready" && stt.model === draft.localStt && (
            <p className="mt-1.5 text-[13px] text-live">
              {t("已加载", "Loaded")} · {stt.device === "webgpu" ? t("WebGPU（显卡）", "WebGPU (graphics card)") : "CPU"}
            </p>
          )}
          {stt.status === "error" && <p className="mt-1.5 text-[13px] text-danger">{stt.error}</p>}
        </Row>
        <Row
          stack
          label={t("Hugging Face 镜像（可选）", "Hugging Face mirror (optional)")}
          hint={t("在中国大陆下载 Whisper 模型很慢时，填镜像地址。留空用官方 huggingface.co。", "If downloading Whisper is slow (e.g. in mainland China), use a mirror. Empty: the official huggingface.co.")}
        >
          <div className="flex gap-2">
            <Input value={draft.hfMirror} placeholder="https://huggingface.co" spellCheck={false} onChange={(e) => set({ hfMirror: e.target.value.trim() })} />
            <Button
              variant="secondary"
              size="sm"
              className="h-9 shrink-0"
              disabled={draft.hfMirror === HF_MIRROR}
              onClick={() => set({ hfMirror: HF_MIRROR })}
            >
              {t("用 hf-mirror.com", "Use hf-mirror.com")}
            </Button>
          </div>
        </Row>
      </Group>
    </>
  );
}

/** Headphone interpretation: voice, speed, whose sentences. Kept in this browser. */
function InterpreterSettings({ targetLang }: { targetLang: string }) {
  const { lang, tr: t } = useTr();
  const prefs = useInterpreter();
  const [voices, setVoices] = useState(() => voicesFor(targetLang));
  useEffect(() => {
    if (!speechSupported) return;
    const load = () => setVoices(voicesFor(targetLang));
    load();
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, [targetLang]);
  if (!speechSupported) return null;
  return (
    <Group
      title={t("同传朗读", "Spoken translation")}
      footer={t(
        "对方每句话翻译完就用系统语音读出来；跟不上时跳过较早的句子。转写栏的耳机按钮可以随时开关。请戴耳机，外放会被会议收进去（Gloss 会忽略收回来的自己的声音）。这些设置只保存在这个浏览器里。",
        "Each of their lines is read aloud with a system voice once translated; older lines are skipped if it falls behind. The headphones button in the transcript toggles it. Wear headphones, or the meeting will hear it (Gloss ignores its own voice coming back). Kept in this browser only.",
      )}
    >
      <Row label={t("在耳机里读出对方的译文", "Read their translations aloud")}>
        <Switch checked={prefs.on} onCheckedChange={(on) => prefs.set({ on })} aria-label={t("同传朗读", "Spoken translation")} />
      </Row>
      <Row
        label={t(`声音（${langLabel(targetLang, lang)}）`, `Voice (${langLabel(targetLang, lang)})`)}
        hint={
          !voices.length
            ? t(`这台电脑没有${langLabel(targetLang, lang)}语音，可以在系统的语音设置里添加。`, `This computer has no ${langLabel(targetLang, lang)} voice; add one in the system's speech settings.`)
            : undefined
        }
      >
        <select className={cn(selectClass, "w-48")} value={prefs.voice} onChange={(e) => prefs.set({ voice: e.target.value })}>
          <option value="">{t("自动选择", "Automatic")}</option>
          {voices.map((v) => (
            <option key={v.voiceURI} value={v.voiceURI}>
              {v.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t("语速", "Speed")}>
        <Segmented
          size="sm"
          label={t("语速", "Speed")}
          value={String(prefs.rate)}
          onChange={(v) => prefs.set({ rate: Number(v) })}
          options={[0.9, 1, 1.1, 1.25, 1.4].map((r) => ({ value: String(r), label: `${r}×` }))}
        />
      </Row>
      <Row label={t("只读对方的话", "Only their lines")} hint={t("不读你自己说的。", "Not what you say.")}>
        <Switch checked={prefs.onlyThem} onCheckedChange={(on) => prefs.set({ onlyThem: on })} aria-label={t("只读对方的话", "Only their lines")} />
      </Row>
      <Row label={t("试听", "Preview")}>
        <Button size="sm" variant="secondary" onClick={() => interpreter.say(VOICE_SAMPLE[targetLang] ?? VOICE_SAMPLE.en, targetLang)}>
          <Volume2 />
          {t("播放一句", "Play a line")}
        </Button>
      </Row>
    </Group>
  );
}

type OcrInfo = { supported: boolean; languages: string[]; platform: string };
const PLATFORM: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

/** How screens are read; on-device OCR exists only on Windows. */
function ScreenModeField({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [ocr, setOcr] = useState<OcrInfo | null>(null);
  useEffect(() => {
    void api<OcrInfo>("/api/ocr")
      .then((info) => setOcr({ supported: !!info.supported, languages: info.languages ?? [], platform: info.platform ?? "" }))
      .catch(() => setOcr({ supported: false, languages: [], platform: "" }));
  }, []);
  const unsupported = ocr !== null && !ocr.supported;
  const platform = ocr ? (PLATFORM[ocr.platform] ?? ocr.platform) : "";
  return (
    <Group
      title={t("怎么读屏幕", "How screens are read")}
      footer={
        unsupported
          ? undefined
          : t(
              "智能：先在本机识别文字，只把文字发给画面模型（更快、更省）；遇到图表、图片或字很少的画面才发截图。只在本机：不发送任何内容，标题和要点直接取自识别出的文字。",
              "Smart: text is read on this computer first and only the text goes to the screen model (faster, cheaper); charts, pictures and sparse screens send the screenshot. On device only: nothing is sent; the title and points come straight from the recognized text.",
            )
      }
    >
      <Row stack label={t("方式", "Method")}>
        <Segmented
          stretch
          label={t("怎么读屏幕", "How screens are read")}
          value={draft.screenMode}
          onChange={(v) => set({ screenMode: v })}
          options={[
            { value: "smart", label: t("智能（推荐）", "Smart (recommended)") },
            { value: "image", label: t("总是发截图", "Always screenshot") },
            {
              value: "local",
              label: t("只在本机", "On device only"),
              disabled: unsupported,
              title: unsupported ? t("本机文字识别只支持 Windows", "On-device text recognition is Windows-only") : undefined,
            },
          ]}
        />
      </Row>
      <div className="px-3.5 pb-3">
        {ocr === null ? (
          <p className="flex items-center gap-1.5 text-[13px] text-faint">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t("正在检查本机文字识别…", "Checking on-device text recognition…")}
          </p>
        ) : unsupported ? (
          <Callout tone="info">
            <Info />
            <span>
              {t(
                `系统自带的文字识别（OCR）只支持 Windows${platform ? `，当前是 ${platform}` : ""}。「只在本机」不可用；「智能」会自动改为把截图发给能看图的画面模型来理解。`,
                `The system's own text recognition (OCR) is Windows-only${platform ? `; this is ${platform}` : ""}. On device only is unavailable, and Smart sends the screenshot to the vision-capable screen model instead.`,
              )}
              {draft.screenMode === "local" && (
                <button type="button" className="ml-1 font-medium underline underline-offset-2" onClick={() => set({ screenMode: "smart" })}>
                  {t("改用智能", "Switch to Smart")}
                </button>
              )}
            </span>
          </Callout>
        ) : ocr.languages.length ? (
          <p className="text-[13px] leading-5 text-live">
            {t(
              `本机文字识别可用：${ocr.languages.join("、")}。缺少的语言可在 Windows 设置 → 时间和语言 → 语言里添加（勾选“光学字符识别”）。`,
              `On-device text recognition is ready: ${ocr.languages.join(", ")}. Add languages in Windows Settings → Time & language → Language (tick Optical character recognition).`,
            )}
          </p>
        ) : (
          <p className="text-[13px] leading-5 text-warn">
            {t("本机文字识别不可用（需要 Windows 10/11 和已安装的 OCR 语言），「智能」会改为发截图。", "On-device text recognition isn't available (it needs Windows 10/11 with an OCR language installed); Smart sends screenshots instead.")}
          </p>
        )}
      </div>
    </Group>
  );
}

const NAME_SPLIT = /[,，、;；\n]+/;

function AlertSettings({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [names, setNames] = useState(() => draft.myNames.join(", "));
  return (
    <>
      <Group>
        <Row
          stack
          label={t("同事怎么称呼你", "What colleagues call you")}
          hint={t("可以写多个，用逗号隔开：英文名、中文名、昵称，以及识别常写错的样子。", "Several, separated by commas: your English name, other names, nicknames, and how recognition tends to misspell them.")}
        >
          <Input
            value={names}
            placeholder={t("例如：Kevin, Kaiyuan, 开元", "e.g. Kevin, Kaiyuan")}
            onChange={(e) => {
              setNames(e.target.value);
              set({ myNames: e.target.value.split(NAME_SPLIT).map((n) => n.trim()).filter(Boolean) });
            }}
          />
        </Row>
        <Row
          label={t("被点名时提醒", "Alert me when addressed")}
          hint={t("悬浮窗闪一下并切到回答页。桌面版还会闪任务栏，悬浮窗没开时自动弹出（不抢焦点）。", "The floating window flashes and shows the answer. The desktop app also flashes the taskbar and opens the floating window without taking focus.")}
        >
          <Switch checked={draft.alertOn} onCheckedChange={(on) => set({ alertOn: on })} aria-label={t("被点名时提醒", "Alert me when addressed")} />
        </Row>
        <Row label={t("什么时候算点到你", "What counts")} hint={t("只用麦克风时，屋里所有人的话混在一起，所以只认名字。", "With the microphone only, everyone in the room is mixed together, so only names count.")}>
          <Segmented
            size="sm"
            label={t("提醒范围", "Alert scope")}
            value={draft.alertScope}
            disabled={!draft.alertOn}
            onChange={(v) => set({ alertScope: v })}
            options={[
              { value: "view", label: t("叫名字或问你看法", "Name or your view") },
              { value: "name", label: t("只在叫名字时", "Name only") },
            ]}
          />
        </Row>
        <Row label={t("提醒时轻响一声", "Play a sound")} hint={t("建议戴耳机时再打开，免得被会议收进去。", "Best with headphones, so the meeting doesn't hear it.")}>
          <Switch checked={draft.alertSound} disabled={!draft.alertOn} onCheckedChange={(on) => set({ alertSound: on })} aria-label={t("提醒声音", "Alert sound")} />
        </Row>
        <Row label={t("看看提醒的样子", "See what an alert looks like")}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (draft.alertSound) chime();
              flashTitle(t("有人叫你（预览）", "Someone said your name (preview)"));
              useGlossStore.setState({ alert: { at: Date.now(), answerId: "preview" } });
            }}
          >
            <BellRing />
            {t("预览", "Preview")}
          </Button>
        </Row>
      </Group>
    </>
  );
}

function Appearance() {
  const { tr: t } = useTr();
  const theme = useAppearance((s) => s.theme),
    uiLang = useAppearance((s) => s.uiLang),
    scale = useAppearance((s) => s.captionScale),
    display = useAppearance((s) => s.display),
    screensColumn = useAppearance((s) => s.screensColumn),
    set = useAppearance((s) => s.set);
  return (
    <>
      <Group>
        <Row label={t("界面语言", "Interface language")} hint={t("跟随系统：系统语言是中文时用中文，否则用英文。", "System: Chinese when the system language is Chinese, otherwise English.")}>
          <Segmented<UiLangPref>
            label={t("界面语言", "Interface language")}
            value={uiLang}
            onChange={(v) => set({ uiLang: v })}
            options={[
              { value: "auto", label: t("跟随系统", "System") },
              { value: "zh", label: "中文" },
              { value: "en", label: "English" },
            ]}
          />
        </Row>
        <Row label={t("外观", "Appearance")}>
          <Segmented<ThemePref>
            label={t("外观", "Appearance")}
            value={theme}
            onChange={(v) => set({ theme: v })}
            options={[
              { value: "system", label: t("跟随系统", "System") },
              { value: "light", label: t("浅色", "Light") },
              { value: "dark", label: t("深色", "Dark") },
            ]}
          />
        </Row>
      </Group>
      <Group title={t("转写", "Transcript")}>
        <Row label={t("字幕字号", "Caption size")}>
          <Segmented
            size="sm"
            label={t("字幕字号", "Caption size")}
            value={String(scale)}
            onChange={(v) => set({ captionScale: Number(v) })}
            options={CAPTION_SCALES.map((s, i) => ({
              value: String(s),
              label: [t("小", "S"), t("标准", "M"), t("大", "L"), t("更大", "XL"), t("特大", "XXL")][i],
            }))}
          />
        </Row>
        <Row label={t("显示", "Show")}>
          <Segmented
            size="sm"
            label={t("转写显示", "Transcript shows")}
            value={display}
            onChange={(v) => set({ display: v })}
            options={[
              { value: "both", label: t("原文 + 译文", "Both") },
              { value: "target", label: t("只看译文", "Translation") },
              { value: "source", label: t("只看原文", "Original") },
            ]}
          />
        </Row>
        <Row label={t("超宽屏时把画面固定为第三栏", "Pin screens as a third column on very wide windows")} hint={t("窗口宽于 1560 像素时，全部画面一直显示在字幕和回答之间。", "Above 1560 px, every screen stays visible between the transcript and the answers.")}>
          <Switch checked={screensColumn} onCheckedChange={(on) => set({ screensColumn: on })} aria-label={t("超宽屏时把画面固定为第三栏", "Pin screens as a third column")} />
        </Row>
      </Group>
    </>
  );
}

type KeyName = "openrouter" | "anthropic" | "custom";

/** Masked state of a saved key: "…abcd from .env", or not set. */
function KeyState({ name }: { name: KeyName }) {
  const { tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  if (!config) return null;
  const current = config.keys[name],
    source = config.keys[`${name}Source`];
  return current ? (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-live">
      <span className="size-1.5 rounded-full bg-live" />
      <span className="font-mono">{current}</span>
      <span className="text-faint">{source === "env" ? t("来自 .env", "from .env") : t("在应用里填写", "set here")}</span>
    </span>
  ) : (
    <span className="text-[13px] text-faint">{t("未配置", "Not set")}</span>
  );
}

/** Keys and endpoints. Each service saves on its own and reloads the model list. */
function Keys({
  draft,
  set,
  catalog,
  catalogReady,
  onSaved,
}: {
  draft: AiConfig;
  set: SetDraft;
  catalog: ModelCatalog;
  catalogReady: boolean;
  onSaved: () => void;
}) {
  const { lang, tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const [values, setValues] = useState<Record<KeyName, string>>({ openrouter: "", anthropic: "", custom: "" });
  const [busy, setBusy] = useState<KeyName | "">("");
  if (!config) return null;
  const customCount = catalog.chat.filter((m) => m.provider === "custom" || m.id.startsWith("custom/")).length;

  /** Saves a key (when typed or cleared) and any endpoint fields, then reloads models. */
  async function save(name: KeyName, opts: { key?: string; patch?: Partial<AiConfig> } = {}) {
    setBusy(name);
    try {
      if (opts.patch && Object.keys(opts.patch).length) {
        const next = await saveConfig(opts.patch);
        // Keep the draft in step, so "Save" later doesn't write the old value back.
        set(Object.fromEntries(Object.keys(opts.patch).map((k) => [k, next[k as keyof AiConfig]])) as Partial<AiConfig>);
      }
      if (opts.key !== undefined) {
        const next = await api<AiConfig>("/api/keys", { method: "PUT", body: JSON.stringify({ [name]: opts.key }) });
        useGlossStore.setState({ config: next, aiAvailable: next.available });
        setValues((v) => ({ ...v, [name]: "" }));
      }
      toast.success(
        opts.key === ""
          ? t("密钥已移除", "Key removed")
          : t("已保存，正在刷新模型列表", "Saved; refreshing the model list"),
      );
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
    } finally {
      setBusy("");
    }
  }
  const keyInput = (name: KeyName, placeholder: string) => (
    <Input
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      value={values[name]}
      aria-label={t("新的 API Key", "New API key")}
      onChange={(e) => setValues({ ...values, [name]: e.target.value })}
    />
  );
  const removeButton = (name: KeyName) =>
    config.keys[`${name}Source`] === "app" ? (
      <Button variant="ghost" size="sm" className="text-danger hover:bg-danger/10 hover:text-danger" disabled={!!busy} onClick={() => void save(name, { key: "" })}>
        {t("移除密钥", "Remove key")}
      </Button>
    ) : null;

  const orUrl = draft.openrouterBaseUrl === DEFAULT_OPENROUTER ? "" : draft.openrouterBaseUrl;
  const orUrlChanged = (orUrl || DEFAULT_OPENROUTER) !== (config.openrouterBaseUrl || DEFAULT_OPENROUTER);
  const customChanged =
    draft.customBaseUrl !== config.customBaseUrl || draft.customEmbedModel !== config.customEmbedModel;

  return (
    <>
      <Group
        title="OpenRouter"
        footer={t("翻译、语音识别和大多数模型默认经过 OpenRouter。", "Translation, speech recognition and most models go through OpenRouter by default.")}
      >
        <Row label="API Key">
          <KeyState name="openrouter" />
        </Row>
        <Row stack label={t("新的密钥", "New key")}>
          {keyInput("openrouter", "sk-or-…")}
        </Row>
        <Row
          stack
          label={t("接口地址（可选）", "Endpoint (optional)")}
          hint={t(`反向代理或中转地址。留空用官方的 ${DEFAULT_OPENROUTER}。`, `A reverse proxy or relay. Empty: the official ${DEFAULT_OPENROUTER}.`)}
        >
          <Input
            value={orUrl}
            placeholder={DEFAULT_OPENROUTER}
            spellCheck={false}
            onChange={(e) => set({ openrouterBaseUrl: e.target.value.trim() })}
          />
          {catalogReady && catalog.cloudError && config.openrouter && (
            <p className="mt-1.5 text-[13px] text-warn">
              {t("连接出错：", "Connection error: ")}
              {catalog.cloudError}
            </p>
          )}
        </Row>
        <div className="flex justify-end gap-2 px-3.5 py-2.5">
          {removeButton("openrouter")}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy || (!values.openrouter.trim() && !orUrlChanged)}
            onClick={() =>
              void save("openrouter", {
                key: values.openrouter.trim() || undefined,
                patch: orUrlChanged ? { openrouterBaseUrl: orUrl } : undefined,
              })
            }
          >
            {busy === "openrouter" && <LoaderCircle className="animate-spin" />}
            {t("保存", "Save")}
          </Button>
        </div>
      </Group>

      <Group
        title={t("自定义 OpenAI 兼容接口", "Custom OpenAI-compatible endpoint")}
        footer={t(
          "DeepSeek、硅基流动、通义千问、Groq、OneAPI 等兼容 OpenAI 的服务都可以。保存后到「模型」里选择，模型 ID 以 custom/ 开头，例如 custom/deepseek-chat。",
          "Works with any OpenAI-compatible service: DeepSeek, SiliconFlow, Qwen, Groq, OneAPI and more. After saving, pick its models under Models; their IDs start with custom/, e.g. custom/deepseek-chat.",
        )}
      >
        <Row stack label={t("接口地址", "Endpoint")}>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.url}
                type="button"
                aria-pressed={draft.customBaseUrl === p.url}
                onClick={() => set({ customBaseUrl: p.url })}
                className={cn(
                  "h-8 rounded-full px-3 text-[13px] font-medium transition-colors duration-200",
                  draft.customBaseUrl === p.url ? "bg-brand text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
                )}
              >
                {lang === "en" ? p.en : p.zh}
              </button>
            ))}
          </div>
          <Input
            className="mt-2"
            value={draft.customBaseUrl}
            placeholder="https://api.example.com/v1"
            spellCheck={false}
            onChange={(e) => set({ customBaseUrl: e.target.value.trim() })}
          />
        </Row>
        <Row label="API Key">
          <KeyState name="custom" />
        </Row>
        <Row stack label={t("新的密钥", "New key")}>
          {keyInput("custom", "sk-…")}
        </Row>
        <Row
          stack
          label={t("向量模型（可选）", "Embedding model (optional)")}
          hint={t(
            "没有 OpenRouter 密钥时，用它给资料做语义检索，例如 text-embedding-3-small、BAAI/bge-m3。留空则只用关键词检索。",
            "Without an OpenRouter key, this gives documents semantic search, e.g. text-embedding-3-small or BAAI/bge-m3. Empty: keyword search only.",
          )}
        >
          <Input
            value={draft.customEmbedModel}
            placeholder="text-embedding-3-small"
            spellCheck={false}
            onChange={(e) => set({ customEmbedModel: e.target.value.trim() })}
          />
        </Row>
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 py-2.5">
          <span className="mr-auto min-w-0 text-[13px]">
            {!catalogReady ? null : catalog.customError ? (
              <span className="text-warn">
                {t("连接出错：", "Connection error: ")}
                {catalog.customError}
              </span>
            ) : config.custom ? (
              <span className="text-live">{t(`已连接 · ${customCount} 个模型`, `Connected · ${customCount} models`)}</span>
            ) : null}
          </span>
          {removeButton("custom")}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy || (!values.custom.trim() && !customChanged)}
            onClick={() =>
              void save("custom", {
                key: values.custom.trim() || undefined,
                patch: customChanged ? { customBaseUrl: draft.customBaseUrl, customEmbedModel: draft.customEmbedModel } : undefined,
              })
            }
          >
            {busy === "custom" && <LoaderCircle className="animate-spin" />}
            {t("保存并连接", "Save and connect")}
          </Button>
        </div>
      </Group>

      <Group
        title={t("Anthropic（可选）", "Anthropic (optional)")}
        footer={t(
          "填写后，模型列表里会出现「直连」的 Claude 模型，走 Anthropic 官方接口，可以和经 OpenRouter 的同款模型比较速度和价格。",
          "Adds Direct Claude models through the Anthropic API, so you can compare speed and price with the same models via OpenRouter.",
        )}
      >
        <Row label="API Key">
          <KeyState name="anthropic" />
        </Row>
        <Row stack label={t("新的密钥", "New key")}>
          {keyInput("anthropic", "sk-ant-…")}
          {catalogReady && catalog.anthropicError && <p className="mt-1.5 text-[13px] text-warn">{catalog.anthropicError}</p>}
        </Row>
        <div className="flex justify-end gap-2 px-3.5 py-2.5">
          {removeButton("anthropic")}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy || !values.anthropic.trim()}
            onClick={() => void save("anthropic", { key: values.anthropic.trim() })}
          >
            {busy === "anthropic" && <LoaderCircle className="animate-spin" />}
            {t("保存", "Save")}
          </Button>
        </div>
      </Group>
      <p className="px-1 text-[13px] leading-5 text-faint">
        {t("密钥只保存在本机的 data/secrets.json，界面只显示最后 4 位。", "Keys are stored only on this computer, in data/secrets.json; the app shows just the last 4 characters.")}
      </p>
    </>
  );
}
