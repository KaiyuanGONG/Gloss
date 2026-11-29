// Settings written before services could be added one by one (version 1) had
// one slot each for OpenRouter, Anthropic, a custom endpoint and a local model
// server, and model IDs whose prefix said where they went. This turns them
// into the list of services and "<service>::<model>" references.
import { OPENROUTER_MODELS, PRESETS, makeRef, namedVision } from "../src/lib/providers.mjs";

const OPENROUTER_URL = "https://openrouter.ai/api/v1";
const LOCAL_URL = "http://127.0.0.1:11434/v1";
const V1_KEYS = [
  "translateModel",
  "qaModel",
  "deepModel",
  "screenModel",
  "notesModel",
  "sttModel",
  "micEngine",
  "localBaseUrl",
  "localModel",
  "localEmbedModel",
  "openrouterBaseUrl",
  "customBaseUrl",
  "customEmbedModel",
];
const clean = (url) => (typeof url === "string" ? url.trim().replace(/\/+$/, "") : "");
const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

/** A version 1 model ID as { id: service, model }. */
export function convertModelId(id) {
  if (typeof id !== "string" || !id) return null;
  if (/^claude-[a-z0-9-]+$/.test(id)) return { id: "anthropic", model: id };
  if (id.startsWith("custom/")) return { id: "custom", model: id.slice(7) };
  if (id.startsWith("local/")) return { id: "local", model: id.slice(6) };
  return { id: "openrouter", model: id };
}

/** A name for a service known only by its address. */
function nameFor(url, kind) {
  const preset = PRESETS.find((p) => p.kind === kind && p.baseUrl && clean(p.baseUrl) === url);
  if (preset) return { name: preset.name, preset: preset.id };
  try {
    return { name: new URL(url).host };
  } catch {
    return { name: kind };
  }
}

export const isV1Settings = (stored) => !!stored && stored.version !== 2;
export const isV1Secrets = (keys) => !!keys && keys.providers === undefined;

/**
 * Version 2 settings and secrets from version 1 ones. Services that were
 * never set up are not created.
 * @param {Record<string, any>} stored settings.json, or {} when there is none
 * @param {Record<string, any>} keys secrets.json, or {}
 * @param {Record<string, string | undefined>} env
 */
export function migrateV1(stored, keys, env = {}) {
  const models = ["qaModel", "translateModel", "deepModel", "notesModel", "screenModel", "sttModel"].map((key) =>
    convertModelId(stored[key]),
  );
  const firstOf = (id) => models.slice(0, 4).find((m) => m?.id === id)?.model;
  const used = (id) => models.some((m) => m?.id === id);
  const screen = convertModelId(stored.screenModel),
    stt = convertModelId(stored.sttModel);
  const providers = [];

  if (trimmed(keys.openrouter) || trimmed(env.OPENROUTER_API_KEY)) {
    const preset = PRESETS.find((p) => p.id === "openrouter");
    providers.push({
      id: "openrouter",
      name: preset.name,
      kind: "openrouter",
      baseUrl: clean(stored.openrouterBaseUrl) || OPENROUTER_URL,
      preset: "openrouter",
      defaults: { ...preset.defaults },
      caps: { ...preset.caps },
    });
  }
  if (trimmed(keys.anthropic) || trimmed(env.ANTHROPIC_API_KEY)) {
    const chat = firstOf("anthropic") ?? (screen?.id === "anthropic" ? screen.model : undefined);
    providers.push({
      id: "anthropic",
      name: "Anthropic",
      kind: "anthropic",
      baseUrl: "",
      preset: "anthropic",
      // Every Claude model reads images.
      defaults: chat ? { chat, vision: screen?.id === "anthropic" ? screen.model : chat } : {},
      caps: { text: true, vision: true, stt: false, embed: false },
    });
  }
  const customUrl = clean(stored.customBaseUrl);
  if (customUrl) {
    const embed = trimmed(stored.customEmbedModel).replace(/^custom\//, "");
    providers.push({
      id: "custom",
      ...nameFor(customUrl, "openai"),
      kind: "openai",
      baseUrl: customUrl,
      defaults: {
        ...(firstOf("custom") ? { chat: firstOf("custom") } : {}),
        ...(screen?.id === "custom" ? { vision: screen.model } : {}),
        ...(stt?.id === "custom" ? { stt: stt.model } : {}),
        ...(embed ? { embed } : {}),
      },
    });
  }
  const localUrl = clean(stored.localBaseUrl);
  const localModel = trimmed(stored.localModel).replace(/^local\//, "");
  const localEmbed = trimmed(stored.localEmbedModel).replace(/^local\//, "");
  if (localModel || localEmbed || stored.privacy === true || used("local") || (localUrl && localUrl !== LOCAL_URL)) {
    const chat = localModel || firstOf("local");
    const vision = screen?.id === "local" ? screen.model : chat && namedVision(chat, "local") ? chat : undefined;
    providers.push({
      id: "local",
      ...nameFor(localUrl || LOCAL_URL, "local"),
      kind: "local",
      baseUrl: localUrl || LOCAL_URL,
      defaults: { ...(chat ? { chat } : {}), ...(vision ? { vision } : {}), ...(localEmbed ? { embed: localEmbed } : {}) },
    });
  }

  const has = (id) => providers.some((p) => p.id === id);
  const ref = (key) => {
    const model = convertModelId(stored[key]);
    return model && has(model.id) ? makeRef(model.id, model.model) : undefined;
  };
  const answer = ref("qaModel");
  const roles = {
    stt: ref("sttModel") ?? "auto",
    translate: ref("translateModel") ?? "auto",
    answer: answer ?? "auto",
    screen: ref("screenModel") ?? "auto",
  };
  // Deep answers and notes keep their own model, each on its own: whether
  // the answer model was written down, or its service came across, does not
  // decide it. Only a copy of the answer model needs no role.
  for (const [role, key] of [
    ["deep", "deepModel"],
    ["notes", "notesModel"],
  ]) {
    const value = ref(key);
    if (value && value !== answer) roles[role] = value;
  }

  // Unset, version 1 answered deep questions with its own benchmarked model.
  if (!roles.deep && stored.deepModel === undefined && roles.answer === "auto" && providers[0]?.id === "openrouter")
    roles.deep = makeRef("openrouter", OPENROUTER_MODELS.deep);

  const settings = { ...stored };
  for (const key of V1_KEYS) delete settings[key];
  Object.assign(settings, {
    version: 2,
    providers,
    roles,
    sttEngine: stored.micEngine === "cloud" ? "cloud" : "auto",
  });
  const saved = {};
  for (const id of ["openrouter", "anthropic", "custom"]) if (trimmed(keys[id])) saved[id] = trimmed(keys[id]);
  return { settings, secrets: { providers: saved } };
}
