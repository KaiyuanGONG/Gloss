import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Grouped settings, the way System Settings lays them out: a titled inset
 * group, one row per setting, label on the left and its control on the right.
 */
export function Group({
  title,
  footer,
  children,
  className,
}: {
  title?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("grid gap-1.5", className)}>
      {title && <h3 className="px-1 text-[12px] font-semibold text-muted">{title}</h3>}
      <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface dark:bg-white/[0.04] shadow-[0_0_0_1px_var(--line)]">
        {children}
      </div>
      {footer && <div className="px-1 text-[11.5px] leading-5 text-faint">{footer}</div>}
    </section>
  );
}

/** One setting. `stack` puts a wide control (a picker, a text box) under the label. */
export function Row({
  label,
  hint,
  children,
  stack = false,
  htmlFor,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
  htmlFor?: string;
  className?: string;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div
      className={cn(
        "px-3.5 py-2.5",
        stack ? "grid gap-2" : "flex min-h-11 items-center gap-4",
        className,
      )}
    >
      <Label htmlFor={htmlFor} className={cn("grid min-w-0 gap-0.5", !stack && "flex-1")}>
        <span className="text-[13px] text-fg">{label}</span>
        {hint && <span className="text-[11.5px] leading-[1.45] text-faint">{hint}</span>}
      </Label>
      {children !== undefined && (
        <div className={cn(stack ? "min-w-0" : "flex shrink-0 items-center gap-2")}>{children}</div>
      )}
    </div>
  );
}

/** A note inside the flow of settings: information, a warning or an error. */
export function Callout({
  tone = "info",
  children,
  className,
}: {
  tone?: "info" | "warn" | "danger" | "ok";
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className={cn(
        "flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-[12.5px] leading-5",
        tone === "info" && "bg-surface-2 text-muted",
        tone === "warn" && "bg-warn/10 text-warn",
        tone === "danger" && "bg-danger/10 text-danger",
        tone === "ok" && "bg-live/10 text-live",
        "[&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

export const selectClass =
  "h-8 min-w-0 rounded-[7px] bg-surface px-2.5 text-[13px] text-fg shadow-[0_0_0_1px_var(--line-strong)] outline-none transition-shadow focus-visible:shadow-focus disabled:opacity-50";
