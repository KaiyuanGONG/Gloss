export type DemoLine = {
  en: string;
  /** Pause after this line finishes, in ms. */
  hold: number;
  /** Show this slide of DEMO_SLIDES as the line starts. */
  slide?: number;
};

// A prospect (Acme Logistics) briefs the user, who sells Northline; the
// answers come from the Northline sample brief and the shared slides.
export const DEMO_SCRIPT: DemoLine[] = [
  {
    slide: 0,
    en: "Thanks for making the time. I'll share a few slides so you can see where we are today.",
    hold: 1800,
  },
  {
    slide: 1,
    en: "We run customer ops out of London, Austin and Singapore, about a hundred and forty agents, and our current stack is starting to crack.",
    hold: 1600,
  },
  {
    slide: 2,
    en: "These are our must-haves. What's your standard SLA for the enterprise tier, and what actually happens if you miss it?",
    hold: 2600,
  },
  {
    slide: 3,
    en: "On budget, we have set aside up to one hundred and ninety thousand a year. Can you walk through enterprise pricing if we have about two hundred seats?",
    hold: 2600,
  },
  {
    en: "Last one from my side — how painful is the Salesforce integration, really?",
    hold: 2200,
  },
  {
    slide: 4,
    en: "That's helpful. We'll need the security review notes before we can go further.",
    hold: 1200,
  },
];

export function splitWords(text: string): string[] {
  return text.split(/(\s+)/).filter((part) => part.length > 0);
}
