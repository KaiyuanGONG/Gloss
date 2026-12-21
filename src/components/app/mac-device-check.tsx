import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Copy, Mic, MonitorSpeaker, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppearance, watchAppearance } from "@/lib/appearance";
import { useTr } from "@/lib/i18n";
import { openMacSettings } from "@/lib/mac-audio";
import { testInput, type InputKind, type InputReading, type InputResult } from "@/lib/mac-test-input";
import { native, type MacDevice, type MacLibraries } from "@/lib/platform";
import { SourcePicker } from "./source-picker";

declare const __APP_VERSION__: string;

const initial: InputReading = { result: "idle", level: 0 };
const running = (status: InputResult) => status === "listen" || status === "request";

export default function MacDeviceCheck({
  onContinue,
  embedded = false,
  captureActive = false,
}: {
  onContinue: () => void;
  embedded?: boolean;
  captureActive?: boolean;
}) {
  const { lang, tr: t } = useTr();
  const [device, setDevice] = useState<MacDevice | null>();
  const [libs, setLibs] = useState<MacLibraries | null>();
  const [readings, setReadings] = useState({ mic: initial, system: initial });
  const [copy, setCopy] = useState<"idle" | "ok" | "manual">("idle");
  const stop = useRef<ReturnType<typeof testInput> | undefined>(undefined);
  useEffect(() => (embedded ? undefined : watchAppearance()), [embedded]);
  useEffect(() => {
    let active = true;
    const timeout = setTimeout(() => {
      if (!active) return;
      setDevice(d => d ?? null);
      setLibs(l => l ?? null);
    }, 18_000);
    void (async () => {
      const result = await native?.previewDevice?.().catch(() => null);
      if (active) setDevice(result ?? null);
    })();
    void (async () => {
      const result = await native?.previewLibraries?.().catch(() => null);
      if (active) setLibs(result ?? null);
    })();
    const release = () => stop.current?.();
    window.addEventListener("pagehide", release);
    return () => {
      active = false;
      clearTimeout(timeout);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, []);
  const busy = running(readings.mic.result) || running(readings.system.result);
  const blockedByMeeting = embedded && captureActive;
  const pending = libs === undefined || device === undefined;
  const limited = device?.audio === "limited";
  const chip = device?.arch === "arm64" ? "Apple Silicon" : device?.arch === "x64"
    ? device.translated ? "Apple Silicon · Rosetta" : "Intel" : t("未知芯片", "Unknown CPU");
  const state = (ok?: boolean) => ok === undefined ? "unknown" : ok ? "ok" : "failed";
  const report = [
    "Gloss " + __APP_VERSION__ + "-r8", "CPU=" + (device?.arch ?? "unknown"),
    "macOS=" + (device?.os ?? "unknown"), "Rosetta=" + (device?.translated ? 1 : 0),
    "Sherpa=" + state(libs?.sherpa), "Canvas=" + state(libs?.canvas),
    "Mic=" + readings.mic.result, "System=" + readings.system.result,
  ].join(" | ");
  function start(kind: InputKind) {
    if (busy || blockedByMeeting) return;
    setCopy("idle");
    stop.current = testInput(kind, value => setReadings(old => ({ ...old, [kind]: value })));
  }
  async function copyReport() {
    try {
      await navigator.clipboard.writeText(report);
      setCopy("ok");
    } catch { setCopy("manual"); }
  }

  const descriptions: Record<InputResult, string> = {
    idle: t("未测", "Untested"),
    request: t("请按系统提示授权或选择窗口。", "Respond to the permission prompt or select a window."),
    listen: t("正在检测，最多 10 秒…", "Listening for up to 10 seconds…"),
    signal: t("收到声音，采集已停止。", "Signal detected. Capture stopped."),
    quiet: t("没有听到明显声音。请检查静音和音量，再试一次。", "No clear signal. Check mute and volume, then retry."),
    denied: t("权限受限。请在系统设置中允许，按提示退出重开。", "Access restricted. Allow it in System Settings and relaunch if prompted."),
    missing: t("没有可用音轨。请检查设备和录制权限。", "No audio track. Check the device and recording permissions."),
    ended: t("音源已中断。请重新连接后再试。", "Input disconnected. Reconnect and retry."),
    cancelled: t("已停止或未选中音源，可重试。", "Stopped or no source selected. You can retry."),
    error: t("未能检测，请检查设备和权限后重试。", "Could not check the input. Check your device and permissions."),
  };
  const Container = embedded ? "div" : "main";
  return (
    <Container className={embedded ? "max-h-[calc(90dvh/var(--ui-zoom,1))] overflow-y-auto px-5 py-6 text-fg" : "h-full overflow-y-auto bg-bg px-5 py-7 text-fg"} data-mac-check="">
      <div className="mx-auto max-w-[740px]">
        <header className={embedded ? "flex flex-wrap items-center justify-between gap-3 pr-8" : "flex flex-wrap items-center justify-between gap-3"}>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <img src="/favicon.svg" width="30" height="30" alt="" />
            Gloss Preview <span className="font-normal text-muted">{__APP_VERSION__} · R8</span>
          </div>
          <div className="flex gap-0.5 rounded-xl border border-line bg-surface p-0.5">
            {(["zh", "en"] as const).map(key => (
              <Button key={key} size="xs" variant={lang === key ? "secondary" : "quiet"}
                aria-pressed={lang === key} lang={key} onClick={() => useAppearance.getState().set({ uiLang: key })}>
                {key === "zh" ? t("中文", "中文") : t("English", "English")}
              </Button>
            ))}
          </div>
        </header>
        <h1 className="mt-6 text-[28px] font-semibold tracking-tight">{t("检查这台 Mac", "Check this Mac")}</h1>
        <p className="mt-1 text-[15px] leading-6 text-muted">
          {t("声音测试由你启动，只在本机检测音量。无需账号，不保存或上传声音和画面。", "You choose when to test audio. Levels are measured on this Mac. No account, recording or upload is needed.")}
        </p>
        {blockedByMeeting && (
          <p role="status" className="mt-3 rounded-xl bg-warn/10 px-3.5 py-2.5 text-sm leading-5 text-warn">
            {t("当前正在收音或共享画面。请先暂停会议收音或停止共享，再单独测试设备。", "Audio capture or screen sharing is active. Pause listening or stop sharing before running device checks.")}
          </p>
        )}
        <section className="mt-5 rounded-2xl bg-surface p-5 shadow-hairline" aria-live="polite">
          <h2 className="text-[17px] font-semibold" data-mac-device="">
            {device === undefined ? t("正在检查系统…", "Checking system…") : chip + " · macOS " + (device?.os ?? "—")}
          </h2>
          <p className="mt-1.5 text-sm leading-5 text-muted">
            {libs === undefined ? t("正在检查语音和图像组件…", "Checking speech and graphics components…") :
              libs?.sherpa && libs.canvas ? t("语音和图像组件均已载入。", "Speech and graphics components loaded.") :
              t("组件未能确认，请复制结果反馈。仍可测试收音。", "Component check incomplete. Copy the results for feedback. You can still test audio.")}
          </p>
          {device?.translated && <p className="mt-2 text-sm text-warn">{t("正在使用 Rosetta。请用通用包原生打开后再测。", "Running under Rosetta. Reopen the universal app natively and retest.")}</p>}
          {device !== undefined && device?.audio !== "test" && (
            <p className="mt-2 text-sm leading-5 text-warn">{limited
              ? t("这台 Mac 低于 14.2，建议先测麦克风和界面。电脑声音可选，结果单独记录。", "Below macOS 14.2, start with the microphone and interface. Computer audio is optional. Record it separately.")
              : t("未识别系统版本。可在「关于本机」查看，电脑声音建议使用 macOS 14.2 或更新版本。", "Check About This Mac for the system version. macOS 14.2 or newer is recommended for computer audio.")}</p>
          )}
        </section>
        <div className="mt-3 divide-y divide-line rounded-2xl bg-surface px-5 shadow-hairline">
          {(["mic", "system"] as const).map(kind => {
            const mic = kind === "mic";
            const { result, level } = readings[kind];
            const active = running(result);
            const help = ["denied", "error", "quiet", "missing"].includes(result);
            const Icon = mic ? Mic : MonitorSpeaker;
            const label = mic ? t("测试麦克风", "Test microphone") : t("测试电脑声音", "Test computer audio");
            return (
              <section key={kind} className="flex flex-wrap items-start gap-3 py-5" data-mac-lane={kind}>
                <Icon className="mt-0.5 size-5 text-muted" />
                <div className="min-w-[155px] flex-1">
                  <h2 className="font-semibold">{mic ? t("1　麦克风", "1　Microphone") : t("2　电脑声音", "2　Computer audio")}
                    {!mic && limited && <span className="ml-2 text-sm font-normal text-muted">{t("可跳过", "Optional")}</span>}
                  </h2>
                  <p className="mt-1.5 text-sm leading-5 text-muted">{mic
                    ? t("点测试，再说一句话。", "Start the test, then say a short sentence.")
                    : t("在 Safari 打开随包清单。点测试，选清单窗口，再播放 A。可能收录所有应用的声音。", "Open the included guide in Safari. Start the test, choose its window, then play A. Sound from all apps may be captured.")}</p>
                  {result !== "idle" && <div role="status" className={"mt-2 text-sm " + (help ? "text-warn" : "text-brand")}>
                    {descriptions[result]}
                  </div>}
                  {result === "listen" && <meter className="mt-1 w-full" aria-label={label} min={0} max={100} value={level} />}
                  {help && <Button size="xs" variant="outline" className="mt-2"
                    onClick={() => void openMacSettings(mic ? "microphone" : "screen")}>
                    {t("打开系统设置", "Open System Settings")}
                  </Button>}
                </div>
                {active
                  ? <Button size="sm" variant="danger" onClick={() => stop.current?.("cancelled")}><Square />{t("停止", "Stop")}</Button>
                  : <Button size="sm" variant="outline" disabled={busy || blockedByMeeting} onClick={() => start(kind)}>
                    {result === "signal" && <Check />}{label}
                  </Button>}
              </section>
            );
          })}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <Button variant="outline" disabled={busy || pending} onClick={() => void copyReport()}>
            {copy === "ok" ? <Check /> : <Copy />}{copy === "ok" ? t("已复制", "Copied") : t("复制自检结果", "Copy check results")}
          </Button>
          <Button variant="brand" onClick={() => { stop.current?.(); onContinue(); }}>
            {embedded ? t("返回 Gloss", "Back to Gloss") : t("进入 Gloss", "Open Gloss")}<ArrowRight />
          </Button>
        </div>
        <p className="mt-3 text-sm leading-5 text-muted">
          {t(
            "把结果粘贴到随包清单即可。只含版本、架构和测试状态。之后可在菜单栏「Gloss → 检查这台 Mac…」或「设置 → 使用帮助」随时重测。",
            "Paste the result in the included guide. It contains only versions, CPU and test status. Reopen anytime from Gloss → Check this Mac… or Settings → Help.",
          )}
        </p>
        {copy === "manual" && <textarea readOnly autoFocus onFocus={e => e.currentTarget.select()} aria-label={t("按 ⌘C 复制", "Press ⌘C to copy")} className="mt-3 w-full rounded-lg bg-surface p-2 text-sm" value={report} />}
      </div>
      {!embedded && <SourcePicker enabled={readings.system.result === "request"} />}
    </Container>
  );
}
