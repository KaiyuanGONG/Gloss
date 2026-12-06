import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { QUICK_SHOWN, quickQuestions, type QuickQuestion } from "@/lib/quick-questions.mjs";
import { normalizeScene, sceneDefaults } from "@/lib/scenes.mjs";
import { availableSearch } from "@/lib/search-client";
import { currentScreen, meetingStarted, showAnswers, useGlossStore, type AnswerMode } from "@/lib/store";
import { cn } from "@/lib/utils";
import { cameraFirst } from "./session-fields";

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
const toQuick = (q: QuickQuestion): Quick => ({
  id: q.id,
  label: () => tr(...q.label),
  question: () => tr(...q.question),
  mode: q.mode,
  attach: q.attach,
});
/**
 * The quick questions of a session mode (src/lib/quick-questions.mjs). One
 * tap during a meeting beats typing a prompt; each is asked in its own way
 * ("How do I answer this?" in a lecture drafts a reply).
 */
export const quickFor = (scene?: string): Quick[] => quickQuestions(scene).map(toQuick);
/** The general set, for the shortcut that asks "What should I say?". */
export const QUICK: Quick[] = quickFor("general");
/** The quick questions of the mode in use. */
export function useQuick() {
  const scene = useGlossStore((s) => normalizeScene(s.config?.scene));
  return useMemo(() => quickFor(scene), [scene]);
}

/** How many quick questions are shown at most; the others are under "More". */
const SHOWN = QUICK_SHOWN;
const chip =
  "h-8 shrink-0 rounded-full bg-surface dark:bg-white/[0.04] px-3 text-[13px] shadow-[0_0_0_1px_var(--line)] transition-[box-shadow,color,scale] duration-150 pointer-coarse:h-9";
// The toggles under the question: a touch is less exact than a pointer.
const toggle = "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition-colors duration-200 pointer-coarse:h-9";
const chipOn = "text-fg/80 hover:text-fg hover:shadow-[0_0_0_1px_var(--line-strong)] active:scale-[0.97]";

export function AskBox({ floating = false }: { floating?: boolean }) {
  const { ask } = useActions();
  const { lang, tr: t } = useTr();
  const [text, setText] = useState("");
  // The pre-meeting choice sets the starting tab. Change tabs here for any question.
  const scene = useGlossStore((s) => s.config?.scene);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId);
  const defaultMode = useGlossStore((s) => s.config?.askMode ?? sceneDefaults(s.config?.scene).askMode);
  const [mode, setMode] = useState<AnswerMode>(defaultMode);
  useEffect(() => setMode(defaultMode), [activePresetId, defaultMode, scene]);
  const quick = useQuick();
  const [deep, setDeep] = useState(false);
  const config = useGlossStore((s) => s.config);
  const search = availableSearch(config);
  const invite = config?.providers.find((p) => p.id === config.inviteService);
  const searchRoute = search && [search.kind, search.provider, search.baseUrl, invite?.id, invite?.inviteExpiresAt, invite?.invite?.profile, invite?.key].join("|");
  const [webChoice, setWebChoice] = useState<{ route: string; on: boolean } | null>(null);
  const web = webChoice && webChoice.route === searchRoute ? webChoice.on : search?.kind === "trial";
  useEffect(() => setWebChoice(null), [searchRoute]);
  const [screenChoice, setScreenChoice] = useState<"auto" | "image" | "text" | "off">("auto");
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
  // Another mode has other questions: measure them afresh.
  useLayoutEffect(() => setShown(SHOWN), [quick]);
  useLayoutEffect(() => {
    const row = quickRow.current;
    if (row && row.scrollWidth > row.clientWidth + 1 && shown > 1) setShown(shown - 1);
  }, [shown, rowWidth, lang, quick]);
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
      attach: screenChoice !== "text" && screenChoice !== "off",
      asker: "typed",
      screenId: screenChoice !== "off" && (pinned || overrides.attach || screenChoice !== "auto") ? target?.id : undefined,
      excludeScreen: screenChoice === "off",
      web: !!search && web,
    });
    if (question === text) setText("");
    setScreenChoice("auto");
    setWebChoice(null);
  }

  return (
    <div className={cn("shrink-0 border-t border-line", floating ? "p-2" : "px-3 pt-2.5 pb-3 md:px-4")}>
      {!floating && (
        <div ref={quickRow} className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
          {quick.slice(0, shown).map((q) => (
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
              {quick.slice(shown).map((q) => (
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
          // The phone keyboard's return key reads Send, as Enter sends here.
          enterKeyHint="send"
          placeholder={
            // A phone: shorter, to fit on one line, and no "/" (a keyboard shortcut).
            cameraFirst
              ? mode === "reply"
                ? t("对方的问题，或你想表达的意思…", "Their question, or what to say…")
                : t("问没听懂的概念、公式或某页课件…", "Ask about a term, formula or slide…")
              : mode === "reply"
                ? t("输入对方问的问题，或你想表达的意思…（/ 聚焦）", "Type their question, or what you want to say… (/ to focus)")
                : t("问没听懂的概念、公式、某页 PPT 或刚才那段话…（/ 聚焦）", "Ask about a concept, formula, slide, or what was just said… (/ to focus)")
          }
          // 16px on touch screens: iOS zooms the page into smaller text fields.
          className="block max-h-33 w-full resize-none bg-transparent px-2.5 py-1.5 text-[15px] leading-6 text-fg outline-none placeholder:text-faint pointer-coarse:text-[16px]"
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
            className={cn(toggle, deep ? "bg-fg text-bg" : "text-muted hover:bg-surface-2 hover:text-fg")}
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
              onClick={() => searchRoute && setWebChoice({ route: searchRoute, on: !web })}
              className={cn(toggle, web ? "bg-fg text-bg" : "text-muted hover:bg-surface-2 hover:text-fg")}
            >
              <Globe className="size-3 shrink-0" />
              {floating ? t("网", "Web") : t("联网", "Web")}
            </button>
          )}
          {target && (
            <span
              className={cn(
                "inline-flex h-8 min-w-0 items-center rounded-full text-[13px] font-medium transition-colors duration-200",
                pinned || screenChoice === "image" || screenChoice === "text" ? "bg-screen/12 text-screen" : "text-muted hover:bg-surface-2",
              )}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t("选择提问使用的画面", "Choose screen context")}
                    className="inline-flex h-8 min-w-0 items-center gap-1 px-2">
                    <Image className="size-3 shrink-0" />
                    <span className="truncate">{screenChoice === "off" ? t("仅对话", "Speech only")
                      : screenChoice === "auto" && !pinned ? t("自动", "Auto") : t(`画面 ${target.n}`, `Screen ${target.n}`)}</span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" side="top">
                  <DropdownMenuItem onSelect={() => { useGlossStore.setState({ pinnedScreenId: null }); setScreenChoice("auto"); }}>{t("问到画面时自动使用", "Use a screen for visual questions")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setScreenChoice("image")}>{t(`附画面 ${target.n} 的截图`, `Attach screenshot ${target.n}`)}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setScreenChoice("text")}>{t("只附画面文字", "Attach screen text only")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setScreenChoice("off")}>{t("仅用对话", "Use speech only")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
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
            className="ml-auto size-9 rounded-full [&_svg]:size-4 pointer-coarse:size-10"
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
