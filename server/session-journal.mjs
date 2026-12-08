import { createHash } from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeSession } from "../src/lib/session-merge.mjs";

export const DEFAULT_DEBOUNCE_MS = 2000;
export const DEFAULT_RENAME_RETRY_TOTAL_MS = 1000;
export const RETRY_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

let writeSeq = 0;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Write to a unique sibling temp file and atomically rename into place.
 * On Windows EPERM/EBUSY/EACCES locks, backs off and retries up to `retryTotalMs`.
 * @param {string} targetPath
 * @param {string} content
 * @param {{
 *   retryTotalMs?: number,
 *   writeFile?: typeof fsPromises.writeFile,
 *   rename?: typeof fsPromises.rename,
 *   unlink?: typeof fsPromises.unlink,
 *   mkdir?: typeof fsPromises.mkdir,
 *   sleep?: (ms: number) => Promise<void>,
 * }} [ops]
 */
export async function writeAtomicAsync(targetPath, content, ops = {}) {
  const retryTotalMs = ops.retryTotalMs ?? DEFAULT_RENAME_RETRY_TOTAL_MS;
  const writeFile = ops.writeFile ?? fsPromises.writeFile;
  const rename = ops.rename ?? fsPromises.rename;
  const unlink = ops.unlink ?? fsPromises.unlink;
  const mkdir = ops.mkdir ?? fsPromises.mkdir;
  const sleep = ops.sleep ?? ((ms) => delay(ms));

  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${++writeSeq}.tmp`;
  await writeFile(tmp, content, "utf8");

  let attempts = 0;
  let waitedMs = 0;
  let nextDelay = 25;
  try {
    while (true) {
      attempts++;
      try {
        await rename(tmp, targetPath);
        return { attempts, waitedMs };
      } catch (error) {
        if (!RETRY_RENAME_CODES.has(error?.code) || waitedMs >= retryTotalMs) {
          throw error;
        }
        const wait = Math.min(nextDelay, retryTotalMs - waitedMs);
        await sleep(wait);
        waitedMs += wait;
        nextDelay = Math.min(nextDelay * 2, 250);
      }
    }
  } catch (error) {
    try {
      await unlink(tmp);
    } catch {
      /* temp file already removed */
    }
    throw error;
  }
}

/**
 * Load `session.json` and replay any matching `session.journal.jsonl` entries on startup.
 * @param {string} snapshotPath
 * @param {string} journalPath
 * @param {{ readFileSync?: typeof fs.readFileSync }} [ops]
 */
export function replaySessionFiles(snapshotPath, journalPath, { readFileSync: readSync = fs.readFileSync } = {}) {
  let state = null;
  let snapshotHash = "";
  try {
    const rawSnapshot = readSync(snapshotPath, "utf8");
    state = JSON.parse(rawSnapshot);
    snapshotHash = sha256(rawSnapshot);
  } catch (error) {
    if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) {
      throw error;
    }
  }

  let rawJournal = null;
  try {
    rawJournal = readSync(journalPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let replayedCount = 0;
  const hasJournal = rawJournal !== null;
  if (rawJournal) {
    for (const line of rawJournal.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        // Ignore truncated/corrupted trailing lines after an unclean crash.
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      if (entry.baseHash !== undefined && entry.baseHash !== snapshotHash) continue;
      if (entry.kind === "delta" && entry.body) {
        state = writeSession(state, entry.body).session;
        replayedCount++;
      } else if (entry.session && typeof entry.session === "object") {
        state = entry.session;
        replayedCount++;
      }
    }
  }

  return { session: state, replayedCount, hasJournal, snapshotHash };
}

/**
 * Debounced, single-flight session store with atomic snapshot writes and append-only journal fallback.
 * @param {{
 *   dir: string,
 *   snapshotName?: string,
 *   journalName?: string,
 *   debounceMs?: number,
 *   maxWaitMs?: number,
 *   renameRetryTotalMs?: number,
 *   fsOps?: {
 *     readFileSync?: typeof fs.readFileSync,
 *     writeFile?: typeof fsPromises.writeFile,
 *     appendFile?: typeof fsPromises.appendFile,
 *     rename?: typeof fsPromises.rename,
 *     unlink?: typeof fsPromises.unlink,
 *     mkdir?: typeof fsPromises.mkdir,
 *     sleep?: (ms: number) => Promise<void>,
 *   },
 *   now?: () => number,
 *   onError?: (error: unknown) => void,
 * }} options
 */
export function createSessionStore({
  dir,
  snapshotName = "session.json",
  journalName = "session.journal.jsonl",
  debounceMs = DEFAULT_DEBOUNCE_MS,
  maxWaitMs = Math.max(debounceMs * 2, 5000),
  renameRetryTotalMs = DEFAULT_RENAME_RETRY_TOTAL_MS,
  fsOps = {},
  now = Date.now,
  onError,
} = {}) {
  const snapshotPath = path.join(dir, snapshotName);
  const journalPath = path.join(dir, journalName);
  const appendFile = fsOps.appendFile ?? fsPromises.appendFile;
  const unlink = fsOps.unlink ?? fsPromises.unlink;
  const mkdir = fsOps.mkdir ?? fsPromises.mkdir;

  let latestState = null;
  let lastSnapshotHash = "";
  let hasJournal = false;
  let replayedCount = 0;
  let dirtyGen = 0;
  let persistedGen = 0;
  let wantedGen = 0;
  let inFlight = null;
  let timer = null;
  let firstDirtyAt = 0;
  let journalSeq = 0;
  let lastResult = null;

  function load() {
    const recovered = replaySessionFiles(snapshotPath, journalPath, { readFileSync: fsOps.readFileSync });
    latestState = recovered.session;
    lastSnapshotHash = recovered.snapshotHash;
    hasJournal = recovered.hasJournal;
    replayedCount = recovered.replayedCount;
    return latestState;
  }

  load();

  async function persistOnce(payload) {
    const content = JSON.stringify(payload, null, 2);
    try {
      const result = await writeAtomicAsync(snapshotPath, content, {
        retryTotalMs: renameRetryTotalMs,
        writeFile: fsOps.writeFile,
        rename: fsOps.rename,
        unlink,
        mkdir,
        sleep: fsOps.sleep,
      });
      lastSnapshotHash = sha256(content);
      if (hasJournal) {
        try {
          await unlink(journalPath);
          hasJournal = false;
        } catch (error) {
          if (error?.code === "ENOENT") hasJournal = false;
        }
      }
      return { target: "snapshot", ...result };
    } catch (error) {
      if (!RETRY_RENAME_CODES.has(error?.code)) throw error;
      await mkdir(path.dirname(journalPath), { recursive: true });
      const entry = {
        v: 1,
        ts: now(),
        seq: ++journalSeq,
        kind: "snapshot",
        baseHash: lastSnapshotHash,
        session: payload,
      };
      await appendFile(journalPath, JSON.stringify(entry) + "\n", "utf8");
      hasJournal = true;
      return { target: "journal", code: error.code, seq: entry.seq };
    }
  }

  function runSingleFlight() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      while (persistedGen < wantedGen) {
        const gen = dirtyGen;
        const payload = latestState;
        lastResult = await persistOnce(payload);
        persistedGen = Math.max(persistedGen, gen);
      }
      return lastResult;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function schedule(nextSession) {
    latestState = nextSession;
    dirtyGen++;
    if (!firstDirtyAt) firstDirtyAt = now();
    const elapsed = Math.max(0, now() - firstDirtyAt);
    const wait = Math.max(0, Math.min(debounceMs, maxWaitMs - elapsed));
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      firstDirtyAt = 0;
      wantedGen = Math.max(wantedGen, dirtyGen);
      void runSingleFlight().catch((error) => onError?.(error));
    }, wait);
    timer.unref?.();
    return latestState;
  }

  async function flush(nextSession) {
    if (nextSession !== undefined) {
      latestState = nextSession;
      dirtyGen++;
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    firstDirtyAt = 0;
    const targetGen = dirtyGen;
    if (persistedGen >= targetGen) {
      if (inFlight) await inFlight;
      return lastResult;
    }
    while (persistedGen < targetGen) {
      wantedGen = Math.max(wantedGen, targetGen);
      await runSingleFlight();
    }
    return lastResult;
  }

  function dispose() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    firstDirtyAt = 0;
  }

  function stats() {
    return {
      snapshotPath,
      journalPath,
      debounceMs,
      renameRetryTotalMs,
      dirty: persistedGen < dirtyGen,
      inFlight: Boolean(inFlight),
      hasJournal,
      replayedCount,
      lastResult,
    };
  }

  return {
    read: () => latestState,
    schedule,
    flush,
    reload: load,
    dispose,
    stats,
  };
}
