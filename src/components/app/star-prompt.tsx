import { Check, ExternalLink, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTr } from "@/lib/i18n";

export const GITHUB_PUBLIC = import.meta.env.VITE_SHOW_GITHUB !== "0";

const REPOSITORY_URL = "https://github.com/KaiyuanGONG/Gloss";
const PROMPTED_KEY = "gloss-star-prompted";

declare global {
  interface Window {
    __GLOSS_SHOW_GITHUB__?: boolean;
  }
}

export function showStarPrompt() {
  if (window.__GLOSS_SHOW_GITHUB__ === false || (!GITHUB_PUBLIC && window.__GLOSS_SHOW_GITHUB__ !== true)) return;

  try {
    if (window.localStorage.getItem(PROMPTED_KEY)) return;
    window.localStorage.setItem(PROMPTED_KEY, "1");
  } catch {
    // Keep the prompt one-time when the browser blocks storage.
    return;
  }

  toast.custom((id) => <StarPrompt id={id} />, {
    id: "gloss-star-prompt",
    position: "bottom-right",
    duration: Infinity,
    className: "w-full",
  });
}

function StarPrompt({ id }: { id: string | number }) {
  const { tr } = useTr();
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    if (!opened) return;
    const timer = window.setTimeout(() => toast.dismiss(id), 1200);
    return () => window.clearTimeout(timer);
  }, [id, opened]);

  const dismiss = () => toast.dismiss(id);

  return (
    <div data-star-prompt className="relative w-full rounded-[14px] border border-line bg-elevated px-4 py-4 text-fg">
      <button
        type="button"
        aria-label={tr("关闭", "Close")}
        className="absolute top-2 right-2 grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"
        onClick={dismiss}
      >
        <X aria-hidden="true" className="size-4" />
      </button>
      <div className="flex items-center gap-2.5 pr-8">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-live/10 text-live">
          <Check aria-hidden="true" className="size-4" />
        </span>
        <p className="text-[15px] leading-snug font-semibold">{tr("入门引导已完成！", "Getting started complete!")}</p>
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-muted">
        {tr(
          "如果你喜欢 Gloss，欢迎在 GitHub 点一颗 Star，帮助更多有跨语言开会与上课需求的朋友发现它。",
          "If you enjoy Gloss, starring it on GitHub helps others who study or work across languages discover it.",
        )}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-brand/10 px-3 py-1.5 text-[13px] font-semibold text-brand hover:bg-brand/15 disabled:cursor-default"
          disabled={opened}
          onClick={() => {
            window.open(REPOSITORY_URL, "_blank", "noopener,noreferrer");
            setOpened(true);
          }}
        >
          {opened ? <Check aria-hidden="true" className="size-3.5 shrink-0" /> : <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />}
          {opened ? tr("已打开 GitHub", "Opened GitHub") : tr("去 GitHub 点 Star", "Star on GitHub")}
        </button>
        <button
          type="button"
          className="min-h-9 cursor-pointer rounded-lg px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-fg"
          onClick={dismiss}
        >
          {tr("稍后", "Later")}
        </button>
      </div>
    </div>
  );
}
