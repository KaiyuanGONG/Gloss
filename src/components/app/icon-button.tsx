import { forwardRef, type ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Kbd } from "@/components/ui/segmented";

/** Icon-only button with an accessible name and a tooltip (plus its shortcut). */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonProps & { label: string; shortcut?: string; children: ReactNode }
>(function IconButton(
  { label, shortcut, children, size = "icon-sm", variant = "ghost", ...props },
  ref,
) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button ref={ref} size={size} variant={variant} aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-2">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
});
