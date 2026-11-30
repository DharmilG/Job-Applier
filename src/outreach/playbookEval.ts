/** Deterministic playbook gates: banned phrasing, mobile length, paragraph/link caps, verified proof. */
import { DOCUMENTS } from "../config.js";
import { claimProblems } from "../answers/resolve.js";
import type { Profile } from "../profile/schema.js";
import type { EmailDraft, OutreachEntry } from "../sources/xSchema.js";
import { verifiedProjectNames } from "./playbook.js";

export const BANNED_PHRASES = [
  "hello sir", "respected sir", "respected ma'am", "esteemed organization", "esteemed organisation",
  "kindly let me know", "i am writing to express", "to whom it may concern", "passionate developer",
];

const countWords = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** Target-owned names and facts may be quoted in a draft; they are not candidate claims. */
export function targetContext(entry: OutreachEntry): string[] {
  return [
    entry.company ?? "", entry.domain ?? "", entry.founderHandle ?? "", entry.roleSummary ?? "",
    ...entry.contacts.map((c) => c.name ?? ""),
    ...entry.people.map((p) => p.name ?? ""),
    entry.researchBrief ? JSON.stringify(entry.researchBrief) : "",
    entry.funding ? JSON.stringify(entry.funding) : "",
  ].filter(Boolean);
}

/** Returns every deterministic reason this draft cannot be sent. No model calls here. */
export function playbookProblems(draft: Pick<EmailDraft, "subject" | "body" | "kind" | "selectedProject">, profile: Profile, entry?: OutreachEntry): string[] {
  const problems: string[] = [];
  const lower = `${draft.subject} ${draft.body}`.toLowerCase();
  for (const phrase of BANNED_PHRASES) if (lower.includes(phrase)) problems.push(`banned phrase: ${phrase}`);
  for (const phrase of DOCUMENTS.machinePhrases) if (lower.includes(phrase.toLowerCase())) problems.push(`machine phrase: ${phrase}`);

  const words = countWords(draft.body);
  const cap = draft.kind === "followup" ? 80 : 150;
  const floor = draft.kind === "followup" ? 0 : 80;
  if (words > cap) problems.push(`body is ${words} words, over the ${cap}-word playbook cap`);
  if (words < floor) problems.push(`body is ${words} words, under the ${floor}-word playbook minimum`);
  const paragraphs = draft.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length > 4) problems.push(`${paragraphs.length} paragraphs, over the 4-paragraph cap`);
  const links = draft.body.match(/https?:\/\//g) ?? [];
  if (links.length > 2) problems.push(`${links.length} links, over the 2-link cap`);

  if (draft.selectedProject && !verifiedProjectNames(profile).includes(draft.selectedProject)) {
    problems.push(`selected project "${draft.selectedProject}" is not in the profile`);
  }

  if (entry) {
    const open = [{ selector: "draft", label: "Cold email", kind: "textarea" as const, question: "", hint: "", required: true, maxLength: null, options: [], why: "draft" }];
    const resolution = { verdict: "ready" as const, reason: "", answers: [{ selector: "draft", value: draft.body, reusable: false }] };
    const extra = targetContext(entry);
    extra.push("API Node React TypeScript PostgreSQL Redis Python Go");
    const found = claimProblems(resolution, profile, null, open, extra).problems;
    for (const p of found.slice(0, 4)) problems.push(`unverified claim: ${p}`);
  }

  return [...new Set(problems)];
}
