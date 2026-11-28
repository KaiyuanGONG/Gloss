import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] text-[15px] font-medium tracking-[-0.005em] outline-none transition-[color,background-color,box-shadow,scale,opacity] duration-150 ease-[var(--ease-out)] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 focus-visible:shadow-focus active:not-disabled:scale-[0.97]",
  {
    variants: {
      variant: {
        default: "bg-accent text-accent-fg shadow-elev-1 hover:bg-accent/88",
        brand:
          "bg-brand-fill text-brand-fg shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_1px_0_rgb(255_255_255/0.12)] hover:bg-[color-mix(in_oklab,var(--brand-fill)_90%,black)]",
        secondary: "bg-surface-2 text-fg hover:bg-surface-3",
        ghost: "text-muted hover:bg-surface-2 hover:text-fg",
        quiet: "text-muted hover:text-fg",
        outline: "bg-surface text-fg shadow-hairline-strong hover:bg-surface-2",
        live: "bg-live text-white hover:opacity-90",
        danger: "bg-danger/12 text-danger hover:bg-danger/18",
        rec: "bg-rec/12 text-rec hover:bg-rec/18",
      },
      size: {
        default: "h-10 px-4",
        sm: "h-8 px-3",
        lg: "h-12 rounded-xl px-5 text-[15px]",
        icon: "size-10",
        "icon-sm": "size-8 rounded-lg",
        "icon-xs": "size-8 rounded-md [&_svg]:size-3.5",
        xs: "h-8 rounded-md px-2 text-[13px] [&_svg]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
