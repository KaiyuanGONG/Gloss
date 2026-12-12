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
  const sameSpeaker = !current.speakerUncertain && !prior.speakerUncertain &&
    current.channel === prior.channel && current.speaker === prior.speaker &&
    (current.spk ? current.spk === prior.spk : current.speaker === "me");
  if (sameSpeaker && gap <= 5000 && lead.length <= 320 &&
      (repair.test(current.en) || unfinished.test(prior.en.trimEnd()))) {
    return { preceding, joinedFrom: prior.id, lead };
  }
  return { preceding };
}

/**
 * Compact speaker label for translation context (e.g. [Me], [Speaker A], [Marc], [Speaker ?], [Other]).
 * Returns empty string when no speaker or channel metadata exists.
 * @param {{ speaker?: string, channel?: string, spk?: string, speakerUncertain?: boolean, speakerRef?: {confirmed?: boolean} } | undefined} row
 * @param {Record<string, { name?: string }> | undefined} [speakers]
 * @returns {string}
 */
export function speakerTag(row, speakers) {
  if (!row) return "";
  if (row.speaker === "me") return "[Me]";
  if (row.speakerUncertain || (row.speakerRef && row.speakerRef.confirmed !== true)) return "[Speaker ?]";
  if (row.spk) {
    const cleanName = speakers?.[row.spk]?.name?.replace(/[\r\n[\]]+/g, " ").trim().slice(0, 40);
    return cleanName ? `[${cleanName}]` : `[Speaker ${row.spk}]`;
  }
  if (row.speaker === "them") return "[Other]";
  if (row.channel === "mic") return "[Me]";
  if (row.channel === "system") return "[Other]";
  return "";
}

/**
 * Formats preceding speech with speaker tags when speaker/channel metadata is present,
 * staying within 400 characters while preserving the Current speaker marker.
 * @param {string | undefined} preceding
 * @param {{ speaker?: string, channel?: string, spk?: string, speakerUncertain?: boolean } | undefined} prior
 * @param {{ speaker?: string, channel?: string, spk?: string, speakerUncertain?: boolean } | undefined} current
 * @param {Record<string, { name?: string }> | undefined} [speakers]
 * @returns {string | undefined}
 */
export function formatPreceding(preceding, prior, current, speakers) {
  if (!preceding) return undefined;
  const priorTag = speakerTag(prior, speakers);
  const currentTag = speakerTag(current, speakers);
  if (!priorTag && !currentTag) return preceding.slice(-400);
  const prefix = priorTag ? `${priorTag} ` : "";
  const suffix = currentTag ? `\nCurrent speaker: ${currentTag}` : "";
  const budget = Math.max(40, 400 - prefix.length - suffix.length);
  return `${prefix}${preceding.slice(-budget)}${suffix}`;
}
