// The customer's deck in the demo meeting. Drawn as SVG and rasterized in the
// browser, then sent to the screen model like a real shared screen: a title
// slide, a table, a bullet list, a bar chart and a checklist.

const W = 1280,
  H = 720;
const FONT = "Segoe UI, Arial, Helvetica, sans-serif";
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function frame(title: string, body: string, page: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#ffffff"/>
<rect width="${W}" height="10" fill="#0f4c81"/>
<text x="72" y="118" font-family="${FONT}" font-size="46" font-weight="700" fill="#10233a">${esc(title)}</text>
<rect x="72" y="140" width="96" height="5" fill="#f2a900"/>
${body}
<text x="72" y="684" font-family="${FONT}" font-size="18" fill="#7a8796">Acme Logistics · Customer Ops RFP · Confidential</text>
<text x="1208" y="684" font-family="${FONT}" font-size="18" fill="#7a8796" text-anchor="end">${page}</text>
</svg>`;
}
const text = (
  x: number,
  y: number,
  s: string,
  size = 26,
  fill = "#1f2d3d",
  weight = 400,
  anchor = "start",
) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;

const titleSlide = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#0f4c81"/>
<rect x="72" y="250" width="120" height="6" fill="#f2a900"/>
${text(72, 225, "Acme Logistics", 64, "#ffffff", 700)}
${text(72, 320, "Customer Operations RFP — vendor briefing with Northline", 32, "#dbe8f5")}
${text(72, 420, "Agenda", 28, "#ffffff", 600)}
${["1. Where we are today", "2. Must-haves", "3. Budget and timeline", "4. Security review"].map((s, i) => text(96, 466 + i * 40, s, 24, "#dbe8f5")).join("")}
${text(72, 684, "November 2026", 18, "#9fbad6")}
</svg>`;

const rows = [
  ["London", "42", "18,400", "Zendesk + Google Sheets"],
  ["Austin", "65", "27,100", "Zendesk"],
  ["Singapore", "31", "11,300", "Freshdesk"],
  ["Total", "138", "56,800", "3 tools, no shared record"],
];
const cols = [72, 330, 520, 760];
const tableSlide = frame(
  "Where we are today",
  `<rect x="72" y="190" width="1136" height="56" fill="#eef3f8"/>
${["Region", "Agents", "Tickets / month", "Tools"].map((h, i) => text(cols[i] + 16, 226, h, 22, "#0f4c81", 700)).join("")}
${rows
  .map((r, j) => {
    const y = 246 + j * 64;
    return `<line x1="72" y1="${y + 64}" x2="1208" y2="${y + 64}" stroke="#d8e1ea" stroke-width="2"/>${r
      .map((c, i) => text(cols[i] + 16, y + 42, c, 24, "#1f2d3d", j === 3 ? 700 : 400))
      .join("")}`;
  })
  .join("")}
${text(72, 580, "Pain: duplicate customer records across regions; SLA reporting is manual.", 24, "#b03a2e", 600)}`,
  2,
);

const mustHaves = [
  "200 seats: 138 agents + 62 CSMs and managers",
  "≥ 99.9% monthly uptime, with service credits",
  "Native two-way Salesforce sync (Accounts, Cases)",
  "Okta SSO and SCIM provisioning",
  "EU data residency for the London team",
  "Go-live before 31 March 2027",
];
const listSlide = frame(
  "Must-haves",
  mustHaves
    .map(
      (s, i) =>
        `<circle cx="96" cy="${222 + i * 66}" r="7" fill="#f2a900"/>${text(124, 231 + i * 66, s, 28)}`,
    )
    .join(""),
  3,
);

const bars = [
  ["Current spend (all tools)", 142, "#9fb3c8"],
  ["Budget cap, year 1", 190, "#0f4c81"],
] as const;
const chartSlide = frame(
  "Budget and timeline",
  `${text(72, 210, "Annual budget (USD thousands)", 24, "#4a5a6a", 600)}
${bars
  .map(([label, value, color], i) => {
    const y = 240 + i * 92;
    return `${text(72, y + 36, label, 22, "#1f2d3d")}<rect x="420" y="${y}" width="${value * 3.6}" height="56" rx="6" fill="${color}"/>${text(430 + value * 3.6, y + 37, `$${value}k`, 24, "#1f2d3d", 700)}`;
  })
  .join("")}
<line x1="72" y1="470" x2="1208" y2="470" stroke="#d8e1ea" stroke-width="2"/>
${[
  ["Jan 2027", "Kickoff + Salesforce mapping"],
  ["Feb 2027", "Migration and training"],
  ["Mar 2027", "Go-live, all three regions"],
]
  .map(
    ([when, what], i) =>
      `<circle cx="${132 + i * 380}" cy="530" r="12" fill="#f2a900"/>${text(160 + i * 380, 538, when, 24, "#0f4c81", 700)}${text(160 + i * 380, 576, what, 21, "#1f2d3d")}`,
  )
  .join("")}`,
  4,
);

const checklist = [
  "SOC 2 Type II report (current)",
  "Penetration test summary — under NDA",
  "GDPR data processing agreement",
  "Data residency: EU region for London",
  "Customer-managed encryption keys",
];
const securitySlide = frame(
  "Security review checklist",
  `${checklist
    .map(
      (s, i) =>
        `<rect x="80" y="${200 + i * 70}" width="30" height="30" rx="5" fill="none" stroke="#0f4c81" stroke-width="3"/>${text(132, 225 + i * 70, s, 28)}`,
    )
    .join("")}
${text(72, 590, "We need these before procurement can approve a pilot.", 24, "#b03a2e", 600)}`,
  5,
);

export const DEMO_SLIDES = [
  titleSlide,
  tableSlide,
  listSlide,
  chartSlide,
  securitySlide,
];
