const headroom = { none: 0, low: 1024, medium: 3072, high: 6144 };

/** Split visible output from thinking for authenticated direct-invite deep answers. */
export function directDeepSettings(body, purpose = "deep") {
  const requested = body.gloss_effort ?? body.reasoning?.effort;
  const effort = Object.hasOwn(headroom, requested) ? requested : body.reasoning?.enabled === false ? "none" : "medium";
  const explicit = Number.isSafeInteger(body.gloss_output_tokens) && body.gloss_output_tokens > 0;
  // Older clients may already have added headroom when requesting an effort.
  // The old PWA sent a 4000-token minutes budget with no thinking allowance.
  // Older Node clients could instead send a budget that already exceeded 4096.
  const padded = requested && !body.gloss_effort && (purpose !== "minutes" || body.max_tokens > 4096);
  const budget = explicit ? Math.min(body.gloss_output_tokens, 4096) + headroom[effort]
    : padded ? body.max_tokens : body.max_tokens + headroom[effort];
  return {
    max_tokens: Math.min(budget, 8192),
    reasoning: effort === "none" ? { enabled: false } : { effort, exclude: true },
  };
}

export function claudeThinking(model, effort, maxTokens) {
  if (!effort) return {};
  const adaptive = /^claude-(?:opus|sonnet|haiku)-(?:[5-9]|4-[6-9])(?:-|$)/.test(model);
  if (adaptive) {
    const level = effort === "none" ? "low" : effort;
    let type = "adaptive";
    if (effort === "none") {
      if (/^claude-sonnet-5-5/.test(model)) type = "between_tools";
      else if (!/^claude-opus-(?:5-5|4-[7-9])/.test(model)) type = "disabled";
    }
    return { thinking: { type }, output_config: { effort: level } };
  }
  if (effort !== "none" && /^claude-(?:opus|sonnet|haiku)-4(?:-|$)/.test(model) && maxTokens > 1024)
    return { thinking: { type: "enabled", budget_tokens: Math.max(1024, Math.min(headroom[effort], maxTokens - 1)) } };
  return {};
}
