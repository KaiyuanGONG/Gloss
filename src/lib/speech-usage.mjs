const nonNegative = (value) => Number.isFinite(value) && value >= 0 ? value : 0;

/** Older meetings have no record of cloud transcription requests. */
export function normalizeSpeechUsage(value = {}) {
  const requests = Math.floor(nonNegative(value?.requests));
  return {
    requests,
    seconds: nonNegative(value?.seconds),
    cost: nonNegative(value?.cost),
    unpriced: Math.min(requests, Math.floor(nonNegative(value?.unpriced))),
  };
}

export function addSpeechUsage(current, seconds, cost) {
  const priced = Number.isFinite(cost) && cost >= 0;
  return {
    requests: current.requests + 1,
    seconds: current.seconds + nonNegative(seconds),
    cost: current.cost + (priced ? cost : 0),
    unpriced: current.unpriced + (priced ? 0 : 1),
  };
}
