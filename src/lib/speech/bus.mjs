// Typed in-memory event bus for v1.2.0 speech pipeline events (browser + server safe).

/** @typedef {import("./contracts.ts").SpeechBusEvents} SpeechBusEvents */

export function createSpeechBus() {
  /** @type {Map<string, Set<(payload: any) => void>>} */
  const listeners = new Map();

  /**
   * Subscribe to a speech pipeline topic. Returns an unsubscribe callback.
   * @template {keyof SpeechBusEvents} K
   * @param {K} topic
   * @param {(payload: SpeechBusEvents[K]) => void} listener
   * @returns {() => void}
   */
  function on(topic, listener) {
    if (typeof topic !== "string" || !topic) {
      throw new TypeError("Speech bus topic must be a non-empty string.");
    }
    if (typeof listener !== "function") {
      throw new TypeError("Speech bus listener must be a function.");
    }
    let set = listeners.get(topic);
    if (!set) {
      set = new Set();
      listeners.set(topic, set);
    }
    set.add(listener);
    return () => {
      const current = listeners.get(topic);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(topic);
    };
  }

  /**
   * Publish an event to all listeners currently registered for `topic`.
   * @template {keyof SpeechBusEvents} K
   * @param {K} topic
   * @param {SpeechBusEvents[K]} payload
   */
  function emit(topic, payload) {
    const set = listeners.get(topic);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      listener(payload);
    }
  }

  /**
   * Remove listeners for a single topic, or clear the entire bus.
   * @param {keyof SpeechBusEvents} [topic]
   */
  function clear(topic) {
    if (topic === undefined) listeners.clear();
    else listeners.delete(topic);
  }

  return { on, emit, clear };
}

export const speechBus = createSpeechBus();
