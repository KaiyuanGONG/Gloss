import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Eases its width to fit what is inside, so a label that changes ("Start" to
 * "Stop", "Idle" to a running timer) widens or narrows its control smoothly
 * and the neighbours move with it instead of jumping.
 */
export function SmoothWidth({ children, className }: { children: ReactNode; className?: string }) {
  const inner = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setWidth(el.offsetWidth || undefined);
    measure();
    const view = el.ownerDocument.defaultView ?? window;
    const Observer = (view as typeof window).ResizeObserver ?? ResizeObserver;
    const observer = new Observer(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <span
      className={cn(
        "inline-flex overflow-hidden transition-[width] duration-300 ease-[var(--ease-out)]",
        className,
      )}
      style={{ width }}
    >
      <span ref={inner} className="inline-flex shrink-0 items-center gap-[inherit] whitespace-nowrap">
        {children}
      </span>
    </span>
  );
}
