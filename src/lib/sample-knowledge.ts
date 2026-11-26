export const SAMPLE_DOC_NAME = "Northline 产品简报.md";

export const SAMPLE_DOC_TEXT = `# Northline — Product Brief (internal)

Northline is a B2B customer-operations platform for mid-market and enterprise teams that run support, success, and renewals across multiple regions. It replaces a patchwork of spreadsheets, shared inboxes, and disconnected CRMs with one live customer record.

## Positioning
- Category: Customer Operations / Customer OS
- Primary buyers: VP Customer Success, Head of Support, COO
- Best fit: 80–2,000 employees, multi-region B2B, Salesforce already in place
- Not a fit: pure consumer support desks, or companies with no CRM

## Enterprise SLA
- Enterprise tier standard SLA: **99.95% monthly uptime** (excluding agreed maintenance windows).
- Business tier: 99.9%. Growth tier: 99.5%.
- Maintenance windows: Saturdays 02:00–06:00 UTC, announced 14 days in advance.
- If monthly uptime falls below 99.95% on Enterprise:
  - 99.0–99.95%: **10% service credit** of that month's subscription
  - 95.0–99.0%: **25% service credit**
  - below 95.0%: **50% service credit**
- Credits are applied to the next invoice. They are the exclusive remedy; they do not stack with other concessions unless Legal approves.
- Severity-1 incidents (full outage or data-loss risk): 15-minute first response, 24/7.
- Severity-2 (major feature down): 1-hour first response, 24/7 for Enterprise.
- Named Enterprise customers get a Slack connect channel and a dedicated CSM.

## Pricing (list, USD, annual)
- Growth: $29 / seat / month, minimum 20 seats. Email + in-app support.
- Business: $59 / seat / month, minimum 50 seats. Includes SSO, audit log, sandbox.
- Enterprise: **$79 / seat / month**, 100-seat minimum, annual contract.
- 200 seats on Enterprise, annual: **$189,600 / year** list ($15,800 / month).
- Volume: 200–499 seats → 12% off list; 500+ seats → 18% off list. 200 seats after 12%: **$166,848 / year**.
- Implementation (one-time): $18,000 standard, $32,000 for multi-region + custom objects.
- Overages: extra seats billed monthly in arrears at the contracted seat price.
- Payment: annual in advance, NET-30. Quarterly billing is Enterprise-only with +6%.
- We do **not** discount below 22% without CRO approval. Do not invent custom SKUs on a call.

## Salesforce integration
- Native, bidirectional connector. Not a Zapier-only story.
- Syncs Accounts, Contacts, Opportunities, Cases, and custom objects you map in the wizard.
- Typical production sync: **under 2 weeks** if Salesforce is clean (owner: Solutions, not the customer).
- Default poll: 5 minutes. Enterprise can enable near-real-time via Salesforce Platform Events.
- We do not overwrite Salesforce as system of record unless the customer explicitly sets Northline → CRM write-back per object.
- Pain points to name honestly: duplicate-account rules and poorly named custom objects. We run a 90-minute mapping workshop; that is the whole "pain."
- Sandbox-to-sandbox first, then production cutover on a Friday. Rollback is a switch, not a migration.

## Security & compliance
- SOC 2 Type II (current), ISO 27001, GDPR DPA standard.
- Data residency: US (N. Virginia) or EU (Frankfurt). Enterprise can pin a region.
- Encryption: TLS 1.2+ in transit, AES-256 at rest. Customer-managed keys on Enterprise.
- SSO: Okta, Azure AD, Google Workspace. SCIM on Business+.
- We do not train models on customer data. Period.
- Penetration test summary available under NDA; full report via Security review.

## Implementation & rollout
- Time-to-first-value: 14 days for a single-region Business workspace.
- Multi-region Enterprise (e.g. London / Austin / Singapore): **6–8 weeks**, one workspace with region tags, not three separate tenants.
- Training: 3 live admin sessions + 45-minute end-user webinar, recorded.
- Data migration: CSV and Salesforce. We do not migrate from Zendesk chat history except as a scoped SOW.
- Hypercare: 30 days post go-live, daily standup with CSM.

## Competitive notes (internal, do not bash)
- vs. Salesforce Service Cloud: we are not a full ticketing suite. We sit **on top of** Salesforce and make CS/renewals operational. If they want a full desk, partner, don't compete.
- vs. spreadsheet + Slack: we win on SLA, audit, and a single customer timeline.
- Never claim "AI will replace your CSM." We draft replies; humans send them.

## Voice on calls
- Short answers. Numbers first, then the mechanism.
- If you don't know, say you'll follow up in writing within one business day.
- Do not promise on-prem. We are multi-tenant SaaS only.
`;
