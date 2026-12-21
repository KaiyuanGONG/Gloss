import { openFloating, useFloating } from "./floating";
import { tr } from "./i18n";
import { isElectron, isMacDesktop, native } from "./platform";
import { useGlossStore, type Alert } from "./store";

let audio: AudioContext | null = null;

/** Two soft notes; meant for headphones, quiet enough not to startle. */
export function chime() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const t = audio.currentTime + 0.02;
    [880, 1318.5].forEach((freq, i) => {
      const osc = audio!.createOscillator(),
        gain = audio!.createGain();
      const at = t + i * 0.15;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.07, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
      osc.connect(gain).connect(audio!.destination);
      osc.start(at);
      osc.stop(at + 0.45);
    });
  } catch {
    /* no audio output: the visual alert is enough */
  }
}

let titleTimer: ReturnType<typeof setInterval> | undefined;
let plainTitle = "";

/** Blinks a marker in the tab / taskbar title a few times. */
export function flashTitle(text: string) {
  if (!titleTimer) plainTitle = document.title;
  clearInterval(titleTimer);
  let ticks = 0;
  titleTimer = setInterval(() => {
    ticks++;
    document.title = ticks % 2 ? `● ${text}` : plainTitle;
    if (ticks >= 9) {
      clearInterval(titleTimer);
      titleTimer = undefined;
      document.title = plainTitle;
    }
  }, 650);
}

/**
 * Someone turned to the user: the floating window flashes and shows the
 * answer, the title blinks, and the desktop app flashes its taskbar button
 * (on macOS, only the user may open the floating window).
 */
export function raiseAlert(alert: Alert) {
  const store = useGlossStore.getState();
  useGlossStore.setState({ alert, answersOpen: true, screensOpen: false });
  if (store.config?.alertSound) chime();
  flashTitle(
    alert.name
      ? tr(`有人叫你（${alert.name}）`, `Addressed: ${alert.name}`)
      : tr("有人在问你", "Question for you"),
  );
  native?.attention?.();
  if (isElectron && !isMacDesktop && !useFloating.getState().win)
    void openFloating().catch(() => {});
}
