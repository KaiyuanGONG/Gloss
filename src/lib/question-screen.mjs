// The capture sequence is local to Gloss. Match references to what is visible,
// never infer a slide from a bare number in the question.
const visualReference = /画面|屏幕|截图|照片|图片|幻灯片|[这那上前一]一?页|[这那]张|左[侧边]|右[侧边]|图[表中上里示像]|曲线|柱状图|蓝线|红线|(?<!\p{L})(?:screen(?:shot)?s?|photos?|pictures?|images?|slides?|chart|graph|diagram|figure|table on|pictured|shown here|on the (?:left|right)|(?:blue|red|green) line|écran|diapo(?:sitive)?|graphique|courbe|à gauche|à droite)(?!\p{L})/iu;
const previousReference = /上一?页|前一页|刚才那页|\b(?:previous|preceding|last) (?:slide|screen)|diapo(?:sitive)? précédente/iu;

/** @template {{ id: string, at: number, status: string }} T
 * @param {T[]} screens
 * @param {{ question: string, screenId?: string, at?: number, excludeScreen?: boolean }} input
 * @returns {T | undefined} */
export function questionScreen(screens, { question, screenId, at = Infinity, excludeScreen }) {
  if (excludeScreen) return;
  if (screenId) return screens.find(s => s.id === screenId && s.status === "ready");
  if (!visualReference.test(question)) return;
  const known = screens.filter(s => s.at <= at && s.status !== "skipped" && s.status !== "error");
  const picked = known.at(previousReference.test(question) ? -2 : -1);
  return picked?.status === "ready" ? picked : undefined;
}
