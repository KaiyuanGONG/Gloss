import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Smartphone, Unplug } from "lucide-react";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { selectClass } from "@/components/ui/form-list";
import { api, ApiError } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { openSettings, useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

// Only these flags are shared with the toolbar and Where data goes. Pairing
// material and device details stay in the host UI, never in meeting storage.
export const useCompanion = create(() => ({ open: false, running: false, connected: false }));

type Device = { name?: string; deviceName?: string; remoteIp?: string; ip?: string; address?: string; id?: string; requestId?: string };
type Network = { name?: string; address?: string; ipv4?: string };
type Pairing = { qrSvg?: string | null; expiresAt?: string | number | null };
type PairingCodeData = { qrSvg: string; expiresAt: number };
type HostStatus = Pairing & {
  running: boolean;
  interfaces?: (Network | string)[];
  selectedIpv4?: string;
  pairing?: Pairing;
  pairingExpiresAt?: string | number;
  fingerprint?: string;
  fingerprint256?: string;
  tlsFingerprint?: string;
  pending?: Device | Device[];
  pendingRequest?: Device;
  connected?: Device | boolean;
  connectedDevice?: Device;
  device?: Device;
};
type Command = "start" | "stop" | "renew" | "approve" | "disconnect";
const host = "/api/companion/host/";

function pairingCode(status: Partial<HostStatus>, previous?: PairingCodeData): PairingCodeData | undefined {
  const svg = status.pairing?.qrSvg !== undefined ? status.pairing.qrSvg : status.qrSvg;
  if (status.running === false || status.connected || status.connectedDevice || status.device || svg === null) return;
  // Some hosts return the pairing secret only when starting or renewing.
  if (!svg || typeof svg !== "string") return previous;
  const expiry = status.pairing?.expiresAt ?? status.pairingExpiresAt ?? status.expiresAt;
  const time = typeof expiry === "string" ? Date.parse(expiry) : expiry;
  if (previous?.qrSvg === svg && (!time || time === previous.expiresAt)) return previous;
  return {
    qrSvg: svg,
    expiresAt: time && Number.isFinite(time) ? time : Date.now() + 90_000,
  };
}

function PairingCode({ code, renew, busy }: {
  code?: PairingCodeData;
  renew: () => void;
  busy: boolean;
}) {
  const { tr: t } = useTr();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = code ? Math.max(0, Math.ceil((code.expiresAt - now) / 1000)) : 0;
  const attempted = useRef<number | null>(null);
  useEffect(() => {
    if (!busy && code && !seconds && attempted.current !== code.expiresAt) {
      attempted.current = code.expiresAt;
      renew();
    }
  }, [busy, code, seconds, renew]);
  return (
    <div className="grid justify-items-center gap-2">
      {code && seconds > 0 ? (
        // Decode as an image, never as inline markup or a remote URL.
        <img className="size-48 rounded-xl bg-white p-2" alt={t("手机副屏配对二维码", "Companion pairing QR code")}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.qrSvg)}`} />
      ) : <p className="text-sm text-muted">{t("请刷新二维码", "Refresh the QR code")}</p>}
      <div className="flex items-center gap-2 text-[13px] text-muted">
        {seconds > 0 && <span className="tabular-nums">{t(`${seconds} 秒后刷新`, `Refreshes in ${seconds}s`)}</span>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={renew}>
          <RefreshCw />{t("刷新二维码", "Refresh QR code")}
        </Button>
      </div>
    </div>
  );
}

export function CompanionDialog() {
  const { tr: t } = useTr();
  const open = useCompanion((s) => s.open);
  const blocked = useGlossStore((s) => !s.config || (s.config.privacy && !s.config.privacyAllowCompanion));
  const [status, setStatus] = useState<HostStatus>();
  const [code, setCode] = useState<PairingCodeData>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"missing" | "network" | "action">();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const changing = useRef(false);

  // One read at a time. Stop polling an idle host when the dialog is closed,
  // but keep showing approval requests for a running host in the main window.
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      try {
        const next = await api<HostStatus>(host + "status", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          cache: "no-store", redirect: "error",
        });
        if (controller.signal.aborted || changing.current) return;
        // An older server may serve the SPA shell with HTTP 200 on an unknown GET.
        if (typeof next?.running !== "boolean") {
          setFailure("missing");
          setStatus(undefined);
          setCode(undefined);
          useCompanion.setState({ running: false, connected: false });
          return;
        }
        setStatus(next);
        setCode((previous) => pairingCode(next, previous));
        setFailure((last) => last === "action" ? last : undefined);
        useCompanion.setState({ running: next.running, connected: next.running && !!(next.connected ?? next.connectedDevice ?? next.device) });
        if (next.running || open) timer = window.setTimeout(read, next.running ? 1500 : 5000);
      } catch (error) {
        if (controller.signal.aborted || changing.current) return;
        const missing = error instanceof ApiError && error.status === 404;
        setFailure(missing ? "missing" : "network");
        setStatus(undefined);
        setCode(undefined);
        useCompanion.setState({ connected: false, ...(missing && { running: false }) });
        if (!missing && (open || useCompanion.getState().running)) timer = window.setTimeout(read, 5000);
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, busy, revision, blocked]);

  async function send(command: Command, body?: { selectedIpv4: string } | { requestId: string; allowed: boolean }) {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await api<HostStatus | null>(host + command, {
        method: "POST", body: JSON.stringify(body ?? {}), redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      if (command === "stop") {
        setCode(undefined);
        setStatus(undefined);
        useCompanion.setState({ running: false, connected: false });
      } else if (command === "disconnect") {
        setCode(undefined);
      } else if (command === "renew" || command === "start") {
        setCode(result ? pairingCode(result) : undefined);
      }
      if (command === "approve") {
        setCode(undefined);
        setStatus((s) => s && { ...s, pending: undefined, pendingRequest: undefined });
      }
    } catch (error) {
      setFailure(error instanceof ApiError && error.status === 404 ? "missing" : "action");
    } finally {
      changing.current = false;
      setBusy(false);
      refresh();
    }
  }

  const networks = Array.isArray(status?.interfaces) ? status.interfaces.map((net) =>
    typeof net === "string" ? { ip: net } : { ip: net?.ipv4 ?? net?.address, name: net?.name },
  ).filter((net) => net.ip) : [];
  const running = !!status?.running;
  const selectedIpv4 = (!running && networks.some((net) => net.ip === selected) && selected)
    || status?.selectedIpv4 || networks[0]?.ip || "";
  const pending = status?.pendingRequest ?? (Array.isArray(status?.pending) ? status.pending[0] : status?.pending);
  const requestId = pending?.requestId ?? pending?.id;
  const device = status?.connectedDevice ?? status?.device ?? (typeof status?.connected === "object" ? status.connected : undefined);
  const connected = running && !!(status?.connected ?? device);
  const fingerprint = status?.fingerprint256 ?? status?.tlsFingerprint ?? status?.fingerprint;
  const describe = (phone?: Device) => {
    const name = phone?.deviceName || phone?.name || t("手机", "Phone");
    const ip = phone?.remoteIp || phone?.ip || phone?.address;
    return ip ? `${name} (${ip})` : name;
  };
  const approval = running && !!requestId && (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 bg-warn/10 px-4 py-2.5 text-sm">
      <Smartphone className="size-4 shrink-0 text-warn" aria-hidden />
      <span className="min-w-32 flex-1 font-medium [overflow-wrap:anywhere]">
        {t(`「${describe(pending)}」请求连接手机副屏`, `${describe(pending)} wants to connect as a companion`)}
      </span>
      <Button size="sm" variant="brand" disabled={blocked || busy}
        onClick={() => void send("approve", { requestId, allowed: true })}>{t("允许", "Allow")}</Button>
      <Button size="sm" variant="secondary" disabled={busy}
        onClick={() => void send("approve", { requestId, allowed: false })}>{t("拒绝", "Deny")}</Button>
    </div>
  );
  const close = () => {
    setFailure(undefined);
    useCompanion.setState({ open: false });
  };
  return (
    <>
      {!open && approval}
      {!open && failure === "action" && (
        <p role="alert" className="shrink-0 px-4 py-2 text-sm text-warn">
          {t("未能处理连接请求，请打开手机副屏重试。", "Could not process the request. Open Companion to try again.")}
        </p>
      )}
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[calc(100dvh/var(--ui-zoom,1)-2rem)] max-w-md gap-4 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("手机副屏", "Companion")}</DialogTitle>
            <DialogDescription>
              {t("手机和电脑接入同一局域网。用手机扫码，在电脑上批准后即可查看当场字幕、回答与提词。", "Join the same local network on both devices. Scan with your phone and approve it here to see live captions, answers and speaker cues.")}
            </DialogDescription>
          </DialogHeader>
          {approval}
          {failure && (
            <div className="flex items-center gap-2">
              <p role="alert" className="flex-1 text-sm text-warn">
                {failure === "missing" ? t("当前版本的本机服务暂不支持手机副屏。", "Companion is unavailable on this version of the local server.")
                  : failure === "network" ? t("连不上本机服务。", "Could not reach the local server.")
                  : t("操作未完成，请检查连接后重试。", "Could not complete the action. Check the connection and try again.")}
              </p>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setFailure(undefined); refresh(); }}>{t("重试", "Retry")}</Button>
            </div>
          )}
          {!failure && !status && <p role="status" className="text-sm text-muted">{t("正在检查连接…", "Checking connection…")}</p>}
          {status && blocked && (
            <div className="grid gap-2 rounded-xl bg-surface-2 p-3 text-sm">
              {t("本机隐私模式下默认关闭手机副屏。", "Companion is off by default in privacy mode.")}
              <Button className="justify-self-start" variant="secondary" size="sm" onClick={() => { close(); openSettings("privacy"); }}>
                {t("隐私设置", "Privacy settings")}
              </Button>
            </div>
          )}
          {status && !blocked && !connected && (
            <>
              <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                {t("局域网网卡", "Network interface")}
                <select className={cn(selectClass, "w-full min-w-0")} value={selectedIpv4}
                  disabled={busy || running} onChange={(e) => setSelected(e.target.value)}>
                  {!networks.length && <option value={selectedIpv4}>{selectedIpv4 || t("未找到局域网网卡", "No local network found")}</option>}
                  {networks.map(({ ip, name }) => <option key={ip} value={ip}>{name ? `${name} · ${ip}` : ip}</option>)}
                </select>
              </label>
              {!running ? (
                <Button variant="brand" disabled={busy || !selectedIpv4}
                  onClick={() => void send("start", { selectedIpv4 })}>{t("开启手机副屏", "Start companion")}</Button>
              ) : !requestId && (
                <>
                  <PairingCode code={code} busy={busy} renew={() => void send("renew")} />
                  <div className="grid gap-2 text-[13px] leading-5 text-muted">
                    <p>{t("首次访问如有证书提示，请先核对下方指纹，确认一致后再点「高级 → 继续访问」。", "If your phone shows a certificate warning, check the fingerprint below first. Choose Advanced → Proceed only if it matches.")}</p>
                    <details>
                      <summary className="cursor-pointer font-medium text-fg">{t("核对 TLS 证书指纹（SHA-256）", "Verify TLS certificate fingerprint (SHA-256)")}</summary>
                      <p className="mt-1">{t("在手机浏览器的证书详情中逐位比对。无法确认或不一致时，请勿继续。", "Compare every digit with the certificate details on your phone. Stop if you cannot verify a match.")}</p>
                      <code className="mt-1 block break-all text-fg">{fingerprint || t("暂时无法获取指纹", "Fingerprint unavailable")}</code>
                    </details>
                  </div>
                </>
              )}
            </>
          )}
          {connected && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-live/10 p-3">
              <Smartphone className="size-5 text-live" aria-hidden />
              <div className="min-w-24 flex-1">
                <p className="text-[13px] text-live">{t("已连接", "Connected")}</p>
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{describe(device)}</p>
              </div>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void send("disconnect")}>
                <Unplug />{t("断开", "Disconnect")}
              </Button>
            </div>
          )}
          {running && (
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <span className="text-[13px] text-muted">{t("关闭副屏后可更换网卡。", "Stop the companion to change networks.")}</span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void send("stop")}>{t("关闭副屏", "Stop companion")}</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
