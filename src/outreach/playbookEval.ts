/** Deterministic playbook gates: banned phrasing, mobile length, paragraph/link caps, verified proof. */
import { DOCUMENTS } from "../config.js";
import { claimProblems } from "../answers/resolve.js";
import type { Profile } from "../profile/schema.js";
import type { EmailDraft, OutreachEntry } from "../sources/xSchema.js";
import { verifiedProjectNames } from "./playbook.js";
import { isTrainingInstitute } from "./recipientGuard.js";

export const BANNED_PHRASES = [
  "hello sir", "respected sir", "respected ma'am", "esteemed organization", "esteemed organisation",
  "kindly let me know", "i am writing to express", "to whom it may concern", "passionate developer",
];

const countWords = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** A training institute or coaching academy lead must never be drafted or emailed. */
export function hasTrainingInstituteContext(entry: OutreachEntry | undefined): boolean {
  if (!entry) return false;
  return isTrainingInstitute(
    entry.company,
    entry.roleSummary,
    entry.domain,
    entry.replySnippet,
    entry.founderHandle,
    entry.email,
  );
}

/**
 * The fixed words the six playbook templates are built from. They are the tool's own
 * scaffolding, not claims about the candidate, so the claim gate must not read them as one.
 */
export const TEMPLATE_VOCABULARY = [
  "Hi", "Hello", "team", "there", "I", "I'm", "I've", "I'd", "came", "across", "the", "opportunity",
  "opening", "at", "and", "wanted", "to", "reach", "out", "directly", "noticed", "that", "you", "work",
  "work there", "full", "stack", "developer", "with", "hands-on", "experience", "in", "worked", "on",
  "where", "also", "built", "my", "portfolio", "for", "context", "if", "think", "profile", "could", "be",
  "a", "fit", "would", "comfortable", "referring", "me", "thanks", "your", "time", "still", "interested",
  "because", "is", "was", "following", "up", "previous", "email", "about", "might", "worth",
  "considering", "this", "relevant", "moment", "Are", "currently", "candidates", "position", "love",
  "explore", "whether", "contribute", "open", "bringing", "developers", "Interested", "building",
  "found", "interesting", "Quick", "question", "here", "Here's", "As", "backend", "engineering",
  "intern", "production", "web", "services", "while", "learning", "from", "small", "reviews",
  "carefully", "every", "week", "Just", "Would", "Platform", "API", "Node", "React", "TypeScript",
  "PostgreSQL", "Redis", "Python", "Go", "Portfolio", "GitHub", "LinkedIn", "Composable",
  "E-Commerce", "Platform", "Opal", "Works", "Storefront", "Order", "Shortener", "URL",
];

/** Placeholder URLs must never reach a real Gmail draft or send. */
export function hasPlaceholderUrl(text: string): boolean {
  return /https?:\/\/\S*(?:\.invalid|\.example|example\.com|localhost|127\.0\.0\.1)\b|\[(?:link|portfolio|github|linkedin|url)\]/i.test(text);
}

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

/** Deterministic phrase cleanup before evaluation, so a good draft is not held for one sloppy clause. */
export function scrubPlaybook(body: string): string {
  return body
    .replace(/aligns with/gi, "fits")
    .replace(/I am writing to express/gi, "I am reaching out to say")
    .replace(/kindly let me know/gi, "please let me know")
    .replace(/contribute to your team/gi, "join your team");
}

/** Returns every deterministic reason this draft cannot be sent. No model calls here. */
export function playbookProblems(draft: Pick<EmailDraft, "subject" | "body" | "kind" | "selectedProject">, profile: Profile, entry?: OutreachEntry): string[] {
  const problems: string[] = [];
  const text = scrubPlaybook(draft.body);
  const lower = `${draft.subject} ${text}`.toLowerCase();
  const rawLower = `${draft.subject} ${draft.body}`.toLowerCase();
  for (const phrase of BANNED_PHRASES) if (rawLower.includes(phrase)) problems.push(`banned phrase: ${phrase}`);
  for (const phrase of DOCUMENTS.machinePhrases) if (lower.includes(phrase.toLowerCase())) problems.push(`machine phrase: ${phrase}`);

  if (/^Hi\s+[a-z0-9]+[-_][a-z0-9]+,/im.test(text)) problems.push("broken greeting: username or hyphenated name");
  if (/jira@|support@|noreply@/i.test(`${draft.subject} ${text}`)) problems.push("ticketing or service recipient in draft");
  // Raw scrape artifacts and em/en-dashes are never sendable.
  if (/\.{3}|…/.test(`${draft.subject} ${text}`)) problems.push("truncation or ellipsis in draft");
  for (const artifact of ["{", "}", "#", "…"]) {
    if (`${draft.subject} ${text}`.includes(artifact)) problems.push(`raw scrape artifact in draft: ${artifact}`);
  }
  // The role-hiring subject carries one canonical " | " separator; any other pipe is a scraped list.
  const subjectPipes = (draft.subject.match(/\|/g) ?? []).length;
  if (subjectPipes > 1 || !(subjectPipes === 0 || draft.subject.includes(" | "))) problems.push("raw pipe artifact in subject");
  if (text.includes("|")) problems.push("raw pipe artifact in body");
  if (/\bas an? opportunity\b|\bas a opportunity\b|\bis an? opportunity\b/i.test(text)) problems.push("raw scrape phrase in body");
  if (/—|–/.test(`${draft.subject} ${draft.body}`)) problems.push("em-dash or en-dash in draft");
  if (/short demo|available on request/i.test(text)) problems.push("invented filler in body");
  // An incomplete blank reads as a real sentence fragment.
  for (const blank of [/\bwhere I\s*\./i, /\bwith\s*\./i, /\bfor\s*\./i, /\bI have\s*\./i, /\bthere\.?$/i]) {
    if (blank.test(text)) { problems.push("incomplete blank in body"); break; }
  }
  if (/\s[.,!?]| {2,}|,,/.test(text)) problems.push("broken punctuation or double space in body");
  if (hasTrainingInstituteContext(entry)) problems.push("training institute or coaching academy lead");
  if (hasPlaceholderUrl(`${draft.subject} ${text}`)) problems.push("placeholder or invalid URL in draft");
  for (const paren of text.match(/\(([^)]*)\)/g) ?? []) {
    const inner = paren.slice(1, -1);
    if (inner.includes(".") || inner.trim().split(/\s+/).filter(Boolean).length > 10) problems.push("parenthetical dump in body");
  }
  const salutation = /^Hi\s+([^,\n]+),/im.exec(text)?.[1]?.trim() ?? "";
  if (salutation && !/^[A-Z][a-z]{1,18}$/.test(salutation) && !/\bteam$/i.test(salutation) && salutation !== "there") problems.push("malformed salutation");
  if (draft.subject.length > 68 || /\s$/.test(draft.subject)) problems.push("subject is truncated or malformed");
  const wiki = /\b(provides|is a|is an|offers|delivers|specializes in)\b/i;
  for (const sentence of text.split(/[.!?\n]+/)) {
    if (wiki.test(sentence) && /^[A-Z][\w\s&-]{1,60}$/.test(sentence.trim())) {
      problems.push(`company-definition opener: ${sentence.trim().slice(0, 40)}`);
      break;
    }
  }
  const grams = text.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const repeats = new Map<string, number>();
  for (let i = 0; i < grams.length - 3; i++) {
    const key = grams.slice(i, i + 4).join(" ");
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }
  if ([...repeats.values()].some((n) => n > 1)) problems.push("repeated four-word phrase in body");
  const words = countWords(text);
  const cap = draft.kind === "followup" ? 80 : 150;
  const floor = draft.kind === "followup" ? 0 : 80;
  if (words > cap) problems.push(`body is ${words} words, over the ${cap}-word playbook cap`);
  if (words < floor) problems.push(`body is ${words} words, under the ${floor}-word playbook minimum`);
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length > 4) problems.push(`${paragraphs.length} paragraphs, over the 4-paragraph cap`);
  const links = text.match(/https?:\/\//g) ?? [];
  if (links.length > 2) problems.push(`${links.length} links, over the 2-link cap`);

  if (draft.selectedProject && !verifiedProjectNames(profile).includes(draft.selectedProject)) {
    problems.push(`selected project "${draft.selectedProject}" is not in the profile`);
  }
  if (draft.selectedProject && (text.toLowerCase().match(new RegExp(draft.selectedProject.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length > 1) {
    problems.push("selected project repeated in body");
  }

  if (entry) {
    const open = [{ selector: "draft", label: "Cold email", kind: "textarea" as const, question: "", hint: "", required: true, maxLength: null, options: [], why: "draft" }];
    const resolution = { verdict: "ready" as const, reason: "", answers: [{ selector: "draft", value: text, reusable: false }] };
    const extra = [...targetContext(entry), ...TEMPLATE_VOCABULARY];
    const found = claimProblems(resolution, profile, null, open, extra).problems;
    for (const p of found.slice(0, 4)) problems.push(`unverified claim: ${p}`);
  }

  return [...new Set(problems)];
}
