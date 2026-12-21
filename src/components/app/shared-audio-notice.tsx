import { useState } from "react";
import { CheckSquare, Mic, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useTr } from "@/lib/i18n";
import { isElectron, isMacDesktop } from "@/lib/platform";
import { openMacSettings, useMacInputs } from "@/lib/mac-audio";
import { retryComputerAudio, useSharedAudio } from "@/lib/shared-audio";
import { useGlossStore } from "@/lib/store";

const KEY = "gloss-share-audio-tip-hidden";

function MacInputLevel({ channel }: { channel: "mic" | "system" }) {
  const { tr: t } = useTr();
  const input = useMacInputs(state => state[channel]);
  if (!input) return null;
  const mic = channel === "mic";
  const Icon = mic ? Mic : Volume2;
  const name = mic ? t("麦克风", "Microphone") : t("电脑声音", "Computer audio");
  const { phase, level, reconnect } = input;
  const issue = phase === "ended" || phase === "missing" || phase === "stalled";
  const label = phase === "ended" ? t("音轨已结束", "Track ended")
    : phase === "missing" ? t("未接通", "Not connected")
    : phase === "stalled" ? t("未收到采样，请检查权限或重启聆听", "No samples. Check access or restart listening.")
    : phase === "muted" ? t("已静音", "Muted")
    : phase === "signal" ? t("有声音", "Sound detected")
    : phase === "quiet" ? t("安静", "Quiet") : t("等待音频", "Waiting for audio");
  return <div className="flex flex-wrap items-center justify-center gap-2" data-input={channel} data-phase={phase}>
    <Icon className="size-3.5 text-muted" aria-hidden />
    <span>{name}</span>
    {!issue && <meter className="w-16 accent-brand" min={0} max={100} value={level}
      aria-label={name} aria-valuetext={label} />}
    <span className={issue ? "font-medium text-fg" : "text-muted"}>{label}</span>
    {issue && <Button size="sm" variant="ghost" onClick={() => void openMacSettings(mic ? "microphone" : "audio")}>
      {mic ? t("麦克风权限", "Microphone access") : t("系统音频权限", "System audio access")}
    </Button>}
    {reconnect && <Button size="sm" variant="secondary" onClick={() => void reconnect()}>
      {mic ? t("重新连接麦克风", "Reconnect microphone") : t("补选电脑声音", "Add computer audio")}
    </Button>}
  </div>;
}

function MacInputLevels() {
  const { tr: t } = useTr();
  const active = useMacInputs(state => Boolean(state.mic || state.system));
  if (!active) return null;
  return <div role="group" aria-label={t("输入电平", "Input levels")}
    className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1 border-b border-line bg-surface-2 px-3 py-1.5 text-[13px]">
    <MacInputLevel channel="system" />
    <MacInputLevel channel="mic" />
  </div>;
}

export function SharedAudioNotice() {
  const { tr: t } = useTr();
  const source = useGlossStore(s => s.source);
  const listening = useGlossStore(s => s.listening || s.starting);
  const { repair, picking, surface } = useSharedAudio();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } });
  if (isMacDesktop) return listening ? <MacInputLevels /> : null;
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
