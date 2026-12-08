import { memo, useMemo, useRef } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { activeGlossaryEntries, findTerms, type TermMatch } from "@/lib/glossary.mjs";
import { placeNotes, type HardWord } from "@/lib/hard-words.mjs";
import { useTr } from "@/lib/i18n";
import { useGlossStore } from "@/lib/store";
import { cn } from "@/lib/utils";

type Part =
  | { text: string }
  | { text: string; term: TermMatch }
  | { text: string; gloss: string };

/**
 * Speech with glossary terms underlined (hover: translation and definition)
 * and, for languages the user follows, short glosses above the hard words.
 */
export const TermText = memo(function TermText({
  text,
  notes,
}: {
  text: string;
  notes?: HardWord[];
}) {
  const glossary = useGlossStore((s) => s.glossary);
  const activePresetId = useGlossStore((s) => s.config?.activePresetId);
  const parts = useMemo(() => {
    const terms = findTerms(text, activeGlossaryEntries(glossary, activePresetId));
    // Glossary terms win where both mark the same words.
    const glosses = placeNotes(text, notes).filter(
      (g) => !terms.some((t) => g.start < t.end && t.start < g.end),
    );
    const marks = [
      ...terms.map((t) => ({ start: t.start, end: t.end, term: t })),
      ...glosses.map((g) => ({ start: g.start, end: g.end, gloss: g.t })),
    ].sort((a, b) => a.start - b.start);
    const out: Part[] = [];
    let at = 0;
    for (const m of marks) {
      if (m.start > at) out.push({ text: text.slice(at, m.start) });
      const piece = text.slice(m.start, m.end);
      out.push("term" in m ? { text: piece, term: m.term! } : { text: piece, gloss: m.gloss! });
      at = m.end;
    }
    if (at < text.length) out.push({ text: text.slice(at) });
    return out;
  }, [text, glossary, activePresetId, notes]);
  return (
    <>
      {parts.map((p, i) =>
        "term" in p ? (
          <Term key={i} match={p.term}>
            {p.text}
          </Term>
        ) : "gloss" in p ? (
          <ruby key={i} className="hard-word">
            {p.text}
            <rt>{p.gloss}</rt>
          </ruby>
        ) : (
          p.text
        ),
      )}
    </>
  );
});

function Term({ match, children }: { match: TermMatch; children: string }) {
  const { tr: t } = useTr();
  const ref = useRef<HTMLSpanElement>(null);
  const { entry, exact } = match;
  const translation =
    entry.translation && entry.translation !== entry.term ? entry.translation : "";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          ref={ref}
          tabIndex={0}
          className={cn(
            "cursor-help rounded-[3px] underline decoration-1 underline-offset-[3px] outline-none focus-visible:bg-brand/10",
            exact
              ? "decoration-brand/50 decoration-dotted hover:bg-brand/8"
              : "decoration-warn decoration-wavy hover:bg-warn/10",
          )}
        >
          {children}
        </span>
      </TooltipTrigger>
      {/* In the floating window the tooltip belongs to that window's page. */}
      <TooltipContent container={ref.current?.ownerDocument.body} className="max-w-72 leading-5">
        {!exact && (
          <p className="mb-1 font-medium text-warn">
            {t(`可能是「${entry.term}」（识别有误）`, `Probably "${entry.term}" (misheard)`)}
          </p>
        )}
        <p className="font-medium">
          {entry.term}
          {translation && <span className="font-normal text-muted"> · {translation}</span>}
        </p>
        {entry.definition && <p className="mt-1 text-muted">{entry.definition}</p>}
        {entry.docName && (
          <p className="mt-1 text-[12px] text-faint">{t(`来自 ${entry.docName}`, `From ${entry.docName}`)}</p>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
