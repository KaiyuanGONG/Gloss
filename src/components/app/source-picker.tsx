import { useEffect, useRef, useState } from "react";
import { AppWindow, Monitor } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { macShareHint } from "@/lib/desktop-ui";
import { useTr } from "@/lib/i18n";
import { isMacDesktop, native, type ShareSource } from "@/lib/platform";

type Request = {
  sources: ShareSource[];
  audio: boolean;
  resolve: (id: string | null) => void;
};

/** Desktop app: choose which screen or window to share with Gloss. */
export function SourcePicker({ enabled = true }: { enabled?: boolean } = {}) {
  const { tr: t } = useTr();
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<Request | null>(null);
  useEffect(() => {
    const unsubscribe = native?.onPickSource?.((sources, audio) =>
      new Promise<string | null>((resolve) => {
        pending.current?.resolve(null);
        pending.current = { sources, audio, resolve };
        setRequest(pending.current);
      }));
    return () => {
      unsubscribe?.();
      pending.current?.resolve(null);
      pending.current = null;
    };
  }, []);
  // Keep the IPC listener attached before a click. A timeout or explicit
  // cancellation also releases a picker that is already on screen.
  useEffect(() => {
    if (enabled || !request) return;
    request.resolve(null);
    pending.current = null;
    setRequest(null);
  }, [enabled, request]);
  if (!native?.onPickSource || !enabled) return null;
  const close = (id: string | null) => {
    request?.resolve(id);
    pending.current = null;
    setRequest(null);
  };
  const group = (kind: ShareSource["kind"]) =>
    request?.sources.filter((s) => s.kind === kind) ?? [];
  const grid = (sources: ShareSource[]) => (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {sources.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => close(s.id)}
          className="group rounded-xl p-1.5 text-left transition-[background-color,box-shadow] duration-200 hover:bg-surface-2 focus-visible:shadow-focus"
        >
          <img
            src={s.thumbnail}
            alt=""
            className="aspect-video w-full rounded-lg bg-black object-contain shadow-[0_0_0_1px_var(--line)] transition-shadow duration-200 group-hover:shadow-[0_0_0_2px_var(--brand)]"
          />
          <span className="mt-1.5 block truncate px-0.5 text-[13px] text-muted group-hover:text-fg">{s.name}</span>
        </button>
      ))}
    </div>
  );
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && close(null)}>
      <DialogContent className="max-h-[calc(88dvh/var(--ui-zoom,1))] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("选择要共享给 Gloss 的内容", "Choose what to share with Gloss")}</DialogTitle>
          <DialogDescription>
            {isMacDesktop ? (
              <>
                {request?.audio
                  ? t("即使只选一个窗口，也可能收录所有应用的声音。", "Even if you choose one window, audio from all apps may be captured.")
                  : t("本次只读取所选画面。", "Only the selected picture is requested.")}
                <span className="mt-1 block text-warn">{macShareHint(t)}</span>
              </>
            ) : request?.audio
              ? t(
                  "电脑播放的所有声音都会一起收录，选单个窗口也可以。Gloss 自己的窗口不会出现在任何屏幕共享里。",
                  "All computer audio is captured too, even with a single window. Gloss's own windows never appear in any screen share.",
                )
              : t(
                  "Gloss 只读取画面做识别；它自己的窗口不会出现在任何屏幕共享里。",
                  "Gloss only reads the picture; its own windows never appear in any screen share.",
                )}
          </DialogDescription>
        </DialogHeader>
        {group("screen").length > 0 && (
          <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-muted">
              <Monitor className="size-3.5" />
              {t("整个屏幕", "Entire screen")}
            </h3>
            {grid(group("screen"))}
          </section>
        )}
        {group("window").length > 0 && (
          <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-muted">
              <AppWindow className="size-3.5" />
              {t("窗口", "Windows")}
            </h3>
            {grid(group("window"))}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
