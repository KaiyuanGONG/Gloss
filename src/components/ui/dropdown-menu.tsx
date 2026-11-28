import * as React from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { cn } from "@/lib/utils";

const CloseMenu = React.createContext<() => void>(() => {});

/** The menu's own open state, so that its content can close it (see the Escape note below). */
function DropdownMenu({ onOpenChange, ...props }: Omit<React.ComponentProps<typeof Menu.Root>, "open" | "defaultOpen">) {
  const [open, setOpen] = React.useState(false);
  const change = React.useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const close = React.useCallback(() => change(false), [change]);
  return (
    <CloseMenu.Provider value={close}>
      <Menu.Root open={open} onOpenChange={change} {...props} />
    </CloseMenu.Provider>
  );
}
const DropdownMenuTrigger = Menu.Trigger;

const DropdownMenuContent = React.forwardRef<
  React.ComponentRef<typeof Menu.Content>,
  React.ComponentPropsWithoutRef<typeof Menu.Content>
>(({ className, sideOffset = 6, onKeyDown, ...props }, ref) => {
  const close = React.useContext(CloseMenu);
  return (
    <Menu.Portal>
      <Menu.Content
        ref={ref}
        sideOffset={sideOffset}
        className={cn(
          "pop z-50 min-w-52 origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-xl bg-elevated p-1.5 text-fg shadow-elev-3 outline-none",
          className,
        )}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          // A tooltip that is still showing takes the Escape meant for the menu.
          if (event.key === "Escape") close();
        }}
        {...props}
      />
    </Menu.Portal>
  );
});
DropdownMenuContent.displayName = Menu.Content.displayName;

/**
 * Runs once the menu is gone from the page. While it is still closing it
 * holds the page's pointer events and takes Escape: a dialog opened then
 * would not close on Escape, and would leave the page locked when it does.
 */
function afterMenu(target: EventTarget | null, run: () => void) {
  const doc = (target as Node | null)?.ownerDocument ?? document;
  const view = doc.defaultView ?? window;
  let frames = 0;
  const wait = () => {
    if (doc.querySelector("[data-radix-menu-content]") && ++frames < 90) view.requestAnimationFrame(wait);
    else run();
  };
  view.requestAnimationFrame(wait);
}

const DropdownMenuItem = React.forwardRef<
  React.ComponentRef<typeof Menu.Item>,
  React.ComponentPropsWithoutRef<typeof Menu.Item>
>(({ className, onSelect, ...props }, ref) => (
  <Menu.Item
    ref={ref}
    onSelect={onSelect && ((event) => afterMenu(event.target, () => onSelect(event)))}
    className={cn(
      "flex h-8 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[15px] outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-brand-fill data-[highlighted]:text-brand-fg [&_svg]:size-4 [&_svg]:text-muted data-[highlighted]:[&_svg]:text-brand-fg [&_.menu-hint]:text-faint data-[highlighted]:[&_.menu-hint]:text-brand-fg/80",
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = Menu.Item.displayName;

const DropdownMenuLabel = React.forwardRef<
  React.ComponentRef<typeof Menu.Label>,
  React.ComponentPropsWithoutRef<typeof Menu.Label>
>(({ className, ...props }, ref) => (
  <Menu.Label
    ref={ref}
    className={cn("px-2.5 pt-1.5 pb-1 text-[12px] font-medium text-faint", className)}
    {...props}
  />
));
DropdownMenuLabel.displayName = Menu.Label.displayName;

const DropdownMenuSeparator = React.forwardRef<
  React.ComponentRef<typeof Menu.Separator>,
  React.ComponentPropsWithoutRef<typeof Menu.Separator>
>(({ className, ...props }, ref) => (
  <Menu.Separator ref={ref} className={cn("mx-2 my-1 h-px bg-line", className)} {...props} />
));
DropdownMenuSeparator.displayName = Menu.Separator.displayName;

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
};
