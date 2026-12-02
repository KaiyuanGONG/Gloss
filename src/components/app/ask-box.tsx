import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, Globe, Image, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { useActions } from "@/hooks/meeting-context";
import { tr, useTr } from "@/lib/i18n";
import { currentScreen, meetingStarted, showAnswers, useGlossStore, type AnswerMode } from "@/lib/store";
import { cn } from "@/lib/utils";

// Every mounted question box (main window and floating window), so the "/"
// shortcut and "ask about this screen" can focus the right one.
const boxes = new Set<{ floating: boolean; focus: () => void }>();
export function focusAskBox() {
  const list = [...boxes];
  const target =
    (document.hasFocus() ? list.find((b) => !b.floating) : list.find((b) => b.floating)) ??
    list[0];
  target?.focus();
}

type Quick = {
  id: string;
  label: () => string;
  question: () => string;
  mode: AnswerMode;
  attach?: boolean;
};
// One tap during a meeting beats typing a prompt.
export const QUICK: Quick[] = [
  {
    id: "reply",
    label: () => tr("我该怎么说？", "What should I say?"),
    question: () => tr("根据刚才的讨论，我现在该怎么回应？", "Based on what was just said, how should I reply now?"),
    mode: "reply",
  },
  {
    id: "missed",
    label: () => tr("我错过了什么？", "What did I miss?"),
    question: () => tr("最近几分钟讲了什么？我可能错过了哪些要点？", "What was covered in the last few minutes and what key points did I miss?"),
    mode: "explain",
  },
  {
    id: "screen",
    label: () => tr("这页讲什么？", "What's on screen?"),
    question: () => tr("当前画面的重点是什么？", "What are the key points of the current screen?"),
    mode: "explain",
    attach: true,
  },
  {
    id: "terms",
    label: () => tr("解释术语", "Explain terms"),
    question: () => tr("解释刚才提到的专业术语、缩写和数字。", "Explain the jargon, acronyms, and numbers just mentioned."),
    mode: "explain",
  },
  {
    id: "followup",
    label: () => tr("可以追问什么？", "What could I ask?"),
    question: () =>
      tr(
        "给我 3 个可以追问对方的问题，用会议语言写出来，并附上中文意思。",
        "Give me 3 follow-up questions I could ask, in the meeting language, each with a translation.",
      ),
    mode: "explain",
  },
  {
    id: "recap",
    label: () => tr("到目前为止", "Recap so far"),
    question: () =>
      tr(
        "总结到目前为止的会议：讨论了什么、做了哪些决定、还有哪些待办和未决问题？",
        "Summarize the meeting so far: topics, decisions, action items, and open questions.",
      ),
    mode: "explain",
  },
];

/** How many quick questions are shown at most; the others are under "More". */
const SHOWN = 3;
const chip =
  "h-8 shrink-0 rounded-full bg-surface dark:bg-white/[0.04] px-3 text-[13px] shadow-[0_0_0_1px_var(--line)] transition-[box-shadow,color,scale] duration-150";
const chipOn = "text-fg/80 hover:text-fg hover:shadow-[0_0_0_1px_var(--line-strong)] active:scale-[0.97]";

export function AskBox({ floating = false }: { floating?: boolean }) {
  const { ask } = useActions();
  const { lang, tr: t } = useTr();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<AnswerMode>("reply");
  const [deep, setDeep] = useState(false);
  // Searching costs a request at the search service: it is on for one question at a time.
  const [web, setWeb] = useState(false);
  const search = useGlossStore((s) => (s.config?.search?.usable && !s.config.privacy ? s.config.search : null));
  const [attach, setAttach] = useState(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const screens = useGlossStore((s) => s.screens);
  const pinnedId = useGlossStore((s) => s.pinnedScreenId);
  const deepModel = useGlossStore((s) => s.config?.resolved.deep?.model);
  // Quick questions are about what was just said or shown; typed ones are not.
  const started = useGlossStore(meetingStarted);
  const notYet = t("会议开始后可用", "Available once the meeting starts");
  // In a narrow column fewer questions fit; the ones that don't move under "More".
  const quickRow = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(SHOWN);
  const [rowWidth, setRowWidth] = useState(0);
  useEffect(() => {
    const row = quickRow.current;
    if (!row) return;
    const observer = new ResizeObserver(() => {
      setRowWidth(row.clientWidth);
      setShown(SHOWN);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const row = quickRow.current;
    if (row && row.scrollWidth > row.clientWidth + 1 && shown > 1) setShown(shown - 1);
  }, [shown, rowWidth, lang]);
  const pinned = pinnedId ? screens.find((s) => s.id === pinnedId) : undefined;
  const target = pinned ?? currentScreen(screens.filter((s) => s.status === "ready"));

  useEffect(() => {
    const entry = {
      floating,
      focus: () => {
        if (floating) return inputRef.current?.focus();
        // The answers may be behind the screens list or folded away; bring
        // them forward first, then focus once the pane is interactive again.
        showAnswers();
        requestAnimationFrame(() => inputRef.current?.focus());
      },
    };
    boxes.add(entry);
    return () => void boxes.delete(entry);
  }, [floating]);
  // Grow with the text, up to about five lines.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    // Not laid out (a folded sheet): one row until it is shown.
    if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  function send(question = text, overrides: Partial<Quick> = {}) {
    if (!question.trim()) return;
    ask({
      question,
      mode: overrides.mode ?? mode,
      deep,
      attach: !!target && (overrides.attach ?? attach),
      asker: "typed",
      screenId: target?.id,
      web: !!search && web,
    });
    if (question === text) setText("");
    setWeb(false);
  }

  return (
    <div className={cn("shrink-0 border-t border-line", floating ? "p-2" : "px-3 pt-2.5 pb-3 md:px-4")}>
      {!floating && (
        <div ref={quickRow} className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
          {QUICK.slice(0, shown).map((q) => (
            <button
              key={q.id}
              type="button"
              aria-disabled={!started}
              title={started ? undefined : notYet}
              onClick={() => started && send(q.question(), q)}
              className={cn(chip, started ? chipOn : "cursor-not-allowed text-faint")}
            >
              {q.label()}
            </button>
          ))}
          {/* The rest are one more click away. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={!started}>
              <button
                type="button"
                aria-label={t("更多快捷问题", "More quick questions")}
                aria-disabled={!started}
                title={started ? undefined : notYet}
                className={cn(chip, "inline-flex items-center gap-1", started ? chipOn : "cursor-not-allowed text-faint")}
              >
                {t("更多", "More")}
                <ChevronDown className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {QUICK.slice(shown).map((q) => (
                <DropdownMenuItem key={q.id} onSelect={() => send(q.question(), q)}>
                  {q.label()}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      <div className="rounded-[18px] bg-surface p-1.5 shadow-[0_0_0_1px_var(--line-strong),0_1px_2px_var(--shadow-soft)] transition-shadow duration-200 focus-within:shadow-focus">
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          aria-label={t("向 Gloss 提问", "Ask Gloss")}
          placeholder={
            mode === "reply"
              ? t("想怎么回答？例如：他们问的预算能不能谈？", "What do you want to say? e.g. Is their budget negotiable?")
              : t("哪里没跟上？例如：这张表的结论是什么？", "What did you miss? e.g. What does this table conclude?")
          }
          className="block max-h-33 w-full resize-none bg-transparent px-2.5 py-1.5 text-[15px] leading-6 text-fg outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-1 pt-0.5">
          <Segmented
            size="sm"
            label={t("回答方式", "Answer mode")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "reply", label: floating ? t("回答", "Reply") : t("帮我回答", "Reply"), title: t("要点 + 一段可以直接说出口的回复", "Key points and a reply you can say") },
              { value: "explain", label: floating ? t("理解", "Follow") : t("帮我理解", "Explain"), title: t("用你的语言解释发生了什么", "Explains what is going on, in your language") },
            ]}
          />
          <button
            type="button"
            aria-pressed={deep}
            title={t(
              `深度：用 ${deepModel ?? "深度模型"} 先想再答，更慢但更周全`,
              `Deep: ${deepModel ?? "the deep model"} thinks first; slower, more thorough`,
            )}
            onClick={() => setDeep(!deep)}
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition-colors duration-200",
              deep ? "bg-fg text-bg" : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            {floating ? t("深", "Deep") : t("深度", "Deep")}
          </button>
          {search && (
            <button
              type="button"
              aria-pressed={web}
              data-web-toggle
              title={t(
                `联网：这个问题先用 ${search.name} 搜一次，只发一句搜索词；结果和来源附在回答里`,
                `Web: search ${search.name} once for this question, sending only a short query; results and sources come with the answer`,
              )}
              onClick={() => setWeb(!web)}
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition-colors duration-200",
                web ? "bg-fg text-bg" : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              <Globe className="size-3 shrink-0" />
              {floating ? t("网", "Web") : t("联网", "Web")}
            </button>
          )}
          {target && (
            <span
              className={cn(
                "inline-flex h-8 min-w-0 items-center rounded-full text-[13px] font-medium transition-colors duration-200",
                attach ? "bg-screen/12 text-screen" : "text-muted hover:bg-surface-2",
              )}
            >
              <button
                type="button"
                aria-pressed={attach}
                title={attach ? t("会把这页截图一起发给模型", "The screenshot is sent with the question") : t("只用画面的文字摘要，不发截图", "Only the screen summary is used, no screenshot")}
                onClick={() => setAttach(!attach)}
                className="inline-flex h-8 min-w-0 items-center gap-1 px-2.5"
              >
                <Image className="size-3 shrink-0" />
                <span className="truncate">{t(`画面 ${target.n}`, `Screen ${target.n}`)}</span>
              </button>
              {pinned && (
                <button
                  type="button"
                  aria-label={t("改回最新画面", "Back to the latest screen")}
                  title={t("改回最新画面", "Back to the latest screen")}
                  onClick={() => useGlossStore.setState({ pinnedScreenId: null })}
                  className="-ml-1 inline-flex h-8 items-center pr-2"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          )}
          <Button
            size="icon-xs"
            variant="brand"
            className="ml-auto size-9 rounded-full [&_svg]:size-4"
            aria-label={t("发送", "Send")}
            title={t("发送（Enter）", "Send (Enter)")}
            disabled={!text.trim()}
            onClick={() => send()}
          >
            <ArrowUp strokeWidth={2.5} />
          </Button>
        </div>
      </div>
    </div>
  );
}
