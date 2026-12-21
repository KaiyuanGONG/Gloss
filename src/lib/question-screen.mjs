// The capture sequence is local to Gloss. Match references to what is visible,
// never infer a slide from a bare number in the question.
const visualReference = /画面|屏幕|截图|照片|图片|幻灯片|[这那上前一]一?页|[这那]张|左[侧边]|右[侧边]|图[表中上里示像]|曲线|柱状图|蓝线|红线|架构图|(?<!\p{L})(?:screen(?:shot)?s?|photos?|pictures?|images?|slides?|charts?|graphs?|diagrams?|figures?|table on|pictured|shown here|on the (?:left|right)|(?:blue|red|green) line|écran|diapo(?:sitive)?|graphique|courbe|schéma|diagramme|ce tableau|cette page|à gauche|à droite)(?!\p{L})/iu;
const previousReference = /上一?页|前一页|刚才那页|\b(?:previous|preceding|last) (?:slide|screen|page)\b|(?:diapo(?:sitive)?|page) précédente|écran précédent/iu;
const problemReference = /[这那](?:道|个)?题|题目|算法|代码|函数|接口|报错|复杂度|状态转移|架构图|公式/;
const englishProblem = /\b(?:this question|(?:this|that|the) (?:problem|code|function|bug|query|error|interface|formula|equation|algorithm|api)|(?:time|space) complexity|state transition|architecture diagram|walk me through your approach)\b/iu;
const frenchProblem = /(?<!\p{L})(?:(?:ce|cet|cette) (?:problème|exercice|question|code|fonction|bug|requête|erreur|interface|formule|équation|algorithme)|complexité (?:en (?:temps|espace)|temporelle|spatiale)|transition d['’]état|(?:expliquez?|décri(?:s|vez))(?:-moi)? (?:ton|votre) approche)(?!\p{L})/iu;
const contextualProblem = /(?:这里|这个|这儿|此处)(?:要|该|可以|应该)?(?:怎么|如何)(?:优化|解题|求解|实现|改进)|\b(?:solve|optimi[sz]e|implement|debug) this\b|\b(?:optimiser|résoudre) (?:cela|ça)/iu;

export const referencesVisual = question => visualReference.test(question) || previousReference.test(question) ||
  /\b(?:this|current) page\b/iu.test(question);
export const referencesProblem = question => problemReference.test(question) || englishProblem.test(question) ||
  frenchProblem.test(question) || contextualProblem.test(question);

/** @template {{ id: string, at: number, status: string, stored?: boolean }} T
 * @param {T[]} screens
 * @param {{ question: string, screenId?: string, at?: number, excludeScreen?: boolean, allowPendingAsset?: boolean }} input
 * @param {{ allowPendingAsset?: boolean }} [options]
 * @returns {T | undefined} */
export function questionScreen(screens, { question, screenId, at = Infinity, excludeScreen, allowPendingAsset = false }, options = {}) {
  if (excludeScreen) return;
  const pending = options.allowPendingAsset ?? allowPendingAsset;
  const usable = s => s.status === "ready" || (pending && s.status === "pending" && s.stored === true);
  if (screenId) return screens.find(s => s.id === screenId && usable(s));
  if (!referencesVisual(question) && !referencesProblem(question)) return;
  // Select by position first. A pending current capture must not shift a
  // reference to an older screen, even when only ready summaries are allowed.
  const known = screens.filter(s => s.at <= at && s.status !== "skipped" && s.status !== "error");
  const picked = known.at(previousReference.test(question) ? -2 : -1);
  return picked && usable(picked) ? picked : undefined;
}
