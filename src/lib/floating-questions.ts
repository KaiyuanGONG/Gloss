import type { AnswerCard, Speakers, Utterance } from "./store";
import { sourceKey, wordKey } from "./transcript-revision.mjs";

export type FloatingPrompt = {
  id: string;
  question: string;
  at: number;
  answer?: AnswerCard;
  // Expire the notice on the original schedule without exposing the old reply.
  revised?: { utteranceId: string; finishedAt: number };
};

function continues(left: Utterance | undefined, right: Utterance | undefined) {
  if (!left || !right || right.at - left.at > 4000 || right.at < left.at) return false;
  if (left.channel !== right.channel || left.speaker !== right.speaker || left.spk !== right.spk) return false;
  return openQuestionFragment(left.en) || !/[.?！!？。]["”’)]*$/u.test(left.en.trim());
}

// ASR sometimes inserts a question mark in the middle of "How would you ...".
export const openQuestionFragment = (text: string) =>
  /(?:\b(?:of|from|without|to|with|for|and|but|the|your|our|their)|\b(?:how|what|why)\s+(?:can|could|would|do|did|will)\s+you|(?:你会如何|您会怎么|请问您|要怎么|怎样才能))[,，.?？。…]*$/iu.test(text.trim());

export function finishesPriorQuestion(prev: Utterance | undefined, row: Utterance) {
  return !!prev?.isQuestion && continues(prev, row) && openQuestionFragment(prev.en) &&
    !/^(?:what|when|who|why|how|where|can you|would you|could you|comment|pourquoi|请问|你会如何)\b/iu.test(row.en);
}

function joinFragments(left: string, right: string) {
  const space = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(left) &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(right) ? "" : " ";
  return left + space + right;
}

/** Join live fragments, but never expand an answer's saved source with later speech. */
export function floatingQuestions(rows: Utterance[], answers: AnswerCard[], auto: boolean, speakers: Speakers = {}) {
  const prompts: FloatingPrompt[] = [];
  const byRow = new Map<string, AnswerCard>();
  for (const card of answers) {
    if (card.utteranceId && card.mode !== "explain" && !byRow.has(card.utteranceId))
      byRow.set(card.utteranceId, card);
    if (card.typed && !card.utteranceId && !card.sourceRevised)
      prompts.push({ id: card.id, question: card.question, at: card.at, answer: card });
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], prev = rows[i - 1], next = rows[i + 1];
    if (next && finishesPriorQuestion(row, next)) continue;
    const continuation = finishesPriorQuestion(prev, row);
    const answer = byRow.get(row.id) ?? (continuation ? byRow.get(prev.id) : undefined);
    if (row.speaker === "me" || !(answer || row.addressed || (auto && (row.isQuestion || continuation)))) continue;
    let question = row.en;
    if (continuation || (continues(prev, row) && !prev.isQuestion && !prev.addressed && !byRow.has(prev.id)))
      question = joinFragments(continuation ? prev.en.replace(/[?？]$/u, "") : prev.en, question);
    if (continues(row, next) && !next.isQuestion && !next.addressed && !byRow.has(next.id))
      question = joinFragments(question, next.en);
    const prompt: FloatingPrompt = { id: row.id, question, at: row.at };
    if (answer) {
      // The key covers one row. A saved complete question may also cover
      // neighbours whose correction or removal leaves that key unchanged.
      const source = answer.utteranceId === row.id ? row : prev;
      const saved = wordKey(answer.question);
      const changed = answer.sourceRevised ||
        (answer.sourceKey && sourceKey(source, speakers) !== answer.sourceKey) ||
        (saved && saved !== wordKey(source.en) && saved !== wordKey(question));
      if (changed) prompt.revised = { utteranceId: source.id, finishedAt: answer.completedAt ?? answer.at };
      else {
        // A single-row snapshot cannot attest to an adjacent sentence. Keep
        // exactly what was asked. Legacy unversioned rows keep their labels.
        if (answer.sourceKey) prompt.question = saved ? answer.question : source.en;
        prompt.answer = answer;
      }
    }
    prompts.push(prompt);
  }
  return prompts.sort((a, b) => a.at - b.at);
}
