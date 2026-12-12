import { useRef, useState } from "react";
import {
  Camera,
  ChevronRight,
  Crop,
  Ellipsis,
  ImagePlus,
  Images,
  MessageCircleQuestion,
  MonitorPlay,
  MonitorX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/segmented";
import { ImageViewer, RouteTag, askAboutScreen, useThumb } from "./screen-panel";
import { ScreenReadingControls } from "./screen-reading-controls";
import { useAppearance } from "@/lib/appearance";
import { THREE_COLUMN_MIN } from "@/lib/columns.mjs";
import { useWindowWidth } from "@/hooks/use-shortcuts";
import { useScreenControls } from "./session-fields";
import { useActions } from "@/hooks/meeting-context";
import { useMediaQuery } from "@/hooks/use-shortcuts";
import { useTr } from "@/lib/i18n";
import { currentScreen, describedScreen, showScreens, useGlossStore, type ScreenCard } from "@/lib/store";
import { cn } from "@/lib/utils";

/** What a screen says: its points, a way to ask about it, and the text read on this computer. */
export function ScreenFacts({ card, className }: { card: ScreenCard; className?: string }) {
  const { tr: t } = useTr();
  return (
    <div className={cn("grid gap-2", className)}>
      {card.points.length > 0 && (
        <ul className="grid gap-1 text-[15px] leading-relaxed text-fg/90">
          {card.points.map((p, i) => (
            <li key={i} className="flex gap-2">
              <span className="mt-[10px] size-1 shrink-0 rounded-full bg-screen/70" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      )}
      {card.status === "ready" && (
        <div>
          <Button
            size="xs"
            variant="ghost"
            className="-ml-2 text-brand hover:bg-brand/10 hover:text-brand"
            onClick={() => askAboutScreen(card.id)}
          >
            <MessageCircleQuestion />
            {t("就这页提问", "Ask about this")}
          </Button>
        </div>
      )}
      {card.ocr && (
        <details className="text-[13px] text-faint">
          <summary className="flex h-8 cursor-pointer items-center hover:text-muted">
            {t("本机识别出的文字", "Text read on this computer")}
          </summary>
          <p className="max-h-40 overflow-y-auto rounded-md bg-surface-2 px-2.5 py-2 font-mono text-[12px] leading-5 whitespace-pre-wrap text-muted">
            {card.ocr}
          </p>
        </details>
      )}
    </div>
  );
}

/**
 * "This page": the screen being shown right now, pinned above the transcript
 * while a screen is shared or once there are screens. Folded, one row; its
 * points open below it.
 */
export function PageStrip() {
  const { startScreen, stopScreen, captureScreen, addScreenImage } = useActions();
  const { tr: t } = useTr();
  const screens = useGlossStore((s) => s.screens);
  const showScreen = useScreenControls();
  const state = useGlossStore((s) => s.screenState);
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<ScreenCard | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const total = screens.filter((s) => s.status !== "skipped").length;
  const latest = currentScreen(screens);
  const shown = latest ? describedScreen(screens, latest) : undefined;
  const thumb = useThumb(shown);
  const sharing = state !== "off";
  // A live phone call keeps one row for the slide. Its details are a tap
  // away and return to the full view when listening is paused.
  const sheetOpen = useGlossStore((s) => s.answersOpen);
  const listening = useGlossStore((s) => s.listening);
  const narrow = !useMediaQuery("(min-width: 860px)");
  const slim = narrow && (sheetOpen || (listening && !open));
  const showColumn = useAppearance(s => s.screensColumnHidden);
  const wide = useWindowWidth() >= THREE_COLUMN_MIN;
  if (!sharing && !total) return null;

  const pending = latest?.status === "pending";
  const points = shown?.points.length ?? 0;
  // A screen without points still has more to show: its whole summary, the text read off it.
  const expandable = points > 0 || !!shown?.summary || !!shown?.ocr;
  return (
    <section
      data-page-strip
      aria-label={t("这一页", "This page")}
      data-slim={slim || undefined}
      className="@container shrink-0 overflow-hidden border-b border-line bg-bg/60 px-4 py-2 [scrollbar-gutter:stable] md:px-8"
    >
      {/* Narrow: a smaller picture, and the buttons go to a row of their own rather than squeezing the title. */}
      <div className={cn("mx-auto flex w-full max-w-[836px] items-center gap-x-3 gap-y-1", slim ? "flex-nowrap" : "flex-wrap")}>
        {shown ? (
          <button
            type="button"
            onClick={() => setViewing(shown)}
            aria-label={t(`查看画面 ${shown.n} 大图`, `View screen ${shown.n} larger`)}
            className={cn(
              "relative shrink-0 overflow-hidden rounded-md bg-surface-2 shadow-[0_0_0_1px_var(--line)]",
              slim ? "h-8 w-14" : "h-[45px] w-20 @md:h-[63px] @md:w-28",
            )}
          >
            {thumb && <img src={thumb} alt="" className="size-full object-cover" />}
            {pending && <span className="skeleton absolute inset-0 opacity-50" />}
          </button>
        ) : (
          <span
            className={cn(
              "flex shrink-0 items-center justify-center rounded-md bg-surface-2 text-screen shadow-[0_0_0_1px_var(--line)]",
              slim ? "h-8 w-14" : "h-[45px] w-20 @md:h-[63px] @md:w-28",
            )}
          >
            <MonitorPlay className="size-5" />
          </span>
        )}
        <div className={cn("min-w-0 flex-1", !slim && "basis-[160px]")}>
          {shown && latest ? (
            <>
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[12px] text-faint">
                <span
                  className={cn("min-w-0 text-[15px] leading-snug text-fg", slim ? "line-clamp-1" : !open && "line-clamp-2")}
                  // Folded to a line or two, the whole title is still there on hover.
                  title={shown.title && !open ? t(`画面 ${latest.n} · ${shown.title}`, `Screen ${latest.n} · ${shown.title}`) : undefined}
                >
                  <span className="font-semibold text-screen">{t(`画面 ${latest.n}`, `Screen ${latest.n}`)}</span>
                  {shown.title && <span className="font-semibold"> · {shown.title}</span>}
                </span>
                <span className={cn("shrink-0", !open && "hidden @xl:inline")}>
                  <RouteTag card={shown} />
                </span>
              </p>
              {slim ? null : shown.summary ? (
                <p className={cn("mt-0.5 text-[13px] leading-[1.45] text-muted", !open && "line-clamp-2")}>{shown.summary}</p>
              ) : (
                pending && <p className="shimmer-text mt-0.5 text-[13px]">{t("正在读这一页", "Reading this screen")}</p>
              )}
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-[15px] font-semibold text-fg">
                <span className="live-dot size-1.5 rounded-full bg-screen" />
                {t("正在共享，等画面停稳", "Sharing; waiting for the screen to settle")}
              </p>
              <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">
                {t("画面换了内容并停稳约一秒后会自动读。", "A screen is read once it changes and holds still for about a second.")}
              </p>
            </>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {expandable && !(narrow && sheetOpen) && (
            <Button size="sm" variant="ghost" className="px-2" aria-expanded={open}
              aria-label={slim ? t("展开这一页", "Expand this page") : undefined}
              data-action="expand-page" onClick={() => setOpen(!open)}>
              <ChevronRight className={cn("transition-transform duration-300", open && "rotate-90")} />
              {!slim && (points > 0 ? t(`要点 ${points}`, `${points} key point${points > 1 ? "s" : ""}`) : t("展开", "More"))}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            aria-label={t(`全部画面 ${total}`, `All screens (${total})`)}
            onClick={() => showScreens()}
          >
            <Images />
            {!slim && <span>{t("画面", "Screens")}</span>}
            <span className="text-faint tabular-nums">{total}</span>
          </Button>
          {showScreen && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("画面操作", "Screen actions")}>
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={state !== "on"} onSelect={() => void captureScreen()}>
                <Camera />
                {t("立即识别", "Read it now")}
                <Kbd className="ml-auto">S</Kbd>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={state !== "on"} onSelect={() => useGlossStore.setState({ cropOpen: true })}>
                <Crop />
                {t("只读这一块", "Read only this part")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => file.current?.click()}>
                <ImagePlus />
                {t("添加截图", "Add a screenshot")}
              </DropdownMenuItem>
              {sharing ? (
                <DropdownMenuItem onSelect={stopScreen}>
                  <MonitorX />
                  {t("停止共享", "Stop sharing")}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => void startScreen()}>
                  <MonitorPlay />
                  {t("共享画面", "Share screen")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </div>
      {shown && (
        <div className="disclosure mx-auto w-full max-w-[836px]" data-open={open && expandable && !slim}
          inert={!open || !expandable || slim}>
          <div>
            <ScreenFacts card={shown} className="max-h-[calc(40vh/var(--ui-zoom,1))] overflow-y-auto pt-2 pb-1 @md:pl-[124px]" />
          </div>
        </div>
      )}
      {state === "on" && <div className="mx-auto max-w-[836px]"><ScreenReadingControls />
        {wide && showColumn && <Button variant="ghost" size="sm" onClick={() => useAppearance.getState().set({ screensColumn: true })}>
          {t("展开画面栏", "Expand screens column")}</Button>}
      </div>}
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          for (const image of [...(e.target.files ?? [])]) void addScreenImage(image);
          e.target.value = "";
        }}
      />
      <ImageViewer card={viewing} onClose={() => setViewing(null)} />
    </section>
  );
}
