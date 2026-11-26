import { createContext, useContext } from "react";
import type { Meeting } from "./use-meeting";

/** Meeting actions, shared by the main window and the floating window. */
export const MeetingContext = createContext<Meeting | null>(null);

export function useActions() {
  const meeting = useContext(MeetingContext);
  if (!meeting) throw new Error("MeetingContext is missing");
  return meeting;
}
