import { useMemo, useState } from "react";
import { LoaderCircle, Pencil, Plus, ScanText, Search, Trash2, X } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { api, formatCost } from "@/lib/ai";
import { foldSameLength } from "@/lib/glossary.mjs";
import { tr, useTr } from "@/lib/i18n";
import { useGlossStore, type GlossaryEntry } from "@/lib/store";
import { enCount } from "@/lib/count.mjs";

type GlossaryState = { entries: GlossaryEntry[]; version: number };
type Draft = { term: string; translation: string; aliases: string; definition: string };
const EMPTY: Draft = { term: "", translation: "", aliases: "", definition: "" };
const toDraft = (e: GlossaryEntry): Draft => ({
  term: e.term,
  translation: e.translation ?? "",
  aliases: (e.aliases ?? []).join(", "),
  definition: e.definition ?? "",
});
const fromDraft = (d: Draft) => ({
  term: d.term,
  translation: d.translation,
  definition: d.definition,
  aliases: d.aliases.split(/[,，、]/).map((a) => a.trim()).filter(Boolean),
});

/** Terms from the documents for one or all of them; reports what changed. */
export async function extractGlossary(docId?: string, quiet = false) {
  const result = await api<GlossaryState & { added: number; updated: number; cost: number }>(
    "/api/glossary/extract",
    { method: "POST", body: JSON.stringify(docId ? { docId } : {}) },
  );
  useGlossStore.getState().setGlossary(result);
  const cost = result.cost ? formatCost(result.cost) : "";
  const message = tr(
    `术语表：新增 ${result.added} 个${result.updated ? `，更新 ${result.updated} 个` : ""}${cost ? `（${cost}）` : ""}`,
    `Glossary: ${result.added} added${result.updated ? `, ${result.updated} updated` : ""}${cost ? ` (${cost})` : ""}`,
  );
  if (quiet) toast.message(message);
  else toast.success(message);
  return result;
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
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [extracting, setExtracting] = useState(false);
  const shown = useMemo(() => {
    const q = foldSameLength(query.trim());
    if (!q) return entries;
    return entries.filter((e) =>
      foldSameLength(
        [e.term, e.translation, e.definition, ...(e.aliases ?? [])].join(" "),
      ).includes(q),
    );
  }, [entries, query]);
  const auto = entries.filter((e) => e.source === "doc").length;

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
      await extractGlossary();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("提取失败", "Extraction failed"));
    } finally {
      setExtracting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        useGlossStore.setState({ glossaryOpen: v });
        if (!v) setEditing(null);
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
              placeholder={t(`搜索 ${entries.length} 个术语`, `Search ${enCount(entries.length, "term")}`)}
              aria-label={t("搜索术语", "Search terms")}
              className="h-8 pl-8"
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={extracting || !docs.length}
            title={docs.length ? t("让笔记模型从全部资料里提取术语", "Have the notes model pull terms from every document") : t("先在资料库里加入资料", "Add documents first")}
            onClick={() => void extract()}
          >
            {extracting ? <LoaderCircle className="animate-spin" /> : <ScanText />}
            {extracting ? t("正在提取…", "Extracting…") : t("从资料提取", "Extract from documents")}
          </Button>
          <Button size="sm" variant="brand" onClick={() => setEditing("new")}>
            <Plus />
            {t("添加", "Add")}
          </Button>
        </div>
        <div className="-mx-1 min-h-40 flex-1 overflow-y-auto px-1">
          {editing === "new" && (
            <div className="mb-3">
              <EntryForm initial={EMPTY} onDone={(d) => save(d)} onCancel={() => setEditing(null)} />
            </div>
          )}
          {!shown.length && editing !== "new" ? (
            <p className="px-2 py-8 text-center text-[15px] leading-7 text-muted">
              {entries.length
                ? t("没有匹配的术语。", "No matching terms.")
                : docs.length
                  ? t("还没有术语。点「从资料提取」，一两分钟内会整理出来。", "No terms yet. Click Extract from documents; it takes a minute or two.")
                  : t("还没有术语。先在资料库加入资料（加入后会自动提取），或手动添加。", "No terms yet. Add documents (terms are pulled automatically) or add them by hand.")}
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
                    <Badge className="mt-0.5 shrink-0">
                      {e.source === "user" ? t("手动", "Manual") : (e.docName ?? t("资料", "Document"))}
                    </Badge>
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
              `共 ${entries.length} 个 · 自动提取 ${auto} 个 · 手动 ${entries.length - auto} 个`,
              `${entries.length} in all · ${auto} extracted · ${entries.length - auto} manual`,
            )}
          </span>
          {auto > 0 && (
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto text-danger"
              onClick={() => void remove("/api/glossary")}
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
