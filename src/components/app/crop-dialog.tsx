import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useActions } from "@/hooks/meeting-context";
import { useTr } from "@/lib/i18n";
import { useGlossStore, type Crop } from "@/lib/store";

/** A still frame of the shared screen, as a data URL. */
async function grabFrame(stream: MediaStream) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  if (video.readyState < 2)
    await new Promise((r) => video.addEventListener("loadeddata", r, { once: true }));
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")?.drawImage(video, 0, 0);
  video.srcObject = null;
  return canvas.toDataURL("image/jpeg", 0.85);
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Drag a rectangle over the shared screen to recognize only that part. */
export function CropDialog() {
  const { setCrop } = useActions();
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.cropOpen);
  const stream = useGlossStore((s) => s.screenStream);
  const saved = useGlossStore((s) => s.crop);
  const [frame, setFrame] = useState("");
  const [rect, setRect] = useState<Crop | null>(saved);
  const area = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setRect(saved);
    setFrame("");
    if (stream) void grabFrame(stream).then(setFrame).catch(() => setFrame(""));
    // Once per opening: the saved crop and the stream are read as they are then.
  }, [open]);

  const point = (e: React.PointerEvent) => {
    const box = area.current!.getBoundingClientRect();
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    };
  };
  const close = () => useGlossStore.setState({ cropOpen: false });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t("框选识别区域", "Choose the area to read")}</DialogTitle>
          <DialogDescription>
            {t(
              "在画面上拖出一个框，只识别框内的内容，例如只看幻灯片，不看聊天栏和摄像头。",
              "Drag a box over the picture to read only what is inside, for example just the slides and not the chat or cameras.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div
          ref={area}
          className="relative cursor-crosshair touch-none overflow-hidden rounded-xl bg-surface-2 shadow-[0_0_0_1px_var(--line)] select-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = point(e);
            setRect({ ...start.current, w: 0, h: 0 });
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const p = point(e),
              s = start.current;
            setRect({
              x: Math.min(s.x, p.x),
              y: Math.min(s.y, p.y),
              w: Math.abs(p.x - s.x),
              h: Math.abs(p.y - s.y),
            });
          }}
          onPointerUp={() => {
            start.current = null;
          }}
        >
          {frame ? (
            <img src={frame} alt={t("当前共享画面", "The shared screen")} draggable={false} className="block w-full" />
          ) : (
            <div className="flex aspect-video items-center justify-center text-[15px] text-muted">
              {stream ? t("正在获取画面…", "Getting the picture…") : t("请先共享屏幕", "Share a screen first")}
            </div>
          )}
          {rect && rect.w > 0.01 && rect.h > 0.01 && (
            <div
              className="pointer-events-none absolute rounded-sm shadow-[0_0_0_2px_var(--brand),0_0_0_9999px_rgb(0_0_0/0.45)]"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            onClick={() => {
              setCrop(null);
              close();
            }}
          >
            {t("读整个画面", "Use the whole screen")}
          </Button>
          <Button variant="secondary" size="sm" onClick={close}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            variant="brand"
            size="sm"
            disabled={!rect || rect.w < 0.05 || rect.h < 0.05}
            onClick={() => {
              setCrop(rect);
              close();
            }}
          >
            {t("只读框内", "Read this area")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
