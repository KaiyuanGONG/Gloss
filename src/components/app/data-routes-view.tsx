import { Cloud, Globe, Network, ShieldCheck, Ticket } from "lucide-react";
import type { ReactNode } from "react";
import { Callout, Group } from "@/components/ui/form-list";
import type { AiConfig } from "@/lib/ai";
import {
  activeInvite,
  alwaysLocal,
  dataRoutes,
  describeMode,
  diagnosticStorageNote,
  describeRoute,
  jobLabel,
  localSpeechModelsNote,
  modeLabel,
  placeLabel,
  presetStorageNote,
  recordingNote,
  voiceNote,
  type Place,
} from "@/lib/data-routes.mjs";
import { useTr } from "@/lib/i18n";
import { isMacDesktop } from "@/lib/platform";
import { useRouteEnv } from "@/lib/route-env";
import { cn } from "@/lib/utils";
import { useCompanion } from "./companion-dialog";

// The online version has no Gloss process on the computer: what stays local stays in the browser.
const isWebOnly = import.meta.env.VITE_WEB_ONLY === "1";

/** What never leaves the browser in the online version, whatever the settings. */
function alwaysInBrowser(t: (zh: string, en: string) => string) {
  return [
    t("切分语音、检测静音", "Splitting speech and detecting silence"),
    t("按声音区分对方的说话人", "Telling the other speakers apart by voice"),
    t("音近术语纠错", "Sound-alike term correction"),
    t("点名提醒", "Name alerts"),
    t("从资料里取出文字（PDF、Word、PowerPoint、Excel、网页）", "Reading the text out of documents (PDF, Word, PowerPoint, Excel, web pages)"),
    t("关键词检索", "Keyword search"),
    t(
      "会议库：会议和资料存在这个浏览器的本地数据库（IndexedDB）里，不上传到服务器",
      "The meeting library: meetings and documents are kept in this browser's local database (IndexedDB), never uploaded to a server",
    ),
  ];
}

/** The colour and icon of each place, so a glance tells them apart; the words say it too. */
export const PLACE_STYLE: Record<Place, { className: string; icon?: typeof Cloud }> = {
  device: { className: "bg-live/10 text-live", icon: ShieldCheck },
  lan: { className: "bg-live/10 text-live", icon: Network },
  service: { className: "bg-brand/10 text-brand", icon: Cloud },
  trial: { className: "bg-warn/10 text-warn", icon: Ticket },
  browser: { className: "bg-danger/10 text-danger", icon: Globe },
  off: { className: "bg-surface-2 text-muted" },
  none: { className: "bg-surface-2 text-faint shadow-[inset_0_0_0_1px_var(--line-strong)]" },
};

export function PlaceChip({ place, children, className }: { place: Place; children?: ReactNode; className?: string }) {
  const { lang } = useTr();
  const { className: tone, icon: Icon } = PLACE_STYLE[place];
  return (
    <span
      data-place={place}
      className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] font-medium whitespace-nowrap", tone, className)}
    >
      {Icon && <Icon className="size-3.5" aria-hidden />}
      {children ?? placeLabel(place, lang)}
    </span>
  );
}

/**
 * Settings → Where data goes: for every job, where it runs and who receives
 * its data, worked out from the choices in the dialog before they are saved.
 */
export function DataRoutesView({ config, onGo }: { config: AiConfig; onGo: (section: "ai" | "privacy") => void }) {
  const { lang, tr: t } = useTr();
  const env = useRouteEnv();
  const companionActive = useCompanion((s) => s.running);
  const { mode, routes } = dataRoutes(config, { ...env, companionActive });
  const diagnostics = mode === "trial" ? diagnosticStorageNote(activeInvite(config), lang) : "";
  const link = "font-medium text-brand underline-offset-2 hover:underline";
  return (
    <>
      <Callout tone={mode === "device" ? "ok" : mode === "trial" ? "warn" : "info"} className="text-[15px] leading-6">
        <span data-routes-mode={mode}>
          <span className="font-semibold">{modeLabel(mode, lang)}</span>
          {lang === "en" ? ". " : "。"}
          {describeMode(mode, lang, activeInvite(config))}
          {diagnostics && <span className="mt-1 block text-[13px] leading-5" data-diagnostic-storage>{diagnostics}</span>}
        </span>
      </Callout>
      <Group
        title={t("每件事去哪里", "Where each job goes")}
        footer={
          isWebOnly
            ? t(
                "绿色：在这台设备的浏览器里，或你的局域网里；蓝色：你添加的服务；橙色：Gloss 试用；红色：浏览器厂商的服务。",
                "Green: in this device's browser or on your local network. Blue: a service you added. Orange: the Gloss trial. Red: the browser maker's service.",
              )
            : t(
                "绿色：在这台电脑或你的局域网里；蓝色：你添加的服务；橙色：Gloss 试用；红色：浏览器厂商的服务。",
                "Green: on this computer or your local network. Blue: a service you added. Orange: the Gloss trial. Red: the browser maker's service.",
              )
        }
      >
        {routes.map((route) => (
          <div key={route.job} data-route={route.job} className="grid gap-1 px-3.5 py-2.5">
            <div className="flex min-h-7 items-center gap-2">
              <span className="text-[15px] text-fg">{jobLabel(route.job, lang)}</span>
              <PlaceChip place={route.place} className="ml-auto" />
            </div>
            <p className="text-[13px] leading-[1.5] text-muted">{describeRoute(route, lang, { mac: isMacDesktop })}</p>
            {isMacDesktop && route.job === "stt" && (
              <p className="text-[13px] leading-[1.5] text-muted">
                {t("打开电脑声音后，即使只选一个窗口，也可能收录所有应用的声音。", "When computer audio is on, choosing one window may still capture audio from all apps.")}
              </p>
            )}
          </div>
        ))}
        <div data-scan-route className="grid gap-1 px-3.5 py-2.5">
          <span className="text-[15px] text-fg">{t("资料 AI 精读", "Document AI transcription")}</span>
          <p className="text-[13px] leading-[1.5] text-muted">{config.privacy
            ? isWebOnly
              ? t("隐私模式下关闭，扫描页和图片只保存在这个浏览器里。", "Off in privacy mode. Scans and pictures are only kept in this browser.")
              : t("隐私模式下关闭，上传时的文字识别在本机完成。", "Off in privacy mode. Recognition on upload runs on this computer.")
            : config.resolved?.screen
              ? t(`点击精读后，所选扫描页的图片会发给读屏服务 ${config.resolved.screen.name}（${config.resolved.screen.model}）。`, `When you choose AI transcription, the selected page images go to the screen service ${config.resolved.screen.name} (${config.resolved.screen.model}).`)
              : isWebOnly
                ? t("尚未配置读屏模型，扫描页和图片只保存在这个浏览器里。", "No screen model configured. Scans and pictures are only kept in this browser.")
                : t("尚未配置读屏模型，上传时的文字识别在本机完成。", "No screen model configured. Recognition on upload runs on this computer.")}</p>
        </div>
        <div data-recording-route className="grid gap-1 px-3.5 py-2.5">
          <div className="flex min-h-7 items-center gap-2">
            <span className="text-[15px] text-fg">{t("会议录音", "Meeting recording")}</span>
            <PlaceChip place="device" className="ml-auto" />
          </div>
          <p className="text-[13px] leading-[1.5] text-muted">{recordingNote(lang, { web: isWebOnly, saveAudio: config.saveAudio })}</p>
        </div>
      </Group>
      <Group title={isWebOnly ? t("始终留在这个浏览器里", "Always in this browser") : t("始终在这台电脑上", "Always on this computer")}>
        <ul className="grid gap-1.5 px-3.5 py-3 text-[13px] leading-5 text-muted">
          {(isWebOnly ? alwaysInBrowser(t) : alwaysLocal(lang, { windows: env.windows, mac: isMacDesktop })).map((line) => (
            <li key={line} className="flex gap-2">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-live" aria-hidden />
              {line}
            </li>
          ))}
          <li data-local-models-note className="flex gap-2">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-live" aria-hidden />
            {localSpeechModelsNote(lang, { web: isWebOnly, privacy: !!config.privacy })}
          </li>
        </ul>
      </Group>
      <p className="px-1 text-[13px] leading-5 text-muted">{presetStorageNote(lang, isWebOnly)}{" "}
        {t("应用后，回答模型会收到你填写的背景和回答偏好，翻译模型也可能参考其中的背景来判断词义。", "Once applied, the answer model receives your background and reply preferences. The translation model may also use the background to resolve ambiguous words.")}
      </p>
      <p className="px-1 text-[13px] leading-5 text-faint">
        {voiceNote(config, lang)}{" "}
        {t("要改去向：", "To change where data goes: ")}
        <button type="button" className={link} onClick={() => onGo("privacy")}>
          {t("隐私模式", "privacy mode")}
        </button>
        {t("，或", " or ")}
        <button type="button" className={link} onClick={() => onGo("ai")}>
          {t("AI 服务", "AI services")}
        </button>
        {t("里每件事用的服务。", ", where each job picks its service.")}
      </p>
    </>
  );
}
