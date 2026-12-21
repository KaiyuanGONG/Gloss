import { referencesProblem, referencesVisual } from "./question-screen.mjs";

/**
 * @typedef {"grounded" | "solve" | "mixed"} AnswerIntent
 * @typedef {{question?: string, scene?: string, mode?: string, explicitSolve?: boolean}} Question
 */

// A question about a past technical project still needs evidence. Only a
// request to apply that experience to a new problem should use both tracks.
const experience = [
  /简历|履历|经历|经验|做过|负责过|参与过|(?:以前|之前|过去|以往|上个|上一?家).{0,12}(?:项目|工作|公司|团队|设计|实现)/,
  /\b(?:cv|resume|(?:your|my|past|previous|prior|professional|work|project|personal|relevant) experience|past projects?|previous (?:projects?|jobs?|roles?|companies|company)|last (?:job|project|role)|you (?:built|designed|implemented|worked on)|did you (?:build|design|implement|use)|a time (?:when )?you)\b/iu,
  /(?<!\p{L})(?:résumé|(?:votre|ton|mon|son) expérience|expérience (?:passée|professionnelle)|parcours|(?:anciens?|précédents?) (?:projets?|postes?)|projets? précédents?)(?!\p{L})/iu,
];
const applyExperience = /结合|借鉴|基于|参考|根据|用.{0,8}(?:经验|经历)|(?<!\p{L})(?:based on|drawing (?:on|from)|using|apply|given|from your|d['’]après|en (?:utilisant|combinant|vous basant sur|te basant sur)|à partir de|selon)(?!\p{L})/iu;
const currentProblem = /[这那](?:道|个)?题|这段|这个|这里|此处|眼前|当前|\b(?:this|here|ce|cette|cet|ici)\b/iu;
const personnel = /离职|离开上家|薪资|薪水|工资|待遇|(?<!\p{L})(?:salary|compensation|leave your|left your|salaire|rémunération|quitté)(?!\p{L})/iu;
const commitments = /报价|折扣|合同|承诺|\b(?:pricing|price quote|discount|contract|commitments?|slas?|devis|contrat|engagements?)\b/iu;
const recap = /(?:刚才|会上|之前).{0,14}(?:说了|提到|讨论|决定|约定|达成)|\b(?:did we (?:say|agree|decide|discuss)|was (?:agreed|decided|discussed)|avons-nous (?:décidé|convenu|discuté))/iu;
const solutionTask = /手撕|编程题|动态规划|系统设计|(?:如何|怎么|怎样|请|现场)(?:去)?(?:设计|实现|优化|求解)|设计一个|推导|推演|排查|超时|调试|\b(?:system design|design (?:a|an|the)|implement|debug|optimi[sz]e|derive|solve|times? out|timing out|dynamic programming|concevoir|implémenter|déboguer|optimiser|résoudre|démontrer|dériver)\b/iu;
const chartReasoning = /(?:分析|解读|解释).{0,8}(?:图表|曲线|柱状图)|\b(?:explain|interpret|analyse|analyze|expliquer|interpréter|analyser) (?:this|the|ce|cette) (?:graph|chart|diagram|graphique|courbe|schéma)\b/iu;
const approach = /(?:(?:说说|讲讲|谈谈|告诉我(?:一下)?).{0,8}(?:思路|解法|想法)(?:是(?:什么|啥|怎样))?|(?:你的|解题)(?:思路|解法|想法)(?:是(?:什么|啥|怎样))?|怎么想的|\b(?:what['’]s your approach|how would you approach (?:this|it)|walk me through your (?:thoughts|thinking|approach)|quelle est (?:votre|ton) approche))\s*[?？。.!！~]*$/iu;

/**
 * Classify the words of the question, without timers, model calls or state.
 * @param {Question & {hasActiveScreen?: boolean}} [input]
 * @returns {{intent: AnswerIntent, problemOrVisualRef: boolean}}
 */
export function classifyAnswerIntent({
  question = "", scene = "general", mode = "reply", hasActiveScreen = false, explicitSolve = false,
} = {}) {
  const visual = referencesVisual(question);
  const problem = referencesProblem(question) ||
    (hasActiveScreen && scene === "interview" && mode === "reply" && approach.test(question));
  const problemOrVisualRef = visual || problem;
  if (explicitSolve === true) return { intent: "solve", problemOrVisualRef };
  if (personnel.test(question)) return { intent: "grounded", problemOrVisualRef: false };
  const task = solutionTask.test(question) || chartReasoning.test(question);
  const past = experience.some(pattern => pattern.test(question));
  if (past && applyExperience.test(question) && (task || visual || (problem && currentProblem.test(question))))
    return { intent: "mixed", problemOrVisualRef };
  // A mention of an API or algorithm in a résumé, contract or recap is
  // insufficient reason to send an image. An explicit slide reference remains valid.
  if (past || commitments.test(question) || recap.test(question))
    return { intent: "grounded", problemOrVisualRef: visual };
  return { intent: problem || task ? "solve" : "grounded", problemOrVisualRef };
}

/** Shared with server continuations. Keep the original three positional arguments. */
export function answerBudget(mode, deep, withWeb, intent = "grounded") {
  if (mode === "addressed") return 500;
  if (deep) return withWeb ? 2400 : 1800;
  const technical = intent === "solve" || intent === "mixed";
  if (mode === "explain") return technical ? 1500 : 1100;
  if (technical) return 1800;
  return withWeb ? 900 : 850;
}

/**
 * candidateScreen is the card selected for this question, if available.
 * Attaching an image is a request, independent of whether the capture succeeds.
 * localVisionAllowed must only be supplied by a verified on-device runtime.
 * @param {Question & {
 *   deep?: boolean, automatic?: boolean, explicitAttach?: boolean, excludeScreen?: boolean,
 *   webRequested?: boolean, trialDefaultWeb?: boolean, screenOn?: boolean, choosingCrop?: boolean,
 *   manualScreenCapture?: boolean, screenMode?: string, privacy?: boolean, localVisionAllowed?: boolean,
 *   modelSupportsVision?: boolean, candidateScreen?: {id: string} | null
 * }} [input]
 */
export function decideAnswerPolicy({
  question = "", scene = "general", mode = "reply", deep = false, automatic = false,
  explicitSolve = false, explicitAttach, excludeScreen = false,
  webRequested, trialDefaultWeb = false, screenOn = false, choosingCrop = false,
  manualScreenCapture = false, screenMode = "auto", privacy = false, localVisionAllowed = false,
  modelSupportsVision = true, candidateScreen = null,
} = {}) {
  const { intent, problemOrVisualRef } = classifyAnswerIntent({
    question, scene, mode, explicitSolve, hasActiveScreen: screenOn && !!candidateScreen,
  });
  const relevant = problemOrVisualRef || (!automatic && (explicitAttach === true || explicitSolve));
  const useScreen = !excludeScreen && screenOn && !choosingCrop && !manualScreenCapture && relevant;
  const attachImage = useScreen && explicitAttach !== false && screenMode !== "local" &&
    (!privacy || localVisionAllowed) && modelSupportsVision;
  // The text summary can still be useful when the model cannot receive pixels.
  const bindScreenId = useScreen ? candidateScreen?.id ?? null : null;
  const skipDefaultWeb = explicitSolve || (intent === "solve" && attachImage);
  const useWebSearch = !privacy && (webRequested ?? (trialDefaultWeb && !skipDefaultWeb));
  return { intent, attachImage, useWebSearch, maxTokens: answerBudget(mode, deep, useWebSearch, intent), bindScreenId };
}
