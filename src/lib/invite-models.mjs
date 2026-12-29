// Apply only the authenticated direct invitation's deep-model catalog. The caller
// rechecks the lease, gateway, privacy mode and credential after the status fetch.
const validId = value => typeof value === "string" && /^[\w./:~@-]{1,160}$/.test(value);

export function refreshInviteDeep(settings, provider, grant) {
  if (settings.privacy || !provider?.inviteExpiresAt || provider.invite?.profile !== "direct" ||
      grant?.profile !== "direct" || !validId(grant.defaults?.deep) ||
      !Array.isArray(grant.deepChoices) || grant.deepChoices.length > 40) return false;
  const deep = grant.defaults.deep;
  const choices = [];
  for (const item of grant.deepChoices) {
    if (!validId(item?.model) || typeof item.source !== "string" || !item.source.trim() ||
        choices.some(choice => choice.model === item.model)) return false;
    choices.push({ model: item.model, source: item.source.slice(0, 60) });
  }
  const source = choices.find(item => item.model === deep)?.source;
  if (!source) return false;
  const reset = settings.inviteService === provider.id && settings.inviteDeepModel &&
    !choices.some(item => item.model === settings.inviteDeepModel);
  if (!reset && provider.defaults?.deep === deep && provider.invite.sources?.deep === source &&
      JSON.stringify(provider.invite.deepChoices) === JSON.stringify(choices)) return false;
  provider.defaults = { ...provider.defaults, deep };
  provider.invite = { ...provider.invite, sources: { ...provider.invite.sources, deep: source }, deepChoices: choices };
  if (reset) settings.inviteDeepModel = "";
  return true;
}
