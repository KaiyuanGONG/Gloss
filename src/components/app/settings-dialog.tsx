import { FloatingQuestionTimeoutSetting } from "./floating-question-queue";
import { invitationGuide, meetingGuide } from "@/lib/tour";
import { MeetingNamesInput } from "./meeting-names-input";
import { ScreenManualOption } from "./screen-reading-controls";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BellRing,
  Bookmark,
  ChevronRight,
  CircleHelp,
  Cpu,
  FolderOpen,
  Info,
  Keyboard,
  Languages,
  LoaderCircle,
  Palette,
  RotateCcw,
  Route,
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
import { Services } from "./ai-services";
import { LibraryLocation } from "./library-location";
import { PresetManagement } from "./meeting-presets";
import { ModelPicker, type PickerService } from "./model-picker";
import {
  api,
  streamRequest,
  formatCost,
  type AiConfig,
  type Effort,
  type ModelCatalog,
  type ModelOption,
  type ProviderCaps,
  type Role,
  type SpeechPipeline,
  type SttEngine,
  type SttPlan,
} from "@/lib/ai";
import { STT_PLAN_OPTIONS, estimateSttPlanHourlyUsd, v2SpeechRoutes } from "@/lib/speech/v2-pipeline.mjs";
import { CAPTION_SCALES, useAppearance, type ThemePref, type UiLangPref } from "@/lib/appearance";
import { chime, flashTitle } from "@/lib/attention";
import { useInviteUsage } from "@/lib/route-env";
import { interpreter, useInterpreter } from "@/lib/interpreter";
import {
  interpretationBlocked, naturalVoiceCapable, prepareLocalVoice, refreshLocalVoice, systemVoicesFor,
  unlockInterpreterAudio, useLocalVoice, warmInterpreterVoice,
} from "@/lib/interpreter-playback";
import { DEMO_SLIDES } from "@/lib/demo-slides";
import { bitmapFromSvg, blobToBase64, encodeJpeg } from "@/lib/image";
import { useTr } from "@/lib/i18n";
import { TARGET_LANGS, langLabel, sttModelFor } from "@/lib/languages.mjs";
import { UnderstoodLanguageChips, langOption } from "./session-fields";
import { ROLES, makeRef, parseRef, pickSttEngine, resolveRoles } from "@/lib/providers.mjs";
import { speechSupported as browserSpeech } from "@/lib/speech";
import { isElectron, isMacDesktop } from "@/lib/platform";
import { shortcutPlatform, useUnavailableShortcuts } from "@/hooks/use-shortcuts";
import {
  formatAccelerator, GLOBAL_SHORTCUT_ACTIONS, GLOBAL_SHORTCUT_LABELS, knownShortcutWarnings,
  normalizeAccelerator, resolveGlobalShortcuts, type ShortcutAction,
} from "@/lib/shortcut-config.mjs";
import { saveConfig } from "@/lib/config-client";
import { LOCAL_STT_MODELS, loadLocalStt, useLocalStt } from "@/lib/local-stt";
import { useGlossStore } from "@/lib/store";
import { warmOnDeviceTranslator } from "@/lib/on-device-translate";
import { cn } from "@/lib/utils";
import { UI_SCALES } from "@/lib/ui-scale.mjs";
import { DataRoutesView } from "./data-routes-view";
import { WebSearchSettings } from "./web-search-settings";

const RECOMMENDED_MODELS: Record<Role, readonly string[]> = {
  stt: ["qwen/qwen3-asr-0.6b", "nvidia/parakeet-tdt-0.6b-v3", "gpt-transcribe"],
  translate: ["gemini-3.5-flash-lite", "google/gemini-3.5-flash-lite", "google/gemini-2.5-flash-lite"],
  answer: ["gemini-3.5-flash-lite", "google/gemini-3.5-flash-lite", "claude-haiku-5-5", "gpt-5.4-mini", "google/gemini-2.5-flash-lite"],
  screen: ["gemini-3.5-flash-lite", "google/gemini-3.1-flash-lite", "gpt-5.4-mini"],
  deep: ["gpt-6.2-sol", "openai/gpt-6.2-sol", "gpt-6.3-astra", "openai/gpt-6.3-astra", "claude-sonnet-5-5", "anthropic/claude-sonnet-5.5"],
  notes: ["gemini-3.5-flash-lite", "google/gemini-3.5-flash-lite"],
  embed: ["text-embedding-3-small", "openai/text-embedding-3-small"],
};
const MAINLAND_RECOMMENDATIONS: Partial<Record<Role, string>> = {
  stt: "qwen/qwen3-asr-0.6b", translate: "qwen/qwen3.6-flash", answer: "qwen/qwen3.6-flash",
  screen: "qwen/qwen3.6-flash", notes: "qwen/qwen3.6-flash", deep: "qwen/qwen3.6-plus",
};
const HF_MIRROR = "https://hf-mirror.com";
// The online version runs in this page alone: no Gloss process on the computer, no folders, no system text recognition.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";
declare const __APP_VERSION__: string | undefined;
const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "2.0.0";
// A sentence to try the interpreter voice with, in the language it reads.
const VOICE_SAMPLE: Record<string, string> = {
  zh: "如果价格合适，我们可以先签两百个席位。",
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

type TestKind = "translate" | "qa" | "deep" | "screen";
type Section = "language" | "presets" | "ai" | "library" | "privacy" | "routes" | "me" | "look" | "shortcuts" | "advanced" | "help";
type SetDraft = (patch: Partial<AiConfig>) => void;
type T = (zh: string, en: string) => string;

// Basics first; everything that is rarely touched is under Advanced.
const SECTIONS: { id: Section; icon: typeof Languages; zh: string; en: string; basic: boolean }[] = [
  { id: "language", icon: Languages, zh: "语言", en: "Languages", basic: true },
  { id: "presets", icon: Bookmark, zh: "我的常用方案", en: "My presets", basic: true },
  { id: "ai", icon: Cpu, zh: "AI 服务", en: "AI services", basic: true },
  { id: "library", icon: FolderOpen, zh: "保存位置", en: "Save location", basic: true },
  { id: "privacy", icon: ShieldCheck, zh: "隐私", en: "Privacy", basic: true },
  { id: "routes", icon: Route, zh: "数据去向", en: "Where data goes", basic: true },
  { id: "me", icon: BellRing, zh: "称呼与提醒", en: "Name & alerts", basic: true },
  { id: "look", icon: Palette, zh: "外观", en: "Appearance", basic: true },
  { id: "shortcuts", icon: Keyboard, zh: "全局快捷键", en: "Global shortcuts", basic: false },
  { id: "advanced", icon: SlidersHorizontal, zh: "高级", en: "Advanced", basic: false },
  { id: "help", icon: CircleHelp, zh: "使用帮助", en: "Help", basic: false },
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
function Fold({ id, title, summary, children, initiallyOpen = false }: { id: string; title: string; summary: string; children: ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!initiallyOpen) return;
    const frame = requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [initiallyOpen]);
  return (
    <section ref={sectionRef} data-fold={id} className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 py-2 text-left outline-none focus-visible:shadow-focus"
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-[15px] font-semibold">{title}</span>
          <span className="text-[13px] text-faint">{summary}</span>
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

export function SettingsDialog({ onHelp, onMacCheck }: { onHelp: () => void; onMacCheck?: () => void }) {
  const { lang, tr: t } = useTr();
  const open = useGlossStore((s) => s.settingsOpen);
  const trigger = useRef<HTMLElement | null>(null);
  const requested = useGlossStore((s) => s.settingsSection);
  const onOpenChange = (v: boolean) => useGlossStore.setState({ settingsOpen: v, settingsSection: null, settingsIntent: null });
  const config = useGlossStore((s) => s.config),
    [draft, setDraft] = useState<AiConfig | null>(config);
  const [models, setModels] = useState<ModelCatalog>({ chat: [], stt: [], embed: [], services: [] });
  // The services part of the AI page: the list, adding one, or editing one.
  const [adding, setAdding] = useState(false);
  const [serviceView, setServiceView] = useState<"list" | "edit">("list");
  const intent = useGlossStore((s) => s.settingsIntent);
  const source = useGlossStore((s) => s.source);
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | string>("loading");
  const [picking, setPicking] = useState<Role | null>(null);
  const [testing, setTesting] = useState<TestKind | "">(""),
    [tested, setTested] = useState<TestKind | "">(""),
    [result, setResult] = useState(""),
    [saving, setSaving] = useState(false);
  const [section, setSection] = useState<Section>("language");
  const usageInvite = open && section === "ai" && !draft?.privacy
    ? draft?.providers.find((provider) => provider.id === draft.inviteService) : undefined;
  const inviteUsage = useInviteUsage(usageInvite ?? null);
  const uiLang = useAppearance((s) => s.uiLang);
  const testAbort = useRef<AbortController | null>(null);
  // Narrow windows: whether more section tabs are off to the right.
  const tabs = useRef<HTMLElement>(null);
  const [moreTabs, setMoreTabs] = useState(false);
  const updateMoreTabs = useCallback(() => {
    const el = tabs.current;
    setMoreTabs(!!el && el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);
  useEffect(() => {
    if (!open) return;
    // The section shown is the tab in view.
    requestAnimationFrame(() => {
      tabs.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      updateMoreTabs();
    });
    window.addEventListener("resize", updateMoreTabs);
    return () => window.removeEventListener("resize", updateMoreTabs);
  }, [open, section, updateMoreTabs]);
  // A model list opened inside the page is brought into view once it has unfolded.
  useEffect(() => {
    if (!picking) return;
    const timer = setTimeout(
      () => document.querySelector(`[data-job="${picking}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      320,
    );
    return () => clearTimeout(timer);
  }, [picking]);
  // Jobs whose model was changed in this dialog; the others follow the server.
  const touched = useRef(new Set<Role>());
  const loadModels = useCallback(() => {
    setCatalogState("loading");
    api<ModelCatalog>("/api/models")
      .then((catalog) => {
        setModels(catalog);
        setCatalogState("ready");
      })
      .catch((error) => setCatalogState(error instanceof Error ? error.message : t("模型列表加载失败", "Could not load the model list")));
  }, [t]);
  const configReady = !!config;
  useEffect(() => {
    if (open) {
      if (!config) return;
      touched.current.clear();
      setDraft(config);
      loadModels();
      if (requested === "interpreter") setSection("advanced");
      else if (isSection(requested)) setSection(requested);
      else if (config && !config.available) setSection("ai");
      setAdding(intent === "add-service");
    } else {
      setAdding(false);
      testAbort.current?.abort();
      setTesting("");
      setPicking(null);
      setResult("");
    }
    // An early click waits for the first configuration. Later refreshes must
    // preserve any edits already made in this draft.
  }, [open, configReady]);
  // Services are saved the moment they change; the draft follows them. Jobs
  // not changed here take what the server now has (adding OpenRouter sets a
  // deep model there, and Save must not undo it), and a job that pointed at a
  // deleted service goes back to automatic.
  useEffect(() => {
    if (!config) return;
    setDraft((d) => {
      if (!d) return d;
      const ids = new Set(config.providers.map((p) => p.id));
      const merged: Partial<Record<Role, string>> = {};
      for (const role of ROLES as Role[]) {
        const ref = touched.current.has(role) ? d.roles[role] : config.roles[role];
        if (ref !== undefined) merged[role] = ref;
      }
      const roles = Object.fromEntries(
        Object.entries(merged).flatMap(([role, ref]) => {
          const parsed = parseRef(ref);
          if (!parsed || ids.has(parsed.id)) return [[role, ref]];
          return role === "deep" || role === "notes" || role === "embed" ? [] : [[role, "auto"]];
        }),
      );
      return { ...d, providers: config.providers, roles, inviteService: config.inviteService, inviteDeepModel: config.inviteDeepModel };
    });
  }, [config?.providers]);
  const errors = useMemo(
    () =>
      models.services
        .filter((service) => service.error)
        .map((service) => ({ source: service.name, message: friendlyError(service.error!, t) })),
    [models, t],
  );
  if (!draft) return null;
  const set: SetDraft = (patch) => setDraft((d) => (d ? { ...d, ...patch } : d));

  async function save() {
    setSaving(true);
    try {
      // These settings are saved where they are edited.
      const { providers, resolved, localBaseUrl, localModel, localEmbedModel, presets, activePresetId, ...body } = draft!;
      const next = await api<AiConfig>("/api/config", { method: "PUT", body: JSON.stringify(body) });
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
    let content = "",
      notice = "";
    const ttft = (ms?: number) => `${t("首字", "First token")} ${((ms || 0) / 1000).toFixed(2)}s`;
    try {
      let image: string | undefined;
      if (kind === "screen") {
        const bitmap = await bitmapFromSvg(DEMO_SLIDES[1]);
        image = await blobToBase64(await encodeJpeg(bitmap, 1568, 0.82));
        bitmap.close();
      }
      const model = shown[({ translate: "translate", qa: "answer", deep: "deep", screen: "screen" } as const)[kind]]?.ref ?? "";
      await streamRequest(
        "/api/model-test",
        { model, kind, image },
        (p) => {
          if (p.type === "reset") {
            content = "";
            setResult(t("输出异常，正在重新翻译…", "Odd output; translating again…"));
          }
          // Said above the result: e.g. a model that cannot see images was given text instead.
          if (p.type === "notice" && p.notice) notice = `${p.notice}\n\n`;
          if (p.type === "delta") {
            content += p.delta || "";
            setResult(`${notice}${ttft(p.firstTokenMs)}\n\n${content}`);
          }
          if (p.type === "done")
            setResult(
              `${notice}${ttft(p.firstTokenMs)} · ${t("完整", "Total")} ${((p.totalMs || 0) / 1000).toFixed(2)}s${p.usage?.cost !== undefined ? ` · ${p.usage.estimated ? "≈" : ""}${formatCost(p.usage.cost)}` : ""}\n\n${content.replace(/---(REPLY|EN)---/, t("\n可以这样说：", "\nYou could say:"))}`,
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
  // What each job would use with the choices in this dialog, saved or not.
  const shown = resolveRoles(draft);
  // The same, the way the browser config names them, for "Where data goes".
  const shownView = Object.fromEntries(
    Object.entries(shown).map(([role, r]) => [role, r ? { ref: r.ref, provider: r.provider.id, name: r.provider.name, model: r.model, auto: r.auto } : null]),
  ) as AiConfig["resolved"];
  const invitations = draft.providers.filter((p) => p.inviteExpiresAt);
  const invite = !draft.privacy ? invitations.find((p) => p.id === draft.inviteService) : undefined;
  const pool = draft.providers.filter((p) => !p.inviteExpiresAt && (!draft.privacy || p.kind === "local"));
  const servicesFor = (cap: keyof ProviderCaps): PickerService[] =>
    pool.filter((p) => p.caps[cap]).map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
  const setRole = (role: Role, ref: string) => {
    const roles = { ...draft.roles };
    // Optional jobs have no value of their own when they follow another.
    if (ref === "auto" && (role === "deep" || role === "notes" || role === "embed")) delete roles[role];
    else roles[role] = ref;
    touched.current.add(role);
    set({ roles });
  };
  const chatNote = t(
    "价格是美元，只有部分服务会给出。本机模型免费。强制推理的模型首字更慢。",
    "Prices are in US dollars, where the service reports them. Local models are free. Models that always reason are slower to start.",
  );
  const sttNote = t(
    "语音识别的计价方式因服务商而异（按音频时长或按 token），以服务商的模型页为准。",
    "Speech recognition is billed per audio minute or per token depending on the provider; see its model page.",
  );
  const engines = pickSttEngine({
    setting: draft.sttEngine,
    privacy: draft.privacy,
    cloud: !!shown.stt,
    browser: browserSpeech(),
    desktop: isElectron,
    source: source === "demo" ? "mic" : source,
    lang: draft.meetingLang,
  });
  const v2 = (draft.speechPipeline ?? "v2") === "v2" ? v2SpeechRoutes({ ...draft, resolved: shownView }) : null;
  const engine = v2 ? (v2.plan.mode === "local" ? "local" : "cloud") : engines.system ?? engines.mic ?? "local";
  const v2Models = v2 && [v2.primary, v2.refine].filter(Boolean).map(r => r!.model).join(" + ");
  const engineLabel = (e: string) =>
    e === "cloud" ? t("云端模型", "Cloud model") : e === "browser" ? t("浏览器自带", "Built into the browser") : t("本机 Whisper", "On-device Whisper");
  const JOBS: Record<Role, { cap: keyof ProviderCaps; options: ModelOption[]; note: string }> = {
    stt: { cap: "stt", options: models.stt, note: sttNote },
    translate: { cap: "text", options: models.chat, note: chatNote },
    answer: { cap: "text", options: models.chat, note: chatNote },
    deep: { cap: "text", options: models.chat, note: chatNote },
    screen: { cap: "vision", options: models.chat.filter((m) => m.vision), note: chatNote },
    notes: { cap: "text", options: models.chat, note: chatNote },
    embed: { cap: "embed", options: models.embed, note: t("换向量模型后，之前加入的资料先按关键词检索；在资料库里点「重建索引」就会用新模型。", "After changing it, documents added earlier are found by keywords until you choose Index again for them in the documents.") },
  };
  /**
   * One job: what it actually uses (service · model), Change, and the list of
   * models that can do it. `follows` names what an optional job uses when unset.
   */
  const job = (role: Role, label: string, opts: { missing: string; test?: TestKind; extra?: ReactNode; follows?: string }) => {
    const found = role === "stt" && v2
      ? v2.plan.mode === "local" ? { provider: { name: "Whisper" }, model: draft.localStt }
        : v2.primary && { provider: { name: [v2.primary.name, v2.refine?.name].filter(Boolean).join(" + ") }, model: v2Models }
      : shown[role];
    const value = draft.roles[role] ?? "auto";
    const spec = JOBS[role];
    const available = new Set(pool.filter((provider) => provider.usable !== false && provider.caps[spec.cap]).map((provider) => provider.id));
    const options = spec.options.filter((option) => pool.some((provider) => provider.id === parseRef(option.id)?.id));
    const domestic = options.filter((option) => {
      const ref = parseRef(option.id);
      return ref && ref.model === MAINLAND_RECOMMENDATIONS[role] && available.has(ref.id) && pool.some((p) => p.id === ref.id && p.kind === "openrouter");
    }).map((option) => option.id);
    const recommended = RECOMMENDED_MODELS[role].flatMap((model) =>
      options.filter((option) => {
        const ref = parseRef(option.id);
        return ref?.model === model && available.has(ref.id);
      }).map((option) => option.id),
    );
    return (
      <div data-job={role} data-ready={String(!!found)} className="grid gap-2 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-[15px] font-medium text-fg">{label}</span>
            {found ? (
              <span className="text-[13px] leading-[1.45] break-words text-muted" data-job-model>
                {found.provider.name} · <span className="font-mono">{found.model}</span>
                {value === "auto" && <span className="text-faint"> · {opts.follows ?? t("自动", "automatic")}</span>}
              </span>
            ) : (
              <span className="text-[13px] leading-[1.45] text-warn" data-job-missing>
                <span className="font-medium">{t("未就绪", "Not ready")}</span>
                {t("：", ": ")}
                {opts.missing}
              </span>
            )}
            {opts.extra}
          </div>
          {opts.test && found && testButton(opts.test, t("测试", "Test"))}
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={picking === role}
            aria-label={t(`更改${label}用的模型`, `Change the model for ${label}`)}
            onClick={() => setPicking(picking === role ? null : role)}
          >
            {t("更改", "Change")}
          </Button>
        </div>
        <ModelPicker
          bare
          label={label}
          value={value}
          onChange={(ref) => setRole(role, ref)}
          options={options}
          services={servicesFor(spec.cap)}
          recommended={recommended}
          domestic={domestic}
          note={spec.note}
          errors={errors}
          auto={{
            label: opts.follows ?? t("自动", "Automatic"),
            hint: opts.follows ? undefined : t("按服务的顺序，用第一个能做这件事的", "The first service, in order, that can do this"),
          }}
          open={picking === role}
          onOpenChange={(next) => setPicking(next ? role : null)}
        />
        {opts.test && testResult(opts.test)}
      </div>
    );
  };
  const testButton = (kind: TestKind, label: string) => (
    <Button variant="secondary" size="sm" disabled={!!testing} onClick={() => void test(kind)}>
      {testing === kind && <LoaderCircle className="animate-spin" />}
      {label}
    </Button>
  );
  const testResult = (kind: TestKind) =>
    result && tested === kind ? (
      <div>
        <pre role="status" className="swap-in max-h-56 overflow-y-auto rounded-lg bg-bg p-3 font-sans text-[13px] leading-6 break-words whitespace-pre-wrap text-muted">
          {result}
        </pre>
      </div>
    ) : null;
  const sttService = draft.providers.find((p) => p.id === shown.stt?.provider.id);
  // OpenRouter swaps a model that cannot hear the meeting's language.
  const effectiveStt = v2 ? v2Models : shown.stt ? (sttService?.kind === "openrouter" ? sttModelFor(draft.meetingLang, shown.stt.model) : shown.stt.model) : "";
  const deepSeparate = !!draft.roles.deep;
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
              className={cn(selectClass, "w-auto max-w-full min-w-48 [field-sizing:content]")}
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
    presets: (
      <>
        <Heading title={t("我的常用方案", "My presets")}>
          {t("在新会议页应用方案。这里的重命名和删除会立即保存。", "Apply presets on the New meeting page. Renaming and deleting here take effect right away.")}
        </Heading>
        <PresetManagement />
      </>
    ),
    ai: (
      <>
        <Heading title={t("AI 服务", "AI services")}>
          {t("Gloss 通过你连接的服务调用模型。连一个就能用；连了几个时，可以在「用途」里决定每件事交给谁。", "Gloss calls models through the services you connect. One is enough; with several, Jobs decides which does what.")}
        </Heading>
        <Services catalog={models} onChanged={loadModels} adding={adding} setAdding={setAdding} onView={setServiceView} />
        {serviceView === "list" && !adding && (
          <>
            {invitations.length > 0 && !draft.privacy && (
              <Group>
                <Row label={t("模型服务", "Model service")}>
                  <select className={selectClass} aria-label={t("模型服务", "Model service")} value={draft.inviteService ?? ""}
                    onChange={(e) => set({ inviteService: e.target.value || null, inviteDeepModel: "" })}>
                    <option value="">{t("自己配置服务", "Use my own services")}</option>
                    {invitations.map((p) => <option key={p.id} value={p.id}>{p.invite?.profile === "mainland" ? t("邀请码试用 · 大陆", "Invitation trial · Mainland China") : p.invite?.profile === "direct" ? t("邀请码试用 · 直连优先", "Invitation trial · Direct APIs first") : t("邀请码试用", "Invitation trial")}</option>)}
                  </select>
                </Row>
              </Group>
            )}
            {invite && (
              <Group title={t("由邀请配置", "Configured by invitation")}
                footer={`${t("到期", "Expires")} ${new Date(invite.inviteExpiresAt!).toLocaleString(lang)}`}>
                {([
                  [t("听写", "Listening"), "stt"], [t("翻译", "Translation"), invite.defaults.translate ? "translate" : "chat"],
                  [t("实时回答、会中小结", "Answers and meeting notes"), "chat"], [t("读屏", "Screen reading"), "vision"],
                  [t("会后纪要", "Minutes"), invite.defaults.deep ? "deep" : "chat"],
                ] as const).map(([label, slot]) => (
                  <Row key={label} label={label}><span className="break-all text-[13px] text-muted">{[invite.invite?.sources[slot], invite.defaults[slot]].filter(Boolean).join(" · ")}</span></Row>
                ))}
                <Row label={t("深度回答", "Deep answers")}>
                  <span className="text-[13px] text-muted">{shown.deep?.model ?? invite.defaults.deep ?? invite.defaults.chat}</span>
                </Row>
                {(invite.invite?.deepChoices.length ?? 0) > 1 && (inviteUsage?.deepAnswers ?? 1) > 0 && (
                  <Row label={t("深度思考时换模型", "Choose a model for deep answers")}>
                    <input type="checkbox" aria-label={t("深度思考时换模型", "Choose a model for deep answers")} checked={!!draft.inviteDeepModel}
                      onChange={(e) => set({ inviteDeepModel: e.target.checked ? invite.invite!.deepChoices[0].model : "" })} />
                    {draft.inviteDeepModel && <select className={selectClass} aria-label={t("深度回答模型", "Deep answer model")}
                      value={draft.inviteDeepModel} onChange={(e) => set({ inviteDeepModel: e.target.value })}>
                      {invite.invite!.deepChoices.map(({ model, source }) => <option key={model} value={model}>{source} · {model}</option>)}
                    </select>}
                  </Row>
                )}
                {inviteUsage && <Row label={t("剩余额度", "Remaining trial allowance")}><span className="text-[13px] text-muted">{[
                  inviteUsage.speechMs === undefined ? null : t(`听写 ${Math.floor(inviteUsage.speechMs / 60_000)} 分钟`, `${Math.floor(inviteUsage.speechMs / 60_000)} listening minutes`),
                  inviteUsage.answers === undefined ? null : t(`问答 ${inviteUsage.answers} 次`, `${inviteUsage.answers} answers`),
                  inviteUsage.webSearches === undefined ? null : t(`联网 ${inviteUsage.webSearches} 次`, `${inviteUsage.webSearches} web searches`),
                  inviteUsage.deepAnswers === undefined ? null : t(`深答 ${inviteUsage.deepAnswers} 次`, `${inviteUsage.deepAnswers} deep answers`),
                  t(`总请求 ${inviteUsage.requests} 次`, `${inviteUsage.requests} requests`),
                ].filter(Boolean).join(" · ")}</span></Row>}
              </Group>
            )}
            {!invite && <>
            {(config?.privacy || draft.privacy) && (
              <Callout tone="ok">
                <ShieldCheck />
                <span>
                  {t("本机隐私模式已开启：只使用本机服务，翻译、回答、读屏和笔记都交给本机模型", "Privacy mode is on: only local services are used, and every job goes to the local model")}{" "}
                  <span className="font-mono">{shown.answer?.model ?? t("（还没选）", "(none chosen)")}</span>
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
            ) : null}
            <Group
              title={t("用途", "Jobs")}
              footer={t("每行是这件事实际会用的服务和模型。「测试」会发起一次真实请求，显示首字时间和费用。改动点「保存」后生效。", "Each row is the service and model that job really uses. Test sends one real request and shows the time to first token and the cost. Changes apply when you save.")}
            >
              {job("stt", t("听写", "Listening"), {
                missing:
                  engine === "cloud"
                    ? t("已连接的服务都不能听写。添加一个能听写的服务，或在「高级」里把听写方式改成本机 Whisper。", "None of your services can transcribe. Add one that can, or switch listening to On-device Whisper under Advanced.")
                    : t(
                        `已连接的服务都不能听写，现在用${engineLabel(engine)}。想用云端听写：添加一个能听写的服务，或在服务的「编辑」里填上听写模型。`,
                        `None of your services can transcribe, so ${engineLabel(engine)} is used. For cloud listening, add a service that can, or enter a speech model under the service's Edit.`,
                      ),
                extra: (
                  <span className="text-[13px] leading-[1.45] text-faint" data-stt-engine={engine}>
                    {t("当前方式：", "How it listens now: ")}
                    {!v2 && engines.mic && engines.system && engines.mic !== engines.system
                      ? t(`麦克风用${engineLabel(engines.mic)}，电脑声音用${engineLabel(engines.system)}`, `microphone: ${engineLabel(engines.mic)}; computer audio: ${engineLabel(engines.system)}`)
                      : engineLabel(engine)}
                    {!v2 && shown.stt && effectiveStt !== shown.stt.model ? t(`（这场会的语言改用 ${effectiveStt}）`, ` (${effectiveStt} for this meeting's language)`) : ""}
                  </span>
                ),
              })}
              {job("translate", t("翻译", "Translation"), {
                test: "translate",
                missing: t("还没有能输出文字的服务。添加一个 AI 服务，或在服务的「编辑」里填上文字模型。", "No service can write text yet. Add an AI service, or enter a text model under a service's Edit."),
              })}
              {job("answer", t("回答", "Answers"), {
                test: "qa",
                missing: t("还没有能输出文字的服务。添加一个 AI 服务，或在服务的「编辑」里填上文字模型。", "No service can write text yet. Add an AI service, or enter a text model under a service's Edit."),
              })}
              <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3.5 py-2.5">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-[var(--brand)]"
                  checked={deepSeparate}
                  disabled={!shown.answer}
                  onChange={(e) =>
                    // Back to one model: deep answers follow the answer model again.
                    setRole("deep", e.target.checked ? (config?.roles.deep ?? shown.answer?.ref ?? "auto") : "auto")
                  }
                />
                <span className="grid gap-0.5">
                  <span className="text-[15px] text-fg">{t("深度思考时用另一个模型", "Use another model for deep answers")}</span>
                  <span className="text-[13px] leading-[1.45] text-faint">
                    {t("提问框打开「深度」时，以及会后整理使用。不勾就用上面的回答模型。", "For Deep in the question box, and for minutes. Unticked: the answer model above.")}
                  </span>
                </span>
              </label>
              {deepSeparate &&
                job("deep", t("深度回答", "Deep answers"), {
                  test: "deep",
                  missing: t("这个模型所属的服务不可用了，请重新选择。", "The service of this model is no longer usable. Choose again."),
                })}
              {job("screen", t("读屏", "Screen reading"), {
                test: "screen",
                missing: t("已连接的服务都不能看图。读屏会只用本机文字识别；想让模型看截图，添加一个能看图的服务，或在服务的「编辑」里填上看图模型。", "None of your services can read images, so screens are read by on-device text recognition only. To send screenshots, add a service that can, or enter a vision model under a service's Edit."),
              })}
            </Group>
            </>}
            <WebSearchSettings privacy={draft.privacy} inviteService={draft.inviteService ?? null} />
          </>
        )}
      </>
    ),
    library: (
      <>
        <Heading title={t("保存位置", "Save location")}>
          {isWebOnly
            ? t("结束并保存的会议存在哪里。设置、密钥、资料库和术语表也都只留在这个浏览器里。", "Where meetings go when you end and save them. Settings, keys, documents and the glossary also stay in this browser only.")
            : t("结束并保存的会议放在哪个文件夹。设置、密钥、资料库和术语表不在这里，仍在 Gloss 自己的数据文件夹里。", "The folder that meetings go to when you end and save them. Settings, keys, documents and the glossary are not here; they stay in Gloss's own data folder.")}
        </Heading>
        <LibraryLocation />
        <Group>
          <Row
            label={t("保存会议时也保存画面截图", "Keep the screenshots when saving a meeting")}
            hint={t("默认不保存：会议里只留画面的标题、摘要、要点和识别出的文字。结束会议时还可以单独为那一场决定。", "Off by default: a meeting keeps only each screen's title, summary, key points and recognized text. You can still decide for one meeting when you end it.")}
          >
            <Switch checked={draft.saveScreens} onCheckedChange={(on) => set({ saveScreens: on })} aria-label={t("保存会议时也保存画面截图", "Keep the screenshots when saving a meeting")} />
          </Row>
          <Row
            label={t("保存会议时也保存录音", "Keep the recording when saving a meeting")}
            hint={isWebOnly
              ? t("默认不保存：开会时录音只临时留在这个浏览器里，结束会议时不勾选就立即删除。勾选后存进这个浏览器的会议库，回放时可以点每句话听原音。", "Off by default: during a meeting the recording is only kept temporarily in this browser, and it is deleted at the end unless you tick it. Kept recordings go to this browser's library, where the replay plays each line's original audio.")
              : t("默认不保存：开会时录音只临时留在本机，结束会议时不勾选就立即删除。勾选后存进这场会议的文件夹，回放时可以点每句话听原音。", "Off by default: during a meeting the recording is only kept temporarily on this computer, and it is deleted at the end unless you tick it. Kept recordings go into the meeting's folder, where the replay plays each line's original audio.")}
          >
            <Switch checked={draft.saveAudio} onCheckedChange={(on) => set({ saveAudio: on })} aria-label={t("保存会议时也保存录音", "Keep the recording when saving a meeting")} />
          </Row>
        </Group>
      </>
    ),
    privacy: (
      <>
        <Heading title={t("隐私", "Privacy")}>
          {t("开启本机隐私模式后，听写、翻译、回答和读屏都不调用云端服务。", "Privacy mode keeps speech recognition, translation, answers and screen reading off the cloud.")}
        </Heading>
        <PrivacySettings draft={draft} set={set} onChanged={loadModels} />
      </>
    ),
    routes: (
      <>
        <Heading title={t("数据去向", "Where data goes")}>
          {t("每件事在哪里做、数据发给谁。跟着这里的选择变化，保存前就能看到。", "Where each job runs and who receives its data. It follows the choices in this dialog, before you save.")}
        </Heading>
        <DataRoutesView config={{ ...draft, resolved: shownView, search: config?.search ?? null }} onGo={(id) => setSection(id)} />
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
        <Group>
          <div className="px-3.5"><FloatingQuestionTimeoutSetting /></div>
        </Group>
      </>
    ),
    shortcuts: isElectron && <ShortcutSettings draft={draft} set={set} />,
    help: <HelpSection onShortcuts={onHelp} onMacCheck={onMacCheck} />,
    advanced: (
      <>
        <Heading title={t("高级", "Advanced")}>
          {t("不改也能正常用。每一项写的是它会改变什么。", "Everything works without touching these. Each one says what it changes.")}
        </Heading>
        <div>
          <Fold id="speech" title={t("识别与翻译", "Recognition & translation")} summary={t("麦克风怎么识别、本地翻译、难词标注", "How the microphone is heard, on-device translation, glosses")}>
            <Group>
              <Row
                label={t("听写方式", "How speech is recognized")}
                hint={t(
                  "自动：有能听写的服务就用云端模型；没有时，只用麦克风的网页版用浏览器自带识别，其余用本机 Whisper。浏览器自带识别有临时字幕，但只听麦克风、只懂一种语言，部分地区连不上。本机 Whisper 第一次要下载模型。",
                  "Automatic: a cloud model when a service can transcribe; otherwise the browser's own recognition for microphone-only meetings in the browser, and on-device Whisper for the rest. The browser's recognition shows captions as people speak, but hears only the microphone in one language and is unreachable in some regions. On-device Whisper downloads its model the first time.",
                )}
              >
                <select
                  aria-label={t("听写方式", "How speech is recognized")}
                  className={cn(selectClass, "w-48")}
                  value={draft.privacy ? "local" : draft.sttEngine}
                  disabled={draft.privacy}
                  onChange={(e) => set({ sttEngine: e.target.value as SttEngine })}
                >
                  <option value="auto">{t("自动", "Automatic")}</option>
                  <option value="cloud">{t("云端模型", "Cloud model")}</option>
                  <option value="browser">{t("浏览器自带", "Built into the browser")}</option>
                  <option value="local">{t("本机 Whisper", "On-device Whisper")}</option>
                </select>
              </Row>
              <Row
                label={t("语音管线", "Speech pipeline")}
                hint={t(
                  "v1（稳定版）：分段上传与传统字幕。v2（实时流式）：Silero VAD 门控、实时流草稿原位定稿与用量保护。",
                  "v1 (stable): classic chunked capture. v2 (realtime): Silero VAD gate, streaming draft refined in-place, and usage governor.",
                )}
              >
                <div data-setting="speechPipeline" className="inline-flex">
                  <Segmented<SpeechPipeline>
                    label={t("语音管线", "Speech pipeline")}
                    value={draft.speechPipeline ?? "v2"}
                    onChange={(v) => set({ speechPipeline: v })}
                    options={[
                      { value: "v1", label: "v1" },
                      { value: "v2", label: "v2" },
                    ]}
                  />
                </div>
              </Row>
              <Row
                stack
                label={t("识别方案", "Recognition plan")}
                hint={(() => {
                  const chosenPlan: SttPlan = draft.privacy ? "chunked" : (draft.sttPlan ?? "auto");
                  const option = STT_PLAN_OPTIONS.find((o) => o.value === chosenPlan) ?? STT_PLAN_OPTIONS[0];
                  const hourly = estimateSttPlanHourlyUsd(chosenPlan, draft);
                  return (
                    <>
                      <span>{draft.privacy ? t("只使用已缓存的本机语音模型。", "Only cached on-device speech models are used.") : lang === "en" ? option.hint[1] : option.hint[0]}</span>{" "}
                      <span data-stt-plan-cost className="font-medium text-fg tabular-nums">
                        {draft.privacy || hourly === 0
                          ? t("预估本机 $0/小时", "Est. on-device $0/hr")
                          : t(`预估约 ${formatCost(hourly)}/小时`, `Est. ~${formatCost(hourly)}/hr`)}
                      </span>
                    </>
                  );
                })()}
              >
                <select
                  aria-label={t("识别方案", "Recognition plan")}
                  data-setting="sttPlan"
                  className={cn(selectClass, "w-full max-w-full")}
                  value={draft.privacy ? "chunked" : (draft.sttPlan ?? "auto")}
                  disabled={draft.privacy}
                  onChange={(e) => set({ sttPlan: e.target.value as SttPlan })}
                >
                  {STT_PLAN_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {lang === "en" ? opt.label[1] : opt.label[0]}
                    </option>
                  ))}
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
                      void warmOnDeviceTranslator(draft.meetingLang, draft.targetLang, draft.privacy || config?.privacy).then((ready) =>
                        toast.message(
                          ready
                            ? t("浏览器本地翻译已就绪", "On-device translation is ready")
                            : draft.privacy || config?.privacy
                              ? t("浏览器缺少已安装的翻译模型。", "No installed translation model is available for this language pair.")
                              : t("本机翻译暂不可用，会自动用云端模型", "On-device translation isn't available. The cloud model will be used."),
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
                label={t("我能听懂的语言", "Languages I understand")}
                hint={t("会议语言选「自动识别」时，这些语言的句子只标难词，不整句翻译；其他语言照常翻译。", "When the meeting language is Auto-detect, lines in these languages only get glosses; other languages are translated as usual.")}
              >
                <UnderstoodLanguageChips
                  value={draft.understood}
                  targetLang={draft.targetLang}
                  onChange={(understood) => set({ understood })}
                />
              </Row>
              <Row
                label={t("现在怎么听写", "How it listens now")}
                hint={
                  engine !== "cloud"
                    ? t("本机 Whisper 的模型在「隐私」里选。", "Choose the on-device Whisper model under Privacy.")
                    : v2 ? t("识别方案决定实时听写和分段定稿使用的模型。", "The recognition plan selects the models for live speech and refinement.")
                    : shown.stt && effectiveStt !== shown.stt.model
                      ? t("所选模型听不懂现在的会议语言，这场会自动换成它。", "The chosen model can't hear the current meeting language, so this one is used for it.")
                      : t("在「AI 服务 → 用途 → 听写」里更改模型。", "Change the model under AI services → Jobs → Listening.")
                }
              >
                {/* A model ID can be long: it breaks anywhere rather than being cut. */}
                <span className="min-w-0 text-[13px] text-muted [overflow-wrap:anywhere]">
                  {engineLabel(engine)}
                  {engine === "cloud" && effectiveStt ? <span className="font-mono"> · {effectiveStt}</span> : null}
                </span>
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
              <Row label={t("人数上限", "Speaker limit")}
                hint={t("可选。只限制自动新增的声音数，不合并已确认的人。", "Optional upper limit for new voices. Existing speakers keep their labels.")}>
                <select className={selectClass} value={draft.speakerMax ?? 0}
                  data-setting="speakerMax"
                  aria-label={t("人数上限", "Speaker limit")} disabled={!draft.diarize}
                  onChange={e => set({ speakerMax: Number(e.target.value) })}>
                  <option value={0}>{t("自动", "Automatic")}</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n}</option>)}
                </select>
              </Row>
              <Row
                label={t("会议室远场模式", "Conference room far-field mode")}
                hint={t("多人共用会议室麦克风时开启：优先流式草稿加批量定稿，并隐藏未确认的 A/B/C 说话人标号。", "For shared conference-room mics: uses streaming draft plus batch refinement and hides unconfirmed A/B/C speaker badges.")}
              >
                <Switch
                  checked={Boolean(draft.farField)}
                  onCheckedChange={(on) => set({ farField: on })}
                  aria-label={t("会议室远场模式", "Conference room far-field mode")}
                  data-setting="farField"
                />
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
            </Group>
            <Group footer={t("小结和术语表的质量和费用由它决定。", "Decides how good and how costly the running notes and the glossary are.")}>
              {job("notes", t("笔记模型", "Notes model"), {
                follows: t("跟随回答模型", "same as the answer model"),
                missing: t("还没有能输出文字的服务。", "No service can write text yet."),
              })}
            </Group>
          </Fold>
          <Fold id="screen" title={t("画面", "Screens")} summary={t("识别方式、变化灵敏度、第三栏", "Reading mode, change sensitivity, third column")}>
            <ScreenModeField draft={draft} set={set} />
            <Group>
              <Row label={t("画面变化灵敏度", "Screen change sensitivity")} hint={t("画面停稳后，变化达到所选阈值才会读取。灵敏度越高，小变化越容易触发识别，云端费用也可能增加。", "Once the screen settles, Gloss reads it when the change reaches the selected threshold. Higher sensitivity picks up smaller changes and may increase cloud costs.")} stack>
                <Segmented
                  stretch
                  label={t("画面变化灵敏度", "Screen change sensitivity")}
                  value={draft.screenSensitivity}
                  onChange={(v) => set({ screenSensitivity: v })}
                  options={[
                    { value: "low", label: t("较大变化", "Larger changes") },
                    { value: "normal", label: t("标准", "Normal") },
                    { value: "high", label: t("细微变化", "Smaller changes") },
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
          {(naturalVoiceCapable || "speechSynthesis" in window) && (
            <Fold id="interpreter" initiallyOpen={requested === "interpreter"} title={t("同传朗读", "Spoken translation")} summary={t("音色、语速和试听", "Voice, speed and preview")}>
              <InterpreterSettings targetLang={draft.targetLang} draftPrivacy={draft.privacy} />
            </Fold>
          )}
          <Fold id="endpoints" title={t("资料搜索与下载", "Document search & downloads")} summary={t("向量模型、下载镜像", "Embedding model, download mirror")}>
            <Group
              title={t("让资料搜索更准", "Better document search")}
              footer={t("有了向量模型，问法和资料里的写法不一样也能找到对应的段落。没有时只按关键词找。各服务的接口地址在「AI 服务」里服务的「编辑」中修改。", "With an embedding model, a passage is found even when the question is worded differently from the document. Without one, search is by keywords only. A service's address is changed under its Edit in AI services.")}
            >
              {job("embed", t("向量模型", "Embedding model"), {
                missing: t("已连接的服务都没有向量模型，资料只按关键词检索。可以在服务的「编辑」里填上向量模型。", "None of your services has an embedding model, so documents are searched by keywords. Enter one under a service's Edit."),
              })}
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
        onOpenAutoFocus={() => {
          trigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          const target = trigger.current?.isConnected ? trigger.current : document.querySelector<HTMLElement>('header [data-action="open-settings"]');
          if (target) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
        // On a phone, clear of the notch and the home indicator as well.
        className="h-[min(760px,calc((100dvh_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom))/var(--ui-zoom,1)_-_2rem))] max-w-[920px] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:grid-cols-[208px_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)_auto]"
        onEscapeKeyDown={(e) => {
          // Esc closes an open model list before the whole dialog.
          if (picking) {
            e.preventDefault();
            setPicking(null);
          }
        }}
      >
        {/* Narrow: the sections are a row of tabs that scrolls sideways, kept clear of the close button, with a fade while more are off to the right. */}
        <div className="relative min-w-0 border-b border-line bg-bg max-sm:pr-12 sm:contents">
        <aside
          ref={tabs}
          onScroll={updateMoreTabs}
          className="flex gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none] sm:row-span-2 sm:flex sm:flex-col sm:overflow-y-auto sm:border-r sm:border-line sm:bg-bg sm:px-3 sm:pt-5 sm:pb-3"
        >
          <DialogTitle className="hidden px-2.5 pb-3 text-[15px] sm:block">{t("设置", "Settings")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("选择设置分类。使用帮助里可以查看快捷键和新手引导。", "Choose a settings category. Open Help for keyboard shortcuts and the meeting guide.")}
          </DialogDescription>
          {[true, false].map((basic) => (
            <div key={String(basic)} className={cn("flex gap-1 sm:grid sm:gap-0.5", !basic && "sm:mt-3 sm:border-t sm:border-line sm:pt-3")}>
              {basic && <p className="hidden px-2.5 pb-1 text-[12px] font-semibold text-faint sm:block">{t("基础", "Basics")}</p>}
              {SECTIONS.filter((s) => s.basic === basic && (s.id !== "shortcuts" || isElectron)).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-section={s.id}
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
          <span data-app-version className="mt-auto hidden px-2.5 pt-4 font-mono text-[12px] text-faint sm:block">
            Gloss v{APP_VERSION}
          </span>
        </aside>
        {moreTabs && (
          <span aria-hidden data-more-tabs className="pointer-events-none absolute inset-y-0 right-12 flex w-10 items-center justify-end bg-gradient-to-l from-bg to-transparent pr-1 text-faint sm:hidden">
            <ChevronRight className="size-4" />
          </span>
        )}
        </div>
        <div className="min-h-0 overflow-y-auto">
          <div key={section} className="swap-in mx-auto grid max-w-[640px] gap-5 px-5 py-6 sm:px-8 sm:pt-7">
            {content[section]}
          </div>
        </div>
        <footer className="flex items-center gap-2 border-t border-line bg-elevated px-5 py-3 sm:col-start-2">
          {section !== "help" && (
            <Button size="sm" variant="ghost" className="sm:hidden" onClick={() => setSection("help")}>
              <CircleHelp />{t("使用帮助", "Help")}
            </Button>
          )}
          {section !== "presets" && (
            <p className="hidden min-w-0 flex-1 truncate text-[13px] text-faint md:block">
              {section === "look"
                ? t("外观已经生效；其余改动点「保存」后生效。", "Appearance has applied; other changes take effect when you save.")
                : t("改动点「保存」后生效；服务的增删改立即保存。", "Changes apply when you save; services are saved as you change them.")}
            </p>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" className="h-9" onClick={() => onOpenChange(false)}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              variant="brand"
              size="sm"
              className="h-9 px-4"
              disabled={saving}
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

/** Preserve normal editing keys and let the user type any chord the OS intercepts. */
function recordedShortcut(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.repeat || event.nativeEvent.isComposing || event.getModifierState("AltGraph")) return;
  const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (!ctrlKey && !metaKey && !altKey && !/^F\d{1,2}$/.test(key)) return;
  if (!altKey && (ctrlKey || metaKey) && /^(?:[acvxyz]|Backspace|Delete|Home|End|ArrowLeft|ArrowRight)$/i.test(key)) return;
  const last = key === " " ? "Space" : key === "+" ? "Plus" : key.replace(/^Arrow/, "");
  const chord = [ctrlKey && "Ctrl", metaKey && (shortcutPlatform === "darwin" ? "Command" : "Super"),
    altKey && "Alt", shiftKey && "Shift", last].filter(Boolean).join("+");
  if (normalizeAccelerator(chord)) return chord;
}

/** Accelerator text stays editable even when an existing system binding intercepts the chord. */
function ShortcutSettings({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const saved = useGlossStore((s) => s.config?.globalShortcuts);
  const unavailable = useUnavailableShortcuts(true, saved);

  const overrides = draft.globalShortcuts ?? {};
  const defaults = resolveGlobalShortcuts({}, shortcutPlatform).bindings;
  const current = resolveGlobalShortcuts(saved, shortcutPlatform).bindings;
  const { bindings, errors, clickThroughAvailable } = resolveGlobalShortcuts(overrides, shortcutPlatform);
  const warnings = knownShortcutWarnings(bindings, shortcutPlatform);
  const actions: ShortcutAction[] = shortcutPlatform === "darwin" ? [...GLOBAL_SHORTCUT_ACTIONS, "hide"] : GLOBAL_SHORTCUT_ACTIONS;
  const edit = (action: ShortcutAction, value?: string) => {
    const next = { ...overrides };
    if (value === undefined) delete next[action];
    else next[action] = value;
    set({ globalShortcuts: next });
  };
  return (
    <>
      <Heading title={t("全局快捷键", "Global shortcuts")}>
        {t("在其他应用中也能使用。按下组合键或输入写法（如 Ctrl+Alt+K），保存后立即生效。", "These work in other apps too. Press a shortcut or type it out (e.g. Ctrl+Alt+K). Save to apply it immediately.")}
      </Heading>
      <Group>
        {actions.map((action) => {
          const label = t(...GLOBAL_SHORTCUT_LABELS[action]);
          const error = errors.find((item) => item.action === action);
          const warning = warnings.find((item) => item.action === action);
          const occupied = current[action] === bindings[action] && Boolean(unavailable?.includes(action));
          const disabled = !bindings[action];
          const effective = formatAccelerator(bindings[action], shortcutPlatform);
          return (
            <div key={action} data-shortcut={action} className="grid gap-1.5 px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label htmlFor={`shortcut-${action}`} className="text-[15px] font-medium">{label}</label>
                <span className={cn("text-[13px]", occupied ? "text-warn" : "text-muted")}>
                  {occupied ? t("系统占用或不可用", "In use or unavailable") : disabled ? t("已停用", "Disabled") : effective}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Input
                  id={`shortcut-${action}`}
                  className="min-w-32 flex-1 font-mono text-[13px]"
                  maxLength={60}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={t("已停用", "Disabled")}
                  value={overrides[action] ?? defaults[action] ?? ""}
                  aria-invalid={!!error}
                  onKeyDown={(event) => {
                    const chord = recordedShortcut(event);
                    if (!chord) return;
                    event.preventDefault();
                    event.stopPropagation();
                    edit(action, chord);
                  }}
                  onChange={(event) => edit(action, event.target.value)}
                />
                <Button size="sm" variant="ghost" aria-label={t(`停用${label}`, `Disable ${label}`)}
                  disabled={overrides[action] === ""} onClick={() => edit(action, "")}>
                  {t("停用", "Disable")}
                </Button>
                <Button size="sm" variant="ghost" aria-label={t(`恢复默认快捷键 · ${label}`, `Reset shortcut for ${label}`)}
                  disabled={overrides[action] === undefined} onClick={() => edit(action)}>
                  <RotateCcw />{t("默认", "Reset")}
                </Button>
              </div>
              {error && <p role="status" className="text-[13px] text-danger">{t(...error.message)}</p>}
              {warning && <p className="text-[13px] leading-5 text-muted">{t(...warning.message)}</p>}
              {action === "clickthrough" && (!clickThroughAvailable || occupied) && (
                <p className="text-[13px] text-warn">{t("恢复键不可用时，悬浮窗会保留鼠标操作。", "The floating window stays interactive without a working recovery shortcut.")}</p>
              )}
            </div>
          );
        })}
      </Group>
      <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => set({ globalShortcuts: {} })}>
        <RotateCcw />{t("恢复全部默认快捷键", "Reset all shortcuts")}
      </Button>
    </>
  );
}

/** Network errors in words a person can act on. */
function friendlyError(message: string, t: T) {
  if (/fetch failed|ECONNREFUSED|ENOTFOUND/i.test(message)) return t("连接不上", "Can't connect");
  if (/timeout|timed out|aborted due to timeout/i.test(message)) return t("连接超时", "Timed out");
  return message;
}

type LocalStatus = { baseUrl: string; reachable: boolean; models: { id: string; vision?: boolean }[]; error?: string; code?: "address" };
type OcrInfo = { supported: boolean; languages: string[]; platform: string; engine?: "paddle" | "windows" };
/** What the text recognition of this computer can do; none when it cannot be asked. */
const readOcr = () =>
  api<OcrInfo>("/api/ocr")
    .then((info) => ({ supported: !!info.supported, languages: info.languages ?? [], platform: info.platform ?? "", engine: info.engine }))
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

/**
 * Privacy mode: the switch, what it still needs, the local model server and
 * the local speech model. The server's address and model belong to the local
 * service and are saved as they change, like every other service.
 */
function PrivacySettings({ draft, set, onChanged }: { draft: AiConfig; set: SetDraft; onChanged: () => void }) {
  const { tr: t } = useTr();
  const saved = useGlossStore((s) => s.config);
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [ocr, setOcr] = useState<OcrInfo | null>(null);
  const [checking, setChecking] = useState<"" | "server" | "screen">("");
  const [address, setAddress] = useState(saved?.localBaseUrl ?? "");
  const stt = useLocalStt();
  const localModel = saved?.localModel ?? "";
  async function check(what: "server" | "screen" = "server") {
    setChecking(what);
    try {
      if (address.trim() !== saved?.localBaseUrl) setAddress((await saveConfig({ localBaseUrl: address })).localBaseUrl);
      setStatus(await api<LocalStatus>("/api/local"));
      if (what === "screen") setOcr(await readOcr());
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("检测失败", "Check failed"));
    } finally {
      setChecking("");
    }
  }
  async function chooseModel(model: string) {
    try {
      await saveConfig({ localModel: model });
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
    }
  }
  useEffect(() => {
    void api<LocalStatus>("/api/local").then(setStatus).catch(() => {});
    void readOcr().then(setOcr);
  }, []);
  const models = status?.models ?? [];
  const local = (id: string) => id;
  const chosen = models.find((m) => m.id === localModel);

  // Speech: Whisper in the browser.
  const offline = draft.privacy || !!saved?.privacy;
  const checkSpeech = () => void loadLocalStt(draft.localStt, draft.hfMirror, offline).catch((e) => toast.error(e.message));
  const sttReady = stt.status === "ready" && stt.model === draft.localStt;
  const sttText = sttReady
    ? t(`已就绪 · ${stt.device === "webgpu" ? "显卡（WebGPU）" : "CPU"}`, `Ready · ${stt.device === "webgpu" ? "graphics card (WebGPU)" : "CPU"}`)
    : stt.status === "loading"
      ? offline ? t("正在加载缓存…", "Loading from cache…") : t(`正在下载并加载 ${stt.progress}%`, `Downloading and loading ${stt.progress}%`)
      : stt.status === "error"
        ? stt.error
        : offline ? t("点「检测」加载已缓存的语音模型。", "Check loads the cached speech model.")
          : t("本机语音模型还没有下载。点「检测」下载并加载。", "The local speech model is not downloaded yet. Check downloads and loads it.");
  // Translation and answers: the local model server and a model on it.
  const chatReady = !status ? null : status.reachable && !!chosen;
  const chatText = !status
    ? t("正在检查…", "Checking…")
    : status.code === "address"
      ? t(`${status.baseUrl} 不是本机或局域网地址，不会使用。请改成本机地址，例如 http://127.0.0.1:11434/v1。`, `${status.baseUrl} is not on this computer or the local network, so it is not used. Change it to a local address, e.g. http://127.0.0.1:11434/v1.`)
      : !status.reachable
      ? t(`连不上本机模型服务（${status.baseUrl}）。请先启动 Ollama 或 LM Studio。`, `Cannot reach the local model server (${status.baseUrl}). Start Ollama or LM Studio first.`)
      : !localModel
        ? t("服务已连接，还没有选本机模型。", "The server is connected; no local model is chosen yet.")
        : !chosen
          ? t(`服务里没有 ${local(localModel)}，请重新选一个。`, `The server has no ${local(localModel)}. Choose another.`)
          : t(`已就绪 · ${local(localModel)}`, `Ready · ${local(localModel)}`);
  // Screens: the system's text recognition, or a local model that reads images.
  // Online, the browser's text recognition needs no languages set up.
  const ocrReady = !!ocr?.supported && (isWebOnly || ocr.languages.length > 0);
  const screenReady = !ocr || !status ? null : ocrReady || !!chosen?.vision;
  const screenText =
    !ocr || !status
      ? t("正在检查…", "Checking…")
      : ocrReady
        ? isWebOnly
          ? t("已就绪 · 浏览器自带的文字识别", "Ready · the browser's own text recognition")
          : t(`已就绪 · 本机文字识别（${ocr.languages.join("、")}）`, `Ready · on-device text recognition (${ocr.languages.join(", ")})`)
        : chosen?.vision
          ? t(`已就绪 · 用 ${local(chosen.id)} 看图`, `Ready · ${local(chosen.id)} reads the images`)
          : isWebOnly
            ? t("这个浏览器没有自带的文字识别，读屏需要选一个能看图的本机模型。", "This browser has no text recognition of its own; screen reading needs a local model that reads images.")
          : isMacDesktop
            ? ocr.engine === "paddle"
              ? t("PaddleOCR 尚未下载。隐私模式下不会下载模型，可选择已就绪的本机看图模型。", "PaddleOCR is not cached. Privacy mode blocks downloads. You can choose a local vision model that is already available.")
              : t("无法检测本机文字识别，请重新检测或选择本机看图模型。", "Could not check on-device text recognition. Retry or choose a local vision model.")
          : ocr.engine === "paddle"
            ? t("首次读屏将下载本机 PaddleOCR 模型，下载完成后可离线使用。", "The first screen read downloads PaddleOCR. The cached model works offline.")
          : ocr.supported
            ? t("缺文字识别语言：在 Windows 设置 → 时间和语言 → 语言里添加。", "No text recognition language: add one in Windows Settings → Time & language → Language.")
            : t("本机文字识别只支持 Windows；这里需要选一个能看图的本机模型。", "On-device text recognition is Windows-only; here a local model that reads images is needed.");
  return (
    <>
      <Group>
        <Row
          label={t("本机隐私模式", "Privacy mode")}
          hint={t(
            "打开后什么都不发到云端：语音在浏览器里识别，翻译、回答、小结和会后整理都交给本机模型，屏幕只用本机识别。效果和速度取决于你的电脑和所选的模型。",
            "Nothing goes to the cloud: speech is recognized in the browser; translation, answers, notes and minutes use a local model; screens are read on this computer. Quality and speed depend on your computer and model.",
          )}
        >
          <Switch checked={draft.privacy} onCheckedChange={(on) => set({ privacy: on })} aria-label={t("本地隐私模式", "Privacy mode")} />
        </Row>
        {!isWebOnly && (
          <Row
            label={t("隐私模式下允许已配对的局域网手机副屏", "Allow paired local-network companion screen in privacy mode")}
            hint={t("仅通过当前局域网向你手动批准的手机加密同步当场字幕、回答与提词。仍会阻止所有公网和云端请求。", "Only phones you approve receive live captions, answers and speaker cues over an encrypted connection on this network. Public internet and cloud requests stay blocked.")}
          >
            <Switch
              checked={draft.privacyAllowCompanion === true}
              onCheckedChange={(on) => set({ privacyAllowCompanion: on })}
              aria-label={t("隐私模式下允许已配对的局域网手机副屏", "Allow paired local-network companion screen in privacy mode")}
            />
          </Row>
        )}
      </Group>
      <Group title={t("本机模式需要的三样", "What privacy mode needs")}>
        <Readiness
          label={t("语音识别", "Speech")}
          ready={stt.status === "loading" ? null : sttReady}
          text={sttText}
          busy={stt.status === "loading"}
          onCheck={checkSpeech}
        />
        <Readiness label={t("翻译和回答", "Translation & answers")} ready={chatReady} text={chatText} busy={checking === "server"} onCheck={() => void check("server")} />
        <Readiness label={t("读屏", "Screens")} ready={screenReady} text={screenText} busy={checking === "screen"} onCheck={() => void check("screen")} />
      </Group>
      <Group
        title={t("本机模型服务", "Local model server")}
        footer={
          t("Ollama 默认 http://127.0.0.1:11434/v1，LM Studio 默认 http://127.0.0.1:1234/v1。只接受本机或局域网地址。", "Ollama listens on http://127.0.0.1:11434/v1 and LM Studio on http://127.0.0.1:1234/v1 by default. Only local or LAN addresses are accepted.") +
          (isWebOnly
            ? t("在线版由浏览器直接连接它，它要允许这个网站跨域访问（Ollama 设置 OLLAMA_ORIGINS，LM Studio 打开 CORS）。", " Online, the browser connects to it directly, so it must allow this site's cross-origin requests (OLLAMA_ORIGINS for Ollama, the CORS switch in LM Studio).")
            : "")
        }
      >
        <Row stack label={t("服务地址", "Address")}>
          <Input
            aria-label={t("本机模型服务地址", "Local model server address")}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onBlur={() => address.trim() !== saved?.localBaseUrl && void check("server")}
            spellCheck={false}
          />
        </Row>
        <Row
          label={t("本机模型", "Local model")}
          hint={t("所有任务都用它，选了就保存。建议 7B–14B 的指令模型，如 qwen3:8b、gemma3:12b；能看图的模型也会用来读图表。", "Used for every job, and saved when chosen. A 7B–14B instruct model works well, e.g. qwen3:8b or gemma3:12b; a vision model also reads charts.")}
        >
          <select
            aria-label={t("本机模型", "Local model")}
            className={cn(selectClass, "w-52")}
            value={localModel}
            onChange={(e) => void chooseModel(e.target.value)}
          >
            <option value="">{models.length ? t("请选择", "Choose…") : t("（先检测服务）", "(check the server first)")}</option>
            {localModel && !chosen && (
              <option value={localModel}>
                {local(localModel)} {t("（未检测到）", "(not found)")}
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
        footer={t("请在开启隐私模式前下载语音模型。隐私模式只加载浏览器已缓存的模型。", "Download the speech model before enabling privacy mode. Privacy mode only loads models cached in the browser.")}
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
              onClick={checkSpeech}
            >
              {stt.status === "loading" && <LoaderCircle className="animate-spin" />}
              {sttReady ? t("已就绪", "Ready") : offline ? t("加载缓存", "Load from cache") : t("下载并加载", "Download and load")}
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
function InterpreterSettings({ targetLang, draftPrivacy }: { targetLang: string; draftPrivacy: boolean }) {
  const { lang, tr: t } = useTr();
  const prefs = useInterpreter();
  const privacy = useGlossStore((s) => !!s.config?.privacy);
  const model = useLocalVoice();
  const [voices, setVoices] = useState(() => systemVoicesFor(targetLang));
  const mandarin = /^(zh|zh-CN|zh-Hans)$/i.test(targetLang);
  useEffect(() => {
    const load = () => setVoices(systemVoicesFor(targetLang));
    load();
    window.speechSynthesis?.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", load);
  }, [targetLang, privacy]);
  useEffect(() => { if (mandarin && naturalVoiceCapable) void refreshLocalVoice(); }, [mandarin]);
  const localOffered = mandarin && naturalVoiceCapable && model.available;
  const savedLocal = mandarin && (prefs.voice === "gloss-local:female" || prefs.voice === "gloss-local:male");
  const localSelected = localOffered && savedLocal;
  // Keep the stored preference when switching languages or running on an older server.
  const selected = savedLocal || voices.some(v => v.voiceURI === prefs.voice) ? prefs.voice : "";
  const blocked = interpretationBlocked(targetLang, selected) || (savedLocal && !localOffered && !voices.some(v => v.localService));
  const voiceLabel = t(`声音（${langLabel(targetLang, lang)}）`, `Voice (${langLabel(targetLang, lang)})`);
  const percentage = model.total > 0 ? Math.min(100, Math.round(100 * model.bytes / model.total)) : undefined;
  const downloadMiB = model.total > 0 ? Math.round(model.total / 1_048_576 * 10) / 10 : 30;
  const startAudio = () => {
    unlockInterpreterAudio();
    warmInterpreterVoice(targetLang, selected);
  };
  return (
    <Group
      footer={t("请戴耳机，避免麦克风收进译文。转写栏的耳机按钮可以随时开关朗读。", "Wear headphones to keep translations out of the microphone. Use the headphones button in the transcript to turn reading on or off.")}
    >
      <Row
        label={t("在耳机里读出对方的译文", "Read their translations aloud")}
        hint={
          blocked ? t("当前译文语言没有可用音色。可以选择本机音色，或在系统设置中添加语音。", "No voice is available for this language. Choose an on-device voice or add a voice in system settings.") : undefined
        }
      >
        <Switch checked={prefs.on && !blocked} disabled={blocked} onCheckedChange={(on) => { if (on) startAudio(); prefs.set({ on }); }} aria-label={t("同传朗读", "Spoken translation")} />
      </Row>
      <Row stack label={voiceLabel} htmlFor="interpreter-voice" hint={privacy
        ? t("隐私模式仅列出在本机朗读的音色。", "Privacy mode only shows on-device voices.")
        : voices.some(v => !v.localService) ? t("使用在线音色时，系统会将译文发给语音服务。", "With an online voice, your system sends the translation to its speech service.") : undefined}>
        <select id="interpreter-voice" className={cn(selectClass, "w-full")} value={selected} onChange={(e) => prefs.set({ voice: e.target.value })}>
          <option value="">{localOffered && model.ready ? t("自动选择 · 本机中文女声", "Automatic · on-device Mandarin female voice") : t("自动选择 · 系统音色", "Automatic · system voice")}</option>
          {savedLocal && !localOffered && <option value={prefs.voice} disabled>{t("本机语音包不可用 · 仅用系统本机音色", "On-device pack unavailable · local system voices only")}</option>}
          {localOffered && <optgroup label={t("免费本机自然语音", "Free on-device natural voices")}>
            <option value="gloss-local:female">{t("中文自然女声 · 本机", "Natural Mandarin · Female · On device")}</option>
            <option value="gloss-local:male">{t("中文自然男声 · 本机", "Natural Mandarin · Male · On device")}</option>
          </optgroup>}
          {voices.length > 0 && <optgroup label={t("系统音色", "System voices")}>
            {voices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name}{v.localService === false && t(" · 在线", " · Online")}</option>)}
          </optgroup>}
        </select>
      </Row>
      {localOffered && (localSelected || model.downloading) && (
        <Row stack label={t("本机语音包", "On-device voice pack")} hint={model.ready
          ? t("男女声均已就绪，可离线使用。", "Both voices are ready for offline use.")
          : privacy || draftPrivacy ? t("请在开启隐私模式前下载语音包。", "Download the voice pack before enabling privacy mode.")
          : t(`男女声共用约 ${downloadMiB} MiB。首次下载后可离线朗读，开启所选音色也会开始下载。`, `Both voices share a ${downloadMiB} MiB download. Enabling the selected voice also starts the download. After that, reading works offline.`)}>
          {model.downloading ? <div role="status" className="grid gap-1">
            <span className="text-[13px] text-muted">{t("正在下载语音包", "Downloading voice pack")}{percentage !== undefined && ` · ${percentage}%`}</span>
            <progress aria-label={t("下载进度", "Download progress")} max={100} value={percentage} className="h-1 w-full accent-brand" />
          </div> : !model.ready && <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={privacy || draftPrivacy} onClick={() => void prepareLocalVoice()}>{model.error ? t("重试下载", "Retry download") : t("下载语音包", "Download voice pack")}</Button>
            {model.error && <span role="alert" className="text-[13px] text-danger">{t("未能下载。请检查网络或下载镜像。", "Download failed. Check your connection or download mirror.")}</span>}
          </div>}
        </Row>
      )}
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
        <Button size="sm" variant="secondary" disabled={blocked || (localSelected && !model.ready)} onClick={() => {
          startAudio();
          interpreter.say(VOICE_SAMPLE[targetLang] ?? VOICE_SAMPLE.en, targetLang);
        }}>
          <Volume2 />
          {t("播放一句", "Play a line")}
        </Button>
        {localSelected && model.ready && model.error === "playback" && <span role="alert" className="text-[13px] text-danger">{t("播放失败，请重试。", "Playback failed. Try again.")}</span>}
      </Row>
    </Group>
  );
}



/** How screens are read, including the on-device PaddleOCR fallback. */
function ScreenModeField({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  const [ocr, setOcr] = useState<OcrInfo | null>(null);
  useEffect(() => {
    void readOcr().then(setOcr);
  }, []);
  const unsupported = ocr !== null && !ocr.supported;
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
      <Row label={t("自动或手动读屏", "Screen reading trigger")}><ScreenManualOption /></Row>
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
              title: unsupported ? t("本机识字服务暂不可用", "Local text recognition is unavailable") : undefined,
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
        ) : ocr.engine === "paddle" ? (
          <p className="text-[13px] leading-5 text-muted">
            {ocr.languages.length ? t("PaddleOCR 本机模型已就绪。", "The on-device PaddleOCR model is ready.")
              : isMacDesktop && draft.privacy
                ? t("本机没有缓存 PaddleOCR。隐私模式下不会下载模型。", "PaddleOCR is not cached. Privacy mode blocks model downloads.")
              : t("首次读屏将下载本机 PaddleOCR 模型，之后可离线识字。", "The first read downloads the on-device PaddleOCR model. It then works offline.")}
          </p>
        ) : unsupported ? (
          <p className="text-[13px] leading-5 text-warn">{t("暂时无法检查本机识字服务。", "Cannot check local text recognition right now.")}</p>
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

/** What colleagues call the user, and whether to be alerted when they do. */
function NameAndAlert({ draft, set }: { draft: AiConfig; set: SetDraft }) {
  const { tr: t } = useTr();
  return (
    <Group footer={t("什么时候算点到你、要不要响一声，在「高级 → 提醒」里。", "What counts as being addressed, and the sound, are under Advanced → Alerts.")}>
      <Row
        stack
        label={t("同事怎么称呼你", "What colleagues call you")}
        hint={t("按回车或逗号添加英文名、中文名或昵称，也可以一次粘贴多个称呼。", "Press Enter or comma to add a name or nickname, or paste several at once.")}
      >
        <MeetingNamesInput names={draft.myNames} onChange={myNames => set({ myNames })} />
      </Row>
      <Row
        label={t("被点名时提醒", "Alert me when addressed")}
        hint={isMacDesktop
          ? t("程序坞中的 Gloss 图标会提醒你。已打开的悬浮窗会显示回答卡，未打开时不会自动弹出。", "The Gloss icon in the Dock alerts you. Answers appear in the floating window only if you opened it.")
          : t("悬浮窗闪一下并显示回答卡。桌面版还会闪任务栏，悬浮窗没开时自动弹出（不抢焦点）。", "The floating window flashes and shows the answer card. The desktop app also flashes the taskbar and opens the floating window without taking focus.")}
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
  const screensColumn = useAppearance((s) => !s.screensColumnHidden);
  return (
    <Row
      label={t("宽屏读屏时展开画面栏", "Show the screens column when sharing on wide windows")}
      hint={t("字幕、画面与回答三栏放得下时自动展开，较窄时在字幕区查看。", "Show screens between the transcript and answers when all three fit. Narrow windows keep the screen above the transcript.")}
    >
      <Switch
        checked={screensColumn}
        onCheckedChange={(on) => useAppearance.getState().set({ screensColumn: on })}
        aria-label={t("宽屏读屏时展开画面栏", "Show screens in a third column")}
      />
    </Row>
  );
}

function HelpSection({ onShortcuts, onMacCheck }: { onShortcuts: () => void; onMacCheck?: () => void }) {
  const { tr: t } = useTr();
  const [step, setStep] = useState<number | null>(null);
  const steps = [
    { title: t("连接 AI 服务", "Connect an AI service"), description: invitationGuide(t) },
    ...meetingGuide(t),
  ];
  return (
    <>
      <Heading title={t("使用帮助", "Help")} />
      <Group>
        <Row label={t("第三方许可证", "Third-party licenses")}>
          <div className="flex flex-wrap gap-3 text-sm text-brand">
            <a href="/THIRD_PARTY_NOTICES.md" download className="hover:underline">{t("发行声明", "Distribution notices")}</a>
            {import.meta.env.PROD && <a href="/frontend-licenses.md" download className="hover:underline">{t("组件许可证", "Component licenses")}</a>}
          </div>
        </Row>
        <Row label={t("新手引导", "Meeting guide")} hint={t("会中也可以边听边看。", "You can read it while listening to a meeting.")}>
          <Button size="sm" variant="secondary" aria-expanded={step !== null} onClick={() => setStep(step === null ? 0 : null)}>
            {step === null ? t("打开新手引导", "Open meeting guide") : t("收起引导", "Close guide")}
          </Button>
        </Row>
        {step !== null && (
          <div className="grid gap-3 px-3.5 pb-4" data-help-guide>
            <div className="grid gap-1" aria-live="polite">
              <h3 className="text-[15px] font-semibold">{steps[step].title} <span className="font-normal text-muted">{step + 1} / {steps.length}</span></h3>
              <p className="text-[14px] leading-relaxed text-muted">{steps[step].description}</p>
            </div>
            <div className="flex gap-2">
              {step > 0 && <Button size="sm" variant="secondary" onClick={() => setStep(step - 1)}>{t("上一步", "Back")}</Button>}
              <Button size="sm" variant="secondary" onClick={() => setStep(step === steps.length - 1 ? null : step + 1)}>
                {step === steps.length - 1 ? t("完成", "Done") : t("下一步", "Next")}
              </Button>
            </div>
          </div>
        )}
        {onMacCheck && (
          <Row label={t("设备与收音自检", "Mac audio & device check")} hint={t("在本机检查芯片、组件与两路收音电平。", "Check CPU, components and audio input levels on this Mac.")}>
            <Button size="sm" variant="secondary" onClick={onMacCheck}>{t("检查这台 Mac", "Check this Mac")}</Button>
          </Row>
        )}
        <Row label={t("快捷键", "Keyboard shortcuts")}>
          <Button size="sm" variant="secondary" onClick={onShortcuts}>{t("查看快捷键", "View shortcuts")}</Button>
        </Row>
        <Row label={t("当前版本", "Version")}>
          <span data-help-version className="font-mono text-[13px] text-muted">Gloss v{APP_VERSION}</span>
        </Row>
      </Group>
    </>
  );
}

function Appearance() {
  const { tr: t } = useTr();
  const theme = useAppearance((s) => s.theme),
    scale = useAppearance((s) => s.captionScale),
    display = useAppearance((s) => s.display),
    uiScale = useAppearance((s) => s.uiScale),
    set = useAppearance((s) => s.set);
  return (
    <Group>
      <Row
        label={t("界面大小", "Interface size")}
        hint={t("整个界面一起放大或缩小。字幕字号在此之上另算。", "The whole interface grows or shrinks together. The caption size applies on top of it.")}
      >
        <Segmented
          size="sm"
          label={t("界面大小", "Interface size")}
          value={String(uiScale)}
          onChange={(v) => set({ uiScale: Number(v) })}
          options={UI_SCALES.map((s, i) => ({
            value: String(s),
            label: [t("小", "Small"), t("标准", "Standard"), t("大", "Large"), t("特大", "Extra large")][i],
            title: `${Math.round(s * 100)}%`,
          }))}
        />
      </Row>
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
