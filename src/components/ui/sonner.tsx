import { Toaster as Sonner } from "sonner";
import { resolvedTheme, useAppearance } from "@/lib/appearance";

export function Toaster() {
  const theme = useAppearance((s) => s.theme);
  return (
    <Sonner
      theme={resolvedTheme(theme)}
      position="bottom-center"
      toastOptions={{
        classNames: {
          toast: "!rounded-[14px] !bg-elevated !text-fg !border-0 !shadow-elev-3 !text-[13px]",
          description: "!text-muted",
        },
      }}
    />
  );
}
