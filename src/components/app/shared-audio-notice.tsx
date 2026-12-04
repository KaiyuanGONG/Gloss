import { useState } from "react";
import { CheckSquare, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useTr } from "@/lib/i18n";
import { isElectron } from "@/lib/platform";
import { retryComputerAudio, useSharedAudio } from "@/lib/shared-audio";
import { useGlossStore } from "@/lib/store";

const KEY = "gloss-share-audio-tip-hidden";
export function SharedAudioNotice() {
  const { tr: t } = useTr();
  const source = useGlossStore(s => s.source);
  const listening = useGlossStore(s => s.listening || s.starting);
  const { repair, picking, surface } = useSharedAudio();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } });
  if (source !== "tab" && source !== "both") return null;
  const reminder = !isElectron && !listening && !hidden;
  if (!repair && !reminder) return null;
  return <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-line bg-surface-2 px-3 py-1.5 text-[13px]" role="status">
    {repair ? <>
      <Volume2 className="size-4" aria-hidden />
      {surface === "window"
        ? t("当前窗口没有声音，可改选会议标签页或整个屏幕。", "This window has no audio. Choose the meeting tab or entire screen.")
        : t("当前未收到电脑声音。", "Computer audio is missing.")}
      <Button size="sm" variant="secondary" disabled={picking}
        onClick={() => void retryComputerAudio().catch(e => toast.message(e.message))}>
        {t("补选电脑声音", "Add computer audio")}
      </Button>
    </> : <>
      <CheckSquare className="size-4 text-brand" aria-hidden />
      {t("共享时在浏览器选择框里勾选「同时分享音频」。", "Enable “Also share audio” in the browser’s share picker.")}
      <label className="inline-flex items-center gap-1 text-muted"><input type="checkbox" checked={false}
        onChange={() => { setHidden(true); try { localStorage.setItem(KEY, "1"); } catch { /* session only */ } }} />
        {t("不再提醒", "Don’t remind me again")}</label>
    </>}
  </div>;
}
