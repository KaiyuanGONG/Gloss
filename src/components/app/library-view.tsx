import { useEffect, useRef, useState } from "react";
import {
  BookPlus,
  Download,
  Ellipsis,
  FolderOpen,
  Images,
  LibraryBig,
  LoaderCircle,
  MessageCircleQuestion,
  NotebookPen,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { AnswerMarkdown } from "./answer-markdown";
import { ConfirmDialog } from "./confirm-dialog";
import { IconButton } from "./icon-button";
import { ReplayView } from "./replay-view";
import { formatCost, type Timing } from "@/lib/ai";
import { downloadText } from "@/lib/export";
import {
  listMeetings,
  readMeeting,
  removeMeeting,
  screensToDocuments,
  searchHistory,
  streamWithSources,
  type HistorySource,
  type MeetingSummary,
  type PassageLabel,
  type SearchHit,
} from "@/lib/history";
import { tr, useTr, type UiLang } from "@/lib/i18n";
import { openLibraryFolder, readLibrary, type LibraryInfo } from "@/lib/library";
import { meetingMarkdown } from "@/lib/meeting-markdown.mjs";
import { isWebOnly } from "@/lib/platform";
import { openReplay, openSettings, showMeeting, useGlossStore } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

export const meetingDay = (at: number, lang: UiLang) =>
  new Date(at).toLocaleDateString(lang === "en" ? "en-GB" : "zh-CN", { year: "numeric", month: lang === "en" ? "short" : "long", day: "numeric", weekday: "short" });
export const meetingMinutes = (m: { startedAt: number; endedAt: number }) => Math.max(1, Math.round((m.endedAt - m.startedAt) / 60_000));
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** What a passage is, in the interface's language: "Me", "Sophie", "Them B", "Screen 3", "Decision"… */
export function passageLabel(p: PassageLabel, t: (zh: string, en: string) => string) {
  switch (p.kind) {
    case "screen":
      return t(`画面 ${p.n ?? ""}`, `Screen ${p.n ?? ""}`).trim();
    case "note":
      return t("小结", "Note");
    case "decision":
      return t("决定", "Decision");
    case "action":
      return t("行动项", "Action item");
    case "open":
      return t("待解决", "Open question");
  }
  if (p.speaker === "me") return t("我", "Me");
  if (p.name) return p.name;
  if (p.spk) return t(`对方 ${p.spk}`, `Them ${p.spk}`);
  return p.speaker === "them" ? t("对方", "Them") : "";
}

/**
 * A moment in a meeting: a saved one opens in the library at that sentence or
 * screen; the meeting in progress is under it, at that sentence.
 */
export function openMoment(meetingId: string, at?: number, where: PassageLabel = {}) {
  if (!where.current && !meetingId.startsWith("current")) return openReplay(meetingId, at, where.kind);
  showMeeting();
  const lines = useGlossStore.getState().utterances;
  if (at === undefined || !lines.length) return;
  const nearest = lines.reduce((best, u) => (Math.abs(u.at - at) < Math.abs(best.at - at) ? u : best));
  useGlossStore.setState({ focusUtteranceId: nearest.id });
}

/** Downloads a saved meeting as one Markdown file. */
export async function exportMeeting(id: string, lang: UiLang) {
  try {
    const meeting = await readMeeting(id);
    const name = meeting.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").trim().slice(0, 60) || "meeting";
    downloadText(`Gloss-${new Date(meeting.startedAt).toISOString().slice(0, 10)}-${name}.md`, meetingMarkdown(meeting, lang));
  } catch (e) {
    toast.error(errorText(e, tr("导出失败", "Could not export")));
  }
}

/** Adds what was on a saved meeting's screens to the documents. */
export async function addScreensToDocuments(id: string) {
  try {
    const doc = await screensToDocuments(id);
    await useGlossStore.getState().reloadDocs();
    toast.success(tr(`已加入资料库：${doc.name}`, `Added to the documents: ${doc.name}`));
  } catch (e) {
    toast.error(errorText(e, tr("加入失败", "Could not add it")));
  }
}

export function showFolder(id?: string) {
  void openLibraryFolder(id).catch((e) => toast.error(errorText(e, tr("打不开", "Could not open it"))));
}

const openSource = (s: HistorySource) => s.meetingId && openMoment(s.meetingId, s.at, s);
/** Where an answer or a brief found its material; each one opens that moment. */
export function Sources({ sources, onOpen = openSource }: { sources: HistorySource[]; onOpen?: (source: HistorySource) => void }) {
  const { lang, tr: t } = useTr();
  if (!sources.length) return null;
  // A passage of a meeting is labelled here; a document's title is its own.
  const title = (s: HistorySource) =>
    s.meetingId && s.startedAt !== undefined
      ? [s.current ? t(`${s.title}（本场）`, `${s.title} (this meeting)`) : s.title, `${meetingDay(s.startedAt, lang)} ${s.time?.slice(0, 5) ?? ""}`.trim(), passageLabel(s, t)]
          .filter(Boolean)
          .join(" · ")
      : s.title;
  return (
    <details className="mt-3 text-[13px] text-faint" open={sources.length <= 6}>
      <summary className="cursor-pointer">{t(`出处 ${sources.length} 条`, `${sources.length} source${sources.length === 1 ? "" : "s"}`)}</summary>
      <ol className="mt-2 grid gap-1.5">
        {sources.map((s, i) => (
          <li key={i}>
            <button
              type="button"
              disabled={!s.meetingId}
              onClick={() => s.meetingId && onOpen(s)}
              className="w-full rounded-lg px-2 py-1.5 text-left transition-colors enabled:hover:bg-surface-2"
            >
              <span className="text-muted">
                [{i + 1}] {title(s)}
              </span>
              <span className="mt-0.5 line-clamp-2 block leading-5 text-fg/80">{s.excerpt}</span>
            </button>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Finds what was said in any saved meeting, or has a model answer from them. */
function SearchAndAsk() {
  const { lang, tr: t } = useTr();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [answer, setAnswer] = useState<({ raw: string; sources: HistorySource[]; pending: boolean } & Timing) | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function search() {
    if (!query.trim()) return;
    request.current?.abort();
    setAnswer(null);
    try {
      setHits(await searchHistory(query));
    } catch (e) {
      toast.error(errorText(e, t("搜索失败", "Search failed")));
    }
  }
  // Another save location holds other meetings: results of the old one go,
  // and a search that was on screen runs again there.
  const libraryVersion = useGlossStore((s) => s.libraryVersion);
  const shownHits = useRef(false);
  shownHits.current = !!hits;
  useEffect(() => {
    if (!libraryVersion) return;
    request.current?.abort();
    setAnswer(null);
    if (shownHits.current && query.trim()) void search();
    else setHits(null);
  }, [libraryVersion]);
  async function ask() {
    if (!query.trim()) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setHits(null);
    setAnswer({ raw: "", sources: [], pending: true });
    try {
      await streamWithSources("/api/meetings/ask", { question: query }, (patch) => setAnswer((a) => (a ? { ...a, ...patch } : a)), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setAnswer((a) => (a ? { ...a, raw: a.raw || errorText(e, t("提问失败", "The question failed")) } : a));
    } finally {
      if (request.current === controller) setAnswer((a) => (a ? { ...a, pending: false } : a));
    }
  }
  function clear() {
    request.current?.abort();
    setHits(null);
    setAnswer(null);
  }
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3" data-library-search>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        {/* The field takes a row of its own before its hint is cut; the buttons go below. */}
        <label className="relative flex-1 basis-[18rem]">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("例如：Acme 上次对折扣怎么说的？", "e.g. Acme on discounts last time")}
            aria-label={t("搜索或提问所有会议", "Search or ask across meetings")}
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
      {!answer && !hits && (
        <p className="text-[13px] leading-5 text-faint">
          {t(
            "「搜索原话」找出所有会议里说过的句子、画面和决定；「提问」让模型读这些片段后回答，并标出出处。",
            "Find quotes lists the lines, screens and decisions that match in every meeting; Ask has the model read them and answer with sources.",
          )}
        </p>
      )}
      {(answer || hits) && (
        <div className="rounded-xl bg-bg p-3 shadow-[0_0_0_1px_var(--line)]" data-search-results>
          <div className="flex items-center gap-2 pb-1">
            <p className="min-w-0 flex-1 text-[13px] font-semibold text-muted">
              {answer ? t("回答", "Answer") : t(`找到 ${hits?.length ?? 0} 处`, `${hits?.length ?? 0} match${hits?.length === 1 ? "" : "es"}`)}
            </p>
            <IconButton label={t("关闭结果", "Close the results")} size="icon-xs" onClick={clear}>
              <X />
            </IconButton>
          </div>
          {answer && (
            <article className="swap-in">
              {answer.raw ? (
                <AnswerMarkdown text={answer.raw} pending={answer.pending} className="text-[15px] leading-7" />
              ) : (
                <p className="shimmer-text text-[15px]">{t("正在翻找会议库", "Looking through the meeting library")}</p>
              )}
              <Sources sources={answer.sources} />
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
            <ul className="grid max-h-[calc(50dvh/var(--ui-zoom,1))] gap-1 overflow-y-auto">
              {!hits.length && <p className="py-4 text-center text-[15px] text-muted">{t("没有找到。换个词试试，或者直接「提问」。", "Nothing found. Try other words, or Ask.")}</p>}
              {hits.map((h, i) => (
                <li key={i}>
                  <button
                    type="button"
                    data-search-hit
                    data-meeting={h.meetingId}
                    data-current={h.current ? "true" : undefined}
                    onClick={() => openMoment(h.meetingId, h.at, h)}
                    className="w-full rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-2"
                  >
                    <p className="text-[12px] text-faint">
                      {h.current && <span className="mr-1.5 rounded bg-brand/10 px-1 py-px font-medium text-brand">{t("本场", "This meeting")}</span>}
                      {[h.meetingTitle, `${meetingDay(h.startedAt, lang)} ${h.time.slice(0, 5)}`, passageLabel(h, t)].filter(Boolean).join(" · ")}
                    </p>
                    <p className="mt-0.5 text-[15px]">{h.text}</p>
                    {h.translation && <p className="text-[15px] text-muted">{h.translation}</p>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function Row({ m, onDelete }: { m: MeetingSummary; onDelete: () => void }) {
  const { lang, tr: t } = useTr();
  const facts = [
    t(`${meetingMinutes(m)} 分钟`, `${meetingMinutes(m)} min`),
    t(`${m.lines} 句`, `${m.lines} line${m.lines === 1 ? "" : "s"}`),
    t(`${m.screens} 个画面`, `${m.screens} screen${m.screens === 1 ? "" : "s"}`) + (m.images ? t(`（存了 ${m.images} 张图）`, ` (${m.images} picture${m.images === 1 ? "" : "s"} kept)`) : ""),
    ...(m.audioSec ? [t("有录音", "Recording kept")] : []),
  ];
  const menuActions = (
    <>
      {!isWebOnly && (
        <DropdownMenuItem onSelect={() => showFolder(m.id)}>
          <FolderOpen />
          {t("打开文件夹", "Open folder")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => void exportMeeting(m.id, lang)}>
        <Download />
        {t("导出 Markdown", "Export Markdown")}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!m.screens} onSelect={() => void addScreensToDocuments(m.id)}>
        <BookPlus />
        {t("把画面加入资料库", "Add the screens to the documents")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className="text-danger focus:text-danger" onSelect={onDelete}>
        <Trash2 />
        {t("删除…", "Delete…")}
      </DropdownMenuItem>
    </>
  );
  return (
    <li data-library-row={m.id} className="flex items-center gap-2 rounded-xl px-3 py-3 transition-colors hover:bg-surface-2/60">
      <button type="button" className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:shadow-focus" onClick={() => openReplay(m.id)}>
        <p className="truncate text-[15px] font-semibold tracking-[-0.01em]" title={m.title}>
          {m.title}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] text-muted">
          <span className="whitespace-nowrap text-fg/80 tabular-nums">
            {meetingDay(m.startedAt, lang)} {formatClock(m.startedAt).slice(0, 5)} ·
          </span>
          {/* The dot ends each item, so a wrapped line never starts with one. */}
          {facts.map((fact) => (
            <span key={fact} className="whitespace-nowrap">
              {fact} ·
            </span>
          ))}
          <span className={cn("inline-flex items-center gap-1 whitespace-nowrap", m.hasMinutes ? "text-brand" : "text-faint")} data-has-minutes={m.hasMinutes}>
            {m.hasMinutes && <NotebookPen className="size-3" />}
            {m.hasMinutes ? t("有会后整理", "Minutes") : t("无会后整理", "No minutes")}
          </span>
        </p>
        {m.participants.length > 0 && (
          <p className="mt-0.5 truncate text-[13px] text-faint" title={m.participants.join(t("、", ", "))}>
            {t("参会人：", "With ")}
            {m.participants.join(t("、", ", "))}
          </p>
        )}
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button variant="secondary" size="sm" data-action="open-meeting" onClick={() => openReplay(m.id)}>
          {t("打开", "Open")}
        </Button>
        <span className="hidden items-center gap-0.5 sm:flex">
          {!isWebOnly && (
            <IconButton label={t("打开文件夹", "Open folder")} data-action="open-meeting-folder" onClick={() => showFolder(m.id)}>
              <FolderOpen />
            </IconButton>
          )}
          <IconButton label={t("导出 Markdown", "Export Markdown")} data-action="export-meeting" onClick={() => void exportMeeting(m.id, lang)}>
            <Download />
          </IconButton>
          <IconButton label={t(`删除 ${m.title}`, `Delete ${m.title}`)} data-action="delete-meeting" className="hover:text-danger" onClick={onDelete}>
            <Trash2 />
          </IconButton>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t(`${m.title} 的更多操作`, `More for ${m.title}`)}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{menuActions}</DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function List() {
  const { tr: t } = useTr();
  const [list, setList] = useState<MeetingSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const request = useRef(0);
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [doomed, setDoomed] = useState<MeetingSummary | null>(null);
  const load = async () => {
    const id = ++request.current;
    setLoadFailed(false);
    try {
      const meetings = await listMeetings();
      if (request.current === id) setList(meetings);
    } catch {
      if (request.current === id) setLoadFailed(true);
    }
  };
  // Read again whenever the list comes back into view (a meeting may have
  // been saved or deleted), and when meetings are saved somewhere else.
  const replaying = useGlossStore((s) => !!s.replay);
  const libraryVersion = useGlossStore((s) => s.libraryVersion);
  useEffect(() => {
    if (replaying) return;
    void load();
    void readLibrary()
      .then(setInfo)
      .catch(() => {});
  }, [replaying, libraryVersion]);
  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]", replaying && "hidden")} data-library-list>
      <div className="mx-auto grid w-full max-w-[900px] grid-cols-[minmax(0,1fr)] gap-5 px-4 py-6 md:px-8">
        <header className="grid gap-1.5">
          <h1 className="flex items-center gap-2 font-display text-[20px] font-semibold tracking-[-0.02em]">
            <LibraryBig className="size-5 text-muted" />
            {t("会议库", "Meeting library")}
            {list && list.length > 0 && <span className="text-[15px] font-normal text-faint tabular-nums">{list.length}</span>}
          </h1>
          {info && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
              <span className="shrink-0">{t("保存在", "Saved in")}</span>
              <span className="min-w-0 font-mono break-all text-fg/80" data-library-dir>
                {info.dir}
              </span>
              {!isWebOnly && (
                <span className="flex shrink-0 items-center gap-1">
                  <Button variant="ghost" size="xs" data-action="open-library" onClick={() => showFolder()}>
                    <FolderOpen />
                    {t("打开文件夹", "Open folder")}
                  </Button>
                  {!info.fixed && (
                    <Button variant="ghost" size="xs" onClick={() => openSettings("library")}>
                      {t("更改", "Change")}
                    </Button>
                  )}
                </span>
              )}
            </p>
          )}
        </header>
        <SearchAndAsk />
        <section aria-label={t("保存的会议", "Saved meetings")}>
          {loadFailed ? (
            <div className="grid justify-items-start gap-2 py-6">
              <p role="alert">{t("无法读取会议库。", "Could not load the meeting library.")}</p>
              <Button variant="secondary" size="sm" onClick={() => void load()}>{t("重试", "Retry")}</Button>
            </div>
          ) : !list ? (
            <p className="flex items-center gap-2 py-6 text-[15px] text-muted">
              <LoaderCircle className="size-4 animate-spin" />
              {t("正在读取…", "Loading…")}
            </p>
          ) : !list.length ? (
            <div className="grid justify-items-center gap-2 rounded-2xl bg-bg px-6 py-12 text-center" data-library-empty>
              <Images className="size-6 text-faint" />
              <p className="text-[17px] font-semibold tracking-[-0.01em]">{t("还没有保存过会议", "No saved meetings yet")}</p>
              <p className="max-w-md text-[15px] leading-relaxed text-muted">
                {t(
                  "在会议顶栏点「结束」并保存，就能在这里回放、搜索原话或跨会议提问。",
                  "Select End meeting in the toolbar and save. You can then replay the meeting, find quotes or ask questions across meetings here.",
                )}
              </p>
              {info && (
                <p className="max-w-md text-[13px] leading-5 text-faint">
                  {t("保存位置：", "Save location: ")}
                  <span className="font-mono break-all">{info.dir}</span>
                </p>
              )}
              <Button variant="secondary" size="sm" className="mt-1" onClick={showMeeting}>
                {t("回到当前会议", "Back to the current meeting")}
              </Button>
            </div>
          ) : (
            <ul className="-mx-3 grid grid-cols-[minmax(0,1fr)] divide-y divide-line/60">
              {list.map((m) => (
                <Row key={m.id} m={m} onDelete={() => setDoomed(m)} />
              ))}
            </ul>
          )}
        </section>
      </div>
      <ConfirmDialog
        open={!!doomed}
        onOpenChange={(open) => !open && setDoomed(null)}
        title={t(`删除「${doomed?.title ?? ""}」？`, `Delete "${doomed?.title ?? ""}"?`)}
        description={t(
          `会删除它的整个文件夹「${doomed?.folder ?? ""}」，包括转写、会后整理、回答和保存的截图，以及你放进去的其他文件。删除后不能恢复。`,
          `Its whole folder "${doomed?.folder ?? ""}" is deleted: the transcript, minutes, answers and kept screenshots, and anything else you put in it. This can't be undone.`,
        )}
        confirm={t("删除整个文件夹", "Delete the whole folder")}
        onConfirm={() => {
          if (!doomed) return;
          void removeMeeting(doomed.id)
            .then(load)
            .catch((e) => toast.error(errorText(e, t("删除失败", "Could not delete it"))));
        }}
      />
    </div>
  );
}

/**
 * The meeting library: every saved meeting, searched and asked about as a
 * whole, and one of them read again. It sits over the meeting in progress,
 * which goes on underneath.
 */
export function LibraryView() {
  const replay = useGlossStore((s) => s.replay);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface" data-library>
      {replay && <ReplayView key={`${replay.id}-${replay.at ?? ""}`} id={replay.id} at={replay.at} kind={replay.kind} />}
      {/* Stays mounted under a replay, so search results survive coming back. */}
      <List />
    </div>
  );
}
