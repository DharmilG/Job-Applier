/** One on-demand writer call fills the playbook blanks; TypeScript renders the email around them. */
import type { Profile } from "../profile/schema.js";
import type { EmailDraft, OutreachEntry, PublicContact } from "../sources/xSchema.js";
import type { Policy } from "../run/policy.js";
import { writeWithFallback, type ProviderError, type WriterDeps, type WriterOutcome } from "../writer/harness.js";
import { deterministicSlots, pickOutreachTemplate, PlaybookBlanksSchema, renderPlaybookOutreach, verifiedProjectNames, type PlaybookBlanks, type PlaybookTemplate } from "./playbook.js";

const PRIORITY: Record<string, number> = { founder: 0, hiring: 1, hr: 2, engineering: 3, general: 4 };
const pickContact = (entry: OutreachEntry): PublicContact | undefined =>
  [...entry.contacts].sort((a, b) => (PRIORITY[a.roleKind] ?? 5) - (PRIORITY[b.roleKind] ?? 5))[0];

const SYSTEM = [
  "Fill only the JSON blanks. Never invent a company fact, metric, project, skill or employer.",
  "productObservation must come only from the supplied research brief or funding note.",
  "selectedProjectName must be one of the supplied verified project names, exactly as written.",
  "One concise sentence per blank. Plain English, no hype, no greetings, no sign-offs.",
].join("\n");

export type PlaybookDraftResult =
  | { ok: true; draft: EmailDraft; template: PlaybookTemplate; outcome: WriterOutcome }
  | { ok: false; reason: string; template: PlaybookTemplate; outcome?: WriterOutcome; providerErrors?: ProviderError[] };

/** Builds a draft from a single batched harness call, failing closed to a held lead. */
export async function draftPlaybook(entry: OutreachEntry, profile: Profile, opts: { policy?: Policy | undefined; deps?: WriterDeps | undefined; now?: (() => Date) | undefined } = {}): Promise<PlaybookDraftResult> {
  const contact = pickContact(entry);
  const template = pickOutreachTemplate(entry, contact);
  const slots = deterministicSlots(entry, profile, contact);
  const verified = verifiedProjectNames(profile);
  const state = {
    company: slots.name,
    role: slots.role,
    productFacts: entry.researchBrief ? { summary: entry.researchBrief.companySummary, product: entry.researchBrief.productNotes, stack: entry.researchBrief.stackHints } : null,
    funding: entry.funding ? { stage: entry.funding.stage, amount: entry.funding.amount } : null,
    verifiedSkills: slots.verifiedSkills,
    verifiedProjects: verified,
    allowedTemplates: [template],
  };
  const prompt = JSON.stringify({
    task: "Fill the outreach playbook blanks as JSON.",
    companyFacts: state,
    fields: {
      productObservation: "One specific sentence about this company's product or problem. Only from productFacts.",
      selectedProjectName: "Exactly one name from verifiedProjects.",
      relevanceLine: "One sentence connecting your verified stack and selected project to their work.",
      followupReason: template === "followup" ? "One short reason you are still interested." : "",
      dmBlanks: { hookLine: "One short opener for a DM.", skillLine: "One short line about your relevant skill." },
      commentDraft: "One or two sentences for a public reply if DMs are closed.",
    },
  });

  const outcome = await writeWithFallback({
    prompt,
    system: SYSTEM,
    schema: PlaybookBlanksSchema,
    policy: opts.policy,
    meta: { purpose: "log", jobId: entry.id },
  }, opts.deps ?? {});

  if (!outcome.ok) return { ok: false, reason: outcome.reason, template, outcome, providerErrors: outcome.providerErrors };

  const blanks = outcome.value as PlaybookBlanks;
  const chosen = verified.find((p) => p.toLowerCase() === blanks.selectedProjectName.trim().toLowerCase());
  if (!chosen) return { ok: false, reason: `selected project "${blanks.selectedProjectName}" is not verified in the profile`, template, outcome };
  const canonical: PlaybookBlanks = { ...blanks, selectedProjectName: chosen };
  const rendered = renderPlaybookOutreach(template, slots, canonical);
  const draft: EmailDraft = {
    subject: rendered.subject,
    body: rendered.body,
    kind: template === "followup" ? "followup" : "initial",
    createdAt: (opts.now ?? (() => new Date()))().toISOString(),
    approved: false,
    templateUsed: template,
    writerUsed: outcome.provider,
    selectedProject: chosen,
    dmDraft: rendered.dmDraft,
    commentDraft: rendered.commentDraft,
  };
  return { ok: true, draft, template, outcome };
}
