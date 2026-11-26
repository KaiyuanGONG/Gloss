import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "@/lib/utils";

type Ctx = {
  open: boolean;
  setOpen: (open: boolean) => void;
  id: string;
  root: React.RefObject<HTMLDivElement | null>;
};
const PopoverContext = createContext<Ctx | null>(null);
const usePopover = () => {
  const ctx = useContext(PopoverContext);
  if (!ctx) throw new Error("Popover parts must be inside <Popover>.");
  return ctx;
};

/**
 * A small anchored panel (no portal): it opens under its trigger, holds that
 * edge while open, closes on Escape or a click outside and gives focus back.
 */
export function Popover({
  open,
  onOpenChange,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const doc = root.current?.ownerDocument ?? document;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && root.current?.contains(target)) return;
      // Menus and selects opened from inside render elsewhere; keep open for them.
      if (target instanceof Element && target.closest("[data-radix-popper-content-wrapper]")) return;
      onOpenChange(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onOpenChange(false);
      root.current?.querySelector<HTMLElement>("[data-popover-trigger]")?.focus();
    };
    doc.addEventListener("pointerdown", onDown, true);
    doc.addEventListener("keydown", onKey, true);
    return () => {
      doc.removeEventListener("pointerdown", onDown, true);
      doc.removeEventListener("keydown", onKey, true);
    };
  }, [open, onOpenChange]);
  return (
    <PopoverContext.Provider value={{ open, setOpen: onOpenChange, id, root }}>
      <div ref={root} className={cn("relative inline-flex", className)}>
        {children}
      </div>
    </PopoverContext.Provider>
  );
}

export function PopoverTrigger({ children }: { children: ReactNode }) {
  const { open, setOpen, id } = usePopover();
  return (
    <Slot
      data-popover-trigger=""
      data-open={open ? "" : undefined}
      aria-expanded={open}
      aria-controls={id}
      aria-haspopup="dialog"
      onClick={() => setOpen(!open)}
    >
      {children}
    </Slot>
  );
}

export function PopoverContent({
  children,
  align = "start",
  className,
  label,
}: {
  children: ReactNode;
  align?: "start" | "end" | "center";
  className?: string;
  label: string;
}) {
  const { open, id } = usePopover();
  // Stays mounted through its exit so it can fade out where it was.
  const [mounted, setMounted] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) return setMounted(true);
    const timer = setTimeout(() => setMounted(false), 150);
    return () => clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    if (!open || !mounted) return;
    const first = ref.current?.querySelector<HTMLElement>(
      "button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea, [tabindex]:not([tabindex='-1'])",
    );
    first?.focus({ preventScroll: true });
  }, [open, mounted]);
  if (!mounted) return null;
  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-label={label}
      data-state={open ? "open" : "closed"}
      className={cn(
        "pop absolute top-[calc(100%+8px)] z-50 rounded-2xl bg-elevated p-1 text-fg shadow-elev-3 outline-none",
        align === "start" && "left-0 origin-top-left",
        align === "end" && "right-0 origin-top-right",
        align === "center" && "left-1/2 origin-top -translate-x-1/2",
        className,
      )}
    >
      {children}
    </div>
  );
}
