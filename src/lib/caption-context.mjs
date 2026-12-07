// Adjacent final rows can share one translation, shown once under the last of them. Keep each ASR text and
// timestamps intact for replay, and never rely on a remote channel alone for identity.
const repair = /^(?:(?:sorry[,，:]|i mean\b|sorry i meant\b|correction\b|pardon[,，:]|je (?:veux|voulais) dire\b|plutôt\b)|(?:不对|说错了|更正一下|我是说))/iu;
const unfinished = /(?:[…—,:，：、]|\.{2,}|\b(?:with|from|the|until|because|between|pour|avec|entre|parce que|jusqu'à)|(?:因为|以及|关于|取决于))[.!。]?$/iu;

/**
 * Context for translating one final row. `preceding` is the row before, as
 * background. When that row was left unfinished by the same voice (or this one
 * corrects it), the two share one translation: `joinedFrom` names the row before
 * and `lead` is the text its translation already covers (itself, plus any rows
 * it was joined with), so the pair reads as one passage.
 */
export function captionContext(rows, id) {
  const index = rows.findIndex(row => row.id === id);
  if (index <= 0) return {};
  const current = rows[index], prior = rows[index - 1];
  const gap = (current.heardAt ?? current.at) - (prior.heardAt ?? prior.at);
  if (gap < 0 || gap > 15_000 || current.tl !== prior.tl) return {};
  const preceding = prior.en.slice(-400);
  const lead = prior.joinedFrom && prior.translationLead ? prior.translationLead + " " + prior.en : prior.en;
  const sameSpeaker = current.channel === prior.channel && current.speaker === prior.speaker &&
    (current.spk ? current.spk === prior.spk : current.speaker === "me");
  if (sameSpeaker && gap <= 5000 && lead.length <= 320 &&
      (repair.test(current.en) || unfinished.test(prior.en.trimEnd()))) {
    return { preceding, joinedFrom: prior.id, lead };
  }
  return { preceding };
}
