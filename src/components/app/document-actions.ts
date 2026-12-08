import { toast } from "sonner";
import { extractGlossaryCandidates } from "./glossary-dialog";
import { api } from "@/lib/ai";
import { tr } from "@/lib/i18n";
import { useGlossStore, type KnowledgeDoc } from "@/lib/store";

// Adding and removing reference documents, wherever the page offers it (the
// documents dialog, the start screen). Each tells the user how it went.

/** What an upload had to say: a PDF's scanned pages, and a note about the file. */
type Uploaded = KnowledgeDoc & {
  scannedPages?: number[];
  ocrPages?: number[];
  ocrRan?: boolean;
  ocrError?: string;
  /** e.g. a picture read on this computer, a spreadsheet cut short, the OCR model downloaded. */
  notice?: string;
};

export const OCR_PAGE_LIMIT = 40;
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

// New documents extract candidate terms for review (setting: autoGlossary).
function glossaryFrom(doc: KnowledgeDoc) {
  if (!doc.text.replace(/\[第 \d+ 页\]/g, "").trim()) return;
  if (!useGlossStore.getState().config?.autoGlossary) return;
  toast.message(tr(`正在从「${doc.name}」提取术语…`, `Extracting glossary terms from "${doc.name}"…`));
  void extractGlossaryCandidates(doc.id)
    .then(({ candidates }) => {
      if (!candidates.length) {
        toast.message(tr(`「${doc.name}」里没有发现需要加入的术语。`, `No new terms were found in "${doc.name}".`));
        return;
      }
      toast.success(
        tr(
          `从「${doc.name}」提取了 ${candidates.length} 个候选术语，请勾选确认。`,
          `Found ${candidates.length} candidate term${candidates.length === 1 ? "" : "s"} in "${doc.name}" to review.`,
        ),
        {
          action: {
            label: tr("去审阅", "Review"),
            onClick: () => useGlossStore.setState({ glossaryOpen: true }),
          },
        },
      );
    })
    .catch((e) =>
      toast.error(
        tr(
          `术语提取失败：${e instanceof Error ? e.message : "请稍后在术语表里重试"}`,
          `Glossary terms failed: ${e instanceof Error ? e.message : "try again later from the glossary"}`,
        ),
      ),
    );
}

export const DOCUMENT_TYPES = ".pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.webp,.html,.htm,.txt,.md,.markdown,.csv,.json,.log";
/** For this meeting only, or for every meeting. */
export type DocumentScope = "meeting" | "library";

/** Keeps a document of this meeting for every later one. */
export async function keepDocument(id: string) {
  try {
    await api(`/api/documents/${id}`, { method: "PUT", body: JSON.stringify({ scope: "library" }) });
    await useGlossStore.getState().reloadDocs();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr("保存失败", "Failed to save"));
  }
}

/** Indexes a document again with the embedding model now in use. */
export async function reindexDocument(id: string) {
  try {
    const doc = await api<KnowledgeDoc>(`/api/documents/${id}/index`, { method: "POST" });
    await useGlossStore.getState().reloadDocs();
    if (doc.indexWarning) toast.message(doc.indexWarning);
    else toast.success(tr(`已重建索引：${doc.name}`, `Indexed again: ${doc.name}`));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr("重建失败", "Could not index it"));
  }
}

/** Documents and glossary as the server has them now. */
export async function refreshDocuments() {
  const store = useGlossStore.getState();
  try {
    await store.reloadDocs();
    store.setGlossary(await api("/api/glossary"));
  } catch {
    /* the next reload brings them */
  }
}

/** A new meeting begins: the documents of the last one are no longer used. */
export async function dropMeetingDocuments() {
  const store = useGlossStore.getState();
  try {
    await api("/api/documents?scope=meeting", { method: "DELETE" });
    await store.reloadDocs();
    store.setGlossary(await api("/api/glossary"));
    return true;
  } catch (error) {
    toast.error(tr(
      `本场资料尚未清理完成，已保留当前会议。请重试：${error instanceof Error ? error.message : "本地服务未响应"}`,
      `The meeting is still open because its documents could not be cleared. Please retry: ${error instanceof Error ? error.message : "the local service did not respond"}`,
    ));
    return false;
  }
}

/** Adds pasted or typed text as a document; false when it failed. */
export async function addTextDocument(name: string, text: string, builtin = false, scope: DocumentScope = "library") {
  try {
    const doc = await api<KnowledgeDoc>("/api/documents", {
      method: "POST",
      body: JSON.stringify({ name, text, builtin, scope, meetingId: useGlossStore.getState().meetingId }),
    });
    await useGlossStore.getState().reloadDocs();
    if (doc.indexWarning) toast.message(doc.indexWarning);
    else toast.success(tr(`已加入 ${name}`, `Added ${name}`));
    if (!builtin) glossaryFrom(doc);
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr("保存失败", "Failed to save"));
    return false;
  }
}

/** Uploads one file (PDF, Office, picture, web page, text) as a document. */
export async function uploadDocument(file: File, scope: DocumentScope = "library") {
  try {
    const form = new FormData();
    // Before the file, so the server has it when the file arrives.
    form.append("scope", scope);
    form.append("meetingId", useGlossStore.getState().meetingId);
    form.append("file", file);
    const doc = await api<Uploaded>("/api/documents/upload", { method: "POST", body: form });
    await useGlossStore.getState().reloadDocs();
    const scan = scanNotice(doc);
    const added = tr(`已加入 ${doc.name}`, `Added ${doc.name}`);
    const description = [scan && scan.text + tr("。", "."), doc.notice].filter(Boolean).join(tr("", " "));
    if (doc.indexWarning) toast.message(doc.indexWarning);
    else if (scan?.warn) toast.message(added, { description });
    else toast.success(added, description ? { description } : undefined);
    glossaryFrom(doc);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr("上传失败", "Upload failed"));
  }
}

/** Removes a document; the glossary terms taken from it go with it. */
export async function removeDocument(id: string) {
  try {
    await api(`/api/documents/${id}`, { method: "DELETE" });
    const store = useGlossStore.getState();
    await store.reloadDocs();
    store.setGlossary(await api("/api/glossary"));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr("删除失败", "Could not delete"));
  }
}
