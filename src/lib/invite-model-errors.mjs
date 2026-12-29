// A quota refusal can arrive either as the HTTP error or after a stream
// has started. Match only machine codes and never repeat provider text.
const quotas = new Map([
  ["INVITE_QUOTA_EXHAUSTED", ["这份邀请的试用额度已用完。", "This invitation's trial quota has been used up."]],
  ["INVITE_SPEECH_QUOTA_EXHAUSTED", ["这份邀请的听写额度已用完。", "This invitation's transcription quota has been used up."]],
  ["INVITE_ANSWER_QUOTA_EXHAUSTED", ["这份邀请的普通问答额度已用完。", "This invitation's answer quota has been used up."]],
  ["INVITE_DEEP_QUOTA_EXHAUSTED", ["这份邀请的深度问答额度已用完。", "This invitation's deep-answer quota has been used up."]],
  ["INVITE_SEARCH_QUOTA_EXHAUSTED", ["这份邀请的联网查询额度已用完。", "This invitation's web search quota has been used up."]],
]);

export function inviteQuotaMessage(code, lang = "zh") {
  return quotas.get(code)?.[lang === "en" ? 1 : 0];
}

// Older Gloss gateways used a fixed public message for upstream failures.
// Match only that literal or a documented code, never provider-supplied prose.
export function inviteModelFailure(status, error) {
  const legacyUpstream = !error?.code && error?.message === "The meeting model is unavailable.";
  if ((status === 401 || status === 403) && (error?.code === "INVITE_UPSTREAM_ACCESS" || legacyUpstream))
    return { accessLost: false, message: "模型服务拒绝了邀请网关的请求。请稍后重试。如果问题持续，请联系邀请方检查模型服务。" };
  if (status === 402 && (error?.code === "INVITE_UPSTREAM_BILLING" || legacyUpstream))
    return { accessLost: false, message: "邀请方的模型服务出现计费问题，请联系邀请方检查服务额度。" };
  if (status === 401 && ["A Gloss invitation token is required.", "Unknown invitation token."].includes(error?.message))
    return { accessLost: true, message: "此设备的邀请凭证无效，请用原邀请链接重新兑换。" };
  if (status === 403 && error?.message === "This invitation has expired or was revoked.")
    return { accessLost: true, message: "这份邀请已到期或已撤销，请联系邀请方获取新邀请。" };
  return null;
}
