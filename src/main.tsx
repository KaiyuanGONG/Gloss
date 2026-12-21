import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { isMacDesktop, native } from "./lib/platform";
import { MeetingApp } from "./components/app/meeting-app";
import { Toaster } from "./components/ui/sonner";
import "./styles.css";

const MAC_CHECKED_KEY = "gloss-mac-checked";

function hasCompletedMacCheck() {
  try {
    return localStorage.getItem(MAC_CHECKED_KEY) === "1";
  } catch {
    return false;
  }
}

function markMacChecked() {
  try {
    localStorage.setItem(MAC_CHECKED_KEY, "1");
  } catch {
    /* private or restricted storage: proceed for this session */
  }
}

const MacDeviceCheck = import.meta.env.VITE_WEB_ONLY === "1" || !isMacDesktop || !native?.previewDevice
  ? null : lazy(() => import("./components/app/mac-device-check"));

function DesktopEntry() {
  const [check, showCheck] = useState(() => !hasCompletedMacCheck());
  if (!MacDeviceCheck || !check) return <MeetingApp />;
  return (
    <Suspense fallback={null}>
      <MacDeviceCheck
        onContinue={() => {
          markMacChecked();
          showCheck(false);
        }}
      />
    </Suspense>
  );
}

createRoot(document.getElementById("app")!).render(
  <>
    {MacDeviceCheck ? <DesktopEntry /> : <MeetingApp />}
    <Toaster />
  </>,
);
