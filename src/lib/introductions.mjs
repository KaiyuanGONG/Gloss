// "Hi, I'm Marc from Acme" — the name a speaker introduces themself with,
// offered to the user as the name of an unnamed voice. Conservative: a missed
// introduction costs nothing, a wrong name is confusing. Only phrasings that
// introduce a person count: "c'est Lyon", "It's Doliprane" or "This is Paris"
// name places, products and drugs as often as people.

const NOT_NAMES = new Set(
  "sorry sure happy glad not just going here there fine good great okay ok so also still really very afraid aware calling joining speaking looking trying working wondering new back done ready the a an in on from with responsible currently actually basically".split(
    " ",
  ),
);
// Lead words in any case, the name itself capitalized.
const EN = /\b(?:[Ii]['’]m|[Ii] am|[Mm]y name is|[Mm]y name['’]s)\s+([A-Z][a-z]+(?:[- ][A-Z][a-z]+)?)\b/;
const FR = /\b(?:[Jj]e suis|[Jj]e m['’]appelle|[Mm]oi c['’]est|[Mm]on (?:pr[ée]nom|nom) (?:est|c['’]est))\s+([A-ZÉÈ][a-zéèêëàâîïôöûüç]+(?:[- ][A-ZÉÈ][a-zéèêëàâîïôöûüç]+)?)(?![a-zéèêëàâîïôöûüç])/;
// 我叫王明 / 我是王经理 / 我是销售部的李娜 (a title or a 2-3 character name).
const ZH_CALLED = /我叫([一-龥]{2,3})(?=[，,。.！!\s]|$)/;
const ZH_TITLE = /我是(?:[一-龥]{1,6}的)?([一-龥]{1,2}(?:总|经理|老师|主任|博士|先生|女士|小姐))/;

/**
 * @param {string} text
 * @param {Iterable<string>} [terms] glossary terms and aliases: a drug, product
 *   or place on the list is not a name, even after "je suis".
 * @returns {string | null}
 */
export function introducedName(text, terms = []) {
  const t = text.trim();
  const known = new Set([...terms].map(term => term.trim().toLocaleLowerCase()).filter(Boolean));
  const isName = (/** @type {string} */ name) => !known.has(name.toLocaleLowerCase()) &&
    !name.split(/[- ]/).some(part => known.has(part.toLocaleLowerCase()));
  for (const pattern of [EN, FR]) {
    const m = t.match(pattern);
    if (m && !NOT_NAMES.has(m[1].toLowerCase().split(/[- ]/)[0]) && isName(m[1])) return m[1];
  }
  const zh = t.match(ZH_CALLED)?.[1] ?? t.match(ZH_TITLE)?.[1] ?? null;
  return zh && isName(zh) ? zh : null;
}
