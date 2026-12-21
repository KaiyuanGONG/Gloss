import { memo, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  ImagePlus,
  MessageCircleQuestion,
  MonitorPlay,
  MonitorX,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "./icon-button";
import { ScreenReadingControls } from "./screen-reading-controls";
import { focusAskBox } from "./ask-box";
import { useScreenControls } from "./session-fields";
import { useActions } from "@/hooks/meeting-context";
import { useFresh } from "@/hooks/use-fresh";
import { formatCost } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { isMacDesktop } from "@/lib/platform";
import { describedScreen, useGlossStore, type ScreenCard } from "@/lib/store";
import { cn, formatClock } from "@/lib/utils";

/** Screenshot URL: the local copy until the server has stored it. */
export function useThumb(card: ScreenCard | undefined) {
  const local = useGlossStore((s) => (card ? s.thumbs[card.id] : undefined));
  if (!card) return undefined;
  return local ?? `/api/screens/${card.id}-thumb.jpg`;
}

/** Ask about a specific screen from the question box. */
export function askAboutScreen(id: string) {
  useGlossStore.setState({ pinnedScreenId: id });
  focusAskBox();
}

function LivePreview({ stream }: { stream: MediaStream }) {
  const { tr: t } = useTr();
  const ref = useRef<HTMLVideoElement>(null);
  const crop = useGlossStore((s) => s.crop);
  const settings = stream.getVideoTracks()[0]?.getSettings();
  const ratio = settings?.width && settings?.height ? settings.width / settings.height : 16 / 9;
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <div className="relative w-full overflow-hidden rounded-xl bg-black shadow-elev-1" style={{ aspectRatio: ratio }}>
      <video ref={ref} autoPlay muted playsInline className="size-full object-contain" />
      {crop && (
        <div
          className="pointer-events-none absolute rounded-sm shadow-[0_0_0_2px_var(--brand),0_0_0_9999px_rgb(0_0_0/0.45)]"
          style={{
            left: `${crop.x * 100}%`,
            top: `${crop.y * 100}%`,
            width: `${crop.w * 100}%`,
            height: `${crop.h * 100}%`,
          }}
        />
      )}
      <span className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-0.5 text-[12px] font-medium text-white backdrop-blur">
        <span className="live-dot size-1.5 rounded-full bg-[#ff453a]" />
        {t("正在共享", "Sharing")}
      </span>
    </div>
  );
}

/** What left this computer to read the screen: privacy, said plainly. */
export function RouteTag({ card }: { card: ScreenCard }) {
  const { tr: t } = useTr();
  if (!card.route) return null;
  const reason = card.routeReason ? ` (${card.routeReason})` : "";
  const label =
    card.route === "text" ? t("只发了文字", "Text only") : card.route === "local" ? t("仅本机", "On device") : t("发了截图", "Screenshot sent");
  const title =
    card.route === "text"
      ? t(`在本机识字后只发送文字${reason}`, `Read on this computer; only the text was sent${reason}`)
      : card.route === "local"
        ? t("只在本机识别，没有发送任何内容", "Read on this computer; nothing was sent")
        : t(`发送了截图${reason}`, `The screenshot was sent${reason}`);
  return (
    <span title={title} className={cn("shrink-0", card.route === "image" ? "text-faint" : "text-live")}>
      {label}
    </span>
  );
}

/** Every screen of the meeting; `onClose` when it is a drawer over the answers. */
export function ScreenPanel({ onClose }: { onClose?: () => void }) {
  const { startScreen, stopScreen, addScreenImage } = useActions();
  const { tr: t } = useTr();
  const screens = useGlossStore((s) => s.screens);
  const state = useGlossStore((s) => s.screenState);
  const showScreen = useScreenControls();
  const stream = useGlossStore((s) => s.screenStream);
  const focusId = useGlossStore((s) => s.focusScreenId);
  const [preview, setPreview] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [viewing, setViewing] = useState<ScreenCard | null>(null);
  const fresh = useFresh();

  const visible = screens.filter((s) => s.status !== "skipped");
  const skipped = screens.length - visible.length;
  const newestFirst = [...visible].reverse();
  const latestId = newestFirst.find((s) => s.status === "ready")?.id;

  useEffect(() => {
    if (!focusId) return;
    const el = document.getElementById(`screen-${focusId}`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    const timer = setTimeout(() => useGlossStore.setState({ focusScreenId: null }), 1600);
    return () => clearTimeout(timer);
  }, [focusId]);

  return (
    <section
      aria-label={t("屏幕画面", "Screens")}
      className="relative flex h-full min-h-0 flex-col bg-bg"
      onDragOver={(e) => {
        if (!showScreen || ![...e.dataTransfer.items].some((i) => i.type.startsWith("image/"))) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (!showScreen) return;
        for (const file of [...e.dataTransfer.files])
          if (file.type.startsWith("image/")) void addScreenImage(file);
      }}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 px-3 md:px-4">
        <h2 className="text-[15px] font-semibold">{t("全部画面", "All screens")}</h2>
        {visible.length > 0 && <span className="text-[13px] tabular-nums text-muted">{visible.length}</span>}
        <span className={cn("inline-flex items-center gap-1.5 text-[13px]", state === "on" ? "text-screen" : "text-faint")}>
          {state === "on" && <span className="live-dot size-1.5 rounded-full bg-screen" />}
          {state === "on" ? t("识别中", "Watching") : state === "starting" ? t("连接中", "Connecting") : t("未共享", "Not sharing")}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          {showScreen && state === "off" && (
            <IconButton label={t("共享屏幕并开始识别", "Share a screen and start watching")} onClick={() => void startScreen()}>
              <MonitorPlay />
            </IconButton>
          )}
          {state === "on" && (
            <>
              <IconButton label={t("停止识别屏幕", "Stop watching the screen")} onClick={stopScreen}>
                <MonitorX />
              </IconButton>
            </>
          )}
          {showScreen && <label className="inline-flex">
            <input
              type="file"
              accept="image/*"
              multiple
              className="peer sr-only"
              onChange={(e) => {
                for (const file of [...(e.target.files ?? [])]) void addScreenImage(file);
                e.target.value = "";
              }}
            />
            <span
              title={isMacDesktop
                ? t("添加截图（也可以 ⌘V 粘贴或拖进来）", "Add a screenshot, paste with ⌘V or drop one here")
                : t("添加截图（也可以 Ctrl+V 粘贴或拖进来）", "Add a screenshot (or paste with Ctrl+V, or drop one here)")}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors peer-focus-visible:shadow-focus hover:bg-surface-2 hover:text-fg [&_svg]:size-4"
            >
              <ImagePlus />
              <span className="sr-only">{t("添加截图", "Add a screenshot")}</span>
            </span>
          </label>}
          {onClose && (
            <IconButton label={t("关闭", "Close")} shortcut="Esc" onClick={onClose}>
              <X />
            </IconButton>
          )}
        </div>
      </header>
      {state === "on" && <ScreenReadingControls />}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 md:px-4">
        {stream && (
          <div className="mb-3">
            <button
              type="button"
              className="mb-0.5 inline-flex h-8 items-center gap-1 rounded-md px-1 text-[13px] text-faint transition-colors hover:text-muted"
              onClick={() => setPreview(!preview)}
              aria-expanded={preview}
            >
              <ChevronRight className={cn("size-3 transition-transform duration-300", preview && "rotate-90")} />
              {t("实时预览", "Live preview")}
            </button>
            <div className="disclosure" data-open={preview}>
              <div>
                <LivePreview stream={stream} />
              </div>
            </div>
          </div>
        )}
        {newestFirst.length === 0 ? (
          showScreen
            ? <EmptyScreens sharing={state !== "off"} onStart={() => void startScreen()} />
            : <p className="px-1 py-4 text-[15px] text-muted">{t("线下会议只听麦克风。", "In-person meetings use only the microphone.")}</p>
        ) : (
          <ol className="flex flex-col gap-2.5">
            {newestFirst.map((card) => (
              <ScreenItem
                key={card.id}
                card={card}
                latest={card.id === latestId}
                focused={card.id === focusId}
                fresh={fresh(card.at)}
                onView={setViewing}
              />
            ))}
          </ol>
        )}
        {skipped > 0 && (
          <p className="mt-3 text-center text-[13px] text-faint">
            {t(
              `跳过了 ${skipped} 个没有内容的画面（桌面、空白页或 Gloss 自己）`,
              `Skipped ${skipped} screen${skipped > 1 ? "s" : ""} with nothing to read (desktop, blank page or Gloss itself)`,
            )}
          </p>
        )}
      </div>
      {dragging && (
        <div className="enter-pop pointer-events-none absolute inset-2 flex items-center justify-center rounded-2xl border-2 border-dashed border-brand/60 bg-brand/8 text-[15px] font-medium text-brand">
          {t("松手即可识别这张截图", "Drop to read this screenshot")}
        </div>
      )}
      <ImageViewer card={viewing} onClose={() => setViewing(null)} />
    </section>
  );
}

function EmptyScreens({ sharing, onStart }: { sharing: boolean; onStart: () => void }) {
  const { tr: t } = useTr();
  return (
    <div className="grid justify-items-start gap-2 px-1 py-4">
      <p className="text-[15px] font-semibold tracking-[-0.01em]">
        {sharing ? t("等待画面", "Waiting for a screen") : t("还没有画面", "No screens yet")}
      </p>
      <p className="max-w-sm text-[15px] leading-relaxed text-muted">
        {sharing
          ? t("画面变化并停稳约一秒后会自动识别。想马上读，按相机按钮或 S。", "A screen is read once it changes and holds still for about a second. To read it now, press the camera button or S.")
          : t("共享会议画面后，每页幻灯片、表格或文档会被读出来，回答问题时一起参考。", "Share the meeting window and every slide, table or document is read and used when answering.")}
      </p>
      {!sharing && (
        <Button variant="secondary" size="sm" className="mt-1" onClick={onStart}>
          <MonitorPlay />
          {t("共享屏幕", "Share a screen")}
        </Button>
      )}
      <p className="mt-1 text-[13px] leading-6 text-faint">
        {isMacDesktop
          ? t("也可以按 ⌘V 粘贴截图，或把图片拖到这里。", "You can also paste a screenshot with ⌘V or drop an image here.")
          : t("也可以按 Ctrl+V 粘贴截图，或把图片拖到这里。", "You can also paste a screenshot with Ctrl+V or drop an image here.")}
      </p>
    </div>
  );
}

const ScreenItem = memo(function ScreenItem({
  card,
  latest,
  focused,
  fresh,
  onView,
}: {
  card: ScreenCard;
  latest: boolean;
  focused: boolean;
  fresh: boolean;
  onView: (card: ScreenCard) => void;
}) {
  const { retryScreen, canRetryScreen } = useActions();
  const { tr: t } = useTr();
  const screens = useGlossStore((s) => s.screens);
  const shown = describedScreen(screens, card);
  const thumb = useThumb(shown);
  const [open, setOpen] = useState(latest);
  useEffect(() => setOpen(latest), [latest]);

  if (card.repeatOf)
    return (
      <li id={`screen-${card.id}`} className={cn(fresh && "arrive")}>
        <button
          type="button"
          onClick={() => useGlossStore.setState({ focusScreenId: shown.id })}
          className={cn(
            "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-muted transition-colors hover:bg-surface-2",
            focused && "bg-screen/10",
          )}
        >
          <Undo2 className="size-3.5 shrink-0 text-screen" />
          <span className="truncate" title={shown.title}>
            {t(`回到画面 ${shown.n}「${shown.title}」`, `Back to screen ${shown.n}, "${shown.title}"`)}
          </span>
          <time className="ml-auto shrink-0 font-mono text-[12px] text-faint">{formatClock(card.at)}</time>
        </button>
      </li>
    );

  const pending = card.status === "pending";
  const big = latest || pending;
  const label = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] whitespace-nowrap text-faint">
      <span className="font-semibold text-screen">{t(`画面 ${card.n}`, `Screen ${card.n}`)}</span>
      <time className="font-mono tabular-nums">{formatClock(card.at).slice(0, 5)}</time>
      {big && card.source !== "screen" && <span>· {card.source === "demo" ? t("演示", "Demo") : t("截图", "Screenshot")}</span>}
      {latest && <span className="text-screen">· {t("当前", "Current")}</span>}
      <span className="ml-auto" />
      <RouteTag card={card} />
    </span>
  );
  const thumbButton = (
    <button
      type="button"
      onClick={() => onView(card)}
      className={cn(
        "group relative aspect-video shrink-0 overflow-hidden bg-surface-2",
        big ? "w-full" : "w-24 self-start rounded-md shadow-[0_0_0_1px_var(--line)]",
      )}
      aria-label={t(`查看画面 ${card.n} 大图`, `View screen ${card.n} larger`)}
    >
      {thumb && (
        <img
          src={thumb}
          alt=""
          loading="lazy"
          className="size-full object-cover transition-transform duration-500 ease-[var(--ease-out)] group-hover:scale-[1.03]"
        />
      )}
      {pending && <span className="skeleton absolute inset-0 opacity-50" />}
    </button>
  );
  return (
    <li
      id={`screen-${card.id}`}
      className={cn(
        "overflow-hidden rounded-2xl bg-surface shadow-elev-1 transition-shadow duration-300",
        fresh && "arrive",
        focused && "shadow-[0_0_0_2px_var(--screen)]",
      )}
    >
      <div className={cn(big ? "grid" : "flex gap-3 p-2.5")}>
        {thumbButton}
        <div className={cn("min-w-0", big ? "px-3.5 pt-2.5" : "flex-1")}>
          {label}
          {card.title ? (
            <h3 className="mt-0.5 text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words">
              {card.title}
            </h3>
          ) : pending ? (
            <div className="mt-1.5 space-y-1.5">
              <div className="skeleton h-3.5 w-3/4 rounded" />
              <div className="skeleton h-3 w-1/2 rounded" />
            </div>
          ) : null}
          {card.summary && (
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              {card.summary}
            </p>
          )}
          {pending && !card.title && <p className="shimmer-text mt-1.5 text-[13px]">{t("正在读这一页", "Reading this screen")}</p>}
        </div>
      </div>
      <div className={cn(big ? "px-3.5 pb-3" : "px-2.5 pb-2.5")}>
        {card.points.length > 0 && (
          <div className="mt-1.5">
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-[13px] text-faint transition-colors hover:text-muted"
            >
              <ChevronRight className={cn("size-3 transition-transform duration-300", open && "rotate-90")} />
              {t(`要点 ${card.points.length}`, `${card.points.length} key point${card.points.length > 1 ? "s" : ""}`)}
            </button>
            <div className="disclosure" data-open={open}>
              <div>
                <ul className="mt-1 grid gap-1 pl-1 text-[15px] leading-relaxed text-fg/90">
                  {card.points.map((p, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="mt-[9px] size-1 shrink-0 rounded-full bg-screen/70" />
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
        {card.ocr && (
          <details className="text-[13px] text-faint">
            <summary className="flex h-8 cursor-pointer items-center hover:text-muted">{t("本机识别出的文字", "Text read on this computer")}</summary>
            <p className="mt-1 max-h-40 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5 font-mono leading-5 whitespace-pre-wrap text-muted">
              {card.ocr}
            </p>
          </details>
        )}
        {card.status === "error" && (
          <div className="mt-2 flex items-center gap-2">
            <p className="min-w-0 flex-1 text-[13px] text-danger">{card.error}</p>
            {canRetryScreen(card.id) && (
              <Button size="xs" variant="ghost" onClick={() => retryScreen(card.id)}>
                <RotateCcw />
                {t("重试", "Retry")}
              </Button>
            )}
          </div>
        )}
        {card.status === "ready" && (
          <div className="mt-1.5 flex items-center gap-1">
            <Button size="xs" variant="ghost" className="-ml-2 text-brand hover:bg-brand/10 hover:text-brand" onClick={() => askAboutScreen(card.id)}>
              <MessageCircleQuestion />
              {t("就这页提问", "Ask about this")}
            </Button>
            <span className="ml-auto truncate font-mono text-[12px] text-faint" title={card.model}>
              {card.totalMs !== undefined && `${(card.totalMs / 1000).toFixed(1)}s`}
              {card.usage?.cost ? ` · ${formatCost(card.usage.cost)}` : ""}
            </span>
          </div>
        )}
      </div>
    </li>
  );
});

export function ImageViewer({ card, onClose }: { card: ScreenCard | null; onClose: () => void }) {
  const { tr: t } = useTr();
  const local = useGlossStore((s) => (card ? s.thumbs[card.id] : undefined));
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [card]);
  const src = card ? (failed && local ? local : `/api/screens/${card.id}.jpg`) : "";
  return (
    <Dialog open={!!card} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {card?.n ? t(`画面 ${card.n} · `, `Screen ${card.n} · `) : ""}
            {card?.title || t("画面", "Screen")}
          </DialogTitle>
          <DialogDescription>
            {card ? formatClock(card.at) : ""} {card?.summary}
          </DialogDescription>
        </DialogHeader>
        {card && (
          <img
            src={src}
            alt={card.title}
            onError={() => setFailed(true)}
            className="max-h-[calc(70dvh/var(--ui-zoom,1))] w-full rounded-xl bg-surface-2 object-contain shadow-[0_0_0_1px_var(--line)]"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
