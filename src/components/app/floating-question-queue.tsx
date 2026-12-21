import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Pin, X } from "lucide-react";
import { create } from "zustand";
import { useActions } from "@/hooks/meeting-context";
import { splitAnswer, stripCitations } from "@/lib/answer-format.mjs";
import { floatingQuestions, type FloatingPrompt } from "@/lib/floating-questions";
import { useTr } from "@/lib/i18n";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const timeoutKey = "gloss-floating-question-seconds";
const choices = [15, 30, 60, 0];
function initialSeconds() {
  try {
    const v = localStorage.getItem(timeoutKey);
    if (v !== null && choices.includes(Number(v))) return Number(v);
  } catch { /* use the default in private browsing */ }
  return 30;
}
const useDuration = create<{ seconds: number }>(() => ({ seconds: initialSeconds() }));

export function FloatingQuestionTimeoutSetting() {
  const { tr: t } = useTr();
  const seconds = useDuration(s => s.seconds);
  return <label className="flex items-center justify-between gap-3 py-2 text-sm text-fg">
    {t("悬浮窗回答完成后收起", "Hide floating questions after answers finish")}
    <select value={seconds} className="rounded-md border border-line bg-surface px-2 py-1 text-fg"
      onChange={e => {
        const value = Number(e.target.value);
        useDuration.setState({ seconds: value });
        try { localStorage.setItem(timeoutKey, String(value)); } catch { /* session choice still works */ }
      }}>
      {choices.map(s => <option key={s} value={s}>{s ? t(s + " 秒", s + " seconds") : t("不收起", "Keep visible")}</option>)}
    </select>
  </label>;
}

type Activity = { pinned?: boolean; hover?: boolean; focus?: boolean; since?: number; extra?: number; dismissed?: boolean };
type ActivityFlag = "pinned" | "hover" | "focus" | "dismissed";
const held = (a: Activity) => a.pinned || a.hover || a.focus;
function finished(q: FloatingPrompt) {
  if (q.revised) return q.revised.finishedAt;
  return q.answer && q.answer.status !== "pending" ? q.answer.completedAt ?? q.answer.at : undefined;
}
type Queue = { visible: FloatingPrompt[]; older: FloatingPrompt[]; activity: Record<string, Activity>;
  change: (q: FloatingPrompt, flag: ActivityFlag, on: boolean) => void };
const Context = createContext<Queue | null>(null);

export function FloatingQuestionState({ children }: { children: ReactNode }) {
  const rows = useGlossStore(s => s.utterances), answers = useGlossStore(s => s.answers), auto = useGlossStore(s => s.qaMode);
  const speakers = useGlossStore(s => s.speakers);
  const questions = useMemo(() => floatingQuestions(rows, answers, auto, speakers), [rows, answers, auto, speakers]);
  const seconds = useDuration(s => s.seconds);
  const [activity, setActivity] = useState<Record<string, Activity>>({});
  const [, wake] = useState(0);
  const now = Date.now();
  let next = Infinity;
  const active = questions.filter(q => {
    const act = activity[q.id] ?? {}, done = finished(q);
    if (act.dismissed) return false;
    if (!seconds || done === undefined || held(act)) return true;
    const expiry = done + seconds * 1000 + (act.extra ?? 0);
    if (expiry <= now) return false;
    next = Math.min(next, expiry);
    return true;
  });
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => wake(n => n + 1), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  const change = (q: FloatingPrompt, flag: ActivityFlag, on: boolean) => setActivity(prev => {
    const old = prev[q.id] ?? {};
    if (!!old[flag] === on) return prev;
    const a = { ...old, [flag]: on };
    const at = Date.now();
    if (!held(old) && held(a)) a.since = at;
    if (held(old) && !held(a)) {
      const done = finished(q);
      if (done !== undefined) a.extra = (old.extra ?? 0) + Math.max(0, at - Math.max(old.since ?? at, done));
      delete a.since;
    }
    return { ...prev, [q.id]: a };
  });
  const pinned = active.filter(q => activity[q.id]?.pinned).slice(-2);
  const selected = new Set([...pinned, ...active.filter(q => !activity[q.id]?.pinned).reverse()].slice(0, 2));
  return <Context.Provider value={{ visible: active.filter(q => selected.has(q)), older: active.filter(q => !selected.has(q)), activity, change }}>
    {children}
  </Context.Provider>;
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** True while the floating question queue is actively rendering a reply card for `answerId`. */
export function useQuestionCardShown(answerId?: string): boolean {
  const queue = useContext(Context);
  if (!answerId || !queue) return false;
  return queue.visible.some((q) => !q.revised && q.answer?.id === answerId);
}

/** Strips the opening sentence already shown in `FloatingQuestionQueue` so compact mode never repeats it. */
export function withoutQueuedLeadSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const first = sentences.segment(trimmed).containing(0)?.segment;
  if (!first) return "";
  return trimmed.slice(first.length).trimStart();
}

export function FloatingQuestionQueue() {
  const { tr: t } = useTr();
  const { answerNow } = useActions();
  const queue = useContext(Context)!;
  const [expanded, setExpanded] = useState(false);
  if (!queue.visible.length) return null;
  function card(q: FloatingPrompt) {
    const revised = q.revised;
    const parsed = splitAnswer(q.answer?.raw ?? "");
    const response = stripCitations(parsed.englishReply || (q.answer?.mode === "explain" ? parsed.chineseText : "")).replace(/\*\*/g, "").trim();
    const reply = sentences.segment(response).containing(0)?.segment.trim();
    const pinned = !!queue.activity[q.id]?.pinned;
    return <article key={q.id} data-floating-question={q.id}
      onMouseEnter={() => queue.change(q, "hover", true)} onMouseLeave={() => queue.change(q, "hover", false)}
      onFocusCapture={e => { if (e.target.matches(":focus-visible")) queue.change(q, "focus", true); }}
      onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) queue.change(q, "focus", false); }}
      className="border-b border-line px-3.5 py-2 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1 text-xs text-muted">
        <span className="mr-auto">{q.answer?.typed ? t("我的提问", "My question") : t("听到的问题", "Question heard")}</span>
        <button type="button" aria-pressed={pinned} aria-label={t("固定此题", "Pin this question")}
          className={cn("rounded p-1 hover:bg-surface-2", pinned && "text-brand")} onClick={() => queue.change(q, "pinned", !pinned)}><Pin className="size-3.5" /></button>
        <button type="button" aria-label={t("收起此题", "Dismiss question")} className="rounded p-1 hover:bg-surface-2" onClick={() => queue.change(q, "dismissed", true)}><X className="size-3.5" /></button>
      </div>
      <p data-compact-question className="text-[15px] leading-snug text-muted">{q.question}</p>
      {revised ? (
        <div data-compact-revised className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">
          <span className="text-warn">{t("原句已修订", "Source revised")}</span>
          <button type="button" className="ml-auto min-h-8 rounded px-1.5 font-medium text-brand hover:bg-brand/10"
            onClick={() => answerNow(revised.utteranceId)}>
            {t("按最新原文重问", "Ask with revised text")}
          </button>
        </div>
      ) : (
        <p data-compact-reply className={cn("mt-1 leading-snug", reply ? "font-semibold text-fg" : "text-sm text-faint")}>
          {reply || (q.answer && q.answer.status !== "pending" ? t("未生成可说的回答。", "No spoken reply available.") : t("等待开场句…", "Waiting for a reply…"))}
        </p>
      )}
    </article>;
  }
  return <section aria-label={t("悬浮窗问题", "Floating questions")} className="floating-questions min-h-0 overflow-y-auto overscroll-contain bg-surface">
    {!!queue.older.length && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="flex w-full items-center gap-1 px-3.5 py-1.5 text-xs text-brand">
      <ChevronDown className="size-3.5" />{t(`还有 ${queue.older.length} 题`, `${queue.older.length} earlier questions`)}
    </button>}
    {expanded && queue.older.map(card)}
    {queue.visible.map(card)}
  </section>;
}
