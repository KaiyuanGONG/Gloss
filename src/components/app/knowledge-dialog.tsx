import { useRef, useState } from "react";
import { BookA, ChevronRight, FileText, Plus, Trash2, Upload, LoaderCircle } from "lucide-react";
import { DOCUMENT_TYPES, addTextDocument, keepDocument, reindexDocument, removeDocument, uploadDocument } from "./document-actions";
import { DocumentScanControls, useScanOffer } from "./document-scan-controls";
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
import { useTr } from "@/lib/i18n";
import { activeGlossaryEntries } from "@/lib/glossary.mjs";
import { SAMPLE_DOC_NAME, SAMPLE_DOC_TEXT } from "@/lib/sample-knowledge";
import { useGlossStore, type KnowledgeDoc } from "@/lib/store";
import { cn } from "@/lib/utils";

function DocRow({ doc, busy, offer, privacy }: { doc: KnowledgeDoc; busy: boolean; offer: ReturnType<typeof useScanOffer>; privacy: boolean }) {
  const { tr: t } = useTr();
  const [open, setOpen] = useState(false);
  const [indexing, setIndexing] = useState(false);
  return (
    <li className="group arrive">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <FileText className="mt-0.5 size-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium break-words">{doc.name}</p>
          <p className="mt-0.5 flex items-center gap-2 text-[12px] text-faint">
            {doc.builtin ? t("示例 · ", "Sample · ") : ""}
            {t(`${doc.text.length.toLocaleString()} 字`, `${doc.text.length.toLocaleString()} characters`)}
            {doc.scope === "meeting" && (
              <>
                <span className="rounded-full bg-brand/10 px-1.5 py-px font-medium text-brand">{t("本场", "This meeting")}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void keepDocument(doc.id)}
                  className="rounded px-1 text-muted underline-offset-2 transition-colors hover:text-fg hover:underline"
                >
                  {t("设为常用", "Keep")}
                </button>
              </>
            )}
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
          <DocumentScanControls doc={doc} offer={offer} privacy={privacy} />
          {doc.indexStale && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5 text-warn" data-index-stale>
              <span>{t("向量模型换过了，这份资料现在按关键词检索。", "The embedding model has changed; this document is searched by keywords for now.")}</span>
              <button
                type="button"
                disabled={busy || indexing}
                onClick={() => {
                  setIndexing(true);
                  void reindexDocument(doc.id).finally(() => setIndexing(false));
                }}
                className="inline-flex items-center gap-1 rounded px-1 font-medium underline-offset-2 hover:underline"
              >
                {indexing && <LoaderCircle className="size-3 animate-spin" />}
                {t("重建索引", "Index again")}
              </button>
            </p>
          )}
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
          onClick={() => void removeDocument(doc.id)}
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
    glossary = useGlossStore((s) => s.glossary),
    activePresetId = useGlossStore((s) => s.config?.activePresetId),
    terms = activeGlossaryEntries(glossary, activePresetId).length;
  const privacy = useGlossStore(s => s.config?.privacy ?? true);
  const offer = useScanOffer(open && docs.some(d => d.scan));
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(""),
    [text, setText] = useState(""),
    [busy, setBusy] = useState("");
  async function save(name: string, text: string, builtin = false) {
    setBusy(t("正在保存并建立检索索引…", "Saving and indexing…"));
    if (await addTextDocument(name, text, builtin)) {
      setText("");
      setName("");
    }
    setBusy("");
  }
  async function upload(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      setBusy(t(`正在读取并索引 ${file.name}…`, `Reading and indexing ${file.name}…`));
      await uploadDocument(file);
    }
    setBusy("");
  }
  return (
    <Dialog open={open} onOpenChange={(v) => useGlossStore.getState().setKnowledgeOpen(v)}>
      <DialogContent className="max-h-[calc(88dvh/var(--ui-zoom,1))] max-w-3xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("资料库", "Documents")}</DialogTitle>
          <DialogDescription>
            {t(
              "资料保存在本机，回答会以它们为依据；资料里没有的内容，回答会说明。这里加入的资料每场会议都用；新会议页加入的只用于那一场，结束时跟会议一起保存。支持 PDF、Word、PowerPoint、Excel、图片（PNG、JPG、WEBP）、网页（HTML）和文本文件，扫描页和图片在本机识别。",
              "Documents stay on this computer and ground the answers; when they don't cover something, the answer says so. Documents added here are used in every meeting; those added on the New meeting page are for that meeting only and are saved with it. PDF, Word, PowerPoint, Excel, pictures (PNG, JPG, WEBP), web pages (HTML) and text files; scanned pages and pictures are read on this computer.",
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
                    <DocRow key={doc.id} doc={doc} busy={!!busy} offer={offer} privacy={privacy} />
                  ))}
                </ul>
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
                "每份最多 20 MB / 40 万字。上传时在本机识别最多 40 张扫描页，页图随资料删除。",
                "Up to 20 MB or 400,000 characters per document. Up to 40 scanned pages are read locally on upload. Page images are removed with the document.",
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
