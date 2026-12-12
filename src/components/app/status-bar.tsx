import { Globe } from "lucide-react";
import { DraftDownloadStatus } from "./draft-download-status";
import { useMediaQuery } from "@/hooks/use-shortcuts";
import { formatCost } from "@/lib/ai";
import { activeInvite, BAR_JOBS, dataRoutes, modeLabel, shortJob, shortWhere } from "@/lib/data-routes.mjs";
import { useTr } from "@/lib/i18n";
import { daysLeft, useInviteUsage, useRouteEnv } from "@/lib/route-env";
import { openSettings, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PLACE_STYLE } from "./data-routes-view";
import { useSessionCost } from "./top-bar";

/**
 * One quiet line under the meeting: where its data goes (opens Settings →
 * Where data goes), what it has cost so far, and what is left of a trial.
 */
export function StatusBar() {
  const { lang, tr: t } = useTr();
  const config = useGlossStore((s) => s.config);
  const v2Metrics = useGlossStore((s) => s.v2Metrics);
  const env = useRouteEnv();
  const cost = useSessionCost();
  const invite = config ? activeInvite(config) : null;
  const usage = useInviteUsage(invite);
  // Narrow windows keep the bottom for the answers; the top bar shows the mode there.
  const wide = useMediaQuery("(min-width: 860px)");
  if (!config || !wide) return null;
  const { mode, routes } = dataRoutes(config, env);
  const shown = routes.filter((r) => (BAR_JOBS as readonly string[]).includes(r.job));
  const browser = routes.some((r) => r.job === "stt" && r.place === "browser");
  const modePlace = mode === "device" ? "device" : mode === "trial" ? "trial" : "service";
  const { className: tone, icon: Icon } = PLACE_STYLE[modePlace];
  const days = invite ? daysLeft(invite.inviteExpiresAt) : null;
  const minutes = usage?.speechMs === undefined ? null : Math.floor(usage.speechMs / 60_000);
  const showV2 = Boolean(
    v2Metrics && (v2Metrics.active || v2Metrics.estimatedCostUsd > 0 || v2Metrics.governorAction !== "ok"),
  );
  const shownCost = Math.max(cost, v2Metrics?.estimatedCostUsd ?? 0);
  const causes = v2Metrics?.breaches ?? [];
  const pauseLabel = causes.includes("cost") ? t("听写预算用完，已暂停", "Paused at speech budget")
    : causes.includes("backlog") ? t("听写积压，已暂停", "Paused due to backlog")
    : causes.includes("reconnects") ? t("反复断线，已暂停", "Paused after disconnects")
    : causes.includes("request-rate") ? t("请求过多，已暂停", "Paused due to request rate")
    : causes.includes("upload-ratio") ? t("重复上传过多，已暂停", "Paused due to repeated uploads")
    : t("已暂停收音", "Listening paused");
  const governorLabel =
    v2Metrics?.governorAction === "drop-previews"
      ? t("已停预览", "Previews off")
      : v2Metrics?.governorAction === "degrade-engine"
        ? t("已切换到分段识别", "Chunked fallback")
        : v2Metrics?.governorAction === "pause-capture"
          ? pauseLabel
          : "";
  return (
    <footer
      data-status-bar
      aria-label={t("状态栏", "Status bar")}
      className="flex h-8 shrink-0 items-center gap-3 border-t border-line bg-bg px-2.5 text-[12px] text-muted"
    >
      <button
        type="button"
        data-status-routes
        onClick={() => openSettings("routes")}
        title={t("数据去向：每件事在哪里做、发给谁", "Where data goes: where each job runs and who receives it")}
        className="flex h-6 min-w-0 items-center gap-2.5 rounded-md pr-1.5 outline-none transition-colors hover:bg-surface-2 focus-visible:shadow-focus"
      >
        <span data-status-mode={mode} className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 font-medium", tone)}>
          {Icon && <Icon className="size-3.5" aria-hidden />}
          {modeLabel(mode, lang)}
        </span>
        <span className="hidden min-w-0 items-center gap-3 overflow-hidden w1180:flex">
          {shown.map((route) => (
            <span key={route.job} data-bar-job={route.job} data-place={route.place} className="truncate whitespace-nowrap">
              <span className="text-faint">{shortJob(route.job, lang)}</span>{" "}
              <span className={cn(route.place === "browser" && "text-danger", route.place === "none" && "text-faint")}>{shortWhere(route, lang)}</span>
            </span>
          ))}
        </span>
      </button>
      {browser && (
        <span data-status-browser className="hidden shrink-0 items-center gap-1 text-danger lg:inline-flex">
          <Globe className="size-3.5" aria-hidden />
          {t("听写用的是浏览器厂商的服务", "Speech goes to the browser maker's service")}
        </span>
      )}
      <DraftDownloadStatus />
      <span className="ml-auto flex shrink-0 items-center gap-3 tabular-nums">
        {invite && (
          <span data-status-trial className="text-warn">
            {days === null
              ? t("试用中", "Trial")
              : days < 0
                ? t("试用已结束", "Trial has ended")
                : days === 0
                  ? t("试用剩不到 1 天", "Trial: less than a day left")
                  : t(`试用剩 ${days} 天`, `Trial: ${days} ${days === 1 ? "day" : "days"} left`)}
            {minutes !== null && t(` · 听写剩 ${minutes} 分钟`, ` · ${minutes} min of speech left`)}
          </span>
        )}
        {showV2 && v2Metrics && (
          <>
            <span
              data-status-v2-ratio
              title={t("实时上传音频时长与经过时长的比值", "Uploaded speech duration relative to elapsed listening time")}
              className="text-muted"
            >
              {t(`上传 ${v2Metrics.uploadRatio.toFixed(1)}×`, `Upload ${v2Metrics.uploadRatio.toFixed(1)}×`)}
            </span>
            {v2Metrics.governorAction !== "ok" && governorLabel && (
              <span
                data-status-governor={v2Metrics.governorAction}
                className={cn(
                  "font-medium",
                  v2Metrics.governorAction === "pause-capture" ? "text-danger" : "text-warn",
                )}
              >
                {governorLabel}
              </span>
            )}
          </>
        )}
        {shownCost > 0 && (
          <span data-status-cost title={t("本场已知费用，部分按标价估算", "Known spend of this meeting, partly estimated from list prices")}>
            {t(`本场约 ${formatCost(shownCost)}`, `This meeting about ${formatCost(shownCost)}`)}
          </span>
        )}
      </span>
    </footer>
  );
}
