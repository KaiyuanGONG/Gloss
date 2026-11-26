import { useCallback, useRef } from "react";

/**
 * Whether an item arrived while this view was on screen. Only those play
 * their entrance; what was already there when the view opened (a restored
 * meeting, a tab switched back to) is simply shown.
 */
export function useFresh() {
  const since = useRef(Date.now() - 1500);
  return useCallback((at: number) => at > since.current, []);
}
