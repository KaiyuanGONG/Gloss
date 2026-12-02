import { useEffect, useState } from "react";
import { api, type InviteUsage } from "@/lib/ai";
import type { RouteEnv } from "@/lib/data-routes.mjs";
import { isElectron } from "@/lib/platform";
import { speechSupported } from "@/lib/speech";
import { useGlossStore } from "@/lib/store";

let ocrCheck: Promise<boolean> | null = null;
/** Whether the system's own text recognition can read here: Windows, with a language for it. */
function ocrReady() {
  ocrCheck ??= api<{ supported: boolean; languages: string[] }>("/api/ocr")
    .then((r) => !!r.supported && r.languages.length > 0)
    .catch(() => false);
  return ocrCheck;
}

/** What this computer and browser can do, for working out where data goes. */
export function useRouteEnv(): RouteEnv {
  const source = useGlossStore((s) => s.source);
  const [ocr, setOcr] = useState(false);
  useEffect(() => {
    let live = true;
    void ocrReady().then((ok) => live && setOcr(ok));
    return () => {
      live = false;
    };
  }, []);
  return {
    source,
    browserSpeech: speechSupported(),
    desktop: isElectron,
    windows: typeof navigator !== "undefined" && /Windows NT/.test(navigator.userAgent),
    ocr,
    browserTranslator: typeof window !== "undefined" && "Translator" in window,
  };
}

/** What is left of an invitation, refreshed every two minutes; null until known. */
export function useInviteUsage(serviceId: string | null | undefined) {
  const [usage, setUsage] = useState<InviteUsage | null>(null);
  useEffect(() => {
    setUsage(null);
    if (!serviceId) return;
    const abort = new AbortController();
    const load = () =>
      api<InviteUsage | null>(`/api/invites/usage?service=${encodeURIComponent(serviceId)}`, { signal: abort.signal })
        .then(setUsage)
        .catch(() => {});
    void load();
    const timer = setInterval(load, 120_000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [serviceId]);
  return usage;
}

/** Whole days until an invitation ends: 0 in its last day, negative once it has ended; null if unknown. */
export function daysLeft(expiresAt: string | undefined, now = Date.now()) {
  const end = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(end)) return null;
  return Math.floor((end - now) / 86_400_000);
}
