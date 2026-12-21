import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookA, Check, ChevronRight, ClipboardPaste, FileText, LoaderCircle, Mic, ScanText, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Kbd, Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { DOCUMENT_TYPES, addTextDocument, keepDocument, removeDocument, uploadDocument } from "./document-actions";
import { GlossMark } from "./gloss-mark";
import { BulkPastePanel, GlossaryReviewPanel, extractGlossaryCandidates } from "./glossary-dialog";
import { MeetingPresetBar } from "./meeting-presets";
import { PreflightList } from "./preflight-list";
import {
  MeetingLanguageSelect,
  TargetLanguageSelect,
  UnderstoodLanguageChips,
  AssistanceField,
  InterpretationTip,
  SceneCards,
  SceneHint,
  SourceField,
  InterviewOverlayTip,
  ListeningOptionsRow,
  cameraFirst,
  saveSetting,
  translateOptions,
  useSameLanguage,
} from "./session-fields";
import { SlideCuesSetup } from "./slide-cues";
import type { AiConfig, AiConfigPatch, MeetingPresetOptions, ReplyStyle } from "@/lib/ai";
import { saveConfig } from "@/lib/config-client";
import { enCount } from "@/lib/count.mjs";
import { activeGlossaryEntries } from "@/lib/glossary.mjs";
import { useTr } from "@/lib/i18n";
import { langLabel } from "@/lib/languages.mjs";
import { presetConfigOptions, presetSessionOptions } from "@/lib/meeting-preset-client";
import { isMacDesktop, screenCaptureSupported } from "@/lib/platform";
import { backgroundCopy, documentsHint, normalizeScene, sceneDefaults, SCENES } from "@/lib/scenes.mjs";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/hooks/use-shortcuts";

const card = "rounded-2xl bg-surface dark:bg-white/[0.04] shadow-[0_0_0_1px_var(--line)]";
// The online version keeps documents in the browser; scans are read only when asked to.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-1.5 sm:gap-2">
      <div className="flex items-center justify-between gap-3 px-1 sm:items-baseline">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** One of a few choices, as a card with a line of explanation. */
function Choice({
  selected,
  disabled,
  title,
  hint,
  onSelect,
}: {
  selected: boolean;
  disabled?: boolean;
  title: string;
  hint: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "relative grid min-w-0 content-start gap-1 rounded-xl px-3.5 py-3 text-left outline-none transition-[box-shadow,background-color] duration-150 focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-11 max-sm:px-2 max-sm:py-2",
        selected
          ? "bg-brand/[0.07] shadow-[0_0_0_1.5px_var(--brand)]"
          : "bg-surface shadow-[0_0_0_1px_var(--line)] hover:not-disabled:shadow-[0_0_0_1px_var(--line-strong)] dark:bg-white/[0.04]",
      )}
    >
      <span className="pr-4 text-[13px] leading-tight font-medium text-fg sm:flex sm:items-center sm:gap-1.5 sm:pr-5 sm:text-[15px] sm:leading-normal">{title}</span>
      <span className="text-[13px] leading-[1.35] text-muted sm:leading-[1.45]">{hint}</span>
      {selected && <Check className="absolute top-2 right-1.5 size-3.5 text-brand sm:top-3 sm:right-3 sm:size-4" />}
    </button>
  );
}

/** Always-visible spoken/target language, translation mode, and understood-language chips. */
function LanguagesSection({ busy }: { busy: boolean }) {
  const { lang, tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const same = useSameLanguage();
  const isAuto = config?.meetingLang === "auto";
  const [understoodOpen, setUnderstoodOpen] = useState(isAuto);
  useEffect(() => {
    if (config?.meetingLang === "auto") setUnderstoodOpen(true);
  }, [config?.meetingLang]);
  if (!config) return null;
  const understoodCount = config.understood.filter((code) => code !== config.targetLang).length;
  return (
    <Section title={t("语言与翻译", "Languages and translation")}>
      <div className={cn(card, "grid gap-3 p-3 sm:p-3.5")}>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1">
            <span className="text-[13px] font-medium text-muted">{t("会议语言", "Meeting language")}</span>
            <MeetingLanguageSelect busy={busy} className="h-10 w-full min-w-0 max-sm:h-11" />
          </label>
          <label className="grid min-w-0 gap-1">
            <span className="text-[13px] font-medium text-muted">{t("我的语言", "My language")}</span>
            <TargetLanguageSelect busy={busy} className="h-10 w-full min-w-0 max-sm:h-11" />
          </label>
        </div>
        <div role="radiogroup" aria-label={t("翻译", "Translation")} className="grid grid-cols-1 gap-1.5 sm:grid-cols-3 sm:gap-2">
          {translateOptions(t, langLabel(config.targetLang, lang)).map((o) => (
            <Choice
              key={o.value}
              selected={!same && config.translateMode === o.value}
              disabled={same}
              title={o.label}
              hint={o.hint}
              onSelect={() => void saveSetting({ translateMode: o.value }).catch(() => {})}
            />
          ))}
        </div>
        {same && (
          <p className="px-1 text-[13px] text-muted">
            {t("和你的语言相同，不需要翻译", "Same as your language; nothing to translate")}
          </p>
        )}
        <div className="grid gap-2 border-t border-line pt-2.5">
          <button
            type="button"
            aria-expanded={understoodOpen}
            onClick={() => setUnderstoodOpen((v) => !v)}
            className="flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-1 text-left text-[13px] font-medium text-muted transition-colors hover:text-fg focus-visible:shadow-focus max-sm:min-h-10"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-200", understoodOpen && "rotate-90")} />
              <span>{t("我能听懂的语言", "Languages I understand")}</span>
            </span>
            {understoodCount > 0 && (
              <span className="shrink-0 text-[12px] text-brand tabular-nums">
                {t(`已选 ${understoodCount} 种`, `${understoodCount} selected`)}
              </span>
            )}
          </button>
          {understoodOpen && (
            <div className="grid gap-2 px-1">
              <UnderstoodLanguageChips
                value={config.understood}
                targetLang={config.targetLang}
                disabled={busy}
                onChange={(understood) => void saveSetting({ understood }).catch(() => {})}
              />
              <p className="text-[12px] leading-5 text-muted">
                {t(
                  "会议语言为「自动识别」时，这些语言的句子只标难词，不整句翻译。",
                  "When the meeting language is Auto-detect, these languages only get glosses.",
                )}
              </p>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

/** Explicit glossary card: active term count, preset vs global view, bulk paste, and extraction review. */
function GlossarySection({ busy }: { busy: boolean }) {
  const { tr: t } = useTr();
  const glossary = useGlossStore((s) => s.glossary);
  const docs = useGlossStore((s) => s.docs);
  const review = useGlossStore((s) => s.glossaryReview);
  const config = useGlossStore((s) => s.config);
  const presets = config?.presets ?? [];
  const activePresetId = config?.activePresetId ?? "";
  const activePreset = presets.find((p) => p.id === activePresetId);
  const [pasting, setPasting] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [scopeView, setScopeView] = useState<"active" | "preset" | "global">("active");

  const activeTerms = useMemo(() => activeGlossaryEntries(glossary, activePresetId), [glossary, activePresetId]);
  const presetTerms = useMemo(
    () => (activePresetId ? glossary.filter((e) => e.presetId === activePresetId) : []),
    [glossary, activePresetId],
  );
  const globalTerms = useMemo(() => glossary.filter((e) => !e.presetId), [glossary]);
  const effectiveView = activePreset ? scopeView : "active";
  const previewTerms =
    effectiveView === "preset" ? presetTerms : effectiveView === "global" ? globalTerms : activeTerms;

  async function extract() {
    setExtracting(true);
    try {
      const { candidates } = await extractGlossaryCandidates();
      if (!candidates.length) {
        toast.message(t("资料里没有发现新的专业术语。", "No glossary terms were found in your documents."));
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("提取失败", "Extraction failed"));
    } finally {
      setExtracting(false);
    }
  }

  return (
    <Section title={t("专业术语", "Glossary terms")}>
      <div className={cn(card, "grid gap-3 p-3 sm:p-3.5")} data-glossary-card>
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="grid min-w-0 gap-0.5">
            <span className="text-[15px] font-medium text-fg" data-glossary-active-count>
              {t(`当前生效 ${activeTerms.length} 条`, `${enCount(activeTerms.length, "active term")}`)}
            </span>
            <span className="text-[12px] leading-5 text-muted">
              {activePreset
                ? t(
                    `方案「${activePreset.name}」专属 ${presetTerms.length} 条 · 全局 ${globalTerms.length} 条`,
                    `Preset "${activePreset.name}": ${presetTerms.length} · Global: ${globalTerms.length}`,
                  )
                : t(
                    "用于转写纠正、固定译法与字幕悬停释义。",
                    "Guides speech recognition, fixed translations and transcript hover notes.",
                  )}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={pasting ? "secondary" : "outline"}
              className="whitespace-nowrap max-sm:min-h-10"
              disabled={busy}
              onClick={() => setPasting((v) => !v)}
            >
              <ClipboardPaste />
              {t("批量粘贴", "Bulk paste")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="whitespace-nowrap max-sm:min-h-10"
              disabled={busy || extracting || !docs.length}
              title={docs.length ? t("从已加入的资料提取候选术语并审阅", "Extract candidate terms from documents to review") : t("先在下方加入资料", "Add documents below first")}
              onClick={() => void extract()}
            >
              {extracting ? <LoaderCircle className="animate-spin" /> : <ScanText />}
              {extracting ? t("提取中…", "Extracting…") : t("从资料提取", "Extract from docs")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="whitespace-nowrap max-sm:min-h-10"
              onClick={() => useGlossStore.setState({ glossaryOpen: true })}
            >
              <BookA />
              {t("完整术语表", "Open glossary")}
            </Button>
          </div>
        </div>
        {activePreset && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("术语视图", "Glossary view")}>
            {[
              { id: "active" as const, label: t(`全部生效 (${activeTerms.length})`, `Active (${activeTerms.length})`) },
              { id: "preset" as const, label: t(`本方案专属 (${presetTerms.length})`, `Preset (${presetTerms.length})`) },
              { id: "global" as const, label: t(`全局 (${globalTerms.length})`, `Global (${globalTerms.length})`) },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={effectiveView === tab.id}
                onClick={() => setScopeView(tab.id)}
                className={cn(
                  "min-h-8 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-9",
                  effectiveView === tab.id ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        {previewTerms.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {previewTerms.slice(0, 8).map((entry) => (
              <span
                key={entry.id}
                title={entry.definition || entry.translation || entry.term}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-2 px-2.5 py-0.5 text-[12px] whitespace-nowrap text-fg"
              >
                <span className="truncate font-medium">{entry.term}</span>
                {entry.translation && entry.translation !== entry.term && (
                  <span className="truncate text-muted">→ {entry.translation}</span>
                )}
              </span>
            ))}
            {previewTerms.length > 8 && (
              <span className="inline-flex items-center px-1 text-[12px] text-muted">
                +{previewTerms.length - 8}
              </span>
            )}
          </div>
        ) : (
          activePreset &&
          effectiveView === "preset" && (
            <p className="text-[12px] text-muted">
              {t("当前方案还没有专属术语，可直接粘贴或从资料提取。", "No preset-specific terms yet. Paste or extract from documents.")}
            </p>
          )
        )}
        {pasting && (
          <BulkPastePanel
            defaultPresetId={effectiveView === "global" ? "" : activePresetId}
            onDone={() => setPasting(false)}
            onCancel={() => setPasting(false)}
          />
        )}
        {review && <GlossaryReviewPanel compact />}
      </div>
    </Section>
  );
}

const NOTE_LIMIT = 1500;

type BackgroundProps = {
  busy: boolean;
  note: string;
  onEdit: (note: string) => void;
  onSave: (note: string) => void;
};

/** Optional background for answers, translation and minutes; asked for in the words of the mode. */
function MeetingBackground({ busy, note, onEdit, onSave }: BackgroundProps) {
  const { lang, tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  const copy = backgroundCopy(scene, lang);
  const existing = note.trimEnd();
  return (
    <div className="grid gap-2">
      <label className="grid gap-1 sm:mt-1 sm:gap-1.5" title={t("用于字幕选词、问答和纪要", "Used for captions, answers and minutes")}>
        <span className="px-1 text-[13px] font-medium text-muted">{copy.title}</span>
        <Textarea
          value={note}
          maxLength={NOTE_LIMIT}
          rows={2}
          disabled={busy}
          className="min-h-16 max-sm:min-h-[52px] max-sm:py-1.5 max-sm:leading-5"
          onChange={(e) => onEdit(e.target.value)}
          onBlur={() => onSave(note)}
          placeholder={copy.placeholder}
        />
      </label>
      <div role="group" aria-label={t("插入回答偏好", "Insert an answer preference")} className="flex flex-wrap gap-1.5">
        {SCENES[scene].background.preferences.map(([zh, en]) => {
          const label = t(zh, en);
          const next = existing ? `${existing}\n${label}` : label;
          const added = note.includes(zh) || note.includes(en);
          return (
            <Button
              key={en}
              type="button"
              size="xs"
              variant="outline"
              className="h-auto min-h-8 max-w-full rounded-full py-1 text-left whitespace-normal max-sm:min-h-10"
              aria-pressed={added}
              disabled={busy || (!added && next.length > NOTE_LIMIT)}
              onClick={() => {
                if (added) return;
                onEdit(next);
                onSave(next);
              }}
            >
              {added && <Check aria-hidden />}
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

/** The chosen mode, what it does, and what it asks for before the meeting. */
function SceneSection(background: BackgroundProps) {
  const { tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  return (
    <Section title={t("场景模式", "Session mode")}>
      <SceneCards />
      <SceneHint className="px-1" />
      {scene === "interview" && <InterviewOverlayTip />}
      {scene === "business" && <InterpretationTip />}
      {scene === "presentation" && <SlideCuesSetup />}
      <MeetingBackground {...background} />
    </Section>
  );
}

function AnswerPreferences({ config, busy }: { config: AiConfig; busy: boolean }) {
  const { tr: t } = useTr();
  const defaultAskMode = sceneDefaults(config.scene).askMode;
  const replyLength = t("回答详略", "Reply length");
  const askMode = t("默认提问方式", "Default answer mode");
  return (
    <div className={cn(card, "grid gap-3 p-3 sm:grid-cols-2 sm:p-3.5")}>
      <div className="grid gap-1.5">
        <span className="text-[13px] font-medium text-muted">{replyLength}</span>
        <Segmented<ReplyStyle>
          stretch size="sm" label={replyLength} value={config.replyStyle ?? "balanced"} disabled={busy}
          className="max-sm:[&>button]:min-h-10"
          onChange={(replyStyle) => void saveSetting({ replyStyle }).catch(() => {})}
          options={[
            { value: "concise", label: t("简洁", "Concise") },
            { value: "balanced", label: t("适中", "Balanced") },
            { value: "detailed", label: t("详细", "Detailed") },
          ]}
        />
      </div>
      <div className="grid gap-1.5">
        <span className="text-[13px] font-medium text-muted">{askMode}</span>
        <Segmented<MeetingPresetOptions["askMode"]>
          stretch size="sm" label={askMode} value={config.askMode ?? defaultAskMode} disabled={busy}
          className="max-sm:[&>button]:min-h-10"
          onChange={(askMode) => void saveSetting({ askMode }).catch(() => {})}
          options={[
            { value: "reply", label: t("帮我回答", "Reply") },
            { value: "explain", label: t("帮我理解", "Explain") },
          ]}
        />
      </div>
    </div>
  );
}

/** Documents the answers draw on: drop, choose or paste; listed below. */
function Documents() {
  const { lang, tr: t } = useTr();
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  const docs = useGlossStore((s) => s.docs);
  const glossary = useGlossStore((s) => s.glossary);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId);
  const terms = useMemo(() => activeGlossaryEntries(glossary, activePresetId).length, [glossary, activePresetId]);
  const brief = useGlossStore((s) => s.brief);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [over, setOver] = useState(false);

  async function addFiles(files: File[]) {
    for (const file of files) {
      setBusy(t(`正在读取并索引 ${file.name}…`, `Reading and indexing ${file.name}…`));
      // Added here, a document is for this meeting; "Keep" makes it one for every meeting.
      await uploadDocument(file, "meeting");
    }
    setBusy("");
  }
  async function addText(text: string) {
    if (text.trim().length < 8)
      return void toast.message(t("剪贴板里没有可以加入的文字。", "There is no text on the clipboard to add."));
    setBusy(t("正在保存并建立检索索引…", "Saving and indexing…"));
    const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    await addTextDocument(t(`粘贴的资料 ${stamp}`, `Pasted text ${stamp}`), text, false, "meeting");
    setBusy("");
  }
  const link = "inline-flex h-11 items-center gap-1 rounded-lg px-1.5 text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:h-8 sm:gap-1.5 sm:px-2";
  return (
    <Section title={t("资料", "Documents")}>
      <div
        role="button"
        tabIndex={0}
        aria-label={t("添加资料：拖入文件、点击选择，或粘贴文字", "Add documents: drop files, click to choose, or paste text")}
        onClick={() => fileRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void addFiles([...e.dataTransfer.files]);
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter((f) => !f.type.startsWith("image/"));
          if (files.length) {
            e.preventDefault();
            return void addFiles(files);
          }
          const text = e.clipboardData.getData("text/plain");
          if (text) {
            e.preventDefault();
            void addText(text);
          }
        }}
        className={cn(
          "grid cursor-pointer justify-items-center gap-0.5 rounded-xl border border-dashed px-3 py-2.5 text-center outline-none transition-colors focus-visible:shadow-focus sm:gap-1 sm:px-4 sm:py-4",
          over ? "border-brand bg-brand/8" : "border-line-strong hover:bg-surface-2/50",
        )}
      >
        {busy ? (
          <p role="status" className="flex min-w-0 items-center gap-2 py-2.5 text-[15px] text-muted wrap-anywhere">
            <LoaderCircle className="size-4 shrink-0 animate-spin" />
            {busy}
          </p>
        ) : (
          <>
            <Upload className="hidden size-5 text-muted sm:block" />
            <p className="text-[15px] text-fg">
              {/* Touch screens have nothing to drag from. */}
              {cameraFirst
                ? t("点这里选择文件", "Tap to choose files")
                : t("把文件拖到这里，或点击选择", "Drop files here, or click to choose")}
            </p>
            <p data-documents-hint={scene} className="text-[13px] text-muted">{documentsHint(scene, lang)}</p>
            <p className="text-[12px] text-faint">
              {isWebOnly
                ? t(
                    "PDF、Word、PowerPoint、Excel、图片、网页和文本文件都可以，文字在浏览器里读取；扫描页和图片先存在这个浏览器里，需要时在资料库里点「AI 精读」。",
                    "PDF, Word, PowerPoint, Excel, pictures, web pages and text files; text is read in the browser. Scans and pictures are kept in this browser until you choose AI transcription in the documents.",
                  )
                : cameraFirst
                  ? t(
                      "PDF、Word、PowerPoint、Excel、图片、网页和文本文件都可以，扫描件在本机识别；要加一段文字，点下面的「粘贴文字」。",
                      "PDF, Word, PowerPoint, Excel, pictures, web pages and text files; scans are read on this computer. To add some text, tap Paste text below.",
                    )
                  : t(
                      "PDF、Word、PowerPoint、Excel、图片、网页和文本文件都可以，扫描件在本机识别；也可以点一下这里再粘贴文字。",
                      "PDF, Word, PowerPoint, Excel, pictures, web pages and text files; scans are read on this computer. Or click here and paste text.",
                    )}
            </p>
          </>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        aria-label={t("上传资料", "Upload documents")}
        accept={DOCUMENT_TYPES}
        multiple
        className="hidden"
        onChange={(e) => {
          void addFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      {docs.length > 0 && (
        <ul className={cn(card, "divide-y divide-line overflow-hidden")}>
          {docs.map((doc) => (
            <li key={doc.id} data-document={doc.scope ?? "library"} className="flex items-center gap-1.5 py-1 pr-1.5 pl-2.5 sm:gap-2.5 sm:pl-3.5">
              <FileText className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-[15px]" title={doc.name}>
                {doc.builtin ? t("示例 · ", "Sample · ") : ""}
                {doc.name}
              </span>
              <span className="hidden shrink-0 text-[12px] text-faint tabular-nums sm:inline">
                {t(`${doc.text.length.toLocaleString()} 字`, `${doc.text.length.toLocaleString()} chars`)}
              </span>
              {doc.scope === "meeting" ? (
                <>
                  <span
                    className="shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[12px] font-medium text-brand"
                    title={t("只用于这场会议，结束时跟会议一起保存", "For this meeting only; saved with it when it ends")}
                  >
                    {t("本场", "This meeting")}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="max-sm:min-h-11 max-sm:min-w-11"
                    disabled={!!busy}
                    data-action="keep-document"
                    title={t("以后每场会议都用这份资料", "Use this document in every meeting from now on")}
                    onClick={() => void keepDocument(doc.id)}
                  >
                    {t("设为常用", "Keep")}
                  </Button>
                </>
              ) : (
                <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-muted" title={t("每场会议都用", "Used in every meeting")}>
                  {t("常用", "Kept")}
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                className="max-sm:size-11"
                disabled={!!busy}
                aria-label={t(`删除 ${doc.name}`, `Delete ${doc.name}`)}
                onClick={() => void removeDocument(doc.id)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="-mx-1 flex flex-wrap items-center gap-x-1">
        <button
          type="button"
          className={link}
          onClick={() =>
            void navigator.clipboard
              .readText()
              .then(addText)
              .catch(() => toast.message(isMacDesktop
                ? t("读不到剪贴板。点一下上面的框，再按 ⌘V。", "Click the box above and press ⌘V to paste.")
                : t("读不到剪贴板。点一下上面的框，再按 Ctrl+V。", "The clipboard could not be read. Click the box above, then press Ctrl+V.")))
          }
        >
          <ClipboardPaste className="size-4" />
          {t("粘贴文字", "Paste text")}
        </button>
        <button type="button" className={link} onClick={() => useGlossStore.setState({ glossaryOpen: true })}>
          <BookA className="size-4" />
          {t("术语表", "Glossary")}
          <span className="text-faint tabular-nums">{terms}</span>
        </button>
        <button type="button" className={link} data-action="open-brief" onClick={() => useGlossStore.setState({ briefOpen: true })}>
          <FileText className="size-4" />
          {t("会前简报", "Brief")}
          <span className="text-faint">
            {brief?.status === "pending"
              ? t("正在生成", "generating")
              : brief?.status === "ready"
                ? t("已准备", "ready")
                : t("未生成", "not made")}
          </span>
        </button>
      </div>
    </Section>
  );
}

/**
 * Before the meeting: everything that is decided per meeting, top to bottom,
 * then one clear way to begin.
 */
export function ReadyPanel({ onStart, preparing }: { onStart: () => void; preparing: boolean }) {
  const two = useMediaQuery("(min-width: 860px)");
  const { tr: t } = useTr();
  const loaded = useGlossStore((s) => s.loaded);
  const starting = useGlossStore((s) => s.starting);
  const config = useGlossStore((s) => s.config);
  const source = useGlossStore((s) => s.source);
  const screenOn = useGlossStore((s) => s.screenOn);
  const autoAnswer = useGlossStore((s) => s.qaMode);
  const [savingSetup, setSavingSetup] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const note = noteDraft ?? config?.sceneNote ?? "";
  const noteVersion = useRef(0);
  const savingNoteVersion = useRef<number | null>(null);
  const busy = preparing || starting || savingSetup;

  function editNote(value: string) {
    noteVersion.current++;
    setNoteDraft(value);
  }
  function saveNote(value: string) {
    const version = noteVersion.current;
    if (savingNoteVersion.current === version) return;
    savingNoteVersion.current = version;
    void saveSetting({ sceneNote: value })
      .then(() => {
        if (noteVersion.current === version && useGlossStore.getState().config?.sceneNote === value.trim()) {
          setNoteDraft(null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (savingNoteVersion.current === version) savingNoteVersion.current = null;
      });
  }
  async function changePreset(action: NonNullable<AiConfigPatch["presetAction"]>) {
    setSavingSetup(true);
    try {
      const next = await saveConfig((latest) => ({
        presetAction: action.type === "update"
          ? { ...action, preset: { ...action.preset, ...presetConfigOptions(latest) } }
          : action,
      }));
      if (action.type === "apply") {
        const preset = next.presets.find(({ id }) => id === action.id);
        if (preset) {
          const options = presetSessionOptions(preset, screenCaptureSupported);
          useGlossStore.setState(options);
          noteVersion.current++;
          setNoteDraft(null);
          if (options.source !== preset.source || options.screenOn !== preset.screenOn) {
            toast.message(t(
              "已应用方案。此设备使用麦克风，自动读屏不可用。",
              "Preset applied. This device uses the microphone and can’t read a shared screen automatically.",
            ));
          }
        }
      } else {
        toast.success(t("常用方案已更新", "Preset updated"));
      }
    } catch {
      toast.error(t("未能应用或保存方案，请重试。", "Couldn’t apply or save the preset. Try again."));
    } finally {
      setSavingSetup(false);
    }
  }
  const current: MeetingPresetOptions | null = config && {
    ...presetConfigOptions(config),
    sceneNote: note.trim(),
    source,
    screenOn,
    autoAnswer,
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="enter-rise mx-auto grid w-full max-w-[640px] gap-3.5 px-4 py-3.5 w480:px-5 sm:gap-6 sm:pt-8 sm:pb-6 md:pt-10">
          <div className="grid gap-1 sm:gap-1.5">
            <GlossMark variant="full" label="Gloss" className="mb-0.5 h-7 w-auto justify-self-start sm:mb-2 sm:h-9" />
            <h1 className="font-display text-[22px] leading-tight font-semibold tracking-[-0.02em] sm:text-[26px]">
              {t("新会议", "New meeting")}
            </h1>
            <p className="text-[13px] leading-5 text-muted sm:text-[15px] sm:leading-relaxed">
              {/* Where answers show up depends on the window: a column on the right, or a sheet below. */}
              {two
                ? t(
                    "从上到下看一遍，然后开始。会上说的话会实时转写，被问到时右侧给出回复建议。",
                    "Go through it top to bottom, then start. What is said is transcribed as it happens; when someone asks you something, a suggested reply appears on the right.",
                  )
                : t(
                    "从上到下看一遍，然后开始。会上说的话会实时转写，被问到时下方的「回答」里给出回复建议。",
                    "Go through it top to bottom, then start. What is said is transcribed as it happens; when someone asks you something, a suggested reply appears under Answers below.",
                  )}
            </p>
          </div>
          {config && current && (
            <MeetingPresetBar
              config={config}
              current={current}
              busy={busy}
              onApply={(id) => void changePreset({ type: "apply", id })}
              onUpdate={(preset) => void changePreset({ type: "update", preset })}
            />
          )}
          <SceneSection
            busy={busy}
            note={note}
            onEdit={editNote}
            onSave={(value) => { if (noteDraft !== null || value !== note) saveNote(value); }}
          />
          <Section title={t("声音从哪来", "Audio source")}>
            <div className={cn(card, "overflow-hidden")}>
              <div className="px-3 py-2 sm:px-3.5 sm:py-3">
                <SourceField busy={busy} />
                <ListeningOptionsRow busy={busy} />
              </div>
            </div>
          </Section>
          <Section title={t("Gloss 帮到什么程度", "How Gloss helps")}>
            <AssistanceField compactOnMobile />
            {config && <AnswerPreferences config={config} busy={busy} />}
          </Section>
          <LanguagesSection busy={busy} />
          <GlossarySection busy={busy} />
          <Documents />
        </div>
      </div>
      {/* Always in reach, with the checks that run before listening under it. */}
      <div className="shrink-0 border-t border-line bg-surface px-4 py-3 w480:px-5">
        <div className="mx-auto w-full max-w-[600px]">
          <Button
            size="lg"
            variant="brand"
            className="w-full rounded-xl"
            disabled={!loaded || busy}
            onClick={onStart}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Mic />}
            {t("开始聆听", "Start listening")}
            {/* A keyboard shortcut means nothing on a touch screen. */}
            {!cameraFirst && <Kbd className="ml-1 bg-white/15 text-brand-fg shadow-none">L</Kbd>}
          </Button>
          <PreflightList className="mt-3 px-1" />
        </div>
      </div>
    </div>
  );
}
