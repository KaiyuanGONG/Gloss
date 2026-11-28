import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { useSlidingThumb } from "./segmented";
import { cn } from "@/lib/utils";

const Tabs = TabsPrimitive.Root;

/** A segmented strip whose highlight slides to the active tab. */
const TabsList = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, ref) => {
  const inner = React.useRef<HTMLDivElement>(null);
  React.useImperativeHandle(ref, () => inner.current!);
  const thumb = useSlidingThumb(inner, '[role="tab"][data-state="active"]', []);
  return (
    <TabsPrimitive.List
      ref={inner}
      className={cn(
        "relative isolate inline-flex h-8 items-center justify-center rounded-[9px] bg-surface-2 p-[2px] text-muted",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        data-ready={thumb.ready}
        style={thumb.style}
        className="thumb -z-10 rounded-[7px] bg-thumb shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.06)]"
      />
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-200 hover:text-fg focus-visible:shadow-focus focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40 data-[state=active]:text-fg [&_svg]:size-3.5",
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn("mt-0 outline-none data-[state=active]:animate-[swap-in_220ms_var(--ease-out)_both]", className)}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
