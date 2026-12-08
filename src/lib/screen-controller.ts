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
import { shouldSkipAutoScreenText } from "./screen-content.mjs";
import { cropKey, rememberedCrop, rememberCrop, useScreenPrefs } from "./screen-prefs";
import { useGlossStore, type Crop, type ScreenCard } from "./store";
import { uid } from "./utils";

const MAX_ACTIVE = 2;
const MAX_WAITING = 6;
const MAX_RETRY = 20;
type ScreenJob = { card: ScreenCard; shot: Shot; manual: boolean };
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
  private trackEvents: AbortController | null = null;
  /** Video of a share that computer audio also uses: paused, not stopped. */
  private sharedTrack: MediaStreamTrack | null = null;
  /** Samples of described screens, newest first, to spot a screen shown again. */
  private samples: { key: string; sample: Uint8Array }[] = [];
  private matcher = new ChangeTracker();
  private waiting: ScreenJob[] = [];
  private failed = new Map<string, Shot>();
  private requests = new Map<AbortController, ScreenCard>();
  private captureEpoch = 0;
  private epoch = 0;
  private inspectRequest: AbortController | null = null;
  private nextInspection: Shot | null = null;
  private lastText = "";
  private recentTexts: string[] = [];
  private similar = 0;
  private cropStorageKey: string | null = null;
  private unsubscribeMode: (() => void) | null = null;

  get watching() {
    return !!this.watcher;
  }

  /** Watch the video of `stream` (shared with computer audio), or ask for a new share. */
  async start(stream?: MediaStream) {
    const store = useGlossStore.getState();
    if (this.watcher || store.screenState === "starting") return;
    const capture = ++this.captureEpoch;
    useGlossStore.setState({ screenState: "starting" });
    try {
      const source = stream ?? (await requestScreen());
      if (capture !== this.captureEpoch) {
        if (!stream) source.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!stream) this.ownStream = source;
      const track = source.getVideoTracks()[0];
      if (!track || track.readyState === "ended")
        throw new Error(tr("共享的内容里没有画面。", "No video track in the shared source."));
      track.enabled = true;
      const sourceKey = await cropKey(track).catch(() => null);
      if (capture !== this.captureEpoch) return;
      this.cropStorageKey = sourceKey;
      const crop = rememberedCrop(this.cropStorageKey);
      const own = !stream;
      if (!own) this.sharedTrack = track;
      this.trackEvents = new AbortController();
      track.addEventListener("ended", () => {
        if (capture !== this.captureEpoch) return;
        this.stop();
        if (own) toast.message(tr("屏幕共享已结束，画面识别已停止。", "Screen sharing ended; screen watcher stopped."));
      }, { once: true, signal: this.trackEvents.signal });
      this.matcher.setSensitivity(store.config?.screenSensitivity ?? "normal");
      this.watcher = new ScreenWatcher(
        track,
        (shot, manual) => {
          if (capture !== this.captureEpoch) return;
          if (manual) this.accept(shot, "screen", true);
          else this.inspect(shot);
        },
        {
          sensitivity: store.config?.screenSensitivity,
          crop,
          automatic: () => !useScreenPrefs.getState().manual && !useGlossStore.getState().cropOpen,
        },
      );
      this.watcher.start();
      this.unsubscribeMode = useScreenPrefs.subscribe((value, before) => {
        if (value.manual === before.manual) return;
        this.resetInspection();
        this.watcher?.setCrop(useGlossStore.getState().crop);
      });
      if (store.config?.screenMode !== "image") void api("/api/ocr").catch(() => {});
      useScreenPrefs.setState({ choosing: true });
      useGlossStore.setState({
        screenOn: true,
        screenState: "on",
        screenStream: new MediaStream([track]),
        crop, cropOpen: true,
      });
    } catch (error) {
      if (capture !== this.captureEpoch) return;
      this.stop();
      throw error;
    }
  }

  stop() {
    this.captureEpoch++;
    this.unsubscribeMode?.();
    this.unsubscribeMode = null;
    this.resetInspection();
    this.cropStorageKey = null;
    useScreenPrefs.setState({ choosing: false });
    this.trackEvents?.abort();
    this.trackEvents = null;
    this.watcher?.stop();
    this.watcher = null;
    this.ownStream?.getTracks().forEach((t) => t.stop());
    this.ownStream = null;
    if (this.sharedTrack) this.sharedTrack.enabled = false;
    this.sharedTrack = null;
    useGlossStore.setState({ screenOn: false, screenState: "off", screenStream: null, cropOpen: false });
    // A manually imported picture is independent of the sharing permission.
    const cancelled = new Set<string>();
    this.waiting = this.waiting.filter(({ card }) => {
      if (card.source === "paste") return true;
      cancelled.add(card.id);
      return false;
    });
    for (const [controller, card] of this.requests) {
      if (card.source === "paste") continue;
      cancelled.add(card.id);
      controller.abort();
      this.requests.delete(controller);
    }
    if (cancelled.size) {
      const state = useGlossStore.getState();
      const removed = new Set(state.screens.filter((s) => cancelled.has(s.id) && s.status === "pending").map((s) => s.id));
      const thumbs = { ...state.thumbs };
      for (const id of removed) {
        if (thumbs[id]) URL.revokeObjectURL(thumbs[id]);
        delete thumbs[id];
      }
      this.samples = this.samples.filter((s) => !removed.has(s.key));
      useGlossStore.setState({ screens: state.screens.filter((s) => !removed.has(s.id)), thumbs });
    }
    this.pump();
  }

  async captureNow() {
    if (!this.watcher) throw new Error(tr("还没有共享屏幕。", "Screen is not shared yet."));
    await this.watcher.captureNow();
  }
  setCrop(crop: Crop | null) {
    rememberCrop(this.cropStorageKey, crop);
    this.resetInspection();
    this.watcher?.setCrop(crop);
  }

  private resetInspection() {
    this.inspectRequest?.abort();
    this.inspectRequest = null;
    this.nextInspection = null;
    this.lastText = "";
    this.recentTexts = [];
    this.similar = 0;
    useScreenPrefs.setState({ status: "" });
  }

  /** One local OCR in flight, plus the latest settled frame. No candidate goes to a model here. */
  private inspect(shot: Shot) {
    if (this.inspectRequest) { this.nextInspection = shot; return; }
    const request = new AbortController();
    this.inspectRequest = request;
    void (async () => {
      try {
        const image = await blobToBase64(shot.full);
        const { text, boxes } = await api<{ text: string; boxes: Crop[] }>("/api/screens/inspect", {
          method: "POST", body: JSON.stringify({ image }), signal: request.signal,
        });
        if (request.signal.aborted || useScreenPrefs.getState().manual || useGlossStore.getState().cropOpen) return;
        this.watcher?.observedText(boxes);
        const status = !text.trim()
          ? "empty"
          : shouldSkipAutoScreenText(this.lastText, text, {
              recentTexts: this.recentTexts,
              scrolled: Boolean(shot.scrolled),
            })
            ? "unchanged"
            : "";
        this.similar = status ? this.similar + 1 : 0;
        this.watcher?.setBackoff(this.similar);
        useScreenPrefs.setState({ status });
        if (!status) {
          this.lastText = text;
          this.recentTexts = [text, ...this.recentTexts.filter((t) => t !== text)].slice(0, 5);
          this.accept(shot, "screen", false, true);
        }
      } catch {
        if (!request.signal.aborted) {
          this.watcher?.setBackoff(++this.similar);
          useScreenPrefs.setState({ status: "unavailable" });
        }
      } finally {
        if (this.inspectRequest === request) {
          this.inspectRequest = null;
          const next = this.nextInspection;
          this.nextInspection = null;
          if (next && !useScreenPrefs.getState().manual && !useGlossStore.getState().cropOpen) this.inspect(next);
        }
      }
    })();
  }
  setSensitivity(sensitivity: Sensitivity) {
    this.watcher?.setSensitivity(sensitivity);
    this.matcher.setSensitivity(sensitivity);
  }

  /** A pasted or dropped screenshot. */
  async addImage(file: Blob) {
    const epoch = this.epoch;
    const shot = await shotFromFile(file);
    if (epoch === this.epoch) this.accept(shot, "paste", true);
  }
  /** A demo slide, as if it had just been shared. */
  async showSlide(svg: string) {
    if (!useGlossStore.getState().screenOn) return;
    const capture = this.captureEpoch;
    if (!this.samples.length && useGlossStore.getState().config?.screenMode !== "image")
      void api("/api/ocr").catch(() => {});
    const bitmap = await bitmapFromSvg(svg);
    try {
      const shot = await shotFromBitmap(bitmap);
      if (capture === this.captureEpoch) this.accept(shot, "demo", true);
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
    this.enqueue({ card, shot, manual: true });
    return true;
  }
  canRetry = (id: string) => this.failed.has(id);

  /** Cancel recognition and forget the screens (clearing the meeting). */
  reset() {
    this.resetInspection();
    this.epoch++;
    this.captureEpoch++;
    for (const controller of this.requests.keys()) controller.abort();
    this.requests.clear();
    this.waiting = [];
    this.failed.clear();
    this.samples = [];
    void api("/api/screens", { method: "DELETE" }).catch(() => {});
  }

  private accept(shot: Shot, source: ScreenCard["source"], manual: boolean, textChanged = false) {
    const store = useGlossStore.getState();
    const sameKey = manual || textChanged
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
    this.enqueue({ card, shot, manual: manual && source !== "demo" });
  }

  private rememberForRetry(card: ScreenCard, shot: Shot) {
    this.failed.set(card.id, shot);
    if (this.failed.size > MAX_RETRY)
      this.failed.delete(this.failed.keys().next().value!);
  }

  private enqueue(job: ScreenJob) {
    // Serve explicit pictures and retries first, in the order they were asked for.
    const firstAutomatic = this.waiting.findIndex((waiting) => !waiting.manual);
    if (job.manual && firstAutomatic >= 0) this.waiting.splice(firstAutomatic, 0, job);
    else this.waiting.push(job);
    if (this.waiting.length > MAX_WAITING) {
      // Prefer the latest automatic slides. If every queued picture was chosen
      // by the user, offer a retry for the newest one without evicting another.
      const oldestAutomatic = this.waiting.findIndex((waiting) => !waiting.manual);
      const index = oldestAutomatic < 0 ? this.waiting.length - 1 : oldestAutomatic;
      const [dropped] = this.waiting.splice(index, 1);
      this.rememberForRetry(dropped.card, dropped.shot);
      useGlossStore.getState().updateScreen(dropped.card.id, {
        status: "error",
        error: tr("等待识别的画面过多，可以稍后重试。", "Too many pictures waiting. Retry this one later."),
      });
    }
    this.pump();
  }

  private pump() {
    while (this.requests.size < MAX_ACTIVE && this.waiting.length) {
      const job = this.waiting.shift()!;
      const controller = new AbortController();
      this.requests.set(controller, job.card);
      void this.recognize(job.card, job.shot, controller).finally(() => {
        if (this.requests.delete(controller)) this.pump();
      });
    }
  }

  private async recognize(card: ScreenCard, shot: Shot, controller: AbortController) {
    const update = (patch: Partial<ScreenCard>) =>
      useGlossStore.getState().updateScreen(card.id, patch);
    let raw = "";
    try {
      const [image, thumb] = await Promise.all([
        blobToBase64(shot.full),
        blobToBase64(shot.thumb),
      ]);
      if (controller.signal.aborted) return;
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
        this.rememberForRetry(card, shot);
        update({ status: "error", error: errorText(error) });
      }
    }
  }
}
