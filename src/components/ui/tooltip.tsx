import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cn } from "@/lib/utils";

function TooltipProvider({
  delay = 400,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider> & {
  delay?: number;
}) {
  return (
    <TooltipPrimitive.Provider
      delayDuration={delay}
      skipDelayDuration={120}
      {...props}
    />
  );
}

const Tooltip = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ComponentRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> & {
    /** Where to render; the floating window passes its own body. */
    container?: Element | null;
  }
>(({ className, sideOffset = 8, container, ...props }, ref) => (
  <TooltipPrimitive.Portal container={container ?? undefined}>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      className={cn(
        "pop z-50 origin-[var(--radix-tooltip-content-transform-origin)] rounded-lg bg-elevated px-2.5 py-1.5 text-[13px] text-fg shadow-elev-2",
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
