type PreviewTranslation = (text: string, source: string, target: string, signal: AbortSignal) => Promise<string>;
const endOfClause = /(?:[，。！？；、,:;!?]+|\.(?!\d))["'”’)]*\s*/gu;
const tidy = (text: string) => text.trim().replace(/\s+/gu, " ");
const comparable = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function related(a: string, b: string) {
  const left = comparable(a), right = comparable(b);
  if (!left || !right) return false;
  const n = Math.min(left.length, right.length);
  let common = 0;
  while (common < n && left[common] === right[common]) common++;
  return common >= Math.min(4, n) && common >= n * 0.6;
}

function splitClauses(source: string) {
  const parts: string[] = [];
  let start = 0;
  for (const match of source.matchAll(endOfClause)) {
    // Keep decimals, thousands separators and times inside their clause.
    if (/\d/u.test(source[match.index - 1] || "") && /\d/u.test(source[match.index + match[0].length] || "")) continue;
    const end = match.index + match[0].length;
    const part = source.slice(start, end).trim();
    if (part) parts.push(part);
    start = end;
  }
  const tail = source.slice(start).trim();
  return { parts, tail };
}

const words = new Intl.Segmenter("zh", { granularity: "word" });

/** Repeated complete words before a changing ASR tail. A short fragment is too little to translate on its own. */
function consensusPrefix(previous: string, next: string) {
  if (!previous || !next) return "";
  let length = 0;
  while (length < previous.length && length < next.length && previous[length] === next[length]) length++;
  if (length < 8) return "";
  const boundaries = new Set<number>();
  for (const word of words.segment(previous)) {
    const end = word.index + word.segment.length;
    if (end > length) break;
    if (word.isWordLike) boundaries.add(end);
  }
  let last = 0, count = 0;
  for (const word of words.segment(next)) {
    const end = word.index + word.segment.length;
    if (end > length) break;
    if (word.isWordLike) {
      count++;
      if (boundaries.has(end)) last = end;
    }
  }
  const prefix = next.slice(0, last);
  return count >= 3 && comparable(prefix).length >= (/\p{Script=Han}/u.test(prefix) ? 8 : 12) ? prefix : "";
}

/** Retain the already visible line until the correcting stream reaches it. */
export function streamedTranslation(previous: string, incoming: string) {
  if (!previous || incoming.length >= previous.length) return incoming || previous;
  return previous;
}

/** One ASR lane and one utterance. Final translation always uses the entire confirmed source. */
export class LiveTranslation {
  private text = "";
  private lastRecognition = "";
  private source = "";
  private target = "";
  private clauses: string[] = [];
  private stable: string[] = [];
  private cache = new Map<string, string>();
  private shown = "";
  private shownSource = "";
  private timer?: ReturnType<typeof setTimeout>;
  private active?: { part: string; abort: AbortController };
  private failed?: string;
  private translate: PreviewTranslation;
  private display: (value: string) => void;
  private available: () => boolean;

  constructor(translate: PreviewTranslation, display: (value: string) => void, available: () => boolean = () => true) {
    this.translate = translate;
    this.display = display;
    this.available = available;
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active?.abort.abort();
    this.active = undefined;
    this.clauses = [];
    this.stable = [];
    this.text = this.shown = this.shownSource = this.lastRecognition = "";
    this.failed = undefined;
    this.cache.clear();
  }

  finalText(confirmed: string) {
    if (comparable(this.shownSource).length > comparable(confirmed).length * 1.3) {
      let tail = tidy(confirmed);
      const prefix: string[] = [];
      for (const part of this.clauses) {
        const translation = this.cache.get(part);
        if (!tail.startsWith(part) || !translation) break;
        prefix.push(translation);
        tail = tail.slice(part.length).trimStart();
      }
      return prefix.join(/^(zh|ja)/.test(this.target) ? "" : " ");
    }
    return related(this.shownSource, confirmed) ? this.shown : "";
  }

  observe(value: string, source: string, target: string, recognitionEvent = true) {
    const text = tidy(value);
    if (!text || source !== this.source || target !== this.target || (this.text && !related(this.text, text))) {
      this.reset();
      this.display("");
    }
    this.source = source;
    this.target = target;
    if (!text) return;
    let tail = text;
    const stable: string[] = [];
    for (const clause of this.stable) {
      if (!tail.startsWith(clause)) break;
      const after = tail.slice(clause.length);
      if (/[\p{Script=Latin}\p{N}]$/u.test(clause) && /^[\p{Script=Latin}\p{N}]/u.test(after)) break;
      stable.push(clause);
      tail = after.trimStart();
    }
    const split = splitClauses(tail);
    stable.push(...split.parts);
    if (split.tail && recognitionEvent) {
      const start = text.lastIndexOf(split.tail);
      const leading = text.slice(0, start);
      const priorTail = this.lastRecognition.startsWith(leading) ? this.lastRecognition.slice(start) : "";
      const agreed = priorTail === split.tail ? split.tail : consensusPrefix(priorTail, split.tail);
      if (agreed) {
        stable.push(agreed);
        split.tail = split.tail.slice(agreed.length).trimStart();
      }
    }
    if (recognitionEvent) this.lastRecognition = text;
    this.stable = stable;
    this.clauses = [...stable, ...(split.tail ? [split.tail] : [])];
    if (text !== this.text) this.failed = undefined;
    this.text = text;
    if (this.active && !this.clauses.includes(this.active.part)) {
      this.active.abort.abort();
      this.active = undefined;
    }
    this.schedule();
  }

  private schedule() {
    if (this.active || this.timer !== undefined) return;
    const part = this.clauses.find(c => !this.cache.has(c));
    if (!part || part === this.failed) return;
    const stable = this.stable.includes(part);
    if (!stable && comparable(part).length < (/\p{Script=Han}/u.test(part) ? 4 : 12)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.clauses.includes(part) || !this.available()) { this.schedule(); return; }
      const abort = new AbortController();
      this.active = { part, abort };
      void this.translate(part, this.source, this.target, abort.signal).then(result => {
        if (abort.signal.aborted) return;
        if (!result.trim()) { this.failed = part; return; }
        this.cache.set(part, result.trim());
        const words: string[] = [], sources: string[] = [];
        for (const c of this.clauses) {
          const translated = this.cache.get(c);
          if (!translated) break;
          words.push(translated);
          sources.push(c);
        }
        if (!words.length) return;
        this.shown = words.join(/^(zh|ja)/.test(this.target) ? "" : " ");
        this.shownSource = sources.join(" ");
        this.display(this.shown);
      }).catch(() => { if (!abort.signal.aborted) this.failed = part; })
        .finally(() => {
          if (this.active?.abort !== abort) return;
          this.active = undefined;
          this.schedule();
        });
    }, stable ? 140 : 650);
  }
}
