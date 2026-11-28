import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CalendarClock,
  Download,
  FileText,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnswerMarkdown } from "./answer-markdown";
import { api, formatCost, type Timing } from "@/lib/ai";
import { downloadText } from "@/lib/export";
import {
  generateBrief,
  searchHistory,
  streamWithSources,
  type HistorySource,
  type MeetingSummary,
  type SearchHit,
} from "@/lib/history";
import { tr, useTr, type UiLang } from "@/lib/i18n";
import { minutesMarkdown, ownerLabel, type MinutesData } from "@/lib/minutes.mjs";
import { sceneLabel, SCENES } from "@/lib/scenes.mjs";
import { useGlossStore } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

type Meeting = {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  scene?: string;
  utterances: { at: number; en: string; zh?: string; speaker?: string; spk?: string }[];
  screens: { at: number; n: number; title: string; summary: string; points: string[] }[];
  checkpoints: { from: number; title: string; points: string[] }[];
  minutes: MinutesData | null;
  speakers: Record<string, { name?: string }>;
};

const day = (at: number, lang: UiLang) =>
  new Date(at).toLocaleDateString(lang === "en" ? "en-GB" : "zh-CN", { month: lang === "en" ? "short" : "long", day: "numeric", weekday: "short" });
const minutesLong = (m: { startedAt: number; endedAt: number }) =>
  Math.max(1, Math.round((m.endedAt - m.startedAt) / 60_000));

/** Where a search hit or a source points: a meeting and a moment in it. */
type Target = { meetingId: string; at?: number };

function MeetingView({ target, onBack }: { target: Target; onBack: () => void }) {
  const { lang, tr: t } = useTr();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [error, setError] = useState("");
  const focus = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (target.meetingId.startsWith("current"))
      return void setError(tr("这是正在进行的会议，就在主界面里。", "This is the meeting in progress; it's in the main window."));
    api<Meeting>(`/api/meetings/${target.meetingId}`)
      .then(setMeeting)
      .catch((e) => setError(e instanceof Error ? e.message : tr("读取失败", "Could not open it")));
  }, [target.meetingId]);
  useEffect(() => {
    focus.current?.scrollIntoView({ block: "center" });
  }, [meeting]);
  const who = (u: Meeting["utterances"][number]) =>
    u.speaker === "me"
      ? t("我", "Me")
      : u.spk
        ? meeting?.speakers?.[u.spk]?.name || t(`对方 ${u.spk}`, `Them ${u.spk}`)
        : u.speaker === "them"
          ? t("对方", "Them")
          : "";
  // The sentence closest to the target time.
  const nearest =
    meeting && target.at
      ? meeting.utterances.reduce<number>(
          (best, u, i) =>
            Math.abs(u.at - target.at!) < Math.abs(meeting.utterances[best].at - target.at!) ? i : best,
          0,
        )
      : -1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 pb-3">
        <Button size="xs" variant="ghost" onClick={onBack}>
          <ArrowLeft />
          {t("返回", "Back")}
        </Button>
        {meeting && (
          <>
            <p className="min-w-0 flex-1 truncate text-[15px] font-medium">{meeting.title}</p>
            <Button
              size="xs"
              variant="quiet"
              onClick={() =>
                downloadText(
                  `Gloss-${new Date(meeting.startedAt).toISOString().slice(0, 10)}-${meeting.id}.md`,
                  [
                    `# ${meeting.title}`,
                    `${day(meeting.startedAt, lang)} · ${t(`${minutesLong(meeting)} 分钟`, `${minutesLong(meeting)} min`)}`,
                    meeting.minutes ? `## ${t("会后整理", "Minutes")}\n\n${minutesMarkdown(meeting.minutes, lang)}` : "",
                    `## ${t("转写", "Transcript")}\n\n${meeting.utterances
                      .map((u) => `**${formatClock(u.at)}${who(u) ? ` · ${who(u)}` : ""}**  \n${u.en}${u.zh ? `  \n${u.zh}` : ""}`)
                      .join("\n\n")}`,
                  ]
                    .filter(Boolean)
                    .join("\n\n"),
                )
              }
            >
              <Download />
              {t("导出", "Export")}
            </Button>
          </>
        )}
      </div>
      {error && <p className="py-6 text-center text-[15px] text-muted">{error}</p>}
      {!meeting && !error && (
        <p className="flex items-center gap-2 py-6 text-[15px] text-muted">
          <LoaderCircle className="size-4 animate-spin" />
          {t("正在读取…", "Opening…")}
        </p>
      )}
      {meeting && (
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          <p className="text-[13px] text-faint">
            {day(meeting.startedAt, lang)} {formatClock(meeting.startedAt).slice(0, 5)} ·{" "}
            {t(
              `${minutesLong(meeting)} 分钟 · ${meeting.utterances.length} 句 · ${meeting.screens.length} 个画面`,
              `${minutesLong(meeting)} min · ${meeting.utterances.length} lines · ${meeting.screens.length} screens`,
            )}
            {meeting.scene && SCENES[meeting.scene] ? ` · ${sceneLabel(meeting.scene, lang)}` : ""}
          </p>
          {meeting.minutes && (
            <section className="mt-3 rounded-xl bg-surface dark:bg-white/[0.04] p-3.5 text-[15px] leading-6 shadow-[0_0_0_1px_var(--line)]">
              {meeting.minutes.summary.map((s, i) => (
                <p key={i}>· {s}</p>
              ))}
              {meeting.minutes.actions.length > 0 && (
                <ul className="mt-2 grid gap-1">
                  {meeting.minutes.actions.map((a, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-1.5 text-[15px]">
                      <Badge>{ownerLabel(a.owner, lang)}</Badge>
                      {a.task}
                      {(a.due || a.dueText) && (
                        <span className="inline-flex items-center gap-1 text-[13px] text-warn">
                          <CalendarClock className="size-3" />
                          {a.due || a.dueText}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <ol className="mt-3 grid gap-1">
            {meeting.utterances.map((u, i) => (
              <li
                key={i}
                ref={i === nearest ? focus : undefined}
                className={cn(
                  "rounded-lg px-3 py-2",
                  i === nearest && "bg-brand/10 shadow-[inset_3px_0_0_0_var(--brand)]",
                )}
              >
                <p className="text-[12px] text-faint">
                  <span className="font-mono">{formatClock(u.at)}</span>
                  {who(u) && <span className="ml-2">{who(u)}</span>}
                </p>
                <p className="mt-0.5 text-[15px] text-fg/85">{u.en}</p>
                {u.zh && <p className="text-[15px] text-fg">{u.zh}</p>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

function Sources({ sources, onOpen }: { sources: HistorySource[]; onOpen: (t: Target) => void }) {
  const { tr: t } = useTr();
  if (!sources.length) return null;
  return (
    <details className="mt-3 text-[13px] text-faint" open={sources.length <= 6}>
      <summary className="cursor-pointer">{t(`出处 ${sources.length} 条`, `${sources.length} source${sources.length === 1 ? "" : "s"}`)}</summary>
      <ol className="mt-2 grid gap-1.5">
        {sources.map((s, i) => (
          <li key={i}>
            <button
              type="button"
              disabled={!s.meetingId}
              onClick={() => s.meetingId && onOpen({ meetingId: s.meetingId, at: s.at })}
              className="w-full rounded-lg px-2 py-1.5 text-left transition-colors enabled:hover:bg-surface-2"
            >
              <span className="text-muted">
                [{i + 1}] {s.title}
              </span>
              <span className="mt-0.5 line-clamp-2 block leading-5 text-fg/80">{s.excerpt}</span>
            </button>
          </li>
        ))}
      </ol>
    </details>
  );
}

function SearchAndAsk({ onOpen }: { onOpen: (t: Target) => void }) {
  const { lang, tr: t } = useTr();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [answer, setAnswer] = useState<({ raw: string; sources: HistorySource[]; pending: boolean } & Timing) | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function search() {
    if (!query.trim()) return;
    setAnswer(null);
    try {
      setHits(await searchHistory(query));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("搜索失败", "Search failed"));
    }
  }
  async function ask() {
    if (!query.trim()) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setHits(null);
    setAnswer({ raw: "", sources: [], pending: true });
    try {
      await streamWithSources(
        "/api/meetings/ask",
        { question: query },
        (patch) => setAnswer((a) => (a ? { ...a, ...patch } : a)),
        controller.signal,
      );
    } catch (e) {
      if (!controller.signal.aborted)
        setAnswer((a) => (a ? { ...a, raw: a.raw || (e instanceof Error ? e.message : t("提问失败", "The question failed")) } : a));
    } finally {
      setAnswer((a) => (a ? { ...a, pending: false } : a));
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("例如：Acme 上次对折扣怎么说的？", "e.g. What did Acme say about discounts last time?")}
            aria-label={t("搜索或提问历史会议", "Search or ask across meetings")}
            className="h-8 pl-8"
          />
        </label>
        <Button type="submit" size="sm" variant="secondary" disabled={!query.trim()}>
          <Search />
          {t("搜索原话", "Find quotes")}
        </Button>
        <Button type="button" size="sm" variant="brand" disabled={!query.trim()} onClick={() => void ask()}>
          <MessageCircleQuestion />
          {t("提问", "Ask")}
        </Button>
      </form>
      <div className="-mx-1 min-h-40 flex-1 overflow-y-auto px-1">
        {answer && (
          <article className="swap-in rounded-xl bg-surface dark:bg-white/[0.04] p-3.5 shadow-[0_0_0_1px_var(--line)]">
            {answer.raw ? (
              <AnswerMarkdown text={answer.raw} pending={answer.pending} className="text-[15px] leading-7" />
            ) : (
              <p className="shimmer-text text-[15px]">{t("正在翻找历史会议", "Looking through past meetings")}</p>
            )}
            <Sources sources={answer.sources} onOpen={onOpen} />
            {answer.totalMs !== undefined && (
              <p className="mt-2 font-mono text-[12px] text-faint">
                {(answer.totalMs / 1000).toFixed(1)}s
                {answer.usage?.cost !== undefined ? ` · ${formatCost(answer.usage.cost)}` : ""}
                {answer.model ? ` · ${answer.model}` : ""}
              </p>
            )}
          </article>
        )}
        {hits && (
          <ul className="grid gap-1">
            {!hits.length && <p className="py-6 text-center text-[15px] text-muted">{t("没有找到。换个词试试，或者直接「提问」。", "Nothing found. Try other words, or Ask.")}</p>}
            {hits.map((h, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => onOpen({ meetingId: h.meetingId, at: h.at })}
                  className="w-full rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-2"
                >
                  <p className="text-[12px] text-faint">
                    {h.meetingTitle} · {day(h.startedAt, lang)} {h.time.slice(0, 5)} · {h.who}
                  </p>
                  <p className="mt-0.5 text-[15px]">{h.text}</p>
                  {h.translation && <p className="text-[15px] text-muted">{h.translation}</p>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {!answer && !hits && (
          <p className="px-2 py-8 text-center text-[15px] leading-7 text-muted">
            {t("结束一场会议时选「保存并开始新会议」，它就会出现在这里。", "End a meeting with Save and start new and it appears here.")}
            <br />
            {t(
              "「搜索原话」找出说过的句子、画面和决定；「提问」让模型读这些片段后回答，并标出出处。",
              "Find quotes lists the lines, screens and decisions that match; Ask has the model read them and answer with sources.",
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function MeetingList({ onOpen }: { onOpen: (t: Target) => void }) {
  const { lang, tr: t } = useTr();
  const [list, setList] = useState<MeetingSummary[] | null>(null);
  const load = () =>
    api<MeetingSummary[]>("/api/meetings")
      .then(setList)
      .catch(() => setList([]));
  useEffect(() => void load(), []);
  if (!list)
    return (
      <p className="flex items-center gap-2 py-6 text-[15px] text-muted">
        <LoaderCircle className="size-4 animate-spin" />
        {t("正在读取…", "Loading…")}
      </p>
    );
  if (!list.length)
    return <p className="py-8 text-center text-[15px] text-muted">{t("还没有保存过会议。", "No saved meetings yet.")}</p>;
  return (
    <ul className="-mx-1 grid min-h-0 flex-1 content-start gap-1 overflow-y-auto px-1">
      {list.map((m) => (
        <li key={m.id} className="group flex items-start gap-2 rounded-lg px-3 py-2.5 transition-colors hover:bg-surface-2">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen({ meetingId: m.id })}>
            <p className="truncate text-[15px] font-medium">{m.title}</p>
            <p className="mt-0.5 text-[12px] text-faint">
              {day(m.startedAt, lang)} {formatClock(m.startedAt).slice(0, 5)} ·{" "}
              {t(`${minutesLong(m)} 分钟 · ${m.lines} 句`, `${minutesLong(m)} min · ${m.lines} lines`)}
              {m.participants.length ? ` · ${m.participants.join(t("、", ", "))}` : ""}
              {m.hasMinutes ? t(" · 有会后整理", " · has minutes") : ""}
            </p>
            {m.summary && <p className="mt-1 line-clamp-1 text-[13px] text-muted">{m.summary}</p>}
          </button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t(`删除 ${m.title}`, `Delete ${m.title}`)}
            className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            onClick={() => {
              if (!confirm(t(`删除「${m.title}」？删除后不能恢复。`, `Delete "${m.title}"? This can't be undone.`))) return;
              void api(`/api/meetings/${m.id}`, { method: "DELETE" }).then(load);
            }}
          >
            <Trash2 />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Brief for the coming meeting: saved with it and read by every answer. */
function BriefTab({ onOpen }: { onOpen: (t: Target) => void }) {
  const { tr: t } = useTr();
  const brief = useGlossStore((s) => s.brief);
  const [topic, setTopic] = useState(brief?.topic ?? "");
  const [people, setPeople] = useState(brief?.participants ?? "");
  const pending = brief?.status === "pending";
  const generate = () => generateBrief(topic.trim(), people.trim());
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="grid gap-2">
        <textarea
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          rows={2}
          placeholder={t(
            "这场会议谈什么？例如：和 Acme 第二轮报价，200 席位企业版，他们要三年折扣",
            "What is this meeting about? e.g. Second pricing round with Acme, 200-seat enterprise, they want a 3-year discount",
          )}
          aria-label={t("会议主题", "Meeting topic")}
          className="w-full resize-y rounded-[8px] bg-surface px-3 py-2 text-[15px] leading-6 text-fg shadow-[0_0_0_1px_var(--line-strong)] outline-none placeholder:text-faint focus-visible:shadow-focus"
        />
        <div className="flex flex-wrap gap-2">
          <Input
            value={people}
            onChange={(e) => setPeople(e.target.value)}
            placeholder={t("参会人（可选）：Marc、Sophie", "Attendees (optional): Marc, Sophie")}
            aria-label={t("参会人", "Attendees")}
            className="h-8 min-w-40 flex-1"
          />
          <Button size="sm" variant="brand" disabled={!topic.trim() || pending} onClick={() => void generate()}>
            {pending ? <LoaderCircle className="animate-spin" /> : <FileText />}
            {brief?.text ? t("重新生成", "Make again") : t("生成会前简报", "Make the brief")}
          </Button>
        </div>
        <p className="text-[13px] leading-5 text-faint">
          {t(
            "从历史会议里找相关的讨论、没做完的行动项和资料里的关键数字，写成一页简报。简报跟这场会议保存在一起，开会时的每次回答都会参考它。",
            "Gathers related discussion from past meetings, open action items and key figures from your documents into a one-page brief. It is kept with this meeting and every answer in it reads it.",
          )}
        </p>
      </div>
      <div className="-mx-1 min-h-40 flex-1 overflow-y-auto px-1">
        {brief?.status === "error" && <p className="text-[15px] text-danger">{brief.error}</p>}
        {brief?.text ? (
          <article className="rounded-xl bg-surface dark:bg-white/[0.04] p-3.5 shadow-[0_0_0_1px_var(--line)]">
            <AnswerMarkdown text={brief.text} pending={pending} className="text-[15px] leading-7" />
            <Sources sources={(brief.sources ?? []) as HistorySource[]} onOpen={onOpen} />
            {brief.totalMs !== undefined && (
              <p className="mt-2 font-mono text-[12px] text-faint">
                {(brief.totalMs / 1000).toFixed(1)}s
                {brief.usage?.cost !== undefined ? ` · ${formatCost(brief.usage.cost)}` : ""}
                {brief.model ? ` · ${brief.model}` : ""}
              </p>
            )}
          </article>
        ) : (
          pending && <p className="shimmer-text px-1 text-[15px]">{t("正在翻找历史会议和资料", "Looking through past meetings and documents")}</p>
        )}
      </div>
    </div>
  );
}

export function HistoryDialog() {
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.historyOpen);
  const [tab, setTab] = useState("search");
  const [target, setTarget] = useState<Target | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        useGlossStore.setState({ historyOpen: v });
        if (!v) setTarget(null);
      }}
    >
      <DialogContent className="flex h-[86dvh] max-w-3xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="size-5 text-muted" />
            {t("历史会议", "History")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "保存过的会议（文字，不含截图）。可以搜索原话、跨会议提问，或为下一场会议准备会前简报。",
              "Saved meetings (text only, no screenshots). Find quotes, ask across meetings, or prepare a brief for the next one.",
            )}
          </DialogDescription>
        </DialogHeader>
        {target && <MeetingView target={target} onBack={() => setTarget(null)} />}
        {/* Kept mounted under the meeting view, so search results survive "Back". */}
        <Tabs
          value={tab}
          onValueChange={setTab}
          className={cn("flex min-h-0 flex-1 flex-col", target && "hidden")}
        >
            <TabsList className="w-full shrink-0">
              <TabsTrigger value="search">
                <Search className="size-3.5" />
                {t("搜索与提问", "Search & ask")}
              </TabsTrigger>
              <TabsTrigger value="list">
                <FileText className="size-3.5" />
                {t("会议列表", "Meetings")}
              </TabsTrigger>
              <TabsTrigger value="brief">
                <FileText className="size-3.5" />
                {t("会前简报", "Brief")}
              </TabsTrigger>
            </TabsList>
            <TabsContent forceMount value="search" className="mt-3 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              <SearchAndAsk onOpen={setTarget} />
            </TabsContent>
            <TabsContent value="list" className="mt-3 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              <MeetingList onOpen={setTarget} />
            </TabsContent>
            <TabsContent forceMount value="brief" className="mt-3 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              <BriefTab onOpen={setTarget} />
            </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
