import { cn } from "@/lib/utils";

/**
 * The Gloss owl: the blue G is its ear, the orange eye is its eye. Drawn with
 * the theme's colours, so it suits light and dark. "small" is the simplified
 * drawing for 48 px and below (docs/brand/gloss-mark-small-*.svg); "full" is
 * the complete mark (docs/brand/gloss-mark-*.svg).
 */
export function GlossMark({
  variant = "small",
  className,
  label,
}: {
  variant?: "small" | "full";
  className?: string;
  /** Accessible name; leave out where the word "Gloss" is next to it. */
  label?: string;
}) {
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  if (variant === "full")
    return (
      <svg viewBox="0 0 200 120" className={cn("shrink-0", className)} {...a11y}>
        <g fill="none" strokeWidth={6.5} strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 18 L20.76 46.43 A46 46 0 0 1 100.0 62.58" stroke="var(--logo-blue)" />
          <path d="M186 18 L179.24 46.43 A46 46 0 0 0 100.0 62.58" stroke="var(--logo-orange)" />
          <path d="M77.41 52.22 A32 32 0 1 0 88.0 76.0" stroke="var(--logo-blue)" />
          <line x1="65" y1="76" x2="88.0" y2="76" stroke="var(--logo-blue)" />
          <circle cx="144" cy="76" r="32" stroke="var(--logo-orange)" />
        </g>
        <circle cx="144" cy="76" r="10" fill="var(--logo-orange)" />
        <path d="M92 72 L108 72 L100 85 Z" fill="var(--fg)" stroke="var(--fg)" strokeWidth={3} strokeLinejoin="round" />
      </svg>
    );
  return (
    <svg viewBox="0 0 32 32" className={cn("shrink-0", className)} {...a11y}>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3.5 L4.2 11.2 Q9.25 4.8 16 11.2" stroke="var(--logo-blue)" strokeWidth={2.2} />
        <path d="M29 3.5 L27.8 11.2 Q22.75 4.8 16 11.2" stroke="var(--logo-orange)" strokeWidth={2.2} />
        <path d="M12.21 14.98 A4.6 4.6 0 1 0 13.85 18.5" stroke="var(--logo-blue)" strokeWidth={2.5} />
        <line x1="10.45" y1="18.5" x2="13.85" y2="18.5" stroke="var(--logo-blue)" strokeWidth={2.5} />
      </g>
      <circle cx="22.75" cy="18.5" r="5.85" fill="var(--logo-orange)" />
      <path d="M14.2 21.7 L17.8 21.7 L16 25.1 Z" fill="var(--fg)" stroke="var(--fg)" strokeWidth={1.2} strokeLinejoin="round" />
    </svg>
  );
}
