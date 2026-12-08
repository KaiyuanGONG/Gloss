// Runtime registry for v1.2.0 speech engines (shared by server and browser runtimes).

/** @typedef {import("./contracts.ts").SpeechEngine} SpeechEngine */
/** @typedef {import("./contracts.ts").SpeechEngineFactory} SpeechEngineFactory */

/** @type {Map<string, SpeechEngineFactory>} */
const factories = new Map();

/**
 * Register a speech engine factory by canonical engine ID.
 * @param {string} id
 * @param {SpeechEngineFactory} factory
 */
export function registerSpeechEngine(id, factory) {
  if (typeof id !== "string" || !id.trim()) {
    throw new TypeError("Speech engine id must be a non-empty string.");
  }
  if (typeof factory !== "function") {
    throw new TypeError("Speech engine factory must be a function.");
  }
  factories.set(id, factory);
}

/**
 * Instantiate a registered speech engine.
 * @param {string} id
 * @returns {SpeechEngine}
 */
export function createSpeechEngine(id) {
  const factory = factories.get(id);
  if (!factory) {
    throw new Error(`Unknown speech engine: ${id}`);
  }
  return factory();
}

/** @param {string} id */
export function hasSpeechEngine(id) {
  return factories.has(id);
}

/** @returns {string[]} */
export function listSpeechEngines() {
  return [...factories.keys()];
}

export function clearSpeechEngines() {
  factories.clear();
}
