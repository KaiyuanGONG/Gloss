/** Fraction of displayed graphemes subsequently replaced or deleted, ignoring additions and stable suffixes. */
export function translationRevisionRate(history) {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let removed = 0, shown = 0, previous = [];
  for (const text of history) {
    const now = Array.from(graphemes.segment(text), item => item.segment);
    let prefix = 0;
    while (prefix < Math.min(previous.length, now.length) && previous[prefix] === now[prefix]) prefix++;
    let suffix = 0;
    while (suffix < Math.min(previous.length, now.length) - prefix && previous.at(-1 - suffix) === now.at(-1 - suffix)) suffix++;
    const left = previous.slice(prefix, previous.length - suffix);
    const right = now.slice(prefix, now.length - suffix);
    // Measure the surviving sequence inside the changed region as well.
    const matches = new Uint32Array(right.length + 1);
    for (const a of left) {
      let diagonal = 0;
      for (let j = 0; j < right.length; j++) {
        const old = matches[j + 1];
        matches[j + 1] = a === right[j] ? diagonal + 1 : Math.max(old, matches[j]);
        diagonal = old;
      }
    }
    removed += left.length - matches[right.length];
    shown += right.length - matches[right.length];
    previous = now;
  }
  return removed / Math.max(1, shown);
}
