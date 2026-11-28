import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { useTr } from "@/lib/i18n";
import { useLocalStt } from "@/lib/local-stt";
import { openSettings, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * The checks between the click on Start and listening: the audio, then speech
 * recognition. A failed one says why and where to fix it.
 */
export function PreflightList({ className }: { className?: string }) {
  const { tr: t } = useTr();
  const items = useGlossStore((s) => s.preflight);
  const privacy = useGlossStore((s) => !!s.config?.privacy);
  const loading = useLocalStt((s) => (s.status === "loading" ? s.progress : null));
  if (!items) return null;
  return (
    <ul aria-label={t("开始前检查", "Checks before starting")} className={cn("grid gap-1.5 text-[15px]", className)}>
      {items.map((item) => (
        <li key={item.id} data-check={item.id} data-status={item.status} className="flex items-start gap-2">
          <span className="mt-[3px] flex size-4 shrink-0 items-center justify-center">
            {item.status === "ok" ? (
              <Check className="size-4 text-live" />
            ) : item.status === "failed" ? (
              <X className="size-4 text-danger" />
            ) : item.status === "checking" ? (
              <LoaderCircle className="size-3.5 animate-spin text-muted" />
            ) : (
              <Circle className="size-2 fill-current text-faint" />
            )}
          </span>
          <span className="min-w-0 flex-1 leading-[1.5]">
            <span className={cn(item.status === "failed" ? "font-medium text-danger" : item.status === "waiting" ? "text-faint" : "text-fg")}>
              {item.label}
              {item.status === "ok" && <span className="text-muted"> · {t("已就绪", "ready")}</span>}
              {item.status === "checking" && (
                <span className="text-muted">
                  {" · "}
                  {item.id === "stt" && privacy && loading !== null
                    ? t(`正在加载本机语音模型 ${loading}%`, `loading the local speech model ${loading}%`)
                    : t("正在检查", "checking")}
                </span>
              )}
            </span>
            {item.status === "failed" && (
              <span className="mt-0.5 block text-fg/85">
                {item.detail}
                {item.fix && (
                  <button
                    type="button"
                    onClick={() => openSettings(item.fix!.section)}
                    className="ml-1.5 font-medium text-brand underline underline-offset-2"
                  >
                    {item.fix.label}
                  </button>
                )}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
