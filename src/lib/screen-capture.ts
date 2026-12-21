import { ChangeTracker, type Sensitivity } from "./frame-diff.mjs";
import { pixelsOf, sampleOf, shotFromBitmap, type Shot } from "./image";
import type { Crop } from "./store";

// A sample about every 0.75 s; a new screen is captured once it has stopped
// changing (see ChangeTracker).
const SAMPLE_MS = 750;

// Compare the authorized crop at native resolution via two independent 32-bit
// digests across every pixel so even a one-pixel operator change differs,
// without keeping a 16 MB full-screen ImageData pinned in memory after encode.
type PixelDigest = { width: number; height: number; h1: number; h2: number };
function digestPixels(img: ImageData): PixelDigest {
  const words = new Uint32Array(img.data.buffer, img.data.byteOffset, img.data.length / 4);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < words.length; i++) {
    const v = words[i];
    h1 = Math.imul(h1 ^ v, 0x01000193);
    h2 = Math.imul(h2 ^ ((v >>> 16) | (v << 16)), 0x85ebca6b);
  }
  return { width: img.width, height: img.height, h1: h1 >>> 0, h2: h2 >>> 0 };
}
function sameDigest(a: PixelDigest, b: PixelDigest) {
  return a.width === b.width && a.height === b.height && a.h1 === b.h1 && a.h2 === b.h2;
}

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
  private latest: { digest: PixelDigest; encoding: Promise<Shot>; shot?: Shot } | null = null;
  private current: () => boolean;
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
      current?: () => boolean;
      onError?: (error: unknown) => void;
    } = {},
  ) {
    this.tracker = new ChangeTracker({
      sensitivity: options.sensitivity,
      settleMs: 700,
    });
    this.crop = options.crop ?? null;
    this.current = options.current ?? (() => true);
    this.automatic = options.automatic ?? (() => true);
    this.sensitivity = options.sensitivity ?? "normal";
    this.onError = options.onError;
  }
  private onError?: (error: unknown) => void;

  get active() {
    return !this.stopped && this.current() && this.track.readyState === "live"
      && this.track.enabled && !this.track.muted;
  }

  get latestShot() {
    return this.latest?.shot;
  }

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
    this.latest = null;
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
    this.latest = null;
    this.tracker = new ChangeTracker({ sensitivity: this.sensitivity, settleMs: 700 });
    clearTimeout(this.quiet);
    this.snapshot?.close();
    this.snapshot = null;
  }

  /** Capture the current screen right away, whether or not it changed. */
  async captureNow() {
    if (!this.active) return null;
    const revision = this.revision;
    const video = this.ensureVideo();
    if (video.readyState < 2) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timeout);
          video.removeEventListener("loadeddata", finish);
          video.removeEventListener("error", finish);
          this.lifecycle.signal.removeEventListener("abort", finish);
          resolve();
        };
        const timeout = setTimeout(finish, 3000);
        video.addEventListener("error", finish, { once: true });
        video.addEventListener("loadeddata", finish, { once: true });
        this.lifecycle.signal.addEventListener("abort", finish, { once: true });
      });
    }
    if (!this.active || revision !== this.revision || video.readyState < 2) return null;
    const region = this.region(video.videoWidth, video.videoHeight);
    if (!region) return null;
    const { sx, sy, sw, sh } = region;
    const sample = sampleOf(video, sx, sy, sw, sh);
    const pixels = pixelsOf(video, sx, sy, sw, sh);
    clearTimeout(this.quiet);
    this.snapshot?.close();
    this.snapshot = null;
    this.tracker.commit(performance.now(), sample);
    return this.emit(pixels, true);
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
        if (!frame) break;
        try {
          if (done || this.stopped) break;
          const now = performance.now();
          if (this.busy || now - this.lastSample < SAMPLE_MS) continue;
          this.lastSample = now;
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
    if (!width || !height) return null;
    const c = this.crop;
    if (!c) return { sx: 0, sy: 0, sw: width, sh: height };
    // Round inward. Expanding a tiny or edge-aligned crop could reveal pixels
    // the user deliberately excluded.
    const sx = Math.ceil(Math.max(0, c.x) * width);
    const sy = Math.ceil(Math.max(0, c.y) * height);
    const sw = Math.floor(Math.min(1, c.x + c.w) * width) - sx;
    const sh = Math.floor(Math.min(1, c.y + c.h) * height) - sy;
    return sw > 0 && sh > 0 ? { sx, sy, sw, sh } : null;
  }

  private async handle(
    source: VideoFrame | HTMLVideoElement,
    width: number,
    height: number,
  ) {
    if (this.busy || !this.active || !width || !height || !this.automatic()) return;
    const revision = this.revision;
    this.busy = true;
    try {
      const region = this.region(width, height);
      if (!region) return;
      const { sx, sy, sw, sh } = region;
      const sample = sampleOf(source, sx, sy, sw, sh);
      const now = performance.now();
      const decision = this.tracker.push(sample, now);
      clearTimeout(this.quiet);
      this.snapshot?.close();
      this.snapshot = null;
      if (decision === "same") return;
      if (decision === "settled") {
        this.tracker.commit(now);
        await this.emit(pixelsOf(source, sx, sy, sw, sh), false, this.tracker.lastCommittedScrolled);
        return;
      }
      // A manual commit can consume the candidate while this copy is pending.
      const candidate = this.tracker.candidate;
      const bitmap = await createImageBitmap(source, sx, sy, sw, sh);
      try {
        if (!this.active || revision !== this.revision || candidate !== this.tracker.candidate) return;
        this.armQuiet();
        this.snapshot = bitmap;
      } finally {
        if (this.snapshot !== bitmap) bitmap.close();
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
      const bitmap = this.snapshot;
      if (!bitmap) return;
      this.snapshot = null;
      try {
        if (!this.active || !this.tracker.candidate || !this.automatic()) return;
        const now = performance.now();
        if (!this.tracker.ready(now)) {
          this.armQuiet();
          this.snapshot = bitmap;
          return;
        }
        this.tracker.commit(now);
        void this.emit(pixelsOf(bitmap), false, this.tracker.lastCommittedScrolled).catch(error => {
          if (!this.stopped) this.onError?.(error);
        });
      } catch (error) {
        if (!this.stopped) this.onError?.(error);
      } finally {
        if (this.snapshot !== bitmap) bitmap.close();
      }
    }, 1200);
  }

  private async encode(pixels: ImageData, scrolled: boolean): Promise<Shot> {
    const at = Date.now();
    const bitmap = await createImageBitmap(pixels);
    try {
      return { ...await shotFromBitmap(bitmap), at, scrolled };
    } finally {
      bitmap.close();
    }
  }

  private async emit(pixels: ImageData, manual: boolean, scrolled = false) {
    const revision = this.revision;
    // The automatic watcher and explicit captures share one in-flight encode.
    // Keep only the most recent crop, releasing it on stop or a crop change.
    const digest = digestPixels(pixels);
    if (!this.latest || !sameDigest(digest, this.latest.digest)) {
      this.latest = { digest, encoding: this.encode(pixels, scrolled) };
    }
    const frame = this.latest;
    try {
      const shot = await frame.encoding;
      frame.shot = shot;
      if (!this.active || revision !== this.revision) return null;
      if (!manual && (!this.automatic() || this.latest !== frame)) return null;
      this.onShot(shot, manual);
      return shot;
    } catch (error) {
      if (this.latest === frame) this.latest = null;
      if (!this.active || revision !== this.revision) return null;
      throw error;
    }
  }
}
