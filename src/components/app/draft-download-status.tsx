import { useEffect, useState } from "react";
import { useTr } from "@/lib/i18n";
import { useGlossStore } from "@/lib/store";

type Progress = { phase: string; percent?: number };
export function DraftDownloadStatus() {
  const { tr: t } = useTr();
  const active = useGlossStore(s => s.listening || s.starting);
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => {
    const change = (event: Event) => setProgress((event as CustomEvent<Progress>).detail);
    window.addEventListener("gloss-live-preview-progress", change);
    return () => window.removeEventListener("gloss-live-preview-progress", change);
  }, []);
  useEffect(() => { if (!active) setProgress(null); }, [active]);
  if (!active || !progress || progress.phase === "hidden") return null;
  const { phase, percent } = progress;
  const label = phase === "loading" ? t("正在载入英语草稿…", "Loading English drafts…")
    : phase === "preparing" ? t(`正在准备英语草稿模型 ${percent}%`, `Preparing English draft model ${percent}%`)
    : phase === "downloading" ? t(`正在下载英语草稿模型 ${percent}%`, `Downloading English draft model ${percent}%`)
    : t("英语草稿暂不可用，正式听写继续", "Drafts unavailable; transcription continues");
  return <span className="truncate text-muted" title={label}>{label}</span>;
}
