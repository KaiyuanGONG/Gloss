import { Camera, Crop } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useActions } from "@/hooks/meeting-context";
import { formatCost } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { useScreenPrefs } from "@/lib/screen-prefs";
import { useGlossStore } from "@/lib/store";

export function ScreenManualOption() {
  const { tr: t } = useTr();
  const { manual, setManual } = useScreenPrefs();
  return <label className="inline-flex items-center gap-1.5 text-[13px] text-muted">
    <input type="checkbox" checked={manual} onChange={event => setManual(event.target.checked)} />
    {t("只在我按下时读", "Only read when I ask")}
  </label>;
}

export function ScreenReadingControls() {
  const { captureScreen } = useActions();
  const { tr: t } = useTr();
  const status = useScreenPrefs(s => s.status);
  const screens = useGlossStore(s => s.screens);
  const read = screens.filter(card => (card.status === "ready" || card.status === "skipped") && !card.repeatOf);
  const known = read.filter(card => typeof card.usage?.cost === "number");
  const sum = known.reduce((sum, card) => sum + (card.usage?.cost ?? 0), 0);
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-1 text-[13px] text-muted">
    <Button size="sm" variant="ghost" onClick={() => useGlossStore.setState({ cropOpen: true })}><Crop />{t("改读屏范围", "Change area")}</Button>
    <Button size="sm" variant="ghost" title={t("立即识别当前画面 (S)", "Read this frame (S)")} onClick={() => void captureScreen()}>
      <Camera />{t("立即读", "Read now")}</Button>
    <ScreenManualOption />
    <span>{t(`已读 ${read.length} 次`, `${read.length} reads`)}
      {read.length > 0 && (known.length === read.length ? ` · ≈ ${formatCost(sum)}` : t(" · 费用未完整提供", " · Partial pricing"))}
    </span>
    {status === "empty" && <span role="status">{t("未发现可读文字；图表可按 S 查看。", "No readable text. Press S to read a chart.")}</span>}
    {status === "unavailable" && <span role="status">{t("本机文字识别暂不可用，可按 S 读取。", "Local text recognition is unavailable. Press S to read.")}</span>}
  </div>;
}
