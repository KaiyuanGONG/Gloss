import { createRoot } from "react-dom/client";
import { MeetingApp } from "./components/app/meeting-app";
import { Toaster } from "./components/ui/sonner";
import "./styles.css";

createRoot(document.getElementById("app")!).render(
  <>
    <MeetingApp />
    <Toaster />
  </>,
);
