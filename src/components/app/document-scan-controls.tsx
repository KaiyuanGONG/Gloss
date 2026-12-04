import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, formatCost, streamRequest } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { useGlossStore, type KnowledgeDoc } from "@/lib/store";
import { OCR_PAGE_LIMIT } from "./document-actions";

type Offer = { route: string; recipient: string; model: string; perPage: number | null; trial: boolean };
type Progress = { processed: number; total: number };

export function useScanOffer(enabled: boolean) {
  const config = useGlossStore(s => s.config);
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => {
    setOffer(null);
    if (!enabled || !config || config.privacy) return;
    const controller = new AbortController();
    void api<{ offer: Offer | null }>("/api/documents/scan-service", { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setOffer(result.offer); })
      .catch(() => {});
    return () => controller.abort();
  }, [enabled, config]);
  return offer;
}

export function DocumentScanControls({ doc, offer, privacy }: { doc: KnowledgeDoc; offer: Offer | null; privacy: boolean }) {
  const { tr: t } = useTr();
  const file = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [message, setMessage] = useState("");
  const [page, setPage] = useState("");
  const scan = doc.scan;
  const needsSource = scan ? scan.available.length < scan.pages.length : !doc.scanChecked && /\.(?:pdf|png|jpe?g|webp)$/i.test(doc.name);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => { if (privacy) running.current?.abort(); }, [privacy]);
  if (!scan && !needsSource) return null;

  const pages = scan?.available.filter(p => !scan.refined.includes(p) && (!page || Number(page) === p)) ?? [];
  const restore = scan?.refined.filter(p => !page || Number(page) === p) ?? [];
  const missed = scan ? Math.min(scan.pages.length, OCR_PAGE_LIMIT) - scan.local.length : 0;
  const beyondLimit = scan ? Math.max(0, scan.pages.length - OCR_PAGE_LIMIT) : 0;
  const url = `/api/documents/${doc.id}`;
  const charge = offer?.trial
    ? t(`试用额度约 ${pages.length} 次（每页一次）`, `Trial allowance: ${pages.length} requests (one per page)`)
    : offer?.perPage != null ? t(`预计 ${formatCost(offer.perPage * pages.length)}`, `Estimated ${formatCost(offer.perPage * pages.length)}`)
    : t("此服务未提供单价，费用未知", "This service has no published price here");

  async function change(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch (error) {
      setMessage(running.current?.signal.aborted
        ? t("已取消，已完成的页面会保留。", "Canceled. Completed pages are kept.")
        : error instanceof Error ? error.message : t("操作失败，请重试。", "Could not complete the request. Please try again."));
    } finally {
      running.current = null;
      setProgress(null);
      setBusy(false);
      await useGlossStore.getState().reloadDocs();
    }
  }
  function refine() {
    if (!offer || privacy || busy || !pages.length) return;
    const route = offer.route;
    void change(async () => {
      const controller = new AbortController();
      running.current = controller;
      setProgress({ processed: 0, total: pages.length });
      await streamRequest(url + "/refine", { route, pages }, packet => {
        if (packet.processed !== undefined && packet.total !== undefined)
          setProgress({ processed: packet.processed, total: packet.total });
        if (packet.type === "done") {
          const failed = packet.failed?.join(", ");
          setMessage(failed
            ? t(`已更新 ${packet.saved} 页，第 ${failed} 页未完成，可重试。`, `Updated ${packet.saved} pages. Retry pages ${failed}.`)
            : t(`已更新 ${packet.saved} 页。`, `Updated ${packet.saved} pages.`));
        }
      }, controller.signal);
      controller.signal.throwIfAborted();
    });
  }
  return (
    <div className="mt-1.5 space-y-1.5 text-[12px] leading-5 text-muted" data-document-scan>
      {scan && <p>{t(`${scan.pages.length} 页扫描件，${scan.local.length} 页已在本机识别`, `${scan.pages.length} scanned pages · ${scan.local.length} read on this computer`)}
        {missed > 0 && t(` · ${missed} 页未读出文字`, ` · ${missed} without recognized text`)}
        {beyondLimit > 0 && t(` · ${beyondLimit} 页超出本机首轮识别上限`, ` · ${beyondLimit} beyond the initial recognition limit`)}
        {scan.refined.length > 0 && t(` · ${scan.refined.length} 页已经精读`, ` · ${scan.refined.length} refined`)}</p>}
      {!!scan?.available.length && (!privacy || scan.refined.length > 0) && <>
        <div className="flex flex-wrap items-center gap-1.5">
          {scan.available.length > 1 && <select aria-label={t("选择扫描页", "Select scan pages")} value={page} disabled={busy}
            className="max-w-full rounded border border-line bg-bg px-1 py-0.5" onChange={e => setPage(e.target.value)}>
            <option value="">{t("全部扫描页", "All scanned pages")}</option>
            {scan.available.map(p => <option key={p} value={p}>{t(`第 ${p} 页`, `Page ${p}`)}</option>)}
          </select>}
          {!privacy && pages.length > 0 && <Button size="xs" variant="secondary" disabled={!offer || busy} onClick={refine}>{t("AI 精读", "AI transcription")}</Button>}
          {restore.length > 0 && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void change(async () => {
            await api(url + "/restore-pages", { method: "POST", body: JSON.stringify({ pages: restore }) });
            setMessage(t("已恢复本机识别文字。", "Restored the original local text."));
          })}>{t("退回本机结果", "Restore local text")}</Button>}
        </div>
        {!privacy && pages.length > 0 && <p className="break-words">{offer
          ? t(`将发 ${pages.length} 张页图给 ${offer.recipient}（${offer.model}）。${charge}。`, `Send ${pages.length} page images to ${offer.recipient} (${offer.model}). ${charge}.`)
          : t("请在 AI 服务中选择支持图片的读屏模型。", "Choose a vision model for screen reading in AI services.")}</p>}
      </>}
      {needsSource && !privacy && <>
        <input ref={file} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" aria-label={t("原始扫描文件", "Original scan file")}
          onChange={e => {
            const source = e.target.files?.[0];
            e.target.value = "";
            if (source) void change(async () => {
              const form = new FormData();
              form.append("file", source);
              await api(url + "/scan-source", { method: "POST", body: form });
              setMessage(t("扫描页已准备好。", "Scan pages are ready."));
            });
          }} />
        <button type="button" className="font-medium text-brand hover:underline" disabled={busy} onClick={() => file.current?.click()}>
          {scan ? t("重新选择原文件，补齐扫描页", "Choose the original file to add more pages") : t("选择原文件以检查可精读的扫描页", "Choose the original file to check for scan pages")}
        </button>
      </>}
      {progress && <p role="status">{t(`精读 ${progress.processed}/${progress.total} 页`, `Transcribing ${progress.processed}/${progress.total} pages`)}
        <button type="button" className="ml-2 font-medium text-brand hover:underline" onClick={() => running.current?.abort()}>{t("取消", "Cancel")}</button>
        <span className="block">{t("取消后停止发送新页，服务商可能仍对已发请求计费。", "Cancel stops new pages. The service may charge for requests already sent.")}</span></p>}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
