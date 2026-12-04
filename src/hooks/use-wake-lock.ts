import { useEffect } from "react";

/**
 * Keeps the screen on while `active`: a phone lying on the table does not dim
 * and lock in the middle of a meeting, which would stop the microphone. The
 * lock is let go when `active` turns off or the page goes to the background,
 * and asked for again when the page comes back while still active. Where the
 * browser has no wake lock, or refuses one (battery saver, a page that is not
 * allowed to), the screen simply behaves as usual.
 */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || typeof document === "undefined" || typeof navigator === "undefined") return;
    // Older engines have no wake lock even though the types say it is always there.
    const wakeLock = (navigator as Partial<Pick<Navigator, "wakeLock">>).wakeLock;
    if (!wakeLock?.request) return;
    let held: WakeLockSentinel | null = null;
    let asking = false;
    let done = false;
    const release = () => {
      const sentinel = held;
      held = null;
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
    };
    const acquire = async () => {
      if (done || asking || document.visibilityState !== "visible" || (held && !held.released)) return;
      asking = true;
      try {
        const sentinel = await wakeLock.request("screen");
        // Turned off, or sent to the background, while the browser was deciding.
        if (done || document.visibilityState !== "visible") void sentinel.release().catch(() => {});
        else held = sentinel;
      } catch {
        // Not allowed here: nothing to tell the user, the meeting goes on.
      } finally {
        asking = false;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void acquire();
      else release();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [active]);
}
