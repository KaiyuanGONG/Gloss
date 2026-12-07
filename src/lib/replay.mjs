// Reading a saved meeting again: its timeline, and what was on screen at a
// given moment.

/**
 * Every time a screen came up, in order: the screens themselves and the
 * returns to an earlier one.
 * @param {{ screens: any[], returns?: { at: number, n: number }[] }} meeting a saved meeting
 * @returns {{ at: number, screen: any, back?: boolean }[]}
 */
export function screenEvents(meeting) {
  const byNumber = new Map(meeting.screens.map((s) => [s.n, s]));
  return [
    ...meeting.screens.map((screen) => ({ at: screen.at, screen })),
    ...(meeting.returns ?? []).filter((r) => byNumber.has(r.n)).map((r) => ({ at: r.at, screen: byNumber.get(r.n), back: true })),
  ].sort((a, b) => a.at - b.at);
}

/** The screen in effect at `at`: the last one shown no later than that; null before the first. */
export function screenAt(meeting, at) {
  let found = null;
  for (const event of screenEvents(meeting)) {
    if (event.at > at) break;
    found = event.screen;
  }
  return found;
}

/** The picture of a screen: its own, or that of the screen that stands for it; null when none was kept. */
export function pictureOf(meeting, screen) {
  if (!screen) return null;
  return screen.image ?? meeting.screens.find((s) => s.n === screen.imageOf)?.image ?? null;
}

/** Index of the item closest in time to `at`; -1 for an empty list. */
export function nearestIndex(items, at) {
  let best = -1;
  items.forEach((item, i) => {
    if (best < 0 || Math.abs(item.at - at) < Math.abs(items[best].at - at)) best = i;
  });
  return best;
}

const voiceOf = (u) => u.spk ?? u.speaker ?? "";

/**
 * Speech, screens and notes on one timeline, as during the meeting: a note
 * sits right after the last sentence it covers, and lines from the same
 * voice in a row share one name.
 * @returns {({ kind: "speech", at: number, i: number, u: any, follows: boolean } | { kind: "screen", at: number, screen: any, back: boolean } | { kind: "note", at: number, n: number, c: any })[]}
 */
export function timeline(meeting) {
  const rows = [
    ...meeting.utterances.map((u, i) => ({ kind: "speech", at: u.at, i, u, follows: false })),
    ...screenEvents(meeting).map((e) => ({ kind: "screen", at: e.at, screen: e.screen, back: !!e.back })),
    ...(meeting.checkpoints ?? []).map((c, i) => ({ kind: "note", at: c.to + 0.5, n: i + 1, c })),
  ].sort((a, b) => a.at - b.at);
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i],
      prev = rows[i - 1];
    if (row.kind === "speech" && prev.kind === "speech")
      // A row sharing the translation of the one before continues its passage.
      row.follows = (!!row.u.joinedFrom && row.u.joinedFrom === prev.u.id) ||
        (voiceOf(row.u) === voiceOf(prev.u) && row.u.at - prev.u.at < 90_000 && !row.u.isQuestion && !row.u.addressed);
  }
  return rows;
}
