import { toast } from "sonner";
import { streamRequest } from "./ai";
import { tr } from "./i18n";
import {
  checkpointLine,
  parseCheckpoint,
  planCheckpoint,
} from "./checkpoints.mjs";
import { buildMemory, participants } from "./meeting-memory";
import { useGlossStore, type Checkpoint } from "./store";
import { uid } from "./utils";

/**
 * Writes running notes while the meeting runs: every few minutes, when a new
 * slide appears, and once more when listening stops. One note at a time.
 */
export class CheckpointRunner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private request: AbortController | null = null;
  private epoch = 0;
  /** After a failure, wait a minute before trying again. */
  private failedAt = 0;
  private warned = false;
  /** Cleared meetings get no closing note. */
  private cleared = false;

  start() {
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
    this.request?.abort();
    this.request = null;
  }

  /** The meeting is being cleared: forget everything in flight. */
  reset() {
    this.cleared = true;
    this.stop();
    this.epoch++;
    this.request?.abort();
    this.request = null;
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
    const store = useGlossStore.getState();
    if (this.request || (!store.config?.checkpoints && !mode.manual)) return;
    if (!mode.manual && Date.now() - this.failedAt < 60_000) return;
    const plan = planCheckpoint({
      speech: store.utterances,
      // New slides only: going back to an earlier one is not a new topic.
      screens: store.screens.filter((s) => s.status === "ready" && !s.repeatOf),
      checkpoints: store.checkpoints,
      now: Date.now(),
      intervalMs: (store.config?.checkpointMinutes ?? 2) * 60_000,
      ...mode,
    });
    if (!plan) return;
    await this.write(plan.from, plan.to, plan.trigger);
  }

  private async write(from: number, to: number, trigger: Checkpoint["trigger"]) {
    const store = useGlossStore.getState();
    const epoch = this.epoch;
    const controller = new AbortController();
    this.request = controller;
    const note: Checkpoint = {
      id: uid("note"),
      n: store.checkpoints.reduce((n, c) => Math.max(n, c.n), 0) + 1,
      from,
      to,
      at: Date.now(),
      status: "pending",
      trigger,
      raw: "",
      title: "",
      points: [],
    };
    store.addCheckpoint(note);
    const update = (patch: Partial<Checkpoint>) =>
      useGlossStore.getState().updateCheckpoint(note.id, patch);
    const entries = buildMemory(store.utterances, store.screens).filter(
      (e) => e.at >= from && e.at <= to,
    );
    const previous = store.checkpoints
      .filter((c) => c.status === "ready")
      .slice(-2)
      .map(checkpointLine);
    let raw = "";
    try {
      await streamRequest(
        "/api/checkpoint",
        { entries, previous, participants: participants(store.speakers) },
        (p) => {
          if (controller.signal.aborted || epoch !== this.epoch) return;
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
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted && epoch === this.epoch) {
        // Dropped, so the next note covers this stretch too.
        useGlossStore.setState((s) => ({
          checkpoints: s.checkpoints.filter((c) => c.id !== note.id),
        }));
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
    } finally {
      if (this.request === controller) this.request = null;
    }
  }
}
