import { toast } from "sonner";
import { streamRequest } from "./ai";
import { tr } from "./i18n";
import {
  checkpointLine,
  parseCheckpoint,
  planCheckpoint,
} from "./checkpoints.mjs";
import { buildMemory, participants } from "./meeting-memory";
import { useGlossStore, type Checkpoint, isUtteranceDownstreamReady } from "./store";
import { coverage } from "./transcript-revision.mjs";
import { uid } from "./utils";

/**
 * Writes running notes while the meeting runs: every few minutes, when a new
 * slide appears, and once more when listening stops. One note at a time.
 */
export class CheckpointRunner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private request: AbortController | null = null;
  private running: Promise<void> | null = null;
  private epoch = 0;
  /** After a failure, wait a minute before trying again. */
  private failedAt = 0;
  private warned = false;
  /** Cleared meetings get no closing note. */
  private cleared = false;

  start() {
    if (this.cleared) this.failedAt = 0;
    this.cleared = false;
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), 10_000);
  }

  /** Stops the clock; `final` writes a note for what is left (meeting ended). */
  stop(final = false) {
    clearInterval(this.timer);
    this.timer = undefined;
    return final && !this.cleared ? this.tick({ final: true }) : Promise.resolve();
  }

  /** Aborts only the currently running checkpoint request, without permanently clearing the runner. */
  abort() {
    this.epoch++;
    const active = this.request;
    this.request?.abort();
    this.request = null;
    if (active) useGlossStore.setState(s => ({ checkpoints: s.checkpoints.filter(c => c.status !== "pending") }));
  }

  /** The meeting is being cleared: forget everything in flight. */
  reset() {
    this.cleared = true;
    this.stop();
    this.epoch++;
    this.request?.abort();
    this.request = null;
    this.running = null;
  }

  get busy() {
    return !!this.request;
  }

  /** "Summarize now" from the UI: whatever was said since the last note. */
  now() {
    return this.tick({ manual: true });
  }

  /** Resolves once the note (if any) is written. */
  async tick(mode: { final?: boolean; manual?: boolean } = {}) {
    // A closing request waits for the current note, then plans against the
    // latest transcript. An interval tick may simply wait until the next tick.
    const epoch = this.epoch;
    const meetingId = useGlossStore.getState().meetingId;
    while (this.running) {
      if (!mode.manual && !mode.final) return;
      await this.running;
      if (epoch !== this.epoch || meetingId !== useGlossStore.getState().meetingId) return;
    }
    const work = this.drain(mode, epoch, meetingId);
    this.running = work;
    try { await work; }
    finally { if (this.running === work) this.running = null; }
  }

  private async drain(mode: { final?: boolean; manual?: boolean }, epoch: number, meetingId: string) {
    // During close, repair changed spans before writing the last new decision.
    // Don't retry a failing provider or wait indefinitely for further edits.
    const count = mode.final ? useGlossStore.getState().checkpoints.filter(c => c.needsRefresh).length + 3 : 1;
    for (let i = 0; i < count; i++) {
      if (epoch !== this.epoch || meetingId !== useGlossStore.getState().meetingId) return;
      if (!await this.next(mode)) return;
    }
  }

  private async next(mode: { final?: boolean; manual?: boolean }) {
    const store = useGlossStore.getState();
    if (this.request || (!store.config?.checkpoints && !mode.manual)) return;
    if (!mode.manual && !mode.final && Date.now() - this.failedAt < 60_000) return;
    const plan = planCheckpoint({
      speech: store.utterances.filter(isUtteranceDownstreamReady),
      // New slides only: going back to an earlier one is not a new topic.
      screens: store.screens.filter((s) => s.status === "ready" && !s.repeatOf),
      checkpoints: store.checkpoints,
      now: Date.now(),
      intervalMs: (store.config?.checkpointMinutes ?? 2) * 60_000,
      ...mode,
    });
    if (!plan) return;
    return this.write(plan.from, plan.to, plan.trigger, plan.replaceId);
  }

  private async write(from: number, to: number, trigger: Checkpoint["trigger"], replaceId?: string) {
    const store = useGlossStore.getState();
    const speech = store.utterances.filter(isUtteranceDownstreamReady);
    const replaced = store.checkpoints.find(c => c.id === replaceId);
    const epoch = this.epoch;
    const controller = new AbortController();
    this.request = controller;
    const note: Checkpoint = {
      id: replaced?.id ?? uid("note"),
      n: replaced?.n ?? store.checkpoints.reduce((n, c) => Math.max(n, c.n), 0) + 1,
      coverage: coverage(speech, store.speakers, from, to),
      needsRefresh: false,
      from,
      to,
      at: Date.now(),
      status: "pending",
      trigger,
      raw: "",
      title: "",
      points: [],
    };
    if (replaced) store.updateCheckpoint(note.id, note);
    else store.addCheckpoint(note);
    const update = (patch: Partial<Checkpoint>) =>
      useGlossStore.getState().updateCheckpoint(note.id, patch);
    const entries = buildMemory(speech, store.screens).filter(
      (e) => e.at >= from && e.at <= to,
    );
    const previous = store.checkpoints
      .filter((c) => c.status === "ready" && c.to < from && !c.needsRefresh)
      .slice(-2)
      .map(c => checkpointLine(c, store.speakers));
    let raw = "";
    try {
      await streamRequest(
        "/api/checkpoint",
        { entries, previous, participants: participants(store.speakers) },
        (p) => {
          const current = useGlossStore.getState();
          const active = current.checkpoints.find(c => c.id === note.id);
          if (controller.signal.aborted || epoch !== this.epoch || current.meetingId !== store.meetingId ||
            !active || active.needsRefresh) return;
          if (p.type === "reset") { raw = ""; update({ raw, title: "", points: [] }); }
          if (p.type === "delta") {
            raw += p.delta || "";
            const { title, points } = parseCheckpoint(raw);
            update({ raw, title, points, firstTokenMs: p.firstTokenMs, model: p.model });
          }
          if (p.type === "done") {
            const parsed = parseCheckpoint(raw);
            update({
              status: parsed.skip ? "skipped" : "ready",
              raw,
              title: parsed.title || tr("小结", "Notes"),
              points: parsed.points,
              totalMs: p.totalMs,
              usage: p.usage,
              model: p.model,
            });
          }
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
      );
      return !controller.signal.aborted && epoch === this.epoch;
    } catch (error) {
      if (epoch === this.epoch && useGlossStore.getState().meetingId === store.meetingId) {
        // Dropped, so the next note covers this stretch too.
        useGlossStore.setState((s) => ({
          checkpoints: s.checkpoints.flatMap(c => c.id !== note.id || c.needsRefresh ? [c] : replaced ? [replaced] : []),
        }));
        if (controller.signal.aborted) return false;
        this.failedAt = Date.now();
        if (!this.warned || trigger === "manual") {
          this.warned = true;
          toast.error(
            tr(
              `小结失败：${error instanceof Error ? error.message : "请检查笔记模型设置"}`,
              `Notes failed: ${error instanceof Error ? error.message : "Check the notes model setting"}`,
            ),
          );
        }
      }
      return false;
    } finally {
      if (this.request === controller) this.request = null;
    }
  }
}
