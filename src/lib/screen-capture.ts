import { ChangeTracker, type Sensitivity } from "./frame-diff.mjs";
import { FULL_EDGE, sampleOf, shotFromBitmap, type Shot } from "./image";
import type { Crop } from "./store";

// A sample about every 0.75 s; a new screen is captured once it has stopped
// changing (see ChangeTracker).
const SAMPLE_MS = 750;

type FrameProcessor = new (init: { track: MediaStreamTrack }) => {
  readable: ReadableStream<VideoFrame>;
};

/**
 * Watches the video track of a shared screen and reports each new screen.
 * Frames come from MediaStreamTrackProcessor, which keeps working while the
 * Gloss tab is in the background; other browsers fall back to a video element.
 */
export class ScreenWatcher {
  private tracker: ChangeTracker;
  private stopped = false;
  private lifecycle = new AbortController();
  private busy = false;
  private lastSample = 0;
  private clone: MediaStreamTrack | null = null;
  private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  /** Full-size copy of the candidate screen, taken while it was new. */
  private snapshot: ImageBitmap | null = null;
  private revision = 0;
  private automatic: () => boolean;
  private sensitivity: Sensitivity;
  crop: Crop | null;

  constructor(
    private track: MediaStreamTrack,
    private onShot: (shot: Shot, manual: boolean) => void,
    options: {
      sensitivity?: Sensitivity;
      crop?: Crop | null;
      automatic?: () => boolean;
      onError?: (error: unknown) => void;
    } = {},
  ) {
    this.tracker = new ChangeTracker({
      sensitivity: options.sensitivity,
      settleMs: 700,
    });
    this.crop = options.crop ?? null;
    this.automatic = options.automatic ?? (() => true);
    this.sensitivity = options.sensitivity ?? "normal";
    this.onError = options.onError;
  }
  private onError?: (error: unknown) => void;

  start() {
    const Processor = (
      globalThis as { MediaStreamTrackProcessor?: FrameProcessor }
    ).MediaStreamTrackProcessor;
    if (Processor) {
      this.clone = this.track.clone();
      this.reader = new Processor({ track: this.clone }).readable.getReader();
      void this.pump();
    } else {
      const video = this.ensureVideo();
      this.timer = setInterval(() => {
        if (video.readyState >= 2)
          void this.handle(video, video.videoWidth, video.videoHeight);
      }, SAMPLE_MS);
    }
  }

  stop() {
    this.stopped = true;
    this.lifecycle.abort();
    clearInterval(this.timer);
    clearTimeout(this.quiet);
    void this.reader?.cancel().catch(() => {});
    this.clone?.stop();
    if (this.video) this.video.srcObject = null;
    this.snapshot?.close();
    this.snapshot = null;
  }

  setSensitivity(sensitivity: Sensitivity) {
    this.sensitivity = sensitivity;
    this.tracker.setSensitivity(sensitivity);
  }

  observedText(boxes: Crop[]) { this.tracker.markText(boxes); }
  setBackoff(similar: number) {
    this.tracker.minGapMs = similar >= 4 ? 30_000 : similar >= 2 ? 10_000 : 3000;
  }

  /** The cropped region changed: start over from the next sample. */
  setCrop(crop: Crop | null) {
    this.crop = crop;
    this.revision++;
    this.tracker = new ChangeTracker({ sensitivity: this.sensitivity, settleMs: 700 });
    clearTimeout(this.quiet);
    this.snapshot?.close();
    this.snapshot = null;
  }

  /** Capture the current screen right away, whether or not it changed. */
  async captureNow() {
    if (this.stopped) return;
    const video = this.ensureVideo();
    if (video.readyState < 2) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          video.removeEventListener("loadeddata", finish);
          this.lifecycle.signal.removeEventListener("abort", finish);
          resolve();
        };
        video.addEventListener("loadeddata", finish, { once: true });
        this.lifecycle.signal.addEventListener("abort", finish, { once: true });
      });
    }
    if (this.stopped) return;
    const { sx, sy, sw, sh } = this.region(video.videoWidth, video.videoHeight);
    const sample = sampleOf(video, sx, sy, sw, sh);
    this.tracker.candidate = { sample, since: -Infinity };
    this.tracker.commit(performance.now());
    await this.emit(await this.copy(video, sx, sy, sw, sh), true);
  }

  private ensureVideo() {
    if (!this.video) {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([this.track]);
      void video.play().catch(() => {});
      this.video = video;
    }
    return this.video;
  }

  private async pump() {
    try {
      while (!this.stopped && this.reader) {
        const { value: frame, done } = await this.reader.read();
        if (done || !frame) break;
        const now = performance.now();
        if (this.busy || now - this.lastSample < SAMPLE_MS) {
          frame.close();
          continue;
        }
        this.lastSample = now;
        try {
          await this.handle(frame, frame.displayWidth, frame.displayHeight);
        } finally {
          frame.close();
        }
      }
    } catch (error) {
      if (!this.stopped) this.onError?.(error);
    }
  }

  private region(width: number, height: number) {
    const c = this.crop;
    if (!c) return { sx: 0, sy: 0, sw: width, sh: height };
    const sx = Math.round(Math.min(Math.max(c.x, 0), 0.95) * width);
    const sy = Math.round(Math.min(Math.max(c.y, 0), 0.95) * height);
    return {
      sx,
      sy,
      sw: Math.max(16, Math.min(width - sx, Math.round(c.w * width))),
      sh: Math.max(16, Math.min(height - sy, Math.round(c.h * height))),
    };
  }

  private copy(
    source: VideoFrame | HTMLVideoElement,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
  ) {
    const scale = Math.min(1, FULL_EDGE / Math.max(sw, sh));
    return createImageBitmap(source, sx, sy, sw, sh, {
      resizeWidth: Math.round(sw * scale),
      resizeHeight: Math.round(sh * scale),
      resizeQuality: "high",
    });
  }

  private async handle(
    source: VideoFrame | HTMLVideoElement,
    width: number,
    height: number,
  ) {
    if (this.stopped || !width || !height || !this.automatic()) return;
    const revision = this.revision;
    this.busy = true;
    try {
      const { sx, sy, sw, sh } = this.region(width, height);
      const sample = sampleOf(source, sx, sy, sw, sh);
      const now = performance.now();
      const decision = this.tracker.push(sample, now);
      if (decision !== "same") {
        // Keep the newest frame of the candidate; it is what gets recognized.
        const bitmap = await this.copy(source, sx, sy, sw, sh);
        if (this.stopped || revision !== this.revision) {
          bitmap.close();
          return;
        }
        this.snapshot?.close();
        this.snapshot = bitmap;
      }
      if (decision === "moving" || decision === "waiting") this.armQuiet();
      else if (decision === "settled") await this.commit();
      else {
        clearTimeout(this.quiet);
        this.snapshot?.close();
        this.snapshot = null;
      }
    } catch (error) {
      if (!this.stopped) this.onError?.(error);
    } finally {
      this.busy = false;
    }
  }

  // A static screen may deliver no more frames, so settle on a timer too.
  private armQuiet() {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.stopped || !this.tracker.candidate || !this.automatic()) return;
      if (this.tracker.ready(performance.now())) void this.commit();
      else this.armQuiet();
    }, 1200);
  }

  private async commit() {
    clearTimeout(this.quiet);
    const bitmap = this.snapshot;
    this.snapshot = null;
    this.tracker.commit(performance.now());
    const scrolled = this.tracker.lastCommittedScrolled;
    if (bitmap) await this.emit(bitmap, false, scrolled);
  }

  private async emit(bitmap: ImageBitmap, manual: boolean, scrolled = false) {
    const revision = this.revision;
    try {
      if (this.stopped) return;
      const shot = await shotFromBitmap(bitmap);
      shot.scrolled = scrolled;
      if (!this.stopped && revision === this.revision && (manual || this.automatic())) this.onShot(shot, manual);
    } finally {
      bitmap.close();
    }
  }
}
