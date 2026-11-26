// "Hi, I'm Marc from Acme" — the name a speaker introduces themself with,
// used to name an unnamed voice. Conservative: a missed introduction costs
// nothing, a wrong name is confusing.

const NOT_NAMES = new Set(
  "sorry sure happy glad not just going here there fine good great okay ok so also still really very afraid aware calling joining speaking looking trying working wondering new back done ready the a an in on from with responsible currently actually basically".split(
    " ",
  ),
);
// Lead words in any case, the name itself capitalized.
const EN = /\b(?:[Ii]['’]m|[Ii] am|[Mm]y name is|[Mm]y name['’]s|[Tt]his is|[Ii]t['’]s)\s+([A-Z][a-z]+(?:[- ][A-Z][a-z]+)?)\b/;
const FR = /\b(?:[Jj]e suis|[Jj]e m['’]appelle|[Mm]oi c['’]est|[Ii]ci c['’]est|[Cc]['’]est)\s+([A-ZÉÈ][a-zéèêëàâîïôöûüç]+(?:[- ][A-ZÉÈ][a-zéèêëàâîïôöûüç]+)?)(?![a-zéèêëàâîïôöûüç])/;
// 我叫王明 / 我是王经理 / 我是销售部的李娜 (a title or a 2-3 character name).
const ZH_CALLED = /我叫([一-龥]{2,3})(?=[，,。.！!\s]|$)/;
const ZH_TITLE = /我是(?:[一-龥]{1,6}的)?([一-龥]{1,2}(?:总|经理|老师|主任|博士|先生|女士|小姐))/;

/** @param {string} text @returns {string | null} */
export function introducedName(text) {
  const t = text.trim();
  for (const pattern of [EN, FR]) {
    const m = t.match(pattern);
    if (m && !NOT_NAMES.has(m[1].toLowerCase().split(/[- ]/)[0])) return m[1];
  }
  return t.match(ZH_CALLED)?.[1] ?? t.match(ZH_TITLE)?.[1] ?? null;
}
