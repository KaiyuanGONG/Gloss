import { useRef, useState } from "react";
import { BookA, ChevronRight, FileText, Plus, Trash2, Upload, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { extractGlossary } from "./glossary-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { tr, useTr } from "@/lib/i18n";
import { SAMPLE_DOC_NAME, SAMPLE_DOC_TEXT } from "@/lib/sample-knowledge";
import { useGlossStore, type KnowledgeDoc } from "@/lib/store";
import { api } from "@/lib/ai";
import { cn } from "@/lib/utils";

/** What an uploaded PDF had to say about its scanned pages. */
type Uploaded = KnowledgeDoc & {
  scannedPages?: number[];
  ocrPages?: number[];
  ocrRan?: boolean;
  ocrError?: string;
};

const OCR_PAGE_LIMIT = 40;
const pages = (n: number) => tr(`${n} 页`, n === 1 ? "1 page" : `${n} pages`);

/** Scanned pages: how many were read on this computer and how many stay empty. */
function scanNotice(doc: Uploaded) {
  const scanned = doc.scannedPages?.length ?? 0;
  if (!scanned) return null;
  const read = doc.ocrPages?.length ?? 0;
  const over = doc.ocrRan ? Math.max(0, scanned - OCR_PAGE_LIMIT) : 0;
  const missed = scanned - read - over;
  const parts = [
    read > 0 && tr(`${pages(read)}扫描页已在本机识别`, `Read ${pages(read)} of scans on this computer`),
    missed > 0 &&
      (!doc.ocrRan
        ? tr(
            `${pages(missed)}是扫描页，没有文字层，需要先做 OCR`,
            `${pages(missed)} ${missed === 1 ? "is a scan" : "are scans"} with no text layer and need${missed === 1 ? "s" : ""} OCR first`,
          )
        : doc.ocrError
          ? tr(`${pages(missed)}没有识别出来：${doc.ocrError}`, `${pages(missed)} could not be read: ${doc.ocrError}`)
          : tr(`${pages(missed)}没有读出文字`, `No text found on ${pages(missed)}`)),
    over > 0 &&
      tr(`超过 ${OCR_PAGE_LIMIT} 页上限的 ${pages(over)}没有识别`, `${pages(over)} past the ${OCR_PAGE_LIMIT}-page limit were skipped`),
  ].filter(Boolean);
  return { text: parts.join(tr("；", ". ")), warn: missed > 0 || over > 0 };
}

// New documents feed the glossary in the background (setting: autoGlossary).
function glossaryFrom(doc: KnowledgeDoc) {
  if (!useGlossStore.getState().config?.autoGlossary) return;
  toast.message(tr(`正在从「${doc.name}」提取术语…`, `Building glossary terms from "${doc.name}"…`));
  void extractGlossary(doc.id, true).catch((e) =>
    toast.error(
      tr(
        `术语提取失败：${e instanceof Error ? e.message : "请稍后在术语表里重试"}`,
        `Glossary terms failed: ${e instanceof Error ? e.message : "try again later from the glossary"}`,
      ),
    ),
  );
}

function DocRow({ doc, busy }: { doc: KnowledgeDoc; busy: boolean }) {
  const { tr: t } = useTr();
  const [open, setOpen] = useState(false);
  return (
    <li className="group arrive">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <FileText className="mt-0.5 size-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium break-words">{doc.name}</p>
          <p className="mt-0.5 flex items-center gap-2 text-[12px] text-faint">
            {doc.builtin ? t("示例 · ", "Sample · ") : ""}
            {t(`${doc.text.length.toLocaleString()} 字`, `${doc.text.length.toLocaleString()} characters`)}
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="inline-flex items-center gap-0.5 rounded px-1 transition-colors hover:text-muted"
            >
              <ChevronRight className={cn("size-3 transition-transform duration-300", open && "rotate-90")} />
              {t("预览", "Preview")}
            </button>
          </p>
          <div className="disclosure" data-open={open}>
            <div>
              <p className="mt-2 max-h-36 overflow-y-auto rounded-lg bg-bg px-3 py-2 text-[13px] leading-6 whitespace-pre-wrap text-muted">
                {doc.text.slice(0, 2500)}
              </p>
            </div>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          className="opacity-60 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          disabled={busy}
          aria-label={t(`删除 ${doc.name}`, `Delete ${doc.name}`)}
          onClick={() => {
            // Its extracted glossary terms go with it.
            void api(`/api/documents/${doc.id}`, { method: "DELETE" })
              .then(async () => {
                const store = useGlossStore.getState();
                await store.reloadDocs();
                store.setGlossary(await api("/api/glossary"));
              })
              .catch((e) => toast.error(e.message));
          }}
        >
          <Trash2 />
        </Button>
      </div>
    </li>
  );
}

export function KnowledgeDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.knowledgeOpen),
    docs = useGlossStore((s) => s.docs),
    terms = useGlossStore((s) => s.glossary.length);
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(""),
    [text, setText] = useState(""),
    [busy, setBusy] = useState("");
  async function save(name: string, text: string, builtin = false) {
    setBusy(t("正在保存并建立检索索引…", "Saving and indexing…"));
    try {
      const doc = await api<KnowledgeDoc>("/api/documents", {
        method: "POST",
        body: JSON.stringify({ name, text, builtin }),
      });
      await useGlossStore.getState().reloadDocs();
      setText("");
      setName("");
      if (doc.indexWarning) toast.message(doc.indexWarning);
      else toast.success(t(`已加入 ${name}`, `Added ${name}`));
      if (!builtin) glossaryFrom(doc);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("保存失败", "Failed to save"));
    } finally {
      setBusy("");
    }
  }
  async function upload(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      setBusy(t(`正在读取并索引 ${file.name}…`, `Reading and indexing ${file.name}…`));
      try {
        const form = new FormData();
        form.append("file", file);
        const doc = await api<Uploaded>("/api/documents/upload", { method: "POST", body: form });
        await useGlossStore.getState().reloadDocs();
        const scan = scanNotice(doc);
        if (doc.indexWarning) toast.message(doc.indexWarning);
        else if (scan?.warn) toast.message(t(`已加入 ${doc.name}`, `Added ${doc.name}`), { description: scan.text });
        else toast.success(t(`已加入 ${doc.name}`, `Added ${doc.name}`), scan ? { description: scan.text } : undefined);
        glossaryFrom(doc);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : t("上传失败", "Upload failed"));
      }
    }
    setBusy("");
  }
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.getState().setKnowledgeOpen(v)}>
      <DialogContent className="max-h-[88dvh] max-w-3xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("资料库", "Documents")}</DialogTitle>
          <DialogDescription>
            {t(
              "资料保存在本机，回答会以它们为依据；资料里没有的内容，回答会说明。支持 PDF、DOCX、TXT、Markdown、CSV、JSON。",
              "Documents stay on this computer and ground the answers; when they don't cover something, the answer says so. PDF, DOCX, TXT, Markdown, CSV and JSON.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 grid min-h-0 gap-5 overflow-y-auto px-1 pb-1 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="flex items-center gap-1">
              <p className="mr-auto text-[13px] font-semibold text-muted">
                {t(`已收录 ${docs.length} 份`, `${docs.length} document${docs.length === 1 ? "" : "s"}`)}
              </p>
              <Button size="xs" variant="ghost" onClick={() => useGlossStore.setState({ knowledgeOpen: false, glossaryOpen: true })}>
                <BookA />
                {t(`术语表 ${terms}`, `Glossary ${terms}`)}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!!busy || docs.some((d) => d.builtin)}
                onClick={() => void save(SAMPLE_DOC_NAME, SAMPLE_DOC_TEXT, true)}
              >
                {t("加入示例", "Add the sample")}
              </Button>
            </div>
            <div className="min-h-40 overflow-hidden rounded-xl bg-surface dark:bg-white/[0.04] shadow-[0_0_0_1px_var(--line)]">
              {!docs.length ? (
                <p className="px-4 py-6 text-[15px] leading-relaxed text-muted">
                  {t(
                    "上传产品说明、个人经历、报价或会议材料。开会时的回答会引用它们，并标出出处。",
                    "Upload product notes, your background, pricing or meeting papers. Answers in the meeting quote them and show where from.",
                  )}
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {docs.map((doc) => (
                    <DocRow key={doc.id} doc={doc} busy={!!busy} />
                  ))}
                </ul>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              aria-label={t("上传资料", "Upload documents")}
              accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json,.log"
              multiple
              className="hidden"
              onChange={(e) => {
                void upload(e.target.files);
                e.target.value = "";
              }}
            />
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => fileRef.current?.click()}>
              <Upload />
              {t("上传文件", "Upload files")}
            </Button>
            <p className="text-[13px] leading-5 text-faint">
              {t(
                "每份最多 20 MB / 40 万字。PDF 里的扫描页在 Windows 上用系统自带的文字识别在本机读取（每份最多 40 页），其他系统需要先做 OCR。",
                "Up to 20 MB or 400,000 characters each. Scanned PDF pages are read on this computer with the text recognition built into Windows (up to 40 pages each); elsewhere they need OCR first.",
              )}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-2.5">
            <p className="text-[13px] font-semibold text-muted">{t("或者粘贴文字", "Or paste text")}</p>
            <Input
              value={name}
              placeholder={t("资料名称", "Name")}
              aria-label={t("资料名称", "Name")}
              onChange={(e) => setName(e.target.value)}
            />
            <Textarea
              className="min-h-48 flex-1"
              value={text}
              aria-label={t("资料正文", "Text")}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("粘贴任何语言的资料…", "Paste text in any language…")}
            />
            <Button
              variant="brand"
              size="sm"
              disabled={!!busy || text.trim().length < 8}
              onClick={() => void save(name.trim() || t("粘贴的资料", "Pasted text"), text)}
            >
              <Plus />
              {t("加入资料库", "Add to documents")}
            </Button>
          </div>
        </div>
        {busy && (
          <p role="status" className="swap-in flex items-center gap-2 text-[15px] text-muted">
            <LoaderCircle className="size-4 animate-spin" />
            {busy}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
