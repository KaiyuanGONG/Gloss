/** Validate the gateway's capability independently of its localized service labels.
 * Legacy invitations omit it and continue to use their existing routing rules.
 * @param {unknown} value
 * @returns {{speech?: {mode: "realtime" | "chunked", provider: string}}}
 */
export function inviteSpeech(value) {
  if (!value || typeof value !== "object" || !("provider" in value) || !("mode" in value)) return {};
  const { mode, provider } = value;
  if (typeof provider !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(provider)) return {};
  if (mode !== "realtime" && mode !== "chunked") return {};
  return { speech: { mode, provider } };
}
