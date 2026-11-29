import {
  useLayoutEffect,
  useRef,
  useState,
  type DependencyList,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";

type Rect = { x: number; y: number; w: number; h: number };

/**
 * Position of the active item inside a container, kept up to date when the
 * container or its items resize. The first placement has no transition, so
 * the highlight never slides in from the corner.
 */
export function useSlidingThumb(
  container: RefObject<HTMLElement | null>,
  selector: string,
  deps: DependencyList,
) {
  const [rect, setRect] = useState<Rect | null>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const active = el.querySelector<HTMLElement>(selector);
      if (!active || !active.offsetWidth) return setRect(null);
      setRect({
        x: active.offsetLeft,
        y: active.offsetTop,
        w: active.offsetWidth,
        h: active.offsetHeight,
      });
    };
    measure();
    const view = el.ownerDocument.defaultView ?? window;
    const Observer = (view as typeof window).ResizeObserver ?? ResizeObserver;
    const observer = new Observer(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    // Radix tabs mark the active trigger with data-state; follow it.
    const Mutations = (view as typeof window).MutationObserver ?? MutationObserver;
    const mutations = new Mutations(measure);
    mutations.observe(el, { subtree: true, attributes: true, attributeFilter: ["data-state", "aria-checked"] });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useLayoutEffect(() => {
    if (!rect || ready) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [rect, ready]);
  const style = rect
    ? { translate: `${rect.x}px ${rect.y}px`, width: rect.w, height: rect.h, opacity: 1 }
    : { opacity: 0 };
  return { style, ready: ready && !!rect };
}

/** A row of mutually exclusive options (a radio group with a sliding highlight). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
  size = "md",
  className,
  stretch = false,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; title?: string; disabled?: boolean }[];
  label: string;
  disabled?: boolean;
  /** "bar": the top bar's, 32px tall with 14px text. */
  size?: "sm" | "md" | "bar";
  className?: string;
  /** Fill the available width, every option the same share. */
  stretch?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const thumb = useSlidingThumb(ref, '[aria-checked="true"]', [value, options.length]);
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className={cn(
        "relative isolate inline-flex items-center rounded-[9px] bg-surface-2 p-[2px]",
        stretch ? "flex w-full" : "w-fit",
        disabled && "opacity-50",
        className,
      )}
    >
      <span
        aria-hidden
        data-ready={thumb.ready}
        style={thumb.style}
        className="thumb -z-10 rounded-[7px] bg-thumb shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.06)]"
      />
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={o.title}
            disabled={disabled || o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative inline-flex items-center justify-center gap-1.5 rounded-[7px] font-medium whitespace-nowrap outline-none transition-[color,opacity] duration-200 focus-visible:shadow-focus disabled:cursor-not-allowed [&_svg]:size-3.5 [&_svg]:shrink-0",
              size === "sm" ? "h-7 px-2.5 text-[13px]" : size === "bar" ? "h-7 px-3 text-[14px]" : "h-8 px-3 text-[13px]",
              stretch && "flex-1",
              on ? "text-fg" : "text-muted hover:text-fg",
              o.disabled && !on && "opacity-45 hover:text-muted",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] bg-surface px-1.5 font-sans text-[12px] font-medium text-muted shadow-[0_0_0_1px_var(--line-strong),0_1px_0_var(--line-strong)]",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
