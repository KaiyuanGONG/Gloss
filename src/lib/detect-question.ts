const EN_START =
  /^(what|what's|whats|why|how|when|where|who|which|whose|whom|can|could|would|will|do|does|did|is|are|was|were|should|shall|may|might|have|has|had|tell|explain|walk|describe|clarify|any chance)\b/i;
const EN_MID =
  /(?:^|[.!?…—,:]\s+)((?:what|what's|why|how|when|where|who|which|can you|could you|would you|will you)\b)/i;

// "Est-ce que…", "Pouvez-vous…", "Qu'est-ce…", "Combien…".
const FR_START =
  /^(qu'est-ce|qu’est-ce|est-ce|quel|quelle|quels|quelles|quoi|pourquoi|comment|quand|où|ou est|qui|combien|lequel|laquelle|pourriez|pouvez|pourrais|peux|avez|as-tu|êtes|es-tu|savez|sais-tu|expliquez|dites|racontez)\b/iu;
const FR_INVERSION =
  /^[\p{L}']+-(vous|tu|il|elle|ils|elles|on|je|nous)\b/iu;
const FR_MID =
  /(?:^|[.!?…—,:]\s+)(est-ce que|qu'est-ce que|qu’est-ce que|pouvez-vous|pourriez-vous|comment|pourquoi|combien)\b/iu;

const ZH_ASK =
  /(什么|怎么|怎样|为什么|为何|哪|谁|几[个点时天位]|多少|多久|多大|是否|能不能|可不可以|可以吗|有没有|是不是|会不会|要不要|对不对|好不好|行不行|请问|请教|如何)/;
const ZH_END = /[吗呢么嘛][。.!！]?$/;
// "我不知道他是谁" and "没什么问题" mention a question word without asking.
const ZH_EMBEDDED =
  /(不知道|不清楚|不确定|不管|无论|没什么|不怎么|怎么也|什么都|谁都|哪儿都|哪里都)/;

const QUESTION_MARK = /[?？¿]/;

/**
 * Whether a recognized sentence is a question. Speech recognition often drops
 * the question mark, so each language also has interrogative patterns.
 * `lang` is the meeting language; "auto" checks every pattern.
 */
export function isQuestion(text: string, lang = "en"): boolean {
  const t = text.trim();
  if (!t) return false;
  if (QUESTION_MARK.test(t)) return true;
  const first = (t.split(/[.!。！]/)[0] ?? t).trim();
  const all = lang === "auto";
  if ((all || lang === "en-fr" || lang === "en") && (EN_START.test(first) || EN_MID.test(t)))
    return true;
  if (
    (all || lang === "en-fr" || lang === "fr") &&
    (FR_START.test(first) || FR_INVERSION.test(first) || FR_MID.test(t))
  )
    return true;
  if (
    (all || lang === "zh") &&
    (ZH_END.test(t) || (ZH_ASK.test(t) && !ZH_EMBEDDED.test(t)))
  )
    return true;
  return false;
}

export function extractQuestion(text: string): string {
  const t = text.trim();
  if (!t) return t;
  const parts = t.split(/(?<=[?？])/);
  const withMark = parts.find((p) => QUESTION_MARK.test(p));
  if (withMark) return withMark.trim();
  return t;
}
