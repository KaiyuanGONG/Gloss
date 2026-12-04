// Widths of the right-hand columns of the two-column layout, worked out for
// the window as it is now. A width the user dragged is a wish, kept where it
// fits: answers never take more than half the window, and the transcript
// (the reason the window is open) always keeps TRANSCRIPT_MIN.

export const RIGHT_MIN = 340;
export const SCREENS_MIN = 300;
export const TRANSCRIPT_MIN = 360;
export const THREE_COLUMN_MIN = RIGHT_MIN + SCREENS_MIN + TRANSCRIPT_MIN + 2;
const clamp = (value, min, max) => Math.round(Math.min(max, Math.max(min, value)));

/**
 * @param {{ width: number, right: number | null, screens?: number, pinned?: boolean }} input
 *   `width` of the window; `right` the answers' dragged width (null: follow
 *   the window); `screens` the pinned screens column's width.
 * @returns {{ right: number, screens: number }} pixel widths (screens: 0 when not pinned)
 */
export function columnWidths({ width, right, screens = 360, pinned = false }) {
  const separators = pinned ? 2 : 1;
  // What the transcript leaves for the columns beside it.
  const room = Math.max(0, width - TRANSCRIPT_MIN - separators);
  const wish = right ?? Math.min(600, Math.max(RIGHT_MIN, width * 0.38));
  const answers = clamp(wish, RIGHT_MIN, Math.max(RIGHT_MIN, Math.min(width * 0.5, room - (pinned ? SCREENS_MIN : 0))));
  if (!pinned) return { right: answers, screens: 0 };
  return { right: answers, screens: clamp(screens, SCREENS_MIN, Math.max(SCREENS_MIN, room - answers)) };
}
