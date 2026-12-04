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
import { api } from "@/lib/ai";
import { useTr } from "@/lib/i18n";
import { FULL_EDGE, sampleOf } from "@/lib/image";
import { stableTextBoxes, textCrop } from "@/lib/screen-content.mjs";
import { useScreenPrefs } from "@/lib/screen-prefs";
import { useGlossStore, type Crop } from "@/lib/store";

/** A still frame of the shared screen, as a data URL. */
async function grabFrame(stream: MediaStream, signal: AbortSignal) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const release = () => { video.pause(); video.srcObject = null; };
  signal.addEventListener("abort", release, { once: true });
  try {
    await video.play();
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, FULL_EDGE / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return { image: canvas.toDataURL("image/jpeg", 0.82), sample: sampleOf(video) };
  } finally { signal.removeEventListener("abort", release); release(); }
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Drag a rectangle over the shared screen to recognize only that part. */
export function CropDialog() {
  const { setCrop, stopScreen } = useActions();
  const { tr: t } = useTr();
  const open = useGlossStore((s) => s.cropOpen);
  const stream = useGlossStore((s) => s.screenStream);
  const saved = useGlossStore((s) => s.crop);
  const [frame, setFrame] = useState("");
  const [suggested, setSuggested] = useState<Crop | null>(null);
  const [rect, setRect] = useState<Crop | null>(saved);
  const area = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!open || !stream) return;
    const request = new AbortController();
    setRect(saved);
    setFrame("");
    setSuggested(null);
    void grabFrame(stream, request.signal).then(async snap => {
      if (request.signal.aborted) return;
      setFrame(snap.image);
      const [reading, later] = await Promise.all([
        api<{ boxes: Crop[] }>("/api/screens/inspect", {
          method: "POST", body: JSON.stringify({ image: snap.image.split(",")[1] }), signal: request.signal,
        }),
        new Promise(resolve => setTimeout(resolve, 750)).then(() => {
          request.signal.throwIfAborted();
          return grabFrame(stream, request.signal);
        }),
      ]);
      if (!request.signal.aborted) {
        const proposal = textCrop(stableTextBoxes(reading.boxes, snap.sample, later.sample));
        setSuggested(proposal);
        setRect(current => current ?? proposal);
      }
    }).catch(() => { /* Choosing the whole screen or dragging also works without OCR. */ });
    return () => request.abort();
  }, [open, stream, saved]);

  const point = (e: React.PointerEvent) => {
    const box = area.current!.getBoundingClientRect();
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    };
  };
  const close = () => {
    if (useScreenPrefs.getState().choosing) stopScreen();
    useGlossStore.setState({ cropOpen: false });
  };
  const apply = (value: Crop | null) => {
    setCrop(value);
    useScreenPrefs.setState({ choosing: false });
    useGlossStore.setState({ cropOpen: false });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t("读哪一块画面？", "Which area should Gloss read?")}</DialogTitle>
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
            onClick={() => apply(null)}
          >
            {t("读整个画面", "Use the whole screen")}
          </Button>
          {suggested && <Button variant="secondary" size="sm" onClick={() => setRect(suggested)}>
            {t("采用建议范围", "Use suggested area")}
          </Button>}
          <Button variant="secondary" size="sm" onClick={close}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            variant="brand"
            size="sm"
            disabled={!rect || rect.w < 0.05 || rect.h < 0.05}
            onClick={() => apply(rect)}
          >
            {t("只读框内", "Read this area")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
