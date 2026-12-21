import { create } from "zustand";
import { toast } from "sonner";
import { tr } from "./i18n";
import { createSignalMeter, liveAudioTracks } from "./mac-signal.mjs";
import { native } from "./platform";
import { captureComputerAudio, MacAccessError, missingInput, type MacPermission } from "./shared-audio";

type Channel = "mic" | "system";
type Meter = ReturnType<typeof createSignalMeter>;
type Input = {
  phase: string;
  level: number;
  reconnect?: () => Promise<void>;
};
type Inputs = Record<Channel, Input | null>;
type StartInput = (stream: MediaStream) => Promise<(() => Promise<boolean>) | undefined>;

export const useMacInputs = create<Inputs>(() => ({ mic: null, system: null }));
export function macInputReceiving(kind: Channel) {
  const phase = useMacInputs.getState()[kind]?.phase;
  return phase === "signal" || phase === "quiet";
}
const observers = new Set<() => void>();
const meters = new WeakMap<MediaStream, Meter>();

export function sampleMonitor(stream: MediaStream) {
  const meter = meters.get(stream);
  if (meter) return (samples: Int16Array | Float32Array) => meter.push(samples, performance.now());
}

export function clearMacInputs() {
  for (const dispose of observers) dispose();
  observers.clear();
  useMacInputs.setState({ mic: null, system: null });
}

export async function openMacSettings(kind: MacPermission) {
  if (!await native?.openMediaSettings?.(kind).catch(() => false))
    toast.message(tr("请打开系统设置 → 隐私与安全性。", "Open System Settings → Privacy & Security."));
}

export function showMacAccessError(error: MacAccessError) {
  toast.error(error.message, {
    duration: 12000,
    action: {
      label: tr("打开系统设置", "System Settings"),
      onClick: () => void openMacSettings(error.kind),
    },
  });
}

export async function requestMicrophone(current: () => boolean = () => true) {
  if (native?.requestMicrophone) {
    const response = await native.requestMicrophone().catch(() => "unknown");
    if (!current()) throw new DOMException("Cancelled", "AbortError");
    if (response === "denied" || response === "restricted") throw missingInput("mic");
  }
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
}

// Each lane owns its audio track only. Keep the original video and the other
// input attached while the user reauthorizes or replaces the lost source.
export async function connectMacInput(
  kind: Channel,
  source: MediaStream | undefined,
  start: StartInput,
  current: () => boolean,
) {
  const update = (input: Input) => {
    if (current()) useMacInputs.setState({ [kind]: input });
  };
  const replace = async () => {
    if (!current() || useMacInputs.getState()[kind]?.reconnect !== replace) return;
    update({ phase: "waiting", level: 0 });
    let picked: MediaStream | undefined;
    try {
      picked = await (kind === "system" ? captureComputerAudio() : requestMicrophone(current));
      if (!current()) return;
      picked.getVideoTracks().forEach(track => track.stop());
      if (!liveAudioTracks(picked).length) throw missingInput(kind);
      await connectMacInput(kind, picked, start, current);
      picked = undefined;
    } catch (error) {
      if (!current()) return;
      update({ phase: "missing", level: 0, reconnect: replace });
      if (error instanceof MacAccessError) showMacAccessError(error);
      else if (!picked && kind === "mic") showMacAccessError(missingInput("mic"));
      else toast.message(error instanceof Error ? error.message : missingInput(kind).message);
    } finally {
      picked?.getTracks().forEach(track => track.stop());
    }
  };
  const [track, ...extra] = source ? liveAudioTracks(source) : [];
  extra.forEach(t => t.stop());
  if (!track) {
    update({ phase: source?.getAudioTracks().length ? "ended" : "missing", level: 0, reconnect: replace });
    return;
  }
  const stream = new MediaStream([track]);
  const meter = createSignalMeter();
  meters.set(stream, meter);
  update({ phase: "waiting", level: 0 });
  // A pause during pipeline startup must also release newly picked tracks.
  const cancel = () => track.stop();
  observers.add(cancel);
  let finish;
  try {
    finish = await start(stream);
  } catch (error) {
    cancel();
    throw error;
  } finally {
    observers.delete(cancel);
  }
  if (!current() || !finish) return cancel();
  const dispose = () => {
    clearInterval(timer);
    track.removeEventListener("ended", lost);
    observers.delete(dispose);
    meters.delete(stream);
    track.stop();
  };
  const lost = () => {
    dispose();
    if (!current()) return;
    toast.dismiss(`${kind}-signal-lost`);
    update({ phase: "ended", level: 0 });
    void finish().catch(() => false).then(() => {
      update({ phase: "ended", level: 0, reconnect: replace });
    });
  };
  const timer = setInterval(() => {
    if (!current()) return dispose();
    if (track.readyState === "ended") return lost();
    const reading = meter.read(performance.now(), track.muted);
    const before = useMacInputs.getState()[kind];
    if (before?.phase !== reading.phase || before?.level !== reading.level) update(reading);
  }, 200);
  observers.add(dispose);
  track.addEventListener("ended", lost, { once: true });
  if (track.readyState === "ended") lost();
}
