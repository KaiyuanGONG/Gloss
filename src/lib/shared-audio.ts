import { create } from "zustand";
import { tr } from "./i18n";
import { isMacDesktop, native } from "./platform";
import { liveAudioTracks } from "./mac-signal.mjs";

export type MacPermission = "audio" | "screen" | "microphone";
export class MacAccessError extends Error {
  constructor(readonly kind: MacPermission, message: string) { super(message); }
}

export async function screenAccessError(error: unknown) {
  if (!isMacDesktop) return error;
  const status = await native?.getMediaAccessStatus?.("screen").catch(() => "unknown");
  if (status === "denied" || status === "restricted")
    return new MacAccessError("screen", tr(
      "请在系统设置的「隐私与安全性」中允许 Gloss 录制屏幕，再按提示重新打开应用。",
      "Allow Gloss to record the screen in System Settings → Privacy & Security. Reopen Gloss if prompted.",
    ));
  return error;
}

export function missingInput(kind: "mic" | "system") {
  return kind === "mic"
    ? new MacAccessError("microphone", tr(
        "未接通麦克风。请检查设备和系统设置中的麦克风权限。",
        "Microphone unavailable. Check your device and microphone access in System Settings.",
      ))
    : new MacAccessError("audio", tr(
        "未接通电脑声音。请检查系统音频录制权限，再重新选择共享来源。",
        "Computer audio unavailable. Check system audio recording access, then choose a source again.",
      ));
}

type Repair = (stream: MediaStream) => Promise<void>;
type AudioStatus = { repair: Repair | null; picking: boolean; surface: string };
export const useSharedAudio = create<AudioStatus>(() => ({ repair: null, picking: false, surface: "" }));

export async function captureComputerAudio() {
  try {
    return await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } },
      audio: true, systemAudio: "include", windowAudio: "system", selfBrowserSurface: "exclude",
    } as DisplayMediaStreamOptions);
  } catch (error) {
    const failure = await screenAccessError(error);
    if (failure instanceof MacAccessError) throw failure;
    if (error instanceof DOMException && (error.name === "NotAllowedError" || (isMacDesktop && error.name === "AbortError")))
      throw new Error(tr("已取消共享。", "Sharing was cancelled."));
    throw error;
  }
}

export function clearAudioRepair() {
  useSharedAudio.setState({ repair: null, picking: false, surface: "" });
}

/** The original video and mic keep running while the user picks a source again. */
export async function retryComputerAudio() {
  const { repair, picking } = useSharedAudio.getState();
  if (!repair || picking) return;
  useSharedAudio.setState({ picking: true });
  let chosen: MediaStream | undefined;
  try {
    chosen = await captureComputerAudio();
    if (useSharedAudio.getState().repair !== repair) return;
    const audio = liveAudioTracks(chosen);
    if (!audio.length)
      throw new Error(tr("还没有分享声音。请选择会议标签页或整个屏幕，并勾选分享音频。", "No audio was shared. Choose the meeting tab or entire screen and enable audio."));
    // The second video is unnecessary. The first share remains the watched picture.
    chosen.getVideoTracks().forEach(track => track.stop());
    await repair(new MediaStream(audio));
    if (useSharedAudio.getState().repair === repair) clearAudioRepair();
    chosen = undefined;
  } finally {
    chosen?.getTracks().forEach(track => track.stop());
    if (useSharedAudio.getState().repair === repair) useSharedAudio.setState({ picking: false });
  }
}
