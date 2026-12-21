import { toast } from "sonner";
import { api, streamRequest } from "./ai";
import { ChangeTracker, type Sensitivity } from "./frame-diff.mjs";
import { tr } from "./i18n";
import {
  bitmapFromSvg,
  blobToBase64,
  fitInviteImage,
  shotFromBitmap,
  shotFromFile,
  type Shot,
} from "./image";
import { parseScreen, screenMemoryText } from "./screen-format.mjs";
import { ScreenWatcher } from "./screen-capture";
import { MacAccessError, screenAccessError } from "./shared-audio";
import { shouldSkipAutoScreenText } from "./screen-content.mjs";
import { cropKey, rememberedCrop, rememberCrop, useScreenPrefs } from "./screen-prefs";
import { useGlossStore, type Crop, type ScreenCard } from "./store";
import { uid } from "./utils";

export type AssetState = "capturing" | "storing" | "stored" | "failed" | "released";
type SnapResult = { card: ScreenCard; stored: boolean } | null;
const MAX_UPLOADS = 2;
const MAX_WAITING = 6;
const MAX_RETRY = 20;
const RETRY_BYTES = 24 * 1024 * 1024;
const STORE_TIMEOUT_MS = 12_000;
type ScreenJob = { card: ScreenCard; shot: Shot; manual: boolean; valid: () => boolean };
const byteSize = ({ full, thumb, colors, sample }: Shot) =>
  full.size + thumb.size + colors.byteLength + sample.byteLength;

// Both runtimes expose a collection-wide DELETE. Share the reset barrier across
// controllers so a replacement controller cannot POST into a pending cleanup.
let cleanup = Promise.resolve();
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
    const failure = await screenAccessError(error);
    if (failure instanceof MacAccessError) throw failure;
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
 * the screen model. Only unacknowledged uploads occupy an upload slot.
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
  private failed = new Map<string, ScreenJob>();
  private retryBytes = 0;
  private assets = new Map<string, AssetState>();
  private waiters = new Map<string, Set<(stored: boolean) => void>>();
  private accepted = new WeakMap<Shot, ScreenCard>();
  private urls = new Map<string, string>();
  private uploads = new Set<AbortController>();
  private hasUploads = false;
  private cropRevision = 0;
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
    const { meetingId } = store;
    const current = () => capture === this.captureEpoch && meetingId === useGlossStore.getState().meetingId;
    useGlossStore.setState({ screenState: "starting" });
    try {
      const source = stream ?? (await requestScreen());
      if (!current()) {
        if (capture === this.captureEpoch) this.stop();
        if (!stream) source.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!stream) this.ownStream = source;
      const track = source.getVideoTracks()[0];
      if (!track || track.readyState === "ended")
        throw new Error(tr("共享的内容里没有画面。", "No video track in the shared source."));
      const own = !stream;
      if (!own) this.sharedTrack = track;
      track.enabled = true;
      const sourceKey = await cropKey(track).catch(() => null);
      if (!current()) {
        if (capture === this.captureEpoch) this.stop();
        return;
      }
      if (track.readyState !== "live")
        throw new Error(tr("共享的内容里没有画面。", "No video track in the shared source."));
      this.cropStorageKey = sourceKey;
      const crop = rememberedCrop(this.cropStorageKey);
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
          if (!current() || useGlossStore.getState().cropOpen) return;
          if (manual) this.accept(shot, "screen", true);
          else if (!this.accepted.has(shot)) this.inspect(shot);
        },
        {
          current,
          sensitivity: store.config?.screenSensitivity,
          crop,
          automatic: () => !useScreenPrefs.getState().manual && !useGlossStore.getState().cropOpen,
        },
      );
      this.watcher.start();
      this.unsubscribeMode = useScreenPrefs.subscribe((value, before) => {
        if (value.manual === before.manual) return;
        this.changeCrop(useGlossStore.getState().crop);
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
    this.cancelPending(card => card.source !== "paste");
    this.evictScreenRetries();
  }

  private cancelPending(cancel: (card: ScreenCard) => boolean) {
    const cancelled = new Set<string>();
    this.waiting = this.waiting.filter(({ card }) => {
      if (!cancel(card)) return true;
      cancelled.add(card.id);
      return false;
    });
    for (const [controller, card] of this.requests) {
      if (!cancel(card)) continue;
      controller.abort();
      this.uploads.delete(controller);
      this.requests.delete(controller);
      cancelled.add(card.id);
    }
    if (cancelled.size) {
      const state = useGlossStore.getState();
      const removed = new Set(state.screens.filter(s => cancelled.has(s.id) && s.status === "pending").map(s => s.id));
      for (const id of cancelled) this.setAsset(id, "released");
      this.releaseThumbs(removed);
      this.samples = this.samples.filter(s => !removed.has(s.key));
      useGlossStore.setState({ screens: state.screens.filter(s => !removed.has(s.id)) });
    }
    this.pump();
  }

  private releaseThumbs(ids: Iterable<string>) {
    const thumbs = { ...useGlossStore.getState().thumbs };
    for (const id of ids) {
      const url = this.urls.get(id);
      if (!url) continue;
      URL.revokeObjectURL(url);
      this.urls.delete(id);
      if (thumbs[id] === url) delete thumbs[id];
    }
    useGlossStore.setState({ thumbs });
  }

  getAssetState(screenId: string): AssetState | undefined {
    return this.assets.get(screenId);
  }

  private setAsset(id: string, state: AssetState) {
    this.assets.set(id, state);
    if (state === "capturing" || state === "storing") return;
    this.waiters.get(id)?.forEach(finish => finish(state === "stored"));
  }

  waitForStored(screenId: string, signal?: AbortSignal): Promise<boolean> {
    const state = this.assets.get(screenId);
    if (signal?.aborted) return Promise.resolve(false);
    if (state !== "capturing" && state !== "storing") return Promise.resolve(state === "stored");
    return new Promise(resolve => {
      const listeners = this.waiters.get(screenId) ?? new Set();
      this.waiters.set(screenId, listeners);
      const finish = (stored: boolean) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        listeners.delete(finish);
        if (!listeners.size) this.waiters.delete(screenId);
        resolve(stored);
      };
      const cancel = () => finish(false);
      const timeout = setTimeout(cancel, STORE_TIMEOUT_MS);
      listeners.add(finish);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  /** No permission prompt. A stored JPEG is usable while its summary is pending. */
  async snapForAsk(options: { forceFresh?: boolean } = {}): Promise<SnapResult> {
    const watcher = this.watcher;
    if (!watcher?.active || useGlossStore.getState().cropOpen) return null;
    const revision = this.cropRevision;
    const current = () => watcher === this.watcher && watcher.active && revision === this.cropRevision
      && !useGlossStore.getState().cropOpen;
    const previous = watcher.latestShot;
    let card = previous && this.accepted.get(previous);
    if (options.forceFresh !== false || !card || this.assets.get(card.id) !== "stored") {
      const shot = await watcher.captureNow();
      if (!shot || !current()) return null;
      card = this.accepted.get(shot);
    }
    if (!card) return null;
    const stored = await this.waitForStored(card.id);
    if (!current()) return null;
    const latest = useGlossStore.getState().screens.find(s => s.id === card.id);
    return latest ? { card: latest, stored } : null;
  }

  async captureNow() {
    if (!this.watcher) throw new Error(tr("还没有共享屏幕。", "Screen is not shared yet."));
    await this.watcher.captureNow();
  }

  setCrop(crop: Crop | null) {
    rememberCrop(this.cropStorageKey, crop);
    this.changeCrop(crop);
  }

  private changeCrop(crop: Crop | null) {
    this.cropRevision++;
    this.resetInspection();
    this.watcher?.setCrop(crop);
    this.cancelPending(card => card.source === "screen" && this.assets.get(card.id) !== "stored");
    this.evictScreenRetries();
  }

  private evictScreenRetries() {
    const evicted = [];
    for (const [id, job] of this.failed) {
      if (job.card.source !== "screen") continue;
      this.forgetRetry(id);
      if (this.assets.get(id) === "failed") evicted.push(id);
    }
    if (evicted.length) this.releaseThumbs(evicted);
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
    const current = () => !request.signal.aborted && this.watcher?.active
      && this.watcher.latestShot === shot && !this.accepted.has(shot)
      && !useScreenPrefs.getState().manual && !useGlossStore.getState().cropOpen;
    this.inspectRequest = request;
    void (async () => {
      try {
        const image = await blobToBase64(shot.full);
        if (!current()) return;
        const { text, boxes } = await api<{ text: string; boxes: Crop[] }>("/api/screens/inspect", {
          method: "POST", body: JSON.stringify({ image }), signal: request.signal,
        });
        if (!current()) return;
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
        if (current()) {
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
    const { meetingId } = useGlossStore.getState();
    const shot = await shotFromFile(file);
    if (epoch === this.epoch && meetingId === useGlossStore.getState().meetingId)
      this.accept(shot, "paste", true);
  }
  /** A demo slide, as if it had just been shared. */
  async showSlide(svg: string) {
    const { screenOn, meetingId } = useGlossStore.getState();
    if (!screenOn) return;
    const capture = this.captureEpoch;
    if (!this.samples.length && useGlossStore.getState().config?.screenMode !== "image")
      void api("/api/ocr").catch(() => {});
    const bitmap = await bitmapFromSvg(svg);
    try {
      const shot = await shotFromBitmap(bitmap);
      if (capture === this.captureEpoch && meetingId === useGlossStore.getState().meetingId)
        this.accept(shot, "demo", true);
    } finally {
      bitmap.close();
    }
  }

  retry(id: string) {
    const job = this.failed.get(id);
    const card = useGlossStore.getState().screens.find((s) => s.id === id);
    if (!job || !card || !job.valid()) return false;
    this.forgetRetry(id);
    if (this.assets.get(id) !== "stored") this.setAsset(id, "capturing");
    useGlossStore
      .getState()
      .updateScreen(id, { status: "pending", error: undefined, raw: "" });
    this.enqueue({ ...job, card, manual: true });
    return true;
  }
  canRetry = (id: string) => this.failed.get(id)?.valid() ?? false;

  /** Cancel recognition and forget the screens (clearing the meeting). */
  reset() {
    this.epoch++;
    if (this.hasUploads) {
      this.hasUploads = false;
      cleanup = cleanup.then(() => api("/api/screens", { method: "DELETE" })).then(() => {}, () => {});
    }
    for (const [id, state] of this.assets) if (state === "released") this.assets.delete(id);
    this.cancelPending(() => true);
    this.stop();
    this.failed.clear();
    this.retryBytes = 0;
    this.samples = [];
    this.releaseThumbs(this.urls.keys());
    this.accepted = new WeakMap();
    for (const id of this.assets.keys()) this.setAsset(id, "released");
  }

  private accept(shot: Shot, source: ScreenCard["source"], manual: boolean, textChanged = false) {
    const store = useGlossStore.getState();
    const existing = this.accepted.get(shot);
    if (existing && this.assets.get(existing.id) !== "released" && this.assets.get(existing.id) !== "failed") return;
    const { epoch, captureEpoch, cropRevision } = this;
    const { meetingId } = store;
    const valid = () => epoch === this.epoch && meetingId === useGlossStore.getState().meetingId &&
      (source !== "screen" || (captureEpoch === this.captureEpoch && cropRevision === this.cropRevision));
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
    const url = URL.createObjectURL(shot.thumb);
    this.urls.set(card.id, url);
    this.accepted.set(shot, card);
    this.setAsset(card.id, "capturing");
    useGlossStore.setState((s) => ({ thumbs: { ...s.thumbs, [card.id]: url } }));
    store.addScreen(card);
    this.enqueue({ card, shot, valid, manual: manual && source !== "demo" });
  }

  private forgetRetry(id: string) {
    const job = this.failed.get(id);
    if (!job) return;
    this.retryBytes -= byteSize(job.shot);
    this.failed.delete(id);
  }

  private rememberForRetry(job: ScreenJob) {
    const id = job.card.id;
    if (this.assets.get(id) !== "stored") this.setAsset(id, "failed");
    if (!job.valid()) return;
    this.forgetRetry(id);
    this.failed.set(id, job);
    this.retryBytes += byteSize(job.shot);
    while (this.failed.size > MAX_RETRY || this.retryBytes > RETRY_BYTES) {
      const oldest = this.failed.keys().next().value!;
      this.forgetRetry(oldest);
      if (this.assets.get(oldest) === "failed") this.releaseThumbs([oldest]);
    }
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
      this.rememberForRetry(dropped);
      useGlossStore.getState().updateScreen(dropped.card.id, {
        status: "error",
        error: tr("等待识别的画面过多，可以稍后重试。", "Too many pictures waiting. Retry this one later."),
      });
    }
    this.pump();
  }

  private releaseUpload(controller: AbortController) {
    if (this.uploads.delete(controller)) this.pump();
  }

  private pump() {
    while (this.uploads.size < MAX_UPLOADS && this.waiting.length) {
      const job = this.waiting.shift()!;
      const controller = new AbortController();
      this.uploads.add(controller);
      this.requests.set(controller, job.card);
      void this.recognize(job, controller).finally(() => {
        this.requests.delete(controller);
        this.releaseUpload(controller);
      });
    }
  }

  private async recognize(job: ScreenJob, controller: AbortController) {
    const { card, shot, valid } = job;
    const { meetingId } = useGlossStore.getState();
    const current = () => !controller.signal.aborted && meetingId === useGlossStore.getState().meetingId;
    const update = (patch: Partial<ScreenCard>) =>
      useGlossStore.getState().updateScreen(card.id, patch);
    let raw = "";
    let completed = false;
    try {
      const [image, thumb] = await Promise.all([
        fitInviteImage(shot.full, controller.signal).then(blobToBase64),
        blobToBase64(shot.thumb),
      ]);
      await cleanup;
      if (controller.signal.aborted) return;
      if (!valid() || (card.source === "screen" && (!this.watcher?.active || useGlossStore.getState().cropOpen))) {
        this.cancelPending(pending => pending.id === card.id);
        return;
      }
      const previous = useGlossStore
        .getState()
        .screens.filter((s) => s.status === "ready" && !s.repeatOf)
        .slice(-3)
        .map((s) => screenMemoryText({ ...s, points: [] }));
      this.hasUploads = true;
      if (this.assets.get(card.id) !== "stored") this.setAsset(card.id, "storing");
      await streamRequest(
        "/api/screens",
        { id: card.id, image, thumb, previous, colors: bytesToBase64(shot.colors) },
        (p) => {
          if (!current()) return;
          if (p.type === "stored") {
            this.setAsset(card.id, "stored");
            update({ stored: true });
            this.releaseUpload(controller);
          }
          if (p.type === "ocr")
            update({ route: p.route, routeReason: p.reason, ocr: p.ocr });
          if (p.type === "delta") {
            raw += p.delta || "";
            const { title, summary, points } = parseScreen(raw);
            update({ raw, title, summary, points, firstTokenMs: p.firstTokenMs, model: p.model });
          }
          if (p.type === "done") {
            completed = true;
            if (this.assets.get(card.id) === "storing") this.setAsset(card.id, "failed");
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
      if (!completed && current() && this.assets.get(card.id) === "storing")
        throw new Error(tr("未收到截图保存确认。", "The screenshot was not confirmed as saved."));
    } catch (error) {
      if (current()) {
        this.rememberForRetry(job);
        update({ status: "error", error: errorText(error) });
      }
    } finally {
      if (!current() && !controller.signal.aborted)
        this.cancelPending(pending => pending.id === card.id);
    }
  }
}
