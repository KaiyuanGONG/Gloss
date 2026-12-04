import { SEARCH_NAMES } from "./search-services.mjs";

// Keep authenticated status briefly. A new lease on the same gateway gets its
// own record, so a late reply for the previous invitation cannot overwrite it.
const records = new Map();
const freshnessMs = 30_000;

function recordFor(provider, key) {
  let record = records.get(provider.id);
  if (!record || record.key !== key || record.baseUrl !== provider.baseUrl) {
    record = { key, baseUrl: provider.baseUrl, checked: 0 };
    records.set(provider.id, record);
  }
  return record;
}

export function searchGrant(grant) {
  return {
    webSearch: grant?.webSearch === true,
    webSearchProvider: Object.hasOwn(SEARCH_NAMES, grant?.webSearchProvider) ? grant.webSearchProvider : null,
  };
}

function usageCounts(remaining) {
  if (!remaining || typeof remaining !== "object") return null;
  const keys = ["requests", "webSearches", "speechMs", "answers", "deepAnswers"];
  return Object.fromEntries(keys.filter((name) => Number.isSafeInteger(remaining[name]) && remaining[name] >= 0)
    .map((name) => [name, remaining[name]]));
}

export function rememberInviteStatus(provider, key, grant) {
  const record = recordFor(provider, key);
  record.grant = searchGrant(grant);
  record.remaining = usageCounts(grant.remaining);
  record.checked = Date.now();
}

export function inviteSearchView(provider, key, privacy) {
  const record = recordFor(provider, key);
  const grant = record.grant ?? searchGrant(provider.invite);
  const remaining = record.remaining;
  let status = "ready";
  if (privacy) status = "privacy";
  else if (Date.parse(provider.inviteExpiresAt) <= Date.now()) status = "expired";
  else if (!key || !grant.webSearch) status = "unavailable";
  // Invitations issued before search quotas existed have zero searches.
  else if (remaining && (!remaining.webSearches || remaining.requests === 0)) status = "exhausted";
  return {
    kind: "trial", provider: grant.webSearchProvider, name: SEARCH_NAMES[grant.webSearchProvider] ?? "Gloss 试用",
    key: null, status, usable: status === "ready",
  };
}

async function fetchStatus(record, provider) {
  try {
    const response = await fetch(record.baseUrl + "/invites/status", {
      headers: { Authorization: "Bearer " + record.key }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      const grant = await response.json();
      record.grant = searchGrant(grant);
      record.remaining = usageCounts(grant.remaining);
      return record.remaining;
    }
  } catch {
    // A gateway that cannot confirm a lease leaves its search unavailable.
  }
  record.grant = { ...searchGrant(record.grant ?? provider.invite), webSearch: false };
  record.remaining = null;
  return null;
}

export async function readInviteStatus(provider, key, { force = false } = {}) {
  const record = recordFor(provider, key);
  if (!force && Date.now() - record.checked < freshnessMs) return record.remaining;
  record.pending ??= fetchStatus(record, provider).finally(() => {
    record.checked = Date.now();
    record.pending = null;
  });
  return record.pending;
}

export function updateInviteRemaining(provider, key, remaining) {
  const record = records.get(provider.id);
  if (!record || record.key !== key || record.baseUrl !== provider.baseUrl || !Number.isSafeInteger(remaining?.webSearches)) return;
  record.remaining = { ...record.remaining, ...usageCounts(remaining) };
}
