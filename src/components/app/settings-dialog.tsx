import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BellRing,
  ChevronRight,
  Cpu,
  Info,
  Languages,
  LoaderCircle,
  Palette,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Volume2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Callout, Group, Row, selectClass } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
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
import { LANGUAGES, TARGET_LANGS, langLabel, sttModelFor } from "@/lib/languages.mjs";
import { isElectron } from "@/lib/platform";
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
type Section = "language" | "ai" | "privacy" | "me" | "look" | "advanced";
type SetDraft = (patch: Partial<AiConfig>) => void;
type T = (zh: string, en: string) => string;

// Basics first; everything that is rarely touched is under Advanced.
const SECTIONS: { id: Section; icon: typeof Languages; zh: string; en: string; basic: boolean }[] = [
  { id: "language", icon: Languages, zh: "语言", en: "Languages", basic: true },
  { id: "ai", icon: Cpu, zh: "AI 服务", en: "AI services", basic: true },
  { id: "privacy", icon: ShieldCheck, zh: "隐私", en: "Privacy", basic: true },
  { id: "me", icon: BellRing, zh: "称呼与提醒", en: "Name & alerts", basic: true },
  { id: "look", icon: Palette, zh: "外观", en: "Appearance", basic: true },
  { id: "advanced", icon: SlidersHorizontal, zh: "高级", en: "Advanced", basic: false },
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

/** A group of advanced settings, folded until asked for. */
function Fold({ id, title, summary, children }: { id: string; title: string; summary: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section data-fold={id} className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 py-2 text-left outline-none focus-visible:shadow-focus"
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-[15px] font-semibold">{title}</span>
          <span className="truncate text-[13px] text-faint">{summary}</span>
        </span>
        <ChevronRight className={cn("size-4 shrink-0 text-faint transition-transform duration-300", open && "rotate-90")} />
      </button>
      <div className="disclosure" data-open={open}>
        <div>
          <div className="grid gap-4 px-px pt-1 pb-5">{children}</div>
        </div>
      </div>
    </section>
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
  // Deep answers use the answer model unless another one is asked for.
  const [deepSeparate, setDeepSeparate] = useState(false);
  const uiLang = useAppearance((s) => s.uiLang);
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
      setDeepSeparate(!!config && config.deepModel !== config.qaModel);
      loadModels();
      if (isSection(requested)) setSection(requested);
      else if (config && !config.available) setSection("ai");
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
    "价格是美元。本机模型免费；「官方接口」走 Anthropic 自己的接口；「自定义」走你配置的 OpenAI 兼容接口；其余经 OpenRouter。强制推理的模型首字更慢。",
    "Prices are in US dollars. Local models are free; Official API uses Anthropic's own API; Custom uses your OpenAI-compatible endpoint; the rest go through OpenRouter. Models that always reason are slower to start.",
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
      onChange={(id) =>
        // Without a deep model of its own, deep answers follow the answer model.
        set(role === "qaModel" && !deepSeparate ? { qaModel: id, deepModel: id } : { [role]: id })
      }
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
  const mirrorOn = !!draft.hfMirror;

  const content: Record<Section, ReactNode> = {
    language: (
      <>
        <Heading title={t("语言", "Languages")}>
          {t("你的语言和界面的语言。会上说什么语言、要不要翻译，每场会在新会议页选。", "Your language and the language of the interface. The language spoken and whether to translate are chosen per meeting, on the New meeting page.")}
        </Heading>
        <Group>
          <Row label={t("我的语言", "My language")} hint={t("译文、要点、解释和会后整理都用它。", "Translations, notes, explanations and minutes are written in it.")}>
            <select
              aria-label={t("我的语言", "My language")}
              className={cn(selectClass, "w-48")}
              value={draft.targetLang}
              onChange={(e) => set({ targetLang: e.target.value })}
            >
              {TARGET_LANGS.map((code) => (
                <option key={code} value={code}>
                  {langOption(code, lang)}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t("界面语言", "Interface language")} hint={t("立即生效。跟随系统：系统语言是中文时用中文，否则用英文。", "Applies right away. System: Chinese when the system language is Chinese, otherwise English.")}>
            <Segmented<UiLangPref>
              label={t("界面语言", "Interface language")}
              value={uiLang}
              onChange={(v) => useAppearance.getState().set({ uiLang: v })}
              options={[
                { value: "auto", label: t("跟随系统", "System") },
                { value: "zh", label: "中文" },
                { value: "en", label: "English" },
              ]}
            />
          </Row>
        </Group>
      </>
    ),
    ai: (
      <>
        <Heading title={t("AI 服务", "AI services")}>
          {t("Gloss 通过这些服务调用模型：先填一个密钥，再看每件事交给哪个模型。也可以在「隐私」里改用本机模型。", "Gloss reaches models through these services: add a key first, then see which model does each job. Or use local models under Privacy.")}
        </Heading>
        <Keys draft={draft} set={set} catalog={models} catalogReady={catalogState === "ready"} onSaved={loadModels} />
        <div className="grid gap-1 pt-2">
          <h3 className="text-[15px] font-semibold">{t("每件事交给哪个模型", "Which model does each job")}</h3>
          <p className="text-[13px] leading-relaxed text-muted">
            {t("「测试」会发起一次真实请求，显示首字时间和费用。", "Test sends one real request and shows the time to first token and the cost.")}
          </p>
        </div>
        {(config?.privacy || draft.privacy) && (
          <Callout tone="ok">
            <ShieldCheck />
            <span>
              {t("本地隐私模式已开启：云端模型已停用，翻译、回答、读屏和笔记都使用本机模型", "Privacy mode is on: cloud models are off and every job uses the local model")}{" "}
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
        <Group title={t("听写", "Listening")} footer={t("把会上的声音变成文字：电脑声音，以及用云端识别的麦克风。", "Turns what is said into text: computer audio, and the microphone when it uses cloud recognition.")}>
          <Row stack label={t("语音识别模型", "Speech model")}>
            {picker("sttModel", t("语音识别模型", "Speech model"), TESTED_STT, sttNote)}
          </Row>
        </Group>
        <Group title={t("翻译", "Translation")}>
          <Row stack label={t("翻译模型", "Translation model")}>
            {picker("translateModel", t("翻译模型", "Translation model"), TESTED_CHAT, chatNote)}
          </Row>
          <Row label={t("用一句会议原文试一下", "Try it with one meeting line")}>{testButton("translate", t("测试", "Test"))}</Row>
          {testResult("translate")}
        </Group>
        <Group title={t("回答", "Answers")} footer={t("自动作答和你的提问都用它。", "Used for automatic answers and your questions.")}>
          <Row stack label={t("回答模型", "Answer model")}>
            {picker("qaModel", t("回答模型", "Answer model"), TESTED_CHAT, chatNote)}
          </Row>
          <Row label={t("用一个问题试一下", "Try it with one question")}>{testButton("qa", t("测试", "Test"))}</Row>
          {testResult("qa")}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3.5 py-2.5">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-[var(--brand)]"
              checked={deepSeparate}
              onChange={(e) => {
                setDeepSeparate(e.target.checked);
                // Back to one model: deep answers use the answer model again.
                set({ deepModel: e.target.checked ? (config && config.deepModel !== draft.qaModel ? config.deepModel : DEEP_SUGGESTED[0]) : draft.qaModel });
              }}
            />
            <span className="grid gap-0.5">
              <span className="text-[15px] text-fg">{t("深度思考时用另一个模型", "Use another model for deep answers")}</span>
              <span className="text-[13px] leading-[1.45] text-faint">
                {t("提问框打开「深度」时，以及会后整理使用。不勾就用上面的回答模型。", "For Deep in the question box, and for minutes. Unticked: the answer model above.")}
              </span>
            </span>
          </label>
          {deepSeparate && (
            <>
              <Row stack label={t("深度模型", "Deep model")}>
                {picker("deepModel", t("深度模型", "Deep model"), DEEP_SUGGESTED, chatNote, false, t("推荐", "Suggested"))}
              </Row>
              <Row label={t("用一个问题试一下深度模型", "Try the deep model with one question")}>{testButton("deep", t("测试", "Test"))}</Row>
              {testResult("deep")}
            </>
          )}
        </Group>
        <Group title={t("读屏", "Screen reading")} footer={t("需要能看图的模型。", "Needs a model that can see images.")}>
          <Row stack label={t("读屏模型", "Screen model")}>
            {picker("screenModel", t("读屏模型", "Screen model"), SCREEN_SUGGESTED, chatNote, true, t("推荐", "Suggested"))}
          </Row>
          <Row label={t("用示例幻灯片试一下", "Try it with a sample slide")}>{testButton("screen", t("测试", "Test"))}</Row>
          {testResult("screen")}
        </Group>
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
    me: (
      <>
        <Heading title={t("称呼与提醒", "Name & alerts")}>
          {t("有人叫你或问你看法时，提醒你并给出最近 45 秒的回顾和一句可以说的回复。", "When someone says your name or asks your view, you get an alert with a recap of the last 45 seconds and a reply you can say.")}
        </Heading>
        <NameAndAlert draft={draft} set={set} />
      </>
    ),
    look: (
      <>
        <Heading title={t("外观", "Appearance")}>{t("这些设置立即生效，只保存在这个浏览器里。", "These apply right away and are kept in this browser only.")}</Heading>
        <Appearance />
      </>
    ),
    advanced: (
      <>
        <Heading title={t("高级", "Advanced")}>
          {t("不改也能正常用。每一项写的是它会改变什么。", "Everything works without touching these. Each one says what it changes.")}
        </Heading>
        <div>
          <Fold id="speech" title={t("识别与翻译", "Recognition & translation")} summary={t("麦克风怎么识别、本地翻译、难词标注", "How the microphone is heard, on-device translation, glosses")}>
            <Group>
              <Row
                label={t("麦克风识别方式", "Microphone recognition")}
                hint={
                  isElectron
                    ? t("桌面版的麦克风固定用云端识别。", "In the desktop app the microphone always uses cloud recognition.")
                    : t("浏览器：话没说完就有临时字幕，但只听得懂一种语言。云端：一句说完才出字，更准，几种语言混着说也行。", "Browser: captions appear while someone is still speaking, in one language only. Cloud: a line appears once it is finished, more accurate, and mixed languages work.")
                }
              >
                <select
                  aria-label={t("麦克风识别方式", "Microphone recognition")}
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
                label={t("优先用浏览器本地翻译", "Prefer on-device translation")}
                hint={t("译文出得更快，也不花钱；质量通常不如云端模型。浏览器不支持时照常用云端。", "Translations arrive sooner and cost nothing; usually not as good as a cloud model. Where the browser can't, the cloud model is used as before.")}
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
              <Row label={t("难词标注多少", "How many words to gloss")} hint={t("用在「只标难词」的会议里。少：只标少见词。多：中高级词也标，注释更多。", "For meetings set to Only gloss hard words. Fewer: rare words only. More: advanced words too, so more notes.")}>
                <Segmented
                  label={t("难词标注多少", "How many words to gloss")}
                  value={draft.annotateLevel}
                  onChange={(v) => set({ annotateLevel: v })}
                  options={[
                    { value: "fewer", label: t("少", "Fewer") },
                    { value: "more", label: t("多", "More") },
                  ]}
                />
              </Row>
              <Row
                stack
                label={t("我能看懂的语言", "Languages I can follow")}
                hint={t("会议语言选「自动识别」时，这些语言的句子只标难词，不整句翻译；其他语言照常翻译。", "When the meeting language is Auto-detect, lines in these languages only get glosses; other languages are translated as usual.")}
              >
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
                          on ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
                        )}
                      >
                        {langLabel(code, lang)}
                      </button>
                    );
                  })}
                </div>
              </Row>
              <Row
                label={t("语音识别模型", "Speech model")}
                hint={
                  effectiveStt !== draft.sttModel
                    ? t("所选模型听不懂现在的会议语言，这场会自动换成它。", "The chosen model can't hear the current meeting language, so this one is used for it.")
                    : t("云端听写实际用它。在「AI 服务 → 听写」里更改。", "What cloud listening actually uses. Change it under AI services → Listening.")
                }
              >
                <span className="max-w-56 truncate font-mono text-[13px] text-muted">{effectiveStt}</span>
              </Row>
            </Group>
          </Fold>
          <Fold id="speakers" title={t("说话人", "Speakers")} summary={t("区分对方的不同声音", "Telling the other side's voices apart")}>
            <Group>
              <Row
                label={t("区分对方的不同说话人", "Tell their voices apart")}
                hint={t("对方的每句话前标出是谁说的（A、B、C…，点名字可以改名或合并）。关掉后只分「我」和「对方」。", "Each of their lines says who spoke (A, B, C…; click a name to rename or merge). Off: only you and the other side.")}
              >
                <Switch checked={draft.diarize} onCheckedChange={(on) => set({ diarize: on })} aria-label={t("区分对方的不同说话人", "Tell their voices apart")} />
              </Row>
              <Row
                label={t("区分程度", "Separation")}
                hint={t("一个人被分成两个：选「少分」。两个人被当成一个：选「多分」。", "One person split into two: choose Fewer. Two people merged into one: choose More.")}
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
          </Fold>
          <Fold id="notes" title={t("笔记", "Notes")} summary={t("滚动小结、会后整理、术语", "Running notes, minutes, glossary terms")}>
            <Group>
              <Row
                label={t("滚动小结", "Running notes")}
                hint={t("每隔几分钟在转写里插入两三条要点，走神后一眼能跟上；回答较早的内容时也更快。", "Every few minutes two or three points go into the transcript, so you can catch up at a glance; answers about earlier parts are faster too.")}
              >
                <Switch checked={draft.checkpoints} onCheckedChange={(on) => set({ checkpoints: on })} aria-label={t("滚动小结", "Running notes")} />
              </Row>
              <Row label={t("多久一次", "How often")} hint={t("越短越及时，请求也越多。", "Shorter is more current and makes more requests.")}>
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
                  "停止聆听后自动写好概要、决定、行动项和跟进邮件（会议至少 2 分钟、8 句话）。关掉后在「会后整理」里手动生成。",
                  "When listening stops, the summary, decisions, action items and follow-up email are written for you (after at least 2 minutes and 8 lines). Off: make them yourself from Minutes.",
                )}
              >
                <Switch checked={draft.autoMinutes} onCheckedChange={(on) => set({ autoMinutes: on })} aria-label={t("会后自动整理", "Minutes after the meeting")} />
              </Row>
              <Row
                label={t("加入资料后自动提取术语", "Build the glossary from new documents")}
                hint={t("新资料里的专有名词会进术语表，转写和译文里的写法更一致。每份资料多一次请求，通常不到 $0.01。", "Names and terms from new documents go into the glossary, so they are written consistently in the transcript and translations. One more request per document, usually under $0.01.")}
              >
                <Switch checked={draft.autoGlossary} onCheckedChange={(on) => set({ autoGlossary: on })} aria-label={t("加入资料后自动提取术语", "Build the glossary from new documents")} />
              </Row>
              <Row stack label={t("笔记模型", "Notes model")} hint={t("小结和术语表的质量和费用由它决定。", "Decides how good and how costly the running notes and the glossary are.")}>
                {picker("notesModel", t("笔记模型", "Notes model"), TESTED_CHAT, chatNote)}
              </Row>
            </Group>
          </Fold>
          <Fold id="screen" title={t("画面", "Screens")} summary={t("怎么读、多久读一次、第三栏", "How they are read, how often, the third column")}>
            <ScreenModeField draft={draft} set={set} />
            <Group>
              <Row label={t("画面多久读一次", "How often screens are read")} hint={t("读得越勤，画面记录越全，费用也越高。", "The more often, the fuller the record of what was shown, and the higher the cost.")} stack>
                <Segmented
                  stretch
                  label={t("画面多久读一次", "How often screens are read")}
                  value={draft.screenSensitivity}
                  onChange={(v) => set({ screenSensitivity: v })}
                  options={[
                    { value: "low", label: t("只在翻页时", "Only on a new page") },
                    { value: "normal", label: t("标准", "Normal") },
                    { value: "high", label: t("有新内容就读（更费）", "Whenever something is new (costs more)") },
                  ]}
                />
              </Row>
              <ScreensColumnRow />
            </Group>
          </Fold>
          <Fold id="answers" title={t("回答", "Answers")} summary={t("思考强度", "Reasoning effort")}>
            <Group footer={t("越高想得越久：回答更周全，但出来得更慢、更贵。", "Higher means longer thinking: more thorough answers that arrive later and cost more.")}>
              <Row label={t("回答的思考强度", "Effort for answers")} hint={t("会上要快，建议「最快」。", "In a meeting speed matters; Fastest is recommended.")}>
                <Segmented size="sm" label={t("回答的思考强度", "Effort for answers")} value={draft.qaEffort} onChange={(v) => set({ qaEffort: v })} options={efforts(t)} />
              </Row>
              <Row label={t("深度回答的思考强度", "Effort for deep answers")} hint={t("提问框的「深度」和会后整理。", "For Deep in the question box, and for minutes.")}>
                <Segmented size="sm" label={t("深度回答的思考强度", "Effort for deep answers")} value={draft.deepEffort} onChange={(v) => set({ deepEffort: v })} options={efforts(t)} />
              </Row>
            </Group>
          </Fold>
          <Fold id="alerts" title={t("提醒", "Alerts")} summary={t("什么时候提醒、提醒声音", "When to alert, the sound")}>
            <AlertDetails draft={draft} set={set} />
          </Fold>
          {speechSupported && (
            <Fold id="interpreter" title={t("同传朗读", "Spoken translation")} summary={t("在耳机里读出对方的译文", "Their translations read into your headphones")}>
              <InterpreterSettings targetLang={draft.targetLang} />
            </Fold>
          )}
          <Fold id="endpoints" title={t("接口", "Endpoints")} summary={t("代理地址、资料搜索、下载镜像", "Proxy address, document search, download mirror")}>
            <Group>
              <Row
                stack
                label={t("OpenRouter 接口地址", "OpenRouter address")}
                hint={t(`网络到不了 OpenRouter 时，换成你的代理或中转地址。留空用官方的 ${DEFAULT_OPENROUTER}。`, `If your network can't reach OpenRouter, use your proxy or relay instead. Empty: the official ${DEFAULT_OPENROUTER}.`)}
              >
                <Input
                  aria-label={t("OpenRouter 接口地址", "OpenRouter address")}
                  value={draft.openrouterBaseUrl === DEFAULT_OPENROUTER ? "" : draft.openrouterBaseUrl}
                  placeholder={DEFAULT_OPENROUTER}
                  spellCheck={false}
                  onChange={(e) => set({ openrouterBaseUrl: e.target.value.trim() })}
                />
              </Row>
            </Group>
            <Group
              title={t("让资料搜索更准", "Better document search")}
              footer={t("有了它，问法和资料里的写法不一样也能找到对应的段落。留空只按关键词找。有 OpenRouter 密钥时已经自动使用，不用填。", "With it, a passage is found even when the question is worded differently from the document. Empty: keyword search only. With an OpenRouter key this already happens and nothing is needed here.")}
            >
              <Row stack label={t("自定义接口的向量模型", "Embedding model of the custom endpoint")} hint={t("例如 text-embedding-3-small、BAAI/bge-m3。", "e.g. text-embedding-3-small or BAAI/bge-m3.")}>
                <Input
                  aria-label={t("自定义接口的向量模型", "Embedding model of the custom endpoint")}
                  value={draft.customEmbedModel}
                  placeholder="text-embedding-3-small"
                  spellCheck={false}
                  onChange={(e) => set({ customEmbedModel: e.target.value.trim() })}
                />
              </Row>
              <Row stack label={t("本机向量模型（隐私模式）", "Local embedding model (privacy mode)")} hint={t("例如 nomic-embed-text、bge-m3，需先在 Ollama 里拉取。", "e.g. nomic-embed-text or bge-m3; pull it in Ollama first.")}>
                <Input
                  aria-label={t("本机向量模型", "Local embedding model")}
                  value={draft.localEmbedModel}
                  placeholder="nomic-embed-text"
                  spellCheck={false}
                  onChange={(e) => set({ localEmbedModel: e.target.value.trim() })}
                />
              </Row>
            </Group>
            <Group>
              <Row
                label={t("下载慢？用国内镜像", "Slow downloads? Use a mirror")}
                hint={t("打开后从镜像下载本机语音模型，在中国大陆快得多。", "The local speech model is downloaded from a mirror, much faster in mainland China.")}
              >
                <Switch
                  checked={mirrorOn}
                  aria-label={t("下载慢？用国内镜像", "Slow downloads? Use a mirror")}
                  onCheckedChange={(on) => set({ hfMirror: on ? HF_MIRROR : "" })}
                />
              </Row>
              {mirrorOn && (
                <Row stack label={t("镜像地址", "Mirror address")}>
                  <Input
                    aria-label={t("镜像地址", "Mirror address")}
                    value={draft.hfMirror}
                    placeholder={HF_MIRROR}
                    spellCheck={false}
                    onChange={(e) => set({ hfMirror: e.target.value.trim() })}
                  />
                </Row>
              )}
            </Group>
          </Fold>
        </div>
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
            {t("基础：语言、AI 服务、隐私、称呼与提醒、外观。其余在高级里。", "Basics: languages, AI services, privacy, name and alerts, appearance. Everything else is under Advanced.")}
          </DialogDescription>
          {[true, false].map((basic) => (
            <div key={String(basic)} className={cn("flex gap-1 sm:grid sm:gap-0.5", !basic && "sm:mt-3 sm:border-t sm:border-line sm:pt-3")}>
              {basic && <p className="hidden px-2.5 pb-1 text-[12px] font-semibold text-faint sm:block">{t("基础", "Basics")}</p>}
              {SECTIONS.filter((s) => s.basic === basic).map((s) => (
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
                    section === s.id ? "bg-brand-fill text-brand-fg" : "text-fg hover:bg-surface-2",
                  )}
                >
                  <s.icon className={cn("size-4", section === s.id ? "text-brand-fg" : "text-muted")} />
                  {lang === "en" ? s.en : s.zh}
                  {s.id === "ai" && config && !config.available && (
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
              : t("改动点「保存」后生效；密钥在各自的分组里保存。", "Changes apply when you save; keys are saved in their own groups.")}
          </p>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" className="h-9" onClick={() => onOpenChange(false)}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              variant="brand"
              size="sm"
              className="h-9 px-4"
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
type OcrInfo = { supported: boolean; languages: string[]; platform: string };
/** What the text recognition of this computer can do; none when it cannot be asked. */
const readOcr = () =>
  api<OcrInfo>("/api/ocr")
    .then((info) => ({ supported: !!info.supported, languages: info.languages ?? [], platform: info.platform ?? "" }))
    .catch(() => ({ supported: false, languages: [], platform: "" }));

/** One thing privacy mode needs, whether it is ready, and a button to look again. */
function Readiness({
  label,
  ready,
  text,
  busy,
  onCheck,
}: {
  label: string;
  ready: boolean | null;
  text: string;
  busy: boolean;
  onCheck: () => void;
}) {
  const { tr: t } = useTr();
  return (
    <div className="flex min-h-11 items-center gap-3 px-3.5 py-2" data-ready={ready === null ? "checking" : String(ready)}>
      <span className="w-24 shrink-0 text-[15px] text-fg">{label}</span>
      <span className={cn("flex min-w-0 flex-1 items-start gap-1.5 text-[13px] leading-[1.45]", ready ? "text-live" : ready === false ? "text-warn" : "text-faint")}>
        <span className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", ready ? "bg-live" : ready === false ? "bg-warn" : "bg-faint")} />
        <span className="min-w-0">{text}</span>
      </span>
      <Button variant="secondary" size="sm" disabled={busy} aria-label={t(`检测${label}`, `Check ${label}`)} onClick={onCheck}>
        {busy && <LoaderCircle className="animate-spin" />}
        {t("检测", "Check")}
      </Button>
    </div>
  );
}

/** Privacy mode: the switch, what it still needs, the local model server and the local speech model. */
function PrivacySettings({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [ocr, setOcr] = useState<OcrInfo | null>(null);
  const [checking, setChecking] = useState<"" | "server" | "screen">("");
  const stt = useLocalStt();
  async function check(what: "server" | "screen" = "server") {
    setChecking(what);
    try {
      await saveConfig({ localBaseUrl: draft.localBaseUrl });
      setStatus(await api<LocalStatus>("/api/local"));
      if (what === "screen") setOcr(await readOcr());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("检测失败", "Check failed"));
    } finally {
      setChecking("");
    }
  }
  useEffect(() => {
    void api<LocalStatus>("/api/local").then(setStatus).catch(() => {});
    void readOcr().then(setOcr);
  }, []);
  const models = status?.models ?? [];
  const local = (id: string) => id.replace(/^local\//, "");
  const chosen = models.find((m) => m.id === draft.localModel);

  // Speech: Whisper in the browser.
  const sttReady = stt.status === "ready" && stt.model === draft.localStt;
  const sttText = sttReady
    ? t(`已就绪 · ${stt.device === "webgpu" ? "显卡（WebGPU）" : "CPU"}`, `Ready · ${stt.device === "webgpu" ? "graphics card (WebGPU)" : "CPU"}`)
    : stt.status === "loading"
      ? t(`正在下载并加载 ${stt.progress}%`, `Downloading and loading ${stt.progress}%`)
      : stt.status === "error"
        ? stt.error
        : t("本机语音模型还没有下载。点「检测」下载并加载。", "The local speech model is not downloaded yet. Check downloads and loads it.");
  // Translation and answers: the local model server and a model on it.
  const chatReady = !status ? null : status.reachable && !!chosen;
  const chatText = !status
    ? t("正在检查…", "Checking…")
    : !status.reachable
      ? t(`连不上本机模型服务（${status.baseUrl}）。请先启动 Ollama 或 LM Studio。`, `Cannot reach the local model server (${status.baseUrl}). Start Ollama or LM Studio first.`)
      : !draft.localModel
        ? t("服务已连接，还没有选本机模型。", "The server is connected; no local model is chosen yet.")
        : !chosen
          ? t(`服务里没有 ${local(draft.localModel)}，请重新选一个。`, `The server has no ${local(draft.localModel)}. Choose another.`)
          : t(`已就绪 · ${local(draft.localModel)}`, `Ready · ${local(draft.localModel)}`);
  // Screens: the system's text recognition, or a local model that reads images.
  const ocrReady = !!ocr?.supported && ocr.languages.length > 0;
  const screenReady = !ocr || !status ? null : ocrReady || !!chosen?.vision;
  const screenText =
    !ocr || !status
      ? t("正在检查…", "Checking…")
      : ocrReady
        ? t(`已就绪 · 本机文字识别（${ocr.languages.join("、")}）`, `Ready · on-device text recognition (${ocr.languages.join(", ")})`)
        : chosen?.vision
          ? t(`已就绪 · 用 ${local(chosen.id)} 看图`, `Ready · ${local(chosen.id)} reads the images`)
          : ocr.supported
            ? t("缺文字识别语言：在 Windows 设置 → 时间和语言 → 语言里添加。", "No text recognition language: add one in Windows Settings → Time & language → Language.")
            : t("本机文字识别只支持 Windows；这里需要选一个能看图的本机模型。", "On-device text recognition is Windows-only; here a local model that reads images is needed.");
  return (
    <>
      <Group>
        <Row
          label={t("本地隐私模式", "Privacy mode")}
          hint={t(
            "打开后什么都不发到云端：语音在浏览器里识别，翻译、回答、小结和会后整理都交给本机模型，屏幕只用本机识别。效果和速度取决于你的电脑和所选的模型。",
            "Nothing goes to the cloud: speech is recognized in the browser; translation, answers, notes and minutes use a local model; screens are read on this computer. Quality and speed depend on your computer and model.",
          )}
        >
          <Switch checked={draft.privacy} onCheckedChange={(on) => set({ privacy: on })} aria-label={t("本地隐私模式", "Privacy mode")} />
        </Row>
      </Group>
      <Group title={t("本机模式需要的三样", "What privacy mode needs")}>
        <Readiness
          label={t("语音识别", "Speech")}
          ready={stt.status === "loading" ? null : sttReady}
          text={sttText}
          busy={stt.status === "loading"}
          onCheck={() => void loadLocalStt(draft.localStt, draft.hfMirror).catch((e) => toast.error(e.message))}
        />
        <Readiness label={t("翻译和回答", "Translation & answers")} ready={chatReady} text={chatText} busy={checking === "server"} onCheck={() => void check("server")} />
        <Readiness label={t("读屏", "Screens")} ready={screenReady} text={screenText} busy={checking === "screen"} onCheck={() => void check("screen")} />
      </Group>
      <Group
        title={t("本机模型服务", "Local model server")}
        footer={t("Ollama 默认 http://127.0.0.1:11434/v1，LM Studio 默认 http://127.0.0.1:1234/v1。只接受本机或局域网地址。", "Ollama listens on http://127.0.0.1:11434/v1 and LM Studio on http://127.0.0.1:1234/v1 by default. Only local or LAN addresses are accepted.")}
      >
        <Row stack label={t("服务地址", "Address")}>
          <Input
            aria-label={t("本机模型服务地址", "Local model server address")}
            value={draft.localBaseUrl}
            onChange={(e) => set({ localBaseUrl: e.target.value })}
            spellCheck={false}
          />
        </Row>
        <Row
          label={t("本机模型", "Local model")}
          hint={t("所有任务都用它。建议 7B–14B 的指令模型，如 qwen3:8b、gemma3:12b；能看图的模型也会用来读图表。", "Used for every job. A 7B–14B instruct model works well, e.g. qwen3:8b or gemma3:12b; a vision model also reads charts.")}
        >
          <select
            aria-label={t("本机模型", "Local model")}
            className={cn(selectClass, "w-52")}
            value={draft.localModel}
            onChange={(e) => set({ localModel: e.target.value })}
          >
            <option value="">{models.length ? t("请选择", "Choose…") : t("（先检测服务）", "(check the server first)")}</option>
            {draft.localModel && !chosen && (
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
      </Group>
      <Group
        title={t("本机语音模型", "Local speech model")}
        footer={t("第一次使用时下载并缓存在浏览器里，之后断网也能用。下载慢可以在「高级 → 接口」里打开镜像。", "Downloaded on first use and cached in the browser, so it works offline afterwards. If it is slow, turn on the mirror under Advanced → Endpoints.")}
      >
        <Row stack label={t("模型", "Model")}>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t("本机语音模型", "Local speech model")}
              className={cn(selectClass, "h-9 min-w-0 flex-1")}
              value={draft.localStt}
              onChange={(e) => set({ localStt: e.target.value })}
            >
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
              {sttReady ? t("已就绪", "Ready") : t("下载并加载", "Download and load")}
            </Button>
          </div>
          {stt.status === "loading" && (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${stt.progress}%` }} />
            </div>
          )}
          {stt.status === "error" && <p className="mt-1.5 text-[13px] text-danger">{stt.error}</p>}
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

const PLATFORM: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

/** How screens are read; on-device OCR exists only on Windows. */
function ScreenModeField({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [ocr, setOcr] = useState<OcrInfo | null>(null);
  useEffect(() => {
    void readOcr().then(setOcr);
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
              "智能：大多数画面只发文字，更快更省，截图不出这台电脑；图表和图片才发截图。总是发截图：图表读得更准，但更慢、更贵。只在本机：什么都不发，只有识别出的文字，没有归纳。",
              "Smart: most screens send only their text, which is faster and cheaper and keeps the screenshot on this computer; charts and pictures send the screenshot. Always screenshot: charts are read better, slower and at a higher cost. On device only: nothing is sent, so you get the recognized text without a summary.",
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

/** What colleagues call the user, and whether to be alerted when they do. */
function NameAndAlert({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [names, setNames] = useState(() => draft.myNames.join(", "));
  return (
    <Group footer={t("什么时候算点到你、要不要响一声，在「高级 → 提醒」里。", "What counts as being addressed, and the sound, are under Advanced → Alerts.")}>
      <Row
        stack
        label={t("同事怎么称呼你", "What colleagues call you")}
        hint={t("可以写多个，用逗号隔开：英文名、中文名、昵称，以及识别常写错的样子。", "Several, separated by commas: your English name, other names, nicknames, and how recognition tends to misspell them.")}
      >
        <Input
          aria-label={t("同事怎么称呼你", "What colleagues call you")}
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
    </Group>
  );
}

/** When an alert fires and whether it makes a sound. */
function AlertDetails({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  return (
    <Group>
      <Row
        stack
        label={t("什么时候算点到你", "What counts as being addressed")}
        hint={t("叫名字或问你看法：提醒更多，偶尔会误报。只在叫名字时：更少、更准。只用麦克风时一律只认名字。", "Name or your view: more alerts, now and then a false one. Name only: fewer and surer. With the microphone alone, only names ever count.")}
      >
        <Segmented
          stretch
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
      <Row label={t("提醒时轻响一声", "Play a sound")} hint={t("不看屏幕也能注意到。建议戴耳机，免得被会议收进去。", "You notice without looking at the screen. Best with headphones, so the meeting doesn't hear it.")}>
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
  );
}

/** Very wide windows: keep every screen in view as a third column. */
function ScreensColumnRow() {
  const { tr: t } = useTr();
  const screensColumn = useAppearance((s) => s.screensColumn);
  return (
    <Row
      label={t("超宽屏时把画面固定为第三栏", "Pin screens as a third column on very wide windows")}
      hint={t("窗口宽于 1560 像素时，全部画面一直显示在字幕和回答之间。立即生效。", "Above 1560 px, every screen stays visible between the transcript and the answers. Applies right away.")}
    >
      <Switch
        checked={screensColumn}
        onCheckedChange={(on) => useAppearance.getState().set({ screensColumn: on })}
        aria-label={t("超宽屏时把画面固定为第三栏", "Pin screens as a third column")}
      />
    </Row>
  );
}

function Appearance() {
  const { tr: t } = useTr();
  const theme = useAppearance((s) => s.theme),
    scale = useAppearance((s) => s.captionScale),
    display = useAppearance((s) => s.display),
    set = useAppearance((s) => s.set);
  return (
    <Group>
      <Row label={t("深浅色", "Light or dark")}>
        <Segmented<ThemePref>
          label={t("深浅色", "Light or dark")}
          value={theme}
          onChange={(v) => set({ theme: v })}
          options={[
            { value: "system", label: t("跟随系统", "System") },
            { value: "light", label: t("浅色", "Light") },
            { value: "dark", label: t("深色", "Dark") },
          ]}
        />
      </Row>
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
      <Row label={t("转写显示", "Transcript shows")} hint={t("翻译的会议里，每句显示原文、译文还是两样都显示。", "In a translated meeting: each line's original, its translation, or both.")}>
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
    </Group>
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

  const customChanged = draft.customBaseUrl !== config.customBaseUrl;

  return (
    <>
      <Group
        title="OpenRouter"
        footer={t("翻译、语音识别和大多数模型默认经过 OpenRouter。网络到不了它时，可以在「高级 → 接口」里换地址。", "Translation, speech recognition and most models go through OpenRouter by default. If your network can't reach it, change its address under Advanced → Endpoints.")}
      >
        <Row label="API Key">
          <KeyState name="openrouter" />
        </Row>
        <Row stack label={t("新的密钥", "New key")}>
          {keyInput("openrouter", "sk-or-…")}
        </Row>
        {catalogReady && catalog.cloudError && config.openrouter && (
          <p className="px-3.5 py-2.5 text-[13px] text-warn">
            {t("连接出错：", "Connection error: ")}
            {catalog.cloudError}
          </p>
        )}
        <div className="flex justify-end gap-2 px-3.5 py-2.5">
          {removeButton("openrouter")}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy || !values.openrouter.trim()}
            onClick={() => void save("openrouter", { key: values.openrouter.trim() })}
          >
            {busy === "openrouter" && <LoaderCircle className="animate-spin" />}
            {t("保存", "Save")}
          </Button>
        </div>
      </Group>

      <Group
        title={t("自定义 OpenAI 兼容接口", "Custom OpenAI-compatible endpoint")}
        footer={t(
          "DeepSeek、硅基流动、通义千问、Groq、OneAPI 等兼容 OpenAI 的服务都可以。保存后在下面的模型里选择，模型 ID 以 custom/ 开头，例如 custom/deepseek-chat。",
          "Works with any OpenAI-compatible service: DeepSeek, SiliconFlow, Qwen, Groq, OneAPI and more. After saving, pick its models below; their IDs start with custom/, e.g. custom/deepseek-chat.",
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
                  draft.customBaseUrl === p.url ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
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
                patch: customChanged ? { customBaseUrl: draft.customBaseUrl } : undefined,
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
          "填写后，模型列表里会多出标着「官方接口」的 Claude 模型，走 Anthropic 自己的接口，可以和经 OpenRouter 的同款模型比较速度和价格。",
          "Adds Claude models marked Official API, called through Anthropic's own API, so you can compare speed and price with the same models via OpenRouter.",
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
