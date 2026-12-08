import { useState, type SyntheticEvent } from "react";
import { Check, Merge, X } from "lucide-react";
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
import { formatSpeakerDisplay } from "@/lib/speech/speaker-cluster.mjs";
import type { SpeakerRef } from "@/lib/speech/contracts.ts";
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
export function SpeakerChip({ u, previousSpeakerRef }: { u: Utterance; previousSpeakerRef?: SpeakerRef | null }) {
  const { lang, tr: t } = useTr();
  const speakers = useGlossStore((s) => s.speakers);
  const farField = useGlossStore((s) => Boolean(s.config?.farField));
  const suggestion = useGlossStore((s) => (u.spk ? s.nameSuggestions[u.spk] : undefined));
  const [open, setOpen] = useState(false);
  if (u.speaker === "me")
    return <span className="text-[13px] font-semibold text-muted">{t("我", "Me")}</span>;
  if (farField) {
    const rawRef: SpeakerRef | null = u.speakerRef ?? (u.spk ? {
      id: u.spk,
      confirmed: Boolean(speakers[u.spk]?.name),
      ...(speakers[u.spk]?.name ? { name: speakers[u.spk]!.name } : {}),
      source: "embedding",
    } : null);
    const syncedName = (rawRef?.id && speakers[rawRef.id]?.name) || (u.spk && speakers[u.spk]?.name);
    const effectiveRef: SpeakerRef | null = rawRef
      ? {
          ...rawRef,
          ...(syncedName ? { confirmed: true, name: syncedName } : {}),
        }
      : null;
    const display = formatSpeakerDisplay(effectiveRef, {
      farField: true,
      previous: previousSpeakerRef ?? null,
      ui: lang,
    });
    const dialogId = u.spk ?? (effectiveRef?.id && effectiveRef.id !== "me" ? effectiveRef.id : undefined);
    return (
      <>
        {display.showSeparator && (
          <span data-speaker-separator className="text-[12px] font-medium text-faint" aria-hidden>
            {display.separator}
          </span>
        )}
        {display.showLabel ? (
          dialogId ? (
            <button
              type="button"
              data-speaker-confirm
              title={t("给这个声音起名字，或改正说话人", "Name this voice or correct the speaker")}
              onClick={() => setOpen(true)}
              className="-mx-1 -my-1 inline-flex h-8 items-center gap-1.5 rounded-md px-1 text-[13px] font-semibold transition-colors hover:bg-surface-2"
              style={{ color: voiceColor(u.spk) }}
            >
              <span className="size-[7px] rounded-full bg-current" />
              {display.label}
            </button>
          ) : (
            <span className="text-[13px] font-semibold text-muted">{display.label}</span>
          )
        ) : (
          dialogId && (
            <button
              type="button"
              data-speaker-confirm
              title={t("确认或命名说话人", "Confirm or name speaker")}
              onClick={() => setOpen(true)}
              className="-mx-1 -my-1 inline-flex h-7 items-center rounded-md px-1.5 text-[12px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
            >
              {t("说话人", "Speaker")}
            </button>
          )
        )}
        {suggestion && u.spk && !speakers[u.spk]?.name && <NameSuggestion voice={u.spk} name={suggestion.name} />}
        {open && dialogId && <SpeakerDialog u={{ ...u, spk: dialogId }} farField onClose={() => setOpen(false)} />}
      </>
    );
  }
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
        data-speaker-confirm
        title={t("给这个声音起名字，或改正说话人", "Name this voice or correct the speaker")}
        onClick={() => setOpen(true)}
        className="-mx-1 -my-1 inline-flex h-8 items-center gap-1.5 rounded-md px-1 text-[13px] font-semibold transition-colors hover:bg-surface-2"
        style={{ color: voiceColor(u.spk) }}
      >
        <span className="size-[7px] rounded-full bg-current" />
        {voiceLabel(u, speakers)}
      </button>
      {suggestion && !speakers[u.spk]?.name && <NameSuggestion voice={u.spk} name={suggestion.name} />}
      {open && <SpeakerDialog u={u} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A name heard in a self-introduction: used for the voice only once confirmed. */
function NameSuggestion({ voice, name }: { voice: string; name: string }) {
  const { tr: t } = useTr();
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <span
      data-name-suggestion={voice}
      onClick={stop}
      onKeyDown={stop}
      className="inline-flex h-6 items-center gap-0.5 rounded-full bg-surface-2 pr-0.5 pl-2 text-[12px] whitespace-nowrap text-muted"
    >
      {t(`是「${name}」吗？`, `"${name}"?`)}
      <button
        type="button"
        onClick={() => useGlossStore.getState().acceptSpeakerName(voice)}
        aria-label={t(`把说话人 ${voice} 命名为「${name}」`, `Name Speaker ${voice} "${name}"`)}
        title={t("确认这个名字", "Use this name")}
        className="inline-flex size-5 items-center justify-center rounded-full hover:bg-brand/12 hover:text-brand focus-visible:shadow-focus [&_svg]:size-3"
      >
        <Check />
      </button>
      <button
        type="button"
        onClick={() => useGlossStore.getState().dismissSpeakerName(voice)}
        aria-label={t(`说话人 ${voice} 不叫「${name}」`, `Speaker ${voice} is not "${name}"`)}
        title={t("不是这个名字", "Not this name")}
        className="inline-flex size-5 items-center justify-center rounded-full hover:bg-surface-3 hover:text-fg focus-visible:shadow-focus [&_svg]:size-3"
      >
        <X />
      </button>
    </span>
  );
}

function SpeakerDialog({ u, onClose, farField = false }: { u: Utterance; onClose: () => void; farField?: boolean }) {
  const { mergeVoices, setLineVoice } = useActions();
  const { tr: t } = useTr();
  const speakers = useGlossStore((s) => s.speakers);
  const lines = useGlossStore((s) => s.utterances.filter((x) => x.spk === u.spk || x.speakerRef?.id === u.spk).length);
  const id = u.spk!;
  const [name, setName] = useState(speakers[id]?.name ?? u.speakerRef?.name ?? "");
  const others = Object.keys(speakers).filter((k) => k !== id);
  const label = (k: string) => speakers[k]?.name || (farField ? t("另一位说话人", "Another speaker") : t(`声音 ${k}`, `Voice ${k}`));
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
            {speakers[id]?.name || (farField ? t("说话人", "Speaker") : t(`声音 ${id}`, `Voice ${id}`))}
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
