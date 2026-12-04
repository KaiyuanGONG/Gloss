import { useRef, useState } from "react";
import { X } from "lucide-react";
import { cleanNames } from "@/lib/addressed.mjs";
import { useTr } from "@/lib/i18n";

const separators = /[,，、;；\r\n]+/;

export function MeetingNamesInput({ names, onChange }: { names: string[]; onChange: (names: string[]) => void }) {
  const { tr: t } = useTr();
  const [pending, setPending] = useState("");
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const add = (value: string) => {
    onChange(cleanNames([...names, ...value.split(separators)]));
    setPending("");
  };
  const edit = (value: string) => {
    const parts = value.split(separators);
    const tail = parts.pop() ?? "";
    if (parts.length) onChange(cleanNames([...names, ...parts]));
    setPending(tail);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1.5 focus-within:ring-2 focus-within:ring-brand">
      {names.map(name => <span key={name} className="inline-flex items-center gap-1 rounded bg-surface-2 px-2 py-0.5">
        {name}
        <button type="button" aria-label={t(`移除称呼 ${name}`, `Remove name ${name}`)}
          onClick={() => { onChange(names.filter(n => n !== name)); input.current?.focus(); }}>
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </span>)}
      <input ref={input} className="min-w-24 flex-1 bg-transparent px-1 py-1 outline-none"
        aria-label={t("同事怎么称呼你", "What colleagues call you")} placeholder={t("添加称呼", "Add a name")}
        value={pending} onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={e => { composing.current = false; edit(e.currentTarget.value); }}
        onChange={e => composing.current ? setPending(e.target.value) : edit(e.target.value)}
        onKeyDown={e => {
          if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter" || separators.test(e.key)) { e.preventDefault(); add(pending); }
          if (e.key === "Backspace" && !pending && names.length) onChange(names.slice(0, -1));
        }}
        onPaste={e => {
          const pasted = e.clipboardData.getData("text");
          if (!separators.test(pasted)) return;
          e.preventDefault();
          const field = e.currentTarget;
          add(pending.slice(0, field.selectionStart ?? pending.length) + pasted + pending.slice(field.selectionEnd ?? pending.length));
        }}
        onBlur={() => { if (!composing.current && pending.trim()) add(pending); }} />
    </div>
  );
}
