import { isLang } from "./languages.mjs";

type Translator = {
  translate: (text: string) => Promise<string>;
  destroy?: () => void;
};
type Api = {
  availability: (pair: {
    sourceLanguage: string;
    targetLanguage: string;
  }) => Promise<string>;
  create: (pair: {
    sourceLanguage: string;
    targetLanguage: string;
  }) => Promise<Translator>;
};
// Chrome's built-in Translator API, one language pair at a time.
let handle: Translator | null = null;
let handlePair = "";
let pending: Promise<boolean> | null = null;
export function warmOnDeviceTranslator(
  sourceLanguage = "en",
  targetLanguage = "zh",
): Promise<boolean> {
  if (!isLang(sourceLanguage) || !isLang(targetLanguage)) return Promise.resolve(false);
  const key = `${sourceLanguage}>${targetLanguage}`;
  if (handle && handlePair === key) return Promise.resolve(true);
  if (pending) return pending;
  const api = (window as unknown as { Translator?: Api }).Translator;
  if (!api) return Promise.resolve(false);
  pending = (async () => {
    try {
      const pair = { sourceLanguage, targetLanguage };
      const available = await api.availability(pair);
      if (available === "unavailable") return false;
      handle?.destroy?.();
      handle = await api.create(pair);
      handlePair = key;
      return true;
    } catch {
      return false;
    } finally {
      pending = null;
    }
  })();
  return pending;
}
export async function translateOnDeviceIfReady(
  text: string,
  source = "en",
  target = "zh",
) {
  if (!handle || handlePair !== `${source}>${target}`) return null;
  try {
    return (await handle.translate(text)).trim() || null;
  } catch {
    return null;
  }
}
