import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTr } from "@/lib/i18n";

export function ConfirmDialog({
  open,
  title,
  description,
  confirm,
  onConfirm,
  onOpenChange,
  tone = "danger",
  secondary,
}: {
  open: boolean;
  title: string;
  description: string;
  confirm: string;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  tone?: "danger" | "brand";
  /** A second way out, e.g. "delete without saving". */
  secondary?: { label: string; onClick: () => void };
}) {
  const { tr: t } = useTr();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" hideClose onOpenAutoFocus={(event) => {
        if (tone === "danger" && cancel.current) {
          event.preventDefault();
          cancel.current.focus();
        }
      }}>
        <DialogHeader className="pr-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="pt-1">
          {secondary && (
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto text-danger hover:bg-danger/10 hover:text-danger"
              onClick={() => {
                secondary.onClick();
                onOpenChange(false);
              }}
            >
              {secondary.label}
            </Button>
          )}
          <Button ref={cancel} variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            variant={tone}
            size="sm"
            autoFocus={tone !== "danger"}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
