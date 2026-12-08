import { useMemo, useState } from "react";
import { CheckSquare, ClipboardPaste, LoaderCircle, Pencil, Plus, ScanText, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { selectClass } from "@/components/ui/form-list";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, formatCost, type MeetingPreset } from "@/lib/ai";
import { enCount } from "@/lib/count.mjs";
import {
  activeGlossaryEntries,
  foldSameLength,
  parseGlossaryText,
  termKey,
} from "@/lib/glossary.mjs";
import { tr, useTr } from "@/lib/i18n";
import { useGlossStore, type GlossaryCandidate, type GlossaryEntry } from "@/lib/store";
import { cn } from "@/lib/utils";

type GlossaryState = { entries: GlossaryEntry[]; version: number };
type BatchResult = GlossaryState & { added: number; updated: number; skipped: number };
type ExtractResult = GlossaryState & {
  added: number;
  updated: number;
  cost?: number;
  candidates?: Array<{
    term: string;
    translation?: string;
    aliases?: string[];
    definition?: string;
    docId?: string;
    docName?: string;
  }>;
};
type Draft = { term: string; translation: string; aliases: string; definition: string; presetId: string };
type ScopeFilter = "active" | "preset" | "global" | "all";
const EMPTY_PRESETS: MeetingPreset[] = [];

const EMPTY: Draft = { term: "", translation: "", aliases: "", definition: "", presetId: "" };
const toDraft = (e: GlossaryEntry): Draft => ({
  term: e.term,
  translation: e.translation ?? "",
  aliases: (e.aliases ?? []).join(", "),
  definition: e.definition ?? "",
  presetId: e.presetId ?? "",
});
const fromDraft = (d: Draft) => ({
  term: d.term,
  translation: d.translation,
  definition: d.definition,
  aliases: d.aliases.split(/[,，、]/).map((a) => a.trim()).filter(Boolean),
  presetId: d.presetId,
});

/** Extracts candidate terms from one or all documents for user review before saving. */
export async function extractGlossaryCandidates(docId?: string, presetId?: string) {
  const result = await api<ExtractResult>("/api/glossary/extract", {
    method: "POST",
    body: JSON.stringify({ ...(docId ? { docId } : {}), preview: true }),
  });
  const targetPresetId = presetId ?? useGlossStore.getState().config?.activePresetId ?? "";
  const incoming: GlossaryCandidate[] = (result.candidates ?? []).map((item) => ({
    key: termKey(item.term),
    term: item.term,
    translation: item.translation ?? "",
    aliases: item.aliases ?? [],
    definition: item.definition ?? "",
    docId: item.docId,
    docName: item.docName,
    selected: true,
  }));
  if (incoming.length > 0) {
    const prev = useGlossStore.getState().glossaryReview;
    const seen = new Set(incoming.map((c) => c.key));
    const merged = prev
      ? [...incoming, ...prev.candidates.filter((c) => !seen.has(c.key))]
      : incoming;
    useGlossStore.getState().setGlossaryReview({
      candidates: merged,
      cost: result.cost,
      presetId: presetId !== undefined ? presetId : (prev?.presetId ?? targetPresetId),
    });
  }
  return { candidates: incoming, cost: result.cost };
}

/** Inline bulk-paste importer supporting =, :, and tab-separated rows. */
export function BulkPastePanel({
  defaultPresetId,
  onDone,
  onCancel,
}: {
  defaultPresetId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { tr: t } = useTr();
  const presets = useGlossStore((s) => s.config?.presets ?? EMPTY_PRESETS);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId ?? "");
  const activePreset = presets.find((p) => p.id === activePresetId);
  const [text, setText] = useState("");
  const [presetId, setPresetId] = useState(defaultPresetId);
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => parseGlossaryText(text), [text]);

  async function submit() {
    if (!parsed.length || busy) return;
    setBusy(true);
    try {
      const res = await api<BatchResult>("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({ text, presetId }),
      });
      useGlossStore.getState().setGlossary(res);
      toast.success(
        t(
          `术语表：新增 ${res.added} 条${res.updated ? `，更新 ${res.updated} 条` : ""}`,
          `Glossary: ${res.added} added${res.updated ? `, ${res.updated} updated` : ""}`,
        ),
      );
      setText("");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("导入失败", "Import failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="swap-in grid gap-2.5 rounded-xl bg-bg p-3 shadow-[0_0_0_1px_var(--line)]">
      {activePreset && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-muted">{t("导入范围", "Scope")}</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("导入范围", "Scope")}>
            <button
              type="button"
              aria-pressed={presetId === activePreset.id}
              onClick={() => setPresetId(activePreset.id)}
              title={activePreset.name}
              className={cn(
                "min-h-8 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-10",
                presetId === activePreset.id ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
              )}
            >
              {t("本方案专属", "This preset")}
            </button>
            <button
              type="button"
              aria-pressed={presetId === ""}
              onClick={() => setPresetId("")}
              className={cn(
                "min-h-8 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-10",
                presetId === "" ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
              )}
            >
              {t("全局通用", "Global")}
            </button>
          </div>
        </div>
      )}
      <Textarea
        aria-label={t("批量粘贴术语", "Paste glossary terms")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        disabled={busy}
        className="min-h-24 text-[14px] leading-5"
        placeholder={t(
          "每行一条，支持：\nKubernetes = K8s 编排\nservice credit：服务费抵扣额\nSLA\t服务等级协议",
          "One per line, e.g.\nKubernetes = K8s orchestration\nservice credit: 服务费抵扣额\nSLA\tService Level Agreement",
        )}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-muted">
          {parsed.length
            ? t(`已识别 ${parsed.length} 条（保存时去重合并）`, `${enCount(parsed.length, "term")} ready (duplicates merge)`)
            : t("支持 =、：或制表符分隔，保留已有释义", "Use =, : or Tab; keeps existing definitions")}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" className="max-sm:min-h-10 whitespace-nowrap" disabled={busy} onClick={onCancel}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="brand"
            className="max-sm:min-h-10 whitespace-nowrap"
            disabled={busy || parsed.length === 0}
            onClick={() => void submit()}
          >
            {busy && <LoaderCircle className="animate-spin" />}
            {t("确认导入", "Import")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Interactive review panel for document-extracted candidate terms before saving. */
export function GlossaryReviewPanel({ compact = false }: { compact?: boolean }) {
  const { tr: t } = useTr();
  const review = useGlossStore((s) => s.glossaryReview);
  const presets = useGlossStore((s) => s.config?.presets ?? EMPTY_PRESETS);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId ?? "");
  const activePreset = presets.find((p) => p.id === activePresetId);
  const [busy, setBusy] = useState(false);

  if (!review || !review.candidates.length) return null;
  const selected = review.candidates.filter((c) => c.selected);
  const allSelected = selected.length === review.candidates.length;
  const cost = review.cost ? formatCost(review.cost) : "";

  function updateCandidates(fn: (items: GlossaryCandidate[]) => GlossaryCandidate[]) {
    const latest = useGlossStore.getState().glossaryReview;
    if (!latest) return;
    useGlossStore.getState().setGlossaryReview({ ...latest, candidates: fn(latest.candidates) });
  }

  function setScope(presetId: string) {
    const latest = useGlossStore.getState().glossaryReview;
    if (!latest) return;
    useGlossStore.getState().setGlossaryReview({ ...latest, presetId });
  }

  async function confirm() {
    if (!selected.length || busy) return;
    setBusy(true);
    try {
      const res = await api<BatchResult>("/api/glossary/batch", {
        method: "POST",
        body: JSON.stringify({
          entries: selected.map(({ term, translation, aliases, definition, docId, docName }) => ({
            term,
            translation,
            aliases,
            definition,
            docId,
            docName,
          })),
          presetId: review?.presetId ?? "",
          source: "doc",
        }),
      });
      useGlossStore.getState().setGlossary(res);
      useGlossStore.getState().setGlossaryReview(null);
      toast.success(
        t(
          `术语表：已写入 ${res.added} 条${res.updated ? `，更新 ${res.updated} 条` : ""}`,
          `Glossary: ${res.added} added${res.updated ? `, ${res.updated} updated` : ""}`,
        ),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("写入术语失败", "Failed to save terms"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-glossary-review
      className="swap-in grid gap-2.5 rounded-xl bg-brand/[0.04] p-3 shadow-[0_0_0_1px_var(--brand)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-fg">
            {t("审阅提取的候选术语", "Review extracted terms")}
            {cost ? <span className="ml-1.5 text-[12px] font-normal text-muted">({cost})</span> : null}
          </p>
          <p className="text-[12px] text-muted">
            {t("取消勾选误提词，或直接修改固定译法后确认写入。", "Untick false hits or edit translations before saving.")}
          </p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="max-sm:min-h-10 whitespace-nowrap"
          onClick={() => updateCandidates((items) => items.map((c) => ({ ...c, selected: !allSelected })))}
        >
          <CheckSquare className="size-3.5" />
          {allSelected ? t("取消全选", "Deselect all") : t("全选", "Select all")}
        </Button>
      </div>
      {activePreset && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-muted">{t("写入范围", "Save to")}</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("写入范围", "Save to")}>
            <button
              type="button"
              aria-pressed={review.presetId === activePreset.id}
              onClick={() => setScope(activePreset.id)}
              title={activePreset.name}
              className={cn(
                "min-h-8 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-10",
                review.presetId === activePreset.id ? "bg-brand-fill text-brand-fg" : "bg-surface text-muted hover:text-fg",
              )}
            >
              {t("本方案专属", "This preset")}
            </button>
            <button
              type="button"
              aria-pressed={review.presetId === ""}
              onClick={() => setScope("")}
              className={cn(
                "min-h-8 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-10",
                review.presetId === "" ? "bg-brand-fill text-brand-fg" : "bg-surface text-muted hover:text-fg",
              )}
            >
              {t("全局通用", "Global")}
            </button>
          </div>
        </div>
      )}
      <ul className={cn("divide-y divide-line overflow-y-auto rounded-lg bg-surface shadow-[0_0_0_1px_var(--line)]", compact ? "max-h-56" : "max-h-64")}>
        {review.candidates.map((c) => (
          <li key={c.key} className="flex items-start gap-2.5 px-2.5 py-2">
            <input
              type="checkbox"
              checked={c.selected}
              aria-label={t(`选择 ${c.term}`, `Select ${c.term}`)}
              className="mt-2 size-4 shrink-0 accent-[var(--brand)]"
              onChange={(e) => {
                const checked = e.target.checked;
                updateCandidates((items) => items.map((item) => (item.key === c.key ? { ...item, selected: checked } : item)));
              }}
            />
            <div className="grid min-w-0 flex-1 gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                <span className="text-[14px] font-medium break-words text-fg">{c.term}</span>
                {c.docName && <span className="max-w-full truncate text-[12px] text-faint" title={c.docName}>{c.docName}</span>}
              </div>
              <Input
                value={c.translation}
                aria-label={t(`${c.term} 的固定译法`, `Translation for ${c.term}`)}
                placeholder={t("固定译法（可选）", "Fixed translation (optional)")}
                className="h-8 text-[13px]"
                onChange={(e) => {
                  const translation = e.target.value;
                  updateCandidates((items) => items.map((item) => (item.key === c.key ? { ...item, translation } : item)));
                }}
              />
              {c.definition && <p className="text-[12px] leading-4 text-muted">{c.definition}</p>}
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-muted">
          {t(`已选 ${selected.length} / ${review.candidates.length}`, `${selected.length} of ${review.candidates.length} selected`)}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="max-sm:min-h-10 whitespace-nowrap"
            disabled={busy}
            onClick={() => useGlossStore.getState().setGlossaryReview(null)}
          >
            {t("放弃", "Discard")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="brand"
            className="max-sm:min-h-10 whitespace-nowrap"
            disabled={busy || selected.length === 0}
            onClick={() => void confirm()}
          >
            {busy && <LoaderCircle className="animate-spin" />}
            {t(`确认写入（${selected.length}）`, `Save selected (${selected.length})`)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function EntryForm({
  initial,
  onDone,
  onCancel,
}: {
  initial: Draft;
  onDone: (draft: Draft) => Promise<void>;
  onCancel: () => void;
}) {
  const { tr: t } = useTr();
  const presets = useGlossStore((s) => s.config?.presets ?? EMPTY_PRESETS);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const field = (key: keyof Draft, label: string, placeholder: string) => (
    <label className="grid gap-1 text-[12px] text-muted">
      {label}
      <Input
        value={draft[key]}
        placeholder={placeholder}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        className="h-8"
      />
    </label>
  );
  return (
    <form
      className="swap-in grid gap-2.5 rounded-xl bg-bg p-3 shadow-[0_0_0_1px_var(--line)]"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void onDone(draft).finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-2.5 sm:grid-cols-2">
        {field("term", t("术语（会上怎么说）", "Term (as said in the meeting)"), t("例如：service credit", "e.g. service credit"))}
        {field("translation", t("固定译法", "Fixed translation"), t("例如：服务费抵扣额", "e.g. 服务费抵扣额"))}
      </div>
      {field("aliases", t("其他说法（逗号分隔）", "Other forms (comma-separated)"), t("例如：SLA credit, 补偿额度", "e.g. SLA credit"))}
      {field("definition", t("释义", "Definition"), t("悬停时显示，一两句话即可", "Shown on hover; a sentence or two"))}
      {presets.length > 0 && (
        <label className="grid gap-1 text-[12px] text-muted">
          {t("适用范围", "Scope")}
          <select
            aria-label={t("适用范围", "Scope")}
            className={cn(selectClass, "h-8 text-[13px]")}
            value={draft.presetId}
            onChange={(e) => setDraft({ ...draft, presetId: e.target.value })}
          >
            <option value="">{t("全局通用（所有会议）", "Global (all meetings)")}</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {t(`方案专属 · ${p.name}`, `Preset · ${p.name}`)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          {t("取消", "Cancel")}
        </Button>
        <Button type="submit" size="xs" variant="brand" disabled={busy || draft.term.trim().length < 2}>
          {busy && <LoaderCircle className="animate-spin" />}
          {t("保存", "Save")}
        </Button>
      </div>
    </form>
  );
}

export function GlossaryDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.glossaryOpen);
  const entries = useGlossStore((s) => s.glossary);
  const docs = useGlossStore((s) => s.docs);
  const review = useGlossStore((s) => s.glossaryReview);
  const presets = useGlossStore((s) => s.config?.presets ?? EMPTY_PRESETS);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId ?? "");
  const activePreset = presets.find((p) => p.id === activePresetId);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [pasting, setPasting] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("active");
  const effectiveScope: ScopeFilter = activePreset
    ? scopeFilter
    : scopeFilter === "preset"
      ? "active"
      : scopeFilter;

  const hasPresetTerms = entries.some((e) => Boolean(e.presetId));
  const showScopes = presets.length > 0 || hasPresetTerms;
  const presetNameById = useMemo(
    () => new Map(presets.map((p) => [p.id, p.name])),
    [presets],
  );

  const scopedEntries = useMemo(() => {
    if (effectiveScope === "active") return activeGlossaryEntries(entries, activePresetId);
    if (effectiveScope === "preset" && activePresetId) {
      return entries.filter((e) => e.presetId === activePresetId);
    }
    if (effectiveScope === "global") return entries.filter((e) => !e.presetId);
    return entries;
  }, [entries, effectiveScope, activePresetId]);

  const shown = useMemo(() => {
    const q = foldSameLength(query.trim());
    if (!q) return scopedEntries;
    return scopedEntries.filter((e) =>
      foldSameLength(
        [e.term, e.translation, e.definition, ...(e.aliases ?? [])].join(" "),
      ).includes(q),
    );
  }, [scopedEntries, query]);
  const auto = scopedEntries.filter((e) => e.source === "doc").length;

  async function save(draft: Draft, id?: string) {
    try {
      const next = await api<GlossaryState>(id ? `/api/glossary/${id}` : "/api/glossary", {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(fromDraft(draft)),
      });
      useGlossStore.getState().setGlossary(next);
      setEditing(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
    }
  }
  async function remove(path: string) {
    try {
      useGlossStore
        .getState()
        .setGlossary(await api<GlossaryState>(path, { method: "DELETE" }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("删除失败", "Failed to delete"));
    }
  }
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

  const clearPath =
    effectiveScope === "preset" && activePresetId
      ? `/api/glossary?presetId=${encodeURIComponent(activePresetId)}`
      : effectiveScope === "global"
        ? "/api/glossary?presetId=global"
        : "/api/glossary";

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        useGlossStore.setState({ glossaryOpen: v });
        if (!v) {
          setEditing(null);
          setPasting(false);
        }
      }}
    >
      <DialogContent className="flex max-h-[calc(88dvh/var(--ui-zoom,1))] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("术语表", "Glossary")}</DialogTitle>
          <DialogDescription>
            {t(
              "资料里的专业词、产品名和缩写。翻译会照这里的译法；转写里的术语带下划线，悬停看释义，波浪线表示可能听错了。",
              "Jargon, product names and acronyms from your documents. Translations follow these renderings; terms are underlined in the transcript (hover for the definition), and a wavy line means it was probably misheard.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-40 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-faint" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(`搜索 ${scopedEntries.length} 个术语`, `Search ${enCount(scopedEntries.length, "term")}`)}
              aria-label={t("搜索术语", "Search terms")}
              className="h-8 pl-8"
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={() => {
              setPasting((v) => !v);
              setEditing(null);
            }}
          >
            <ClipboardPaste />
            {t("批量粘贴", "Bulk paste")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            disabled={extracting || !docs.length}
            title={docs.length ? t("让笔记模型从全部资料里提取术语并审阅", "Have the notes model pull terms from documents for review") : t("先在资料库里加入资料", "Add documents first")}
            onClick={() => void extract()}
          >
            {extracting ? <LoaderCircle className="animate-spin" /> : <ScanText />}
            {extracting ? t("正在提取…", "Extracting…") : t("从资料提取", "Extract from documents")}
          </Button>
          <Button
            size="sm"
            variant="brand"
            className="whitespace-nowrap"
            onClick={() => {
              setEditing("new");
              setPasting(false);
            }}
          >
            <Plus />
            {t("添加", "Add")}
          </Button>
        </div>
        {showScopes && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("术语范围", "Glossary scope")}>
            {(activePreset
              ? [
                  { id: "active" as const, label: t("当前生效", "Active") },
                  { id: "preset" as const, label: t("本方案专属", "This preset"), title: activePreset.name },
                  { id: "global" as const, label: t("全局", "Global") },
                  { id: "all" as const, label: t("全部", "All") },
                ]
              : [
                  { id: "active" as const, label: t("全局", "Global") },
                  { id: "all" as const, label: t("全部", "All") },
                ]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                title={tab.title}
                aria-pressed={effectiveScope === tab.id}
                onClick={() => setScopeFilter(tab.id)}
                className={cn(
                  "min-h-8 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors max-sm:min-h-9",
                  effectiveScope === tab.id ? "bg-brand-fill text-brand-fg" : "bg-surface-2 text-muted hover:text-fg",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        <div className="-mx-1 min-h-40 flex-1 space-y-3 overflow-y-auto px-1">
          {review && <GlossaryReviewPanel />}
          {pasting && (
            <BulkPastePanel
              defaultPresetId={effectiveScope === "global" ? "" : activePresetId}
              onDone={() => setPasting(false)}
              onCancel={() => setPasting(false)}
            />
          )}
          {editing === "new" && (
            <EntryForm
              initial={{ ...EMPTY, presetId: effectiveScope === "global" ? "" : activePresetId }}
              onDone={(d) => save(d)}
              onCancel={() => setEditing(null)}
            />
          )}
          {!shown.length && editing !== "new" && !pasting && !review ? (
            <p className="px-2 py-8 text-center text-[15px] leading-7 text-muted">
              {scopedEntries.length
                ? t("没有匹配的术语。", "No matching terms.")
                : docs.length
                  ? t("还没有术语。可以批量粘贴，或点「从资料提取」后勾选确认。", "No terms yet. Paste in bulk or extract from documents to review.")
                  : t("还没有术语。先在资料库加入资料，或批量粘贴、手动添加。", "No terms yet. Add documents, paste in bulk, or add terms manually.")}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {shown.map((e) =>
                editing === e.id ? (
                  <li key={e.id} className="py-2">
                    <EntryForm initial={toDraft(e)} onDone={(d) => save(d, e.id)} onCancel={() => setEditing(null)} />
                  </li>
                ) : (
                  <li key={e.id} className="group flex items-start gap-3 px-1 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px]">
                        <span className="font-medium">{e.term}</span>
                        {e.translation && e.translation !== e.term && (
                          <span className="text-muted"> → {e.translation}</span>
                        )}
                      </p>
                      {!!e.aliases?.length && (
                        <p className="mt-0.5 text-[12px] text-faint">{t("也说：", "Also: ")}{e.aliases.join(" · ")}</p>
                      )}
                      {e.definition && (
                        <p className="mt-1 text-[13px] leading-5 text-muted">{e.definition}</p>
                      )}
                    </div>
                    <div className="mt-0.5 flex shrink-0 flex-wrap items-center justify-end gap-1">
                      {showScopes && (
                        <Badge variant={e.presetId ? "brand" : "default"}>
                          {e.presetId ? (presetNameById.get(e.presetId) ?? t("方案专属", "Preset")) : t("全局", "Global")}
                        </Badge>
                      )}
                      <Badge>
                        {e.source === "user" ? t("手动", "Manual") : (e.docName ?? t("资料", "Document"))}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 opacity-60 transition-opacity group-hover:opacity-100">
                      <Button size="icon-xs" variant="ghost" aria-label={t(`编辑 ${e.term}`, `Edit ${e.term}`)} onClick={() => setEditing(e.id)}>
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t(`删除 ${e.term}`, `Delete ${e.term}`)}
                        onClick={() => void remove(`/api/glossary/${e.id}`)}
                      >
                        <X />
                      </Button>
                    </div>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-line pt-3 text-[13px] text-faint">
          <span>
            {t(
              `共 ${scopedEntries.length} 个 · 自动提取 ${auto} 个 · 手动 ${scopedEntries.length - auto} 个`,
              `${scopedEntries.length} in all · ${auto} extracted · ${scopedEntries.length - auto} manual`,
            )}
          </span>
          {auto > 0 && (
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto text-danger"
              onClick={() => void remove(clearPath)}
            >
              <Trash2 />
              {t("清除自动提取的", "Clear extracted terms")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
