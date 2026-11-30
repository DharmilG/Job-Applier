/** One on-demand writer call fills the playbook blanks; TypeScript renders the email around them. */
import type { Profile } from "../profile/schema.js";
import type { EmailDraft, OutreachEntry, PublicContact } from "../sources/xSchema.js";
import type { Policy } from "../run/policy.js";
import { writeWithFallback, type ProviderError, type WriterDeps, type WriterOutcome } from "../writer/harness.js";
import { deterministicSlots, pickOutreachTemplate, PlaybookBlanksSchema, renderPlaybookOutreach, verifiedProjectNames, type PlaybookBlanks, type PlaybookTemplate } from "./playbook.js";
import { researchCompany } from "./research.js";
import { mutateOutreach } from "../sources/xDiscover.js";
import { scrubPlaybook } from "./playbookEval.js";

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
export async function draftPlaybook(entry: OutreachEntry, profile: Profile, opts: {
  policy?: Policy | undefined; deps?: WriterDeps | undefined; now?: (() => Date) | undefined;
  research?: ((domain: string) => Promise<unknown>) | undefined; outreachFile?: string | undefined; skipResearch?: boolean | undefined;
} = {}): Promise<PlaybookDraftResult> {
  let target = entry;
  // A missing brief is worth one best-effort public scrape before spending a writer call.
  if (!target.researchBrief && target.domain && !opts.skipResearch) {
    try {
      const brief = opts.research ? await opts.research(target.domain) : await researchCompany(target.domain);
      if (brief) {
        mutateOutreach((list) => {
          const found = list.entries.find((e) => e.id === target.id);
          if (found && !found.researchBrief) { found.researchBrief = brief as never; found.updatedAt = (opts.now ?? (() => new Date()))().toISOString(); }
          return list.entries;
        }, opts.outreachFile);
        target = { ...target, researchBrief: brief as never };
      }
    } catch {
      /* best effort: the writer still gets any funding or post snippet below */
    }
  }
  const contact = pickContact(target);
  const template = pickOutreachTemplate(target, contact);
  const slots = deterministicSlots(target, profile, contact);
  const verified = verifiedProjectNames(profile);
  // Exact tech per project, so the model cannot attach an unverified tool to a project.
  const projectStacks = Object.fromEntries(profile.projects.map((p) => {
    const text = (p.bullets ?? []).join(" ").toLowerCase();
    const stack = slots.verifiedSkills.filter((s) => text.includes(s.toLowerCase()) || text.includes(s.split(".")[0]?.toLowerCase() ?? ""));
    return [p.name, stack.slice(0, 6)];
  }));
  const postSnippet = [target.roleSummary, target.dmMethod, target.replySnippet].filter(Boolean).join(" | ").slice(0, 400);
  if (!target.researchBrief && !target.funding && !postSnippet) {
    return { ok: false, reason: "no verified company context: add a research brief, funding note, or post snippet", template };
  }
  const state = {
    company: slots.name,
    role: slots.role,
    productFacts: target.researchBrief ? { summary: target.researchBrief.companySummary, product: target.researchBrief.productNotes, stack: target.researchBrief.stackHints } : null,
    funding: target.funding ? { stage: target.funding.stage, amount: target.funding.amount } : null,
    verifiedSnippet: postSnippet,
    verifiedSkills: slots.verifiedSkills,
    verifiedProjects: verified,
    verifiedProjectStacks: projectStacks,
    allowedTemplates: [template],
  };
  const prompt = JSON.stringify({
    task: "Fill the outreach playbook blanks as JSON. Reply with one JSON object and nothing else.",
    outputShape: {
      productObservation: "string, 5-14 words, or empty string",
      selectedProjectName: "exact string from companyFacts.verifiedProjects, never empty",
      relevanceLine: "string, one or two sentences",
      followupReason: "string or empty string",
      dmBlanks: { hookLine: "string", skillLine: "string" },
      commentDraft: "string or empty string",
    },
    example: {
      productObservation: "a practical developer platform for small teams",
      selectedProjectName: verified[0] ?? "Composable E-Commerce Platform",
      relevanceLine: "I have built backend services with node, typescript and postgresql, which is the kind of work your team needs.",
      followupReason: "",
      dmBlanks: { hookLine: "Hi, I saw your hiring post.", skillLine: "I build backend services with Node.js." },
      commentDraft: "",
    },
    rules: [
      "selectedProjectName MUST be copied exactly from companyFacts.verifiedProjects.",
      "Never invent a project, tool, metric, employer or company fact.",
      "Every value must be a plain string; never null, never an object.",
      "No greetings, sign-offs or markdown fences in the values.",
    ],
    companyFacts: state,
  });

  const outcome = await writeWithFallback({
    prompt,
    system: SYSTEM,
    schema: PlaybookBlanksSchema,
    policy: opts.policy,
    meta: { purpose: "log", jobId: entry.id },
  }, opts.deps ?? {});

  if (!outcome.ok) return { ok: false, reason: outcome.reason, template, outcome, providerErrors: outcome.providerErrors };

  let blanks = outcome.value as PlaybookBlanks;
  // One targeted retry when a blank the email actually renders came back empty.
  const needsRetry = !blanks.relevanceLine.trim()
    || (!blanks.productObservation.trim() && !["role_hiring", "referral", "followup"].includes(template));
  if (needsRetry) {
    const retry = await writeWithFallback({
      prompt: `${prompt}\nCORRECTION: some blanks came back empty. Fill relevanceLine with one or two sentences connecting the verified stack to the company's work, and productObservation with a short 5-14 word phrase from companyFacts. Never empty.`,
      system: SYSTEM, schema: PlaybookBlanksSchema, policy: opts.policy, meta: { purpose: "log", jobId: entry.id },
    }, opts.deps ?? {});
    if (retry.ok) blanks = retry.value as PlaybookBlanks;
  }
  if (!blanks.productObservation.trim() && (template === "role_hiring" || template === "referral" || template === "followup")) {
    // These templates never render productObservation; a short factual stand-in is harmless.
    blanks = { ...blanks, productObservation: "the engineering work described in the posting" };
  } else if (!blanks.productObservation.trim()) {
    const retry = await writeWithFallback({
      prompt: `${prompt}\nCORRECTION: productObservation was empty. Return it as a short 5-14 word phrase from companyFacts only, never empty.`,
      system: SYSTEM, schema: PlaybookBlanksSchema, policy: opts.policy, meta: { purpose: "log", jobId: entry.id },
    }, opts.deps ?? {});
    if (retry.ok) blanks = retry.value as PlaybookBlanks;
    else return { ok: false, reason: "writer returned an empty productObservation twice", template, outcome: retry, providerErrors: retry.ok ? [] : retry.providerErrors };
  }
  // The model's project choice is honoured only when it names a real profile project.
  // Otherwise code picks the first verified project: nothing is ever invented.
  const chosen = verified.find((p) => p.toLowerCase() === blanks.selectedProjectName.trim().toLowerCase()) ?? verified[0];
  if (!chosen) return { ok: false, reason: "the profile lists no verifiable project", template, outcome };
  const canonical: PlaybookBlanks = { ...blanks, selectedProjectName: chosen };
  const rendered = renderPlaybookOutreach(template, slots, canonical);
  const draft: EmailDraft = {
    subject: rendered.subject,
    body: scrubPlaybook(rendered.body),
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
