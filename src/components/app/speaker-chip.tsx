import { useState } from "react";
import { Check, Merge } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useActions } from "@/hooks/meeting-context";
import { tr, useTr } from "@/lib/i18n";
import { useGlossStore, type Utterance } from "@/lib/store";
import { cn } from "@/lib/utils";
import { enCount } from "@/lib/count.mjs";

/** One color per voice, in the order they first spoke. */
export const voiceColor = (spk?: string) =>
  spk && /^[A-H]$/.test(spk) ? `var(--voice-${spk.toLowerCase()})` : "var(--voice-a)";

/** "Marc", "对方 B" / "Speaker B": how a voice is shown. */
export function voiceLabel(u: Pick<Utterance, "spk" | "speaker">, names: Record<string, { name?: string }>) {
  if (!u.spk) return u.speaker === "me" ? tr("我", "Me") : tr("对方", "Them");
  return names[u.spk]?.name || `${u.speaker === "them" ? tr("对方", "Them") : tr("说话人", "Speaker")} ${u.spk}`;
}

/** Who said a line; a voice can be named, merged or corrected from here. */
export function SpeakerChip({ u }: { u: Utterance }) {
  const { tr: t } = useTr();
  const speakers = useGlossStore((s) => s.speakers);
  const [open, setOpen] = useState(false);
  if (u.speaker === "me")
    return <span className="text-[13px] font-semibold text-muted">{t("我", "Me")}</span>;
  if (!u.spk)
    return u.speaker === "them" ? (
      <span className="text-[13px] font-semibold" style={{ color: voiceColor("A") }}>
        {t("对方", "Them")}
      </span>
    ) : null;
  return (
    <>
      <button
        type="button"
        title={t("给这个声音起名字，或改正说话人", "Name this voice or correct the speaker")}
        onClick={() => setOpen(true)}
        className="-mx-1 -my-1 inline-flex h-8 items-center gap-1.5 rounded-md px-1 text-[13px] font-semibold transition-colors hover:bg-surface-2"
        style={{ color: voiceColor(u.spk) }}
      >
        <span className="size-[7px] rounded-full bg-current" />
        {voiceLabel(u, speakers)}
      </button>
      {open && <SpeakerDialog u={u} onClose={() => setOpen(false)} />}
    </>
  );
}

function SpeakerDialog({ u, onClose }: { u: Utterance; onClose: () => void }) {
  const { mergeVoices, setLineVoice } = useActions();
  const { tr: t } = useTr();
  const speakers = useGlossStore((s) => s.speakers);
  const lines = useGlossStore((s) => s.utterances.filter((x) => x.spk === u.spk).length);
  const id = u.spk!;
  const [name, setName] = useState(speakers[id]?.name ?? "");
  const others = Object.keys(speakers).filter((k) => k !== id);
  const label = (k: string) => speakers[k]?.name || t(`声音 ${k}`, `Voice ${k}`);
  const saveName = () => {
    useGlossStore.getState().nameSpeaker(id, name);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ background: voiceColor(id) }} />
            {t(`声音 ${id}`, `Voice ${id}`)}
          </DialogTitle>
          <DialogDescription>
            {t(
              `按声纹自动区分，本场共 ${lines} 句。名字会用在转写、回答和会后整理里。`,
              `Told apart by voiceprint; ${enCount(lines, "line")} in this meeting. The name is used in the transcript, answers and minutes.`,
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveName();
          }}
        >
          <Input
            autoFocus
            value={name}
            placeholder={t("例如：Marc（采购）", "e.g. Marc (procurement)")}
            onChange={(e) => setName(e.target.value)}
            aria-label={t("说话人名字", "Speaker name")}
          />
          <Button type="submit" variant="brand" size="sm" className="h-9">
            <Check />
            {t("保存", "Save")}
          </Button>
        </form>
        {others.length > 0 && (
          <div className="grid gap-2 border-t border-line pt-4">
            <p className="text-[13px] text-muted">
              {t("同一个人被分成了两个声音？合并后所有句子归到另一个名下：", "One person heard as two voices? Merge, and every line moves to the other:")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {others.map((k) => (
                <Button
                  key={k}
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    mergeVoices(id, k);
                    onClose();
                  }}
                >
                  <Merge />
                  {t(`并入 ${label(k)}`, `Merge into ${label(k)}`)}
                </Button>
              ))}
            </div>
            <p className={cn("mt-1 text-[13px] text-muted")}>{t("只有这一句认错了人？改成：", "Only this line is wrong? Change it to:")}</p>
            <div className="flex flex-wrap gap-1.5">
              {others.map((k) => (
                <Button
                  key={k}
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setLineVoice(u.id, k);
                    onClose();
                  }}
                >
                  <span className="size-2 rounded-full" style={{ background: voiceColor(k) }} />
                  {label(k)}
                </Button>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
