export const OPENROUTER_IN_FLIGHT_BUDGET = "OPENROUTER_IN_FLIGHT_BUDGET";

export function isOpenRouterInFlightBudget(status, metadata) {
  return status === 402 && (metadata?.limit_source === "openrouter_in_flight_budget" ||
    metadata?.reason === "in_flight_budget_exhausted");
}

export function openrouterBudgetMessage(retryAfterSeconds) {
  return Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0
    ? `OpenRouter 的临时请求额度已占满，请在 ${retryAfterSeconds} 秒后重试。`
    : "OpenRouter 的临时请求额度已占满，请稍等后重试。";
}
