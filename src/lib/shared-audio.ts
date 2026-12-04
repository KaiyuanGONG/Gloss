import { create } from "zustand";
import { tr } from "./i18n";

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
    if (error instanceof DOMException && error.name === "NotAllowedError")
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
    const audio = chosen.getAudioTracks().filter(track => track.readyState === "live");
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
