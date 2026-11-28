// Which screenshots of a meeting are worth keeping as pictures.

const lines = (text) =>
  String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * A page that fills in step by step is one page: A is superseded by the
 * screen B right after it when both were read as text, at least 90% of A's
 * lines are in B, and B has more lines.
 */
export function supersedes(a, b) {
  const first = lines(a?.ocr),
    second = lines(b?.ocr);
  if (!first.length || second.length <= first.length) return false;
  const later = new Set(second);
  return first.filter((line) => later.has(line)).length / first.length >= 0.9;
}

/**
 * The screens to keep a picture of: read successfully, not a return to an
 * earlier screen, and not superseded by the next one. `replacedBy` maps a
 * superseded screen's id to the id of the screen whose picture stands for it.
 * @param {{ id: string, status?: string, repeatOf?: string, ocr?: string }[]} screens in the order they were shown
 * @returns {{ keep: string[], replacedBy: Record<string, string> }}
 */
export function screensToKeep(screens = []) {
  const usable = (s) => s && s.status === "ready" && !s.repeatOf;
  const next = {};
  screens.forEach((screen, i) => {
    const after = screens[i + 1];
    if (usable(screen) && usable(after) && supersedes(screen, after)) next[screen.id] = after.id;
  });
  const replacedBy = {};
  for (const id of Object.keys(next)) {
    let last = next[id];
    while (next[last]) last = next[last];
    replacedBy[id] = last;
  }
  return { keep: screens.filter((s) => usable(s) && !next[s.id]).map((s) => s.id), replacedBy };
}
