import { useEffect, useState } from "react";
import { api, type InviteUsage, type Provider } from "@/lib/ai";
import type { RouteEnv } from "@/lib/data-routes.mjs";
import { isElectron, isMacDesktop } from "@/lib/platform";
import { refreshInvitationSearch } from "@/lib/search-client";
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
    mac: isMacDesktop,
    windows: typeof navigator !== "undefined" && /Windows NT/.test(navigator.userAgent),
    ocr,
    browserTranslator: typeof window !== "undefined" && "Translator" in window,
  };
}

/** What is left of an invitation, refreshed every two minutes; null until known. */
export function useInviteUsage(invite: Provider | null) {
  const [snapshot, setSnapshot] = useState<{ invite: Provider; usage: InviteUsage | null } | null>(null);
  useEffect(() => {
    setSnapshot(null);
    if (!invite) return;
    const abort = new AbortController();
    const load = async () => {
      const current = useGlossStore.getState().config;
      try {
        const remaining = await api<InviteUsage | null>(`/api/invites/usage?service=${encodeURIComponent(invite.id)}`, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setSnapshot({ invite, usage: remaining });
        if (current?.inviteService === invite.id) await refreshInvitationSearch(current);
      } catch { /* The next poll will retry. */ }
    };
    void load();
    const timer = setInterval(load, 120_000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [invite]);
  return snapshot && snapshot.invite === invite ? snapshot.usage : null;
}

/** Whole days until an invitation ends: 0 in its last day, negative once it has ended; null if unknown. */
export function daysLeft(expiresAt: string | undefined, now = Date.now()) {
  const end = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(end)) return null;
  return Math.floor((end - now) / 86_400_000);
}
