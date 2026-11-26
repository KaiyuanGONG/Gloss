import { toast } from "sonner";
import { api, streamRequest } from "./ai";
import { ChangeTracker, type Sensitivity } from "./frame-diff.mjs";
import { tr } from "./i18n";
import {
  bitmapFromSvg,
  blobToBase64,
  shotFromBitmap,
  shotFromFile,
  type Shot,
} from "./image";
import { parseScreen, screenMemoryText } from "./screen-format.mjs";
import { ScreenWatcher } from "./screen-capture";
import { useGlossStore, type Crop, type ScreenCard } from "./store";
import { uid } from "./utils";

const MAX_ACTIVE = 2;
const MAX_WAITING = 6;
const bytesToBase64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes));
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : tr("画面识别失败，请重试。", "Screen recognition failed. Please retry.");

/** Ask the user to share a screen, window or tab for recognition only. */
export async function requestScreen() {
  try {
    return await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 5, max: 10 },
        width: { max: 2560 },
        height: { max: 1600 },
      },
      audio: false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
    } as DisplayMediaStreamOptions);
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError")
      throw new Error(tr("共享已取消，没有开始识别屏幕。", "Screen sharing cancelled."));
    throw error;
  }
}

/** Number for a new screen: one more than any so far. */
const nextNumber = (screens: ScreenCard[]) =>
  screens.reduce((n, s) => Math.max(n, s.n), 0) + 1;

/**
 * Turns screenshots into described screens: watches the shared screen, keeps
 * repeated screens from costing another request, and streams each new one to
 * the screen model, at most two at a time.
 */
export class ScreenController {
  private watcher: ScreenWatcher | null = null;
  private ownStream: MediaStream | null = null;
  /** Video of a share that computer audio also uses: paused, not stopped. */
  private sharedTrack: MediaStreamTrack | null = null;
  /** Samples of described screens, newest first, to spot a screen shown again. */
  private samples: { key: string; sample: Uint8Array }[] = [];
  private matcher = new ChangeTracker();
  private waiting: { card: ScreenCard; shot: Shot }[] = [];
  private failed = new Map<string, Shot>();
  private active = 0;
  private requests = new Set<AbortController>();
  private epoch = 0;

  get watching() {
    return !!this.watcher;
  }

  /** Watch the video of `stream` (shared with computer audio), or ask for a new share. */
  async start(stream?: MediaStream) {
    if (this.watcher) return;
    const store = useGlossStore.getState();
    useGlossStore.setState({ screenState: "starting" });
    // Start local text recognition now, so the first screen does not wait for it.
    if (store.config?.screenMode !== "image") void api("/api/ocr").catch(() => {});
    try {
      const source = stream ?? (this.ownStream = await requestScreen());
      const track = source.getVideoTracks()[0];
      if (!track || track.readyState === "ended")
        throw new Error(tr("共享的内容里没有画面。", "No video track in the shared source."));
      track.enabled = true;
      const own = !stream;
      if (!own) this.sharedTrack = track;
      track.addEventListener("ended", () => {
        if (!this.watcher) return;
        this.stop();
        if (own) toast.message(tr("屏幕共享已结束，画面识别已停止。", "Screen sharing ended; screen watcher stopped."));
      });
      this.matcher.setSensitivity(store.config?.screenSensitivity ?? "normal");
      this.watcher = new ScreenWatcher(
        track,
        (shot, manual) => this.accept(shot, "screen", manual),
        {
          sensitivity: store.config?.screenSensitivity,
          crop: store.crop,
        },
      );
      this.watcher.start();
      useGlossStore.setState({
        screenState: "on",
        screenStream: new MediaStream([track]),
      });
    } catch (error) {
      this.ownStream?.getTracks().forEach((t) => t.stop());
      this.ownStream = null;
      useGlossStore.setState({ screenState: "off", screenStream: null });
      throw error;
    }
  }

  stop() {
    this.watcher?.stop();
    this.watcher = null;
    this.ownStream?.getTracks().forEach((t) => t.stop());
    this.ownStream = null;
    if (this.sharedTrack) this.sharedTrack.enabled = false;
    this.sharedTrack = null;
    useGlossStore.setState({ screenState: "off", screenStream: null });
  }

  async captureNow() {
    if (!this.watcher) throw new Error(tr("还没有共享屏幕。", "Screen is not shared yet."));
    await this.watcher.captureNow();
  }
  setCrop(crop: Crop | null) {
    this.watcher?.setCrop(crop);
  }
  setSensitivity(sensitivity: Sensitivity) {
    this.watcher?.setSensitivity(sensitivity);
    this.matcher.setSensitivity(sensitivity);
  }

  /** A pasted or dropped screenshot. */
  async addImage(file: Blob) {
    this.accept(await shotFromFile(file), "paste", true);
  }
  /** A demo slide, as if it had just been shared. */
  async showSlide(svg: string) {
    if (!this.samples.length && useGlossStore.getState().config?.screenMode !== "image")
      void api("/api/ocr").catch(() => {});
    const bitmap = await bitmapFromSvg(svg);
    try {
      this.accept(await shotFromBitmap(bitmap), "demo", true);
    } finally {
      bitmap.close();
    }
  }

  retry(id: string) {
    const shot = this.failed.get(id);
    const card = useGlossStore.getState().screens.find((s) => s.id === id);
    if (!shot || !card) return false;
    this.failed.delete(id);
    useGlossStore
      .getState()
      .updateScreen(id, { status: "pending", error: undefined, raw: "" });
    this.waiting.push({ card, shot });
    this.pump();
    return true;
  }
  canRetry = (id: string) => this.failed.has(id);

  /** Cancel recognition and forget the screens (clearing the meeting). */
  reset() {
    this.epoch++;
    this.requests.forEach((c) => c.abort());
    this.requests.clear();
    this.waiting = [];
    this.failed.clear();
    this.active = 0;
    this.samples = [];
    void api("/api/screens", { method: "DELETE" }).catch(() => {});
  }

  private accept(shot: Shot, source: ScreenCard["source"], manual: boolean) {
    const store = useGlossStore.getState();
    const sameKey = manual
      ? undefined
      : this.matcher.findSame(shot.sample, this.samples);
    const same = sameKey && store.screens.find((s) => s.id === sameKey);
    if (same && same.status !== "error" && same.status !== "pending") {
      if (same.status === "skipped") return;
      store.addScreen({
        id: uid("scr"),
        n: nextNumber(store.screens),
        at: shot.at,
        readyAt: Date.now(),
        status: "ready",
        raw: "",
        title: same.title,
        summary: "",
        points: [],
        repeatOf: same.repeatOf ?? same.id,
        source,
      });
      return;
    }
    const card: ScreenCard = {
      id: uid("scr"),
      // Numbered in capture order, so the timeline reads 1, 2, 3.
      n: nextNumber(store.screens),
      at: shot.at,
      status: "pending",
      raw: "",
      title: "",
      summary: "",
      points: [],
      source,
    };
    this.samples.unshift({ key: card.id, sample: shot.sample });
    if (this.samples.length > 200) this.samples.pop();
    useGlossStore.setState((s) => ({
      thumbs: { ...s.thumbs, [card.id]: URL.createObjectURL(shot.thumb) },
    }));
    store.addScreen(card);
    this.waiting.push({ card, shot });
    // Slides flipping faster than recognition: skip the oldest waiting ones.
    while (this.waiting.length > MAX_WAITING) {
      const dropped = this.waiting.shift()!;
      this.failed.set(dropped.card.id, dropped.shot);
      useGlossStore.getState().updateScreen(dropped.card.id, {
        status: "error",
        error: tr("画面切换太快，已跳过。", "Slides changed too fast; skipped."),
      });
    }
    this.pump();
  }

  private pump() {
    while (this.active < MAX_ACTIVE && this.waiting.length) {
      const job = this.waiting.shift()!;
      const epoch = this.epoch;
      this.active++;
      void this.recognize(job.card, job.shot).finally(() => {
        if (epoch !== this.epoch) return;
        this.active--;
        this.pump();
      });
    }
  }

  private async recognize(card: ScreenCard, shot: Shot) {
    const controller = new AbortController();
    this.requests.add(controller);
    const update = (patch: Partial<ScreenCard>) =>
      useGlossStore.getState().updateScreen(card.id, patch);
    let raw = "";
    try {
      const [image, thumb] = await Promise.all([
        blobToBase64(shot.full),
        blobToBase64(shot.thumb),
      ]);
      const previous = useGlossStore
        .getState()
        .screens.filter((s) => s.status === "ready" && !s.repeatOf)
        .slice(-3)
        .map((s) => screenMemoryText({ ...s, points: [] }));
      await streamRequest(
        "/api/screens",
        { id: card.id, image, thumb, previous, colors: bytesToBase64(shot.colors) },
        (p) => {
          if (controller.signal.aborted) return;
          if (p.type === "ocr")
            update({ route: p.route, routeReason: p.reason, ocr: p.ocr });
          if (p.type === "delta") {
            raw += p.delta || "";
            const { title, summary, points } = parseScreen(raw);
            update({ raw, title, summary, points, firstTokenMs: p.firstTokenMs, model: p.model });
          }
          if (p.type === "done") {
            const parsed = parseScreen(raw);
            const timing = { totalMs: p.totalMs, model: p.model, usage: p.usage };
            if (parsed.skip) update({ status: "skipped", raw, ...timing });
            else
              update({
                status: "ready",
                raw,
                title: parsed.title || tr("画面", "Screen"),
                summary: parsed.summary,
                points: parsed.points,
                readyAt: Date.now(),
                ...timing,
              });
          }
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        this.failed.set(card.id, shot);
        if (this.failed.size > 20)
          this.failed.delete(this.failed.keys().next().value!);
        update({ status: "error", error: errorText(error) });
      }
    } finally {
      this.requests.delete(controller);
    }
  }
}
