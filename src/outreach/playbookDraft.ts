/** One on-demand writer call fills the playbook blanks; TypeScript renders the email around them. */
import type { Profile } from "../profile/schema.js";
import type { EmailDraft, OutreachEntry, PublicContact } from "../sources/xSchema.js";
import type { Policy } from "../run/policy.js";
import { writeWithFallback, type ProviderError, type WriterDeps, type WriterOutcome } from "../writer/harness.js";
import { deterministicSlots, pickOutreachTemplate, PlaybookBlanksSchema, renderPlaybookOutreach, verifiedProjectNames, type PlaybookBlanks, type PlaybookTemplate } from "./playbook.js";
import { detectEntryStack, pickDynamicStackAndProject } from "./techStack.js";
import { researchCompany } from "./research.js";
import { needsHarnessResearch, researchLead } from "./harnessResearch.js";
import { mutateOutreach } from "../sources/xDiscover.js";
import { stripNoise } from "./playbook.js";

const PRIORITY: Record<string, number> = { founder: 0, hiring: 1, hr: 2, engineering: 3, general: 4 };
const pickContact = (entry: OutreachEntry): PublicContact | undefined =>
  [...entry.contacts].sort((a, b) => (PRIORITY[a.roleKind] ?? 5) - (PRIORITY[b.roleKind] ?? 5))[0];

const SYSTEM = [
  "Fill only the JSON slots. Never invent a company fact, metric, project, skill or employer.",
  "companyHook must describe the company from the supplied companyFacts only, never a Wikipedia definition.",
  "projectId must be one of the supplied availableProofIds, exactly as written.",
  "skillPair must be two skills from the supplied verifiedSkills.",
  "Plain words only: no greetings, no sign-offs, no em-dashes, no markdown fences, no ellipses.",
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
  // One cached web-research call when the scrape could not say enough, so the recipient's name
  // and the company hook are verified rather than guessed. Never run twice for the same lead.
  const chosenEmail = contact?.email ?? target.email ?? "";
  let target2 = target;
  if (!target2.research?.modelUsed && !opts.skipResearch && needsHarnessResearch(target2, chosenEmail)) {
    const finding = await researchLead(target2, profile, { policy: opts.policy, allowHarness: true, chosenEmail });
    if (finding.modelUsed) {
      mutateOutreach((list) => {
        const found = list.entries.find((e) => e.id === target2.id);
        if (found) { found.research = finding as unknown as OutreachEntry["research"]; found.updatedAt = (opts.now ?? (() => new Date()))().toISOString(); }
        return list.entries;
      }, opts.outreachFile);
      target2 = { ...target2, research: finding as unknown as OutreachEntry["research"] };
    }
  }
  const slots = deterministicSlots(target2, profile, contact);
  const verified = verifiedProjectNames(profile);
  // The stack and project are resolved in code from public evidence, never by the writer.
  const choice = pickDynamicStackAndProject(target, profile);
  const detected = detectEntryStack(target);
  // Exact tech per project, so the model cannot attach an unverified tool to a project.
  const postSnippet = [target.roleSummary, target.dmMethod, target.replySnippet].filter(Boolean).join(" | ").slice(0, 400);
  if (!target2.researchBrief && !target2.funding && !postSnippet) {
    return { ok: false, reason: "no verified company context: add a research brief, funding note, or post snippet", template };
  }
  const state = {
    company: slots.name,
    role: slots.role,
    roleKnown: slots.roleKnown,
    detectedTechStack: detected.techStack,
    productFacts: target2.researchBrief ? { summary: target2.researchBrief.companySummary, product: target2.researchBrief.productNotes, stack: target2.researchBrief.stackHints } : null,
    funding: target2.funding ? { stage: target2.funding.stage, amount: target2.funding.amount } : null,
    verifiedSnippet: postSnippet,
    verifiedSkills: slots.verifiedSkills,
    verifiedProjects: verified,
    availableProofIds: slots.proofs.map((p) => p.id),
    allowedTemplates: [template],
  };
  const prompt = JSON.stringify({
    task: "Fill the outreach playbook slots as JSON. Reply with one JSON object and nothing else.",
    outputShape: {
      companyName: "clean proper-cased company name, 2-32 characters",
      roleTitle: "clean engineering title, 2-5 words, 6-32 characters",
      projectId: "exact id from companyFacts.availableProofIds",
      skillPair: ["skill1", "skill2"],
      companyHook: "string, 6-14 words",
      followupReason: "string, 6-14 words",
      dmBlanks: { hookLine: "string", skillLine: "string" },
      commentDraft: "string or empty string",
    },
    example: {
      companyName: state.company,
      roleTitle: "Backend Engineer",
      projectId: choice.projectId,
      skillPair: choice.skillPair,
      companyHook: "a practical developer platform for small engineering teams",
      followupReason: "the role matches my backend work",
      dmBlanks: { hookLine: "Hi, I saw your hiring post.", skillLine: "I build backend services with Node.js." },
      commentDraft: "",
    },
    rules: [
      "projectId and skillPair are resolved for you in code from companyFacts.detectedTechStack; do not change them.",
      "companyName and roleTitle are clean words only: no URLs, no '#', no '{' '}', no '...', no 'as a', no trailing city name.",
      "Keep acronyms such as AI, ML, SaaS, ERP and API uppercase exactly as written.",
      "companyHook must describe the company from companyFacts only, never a Wikipedia definition.",
      "Never invent a project, tool, metric, employer or company fact.",
      "No em-dashes, no greetings, no sign-offs, no markdown fences in any value.",
    ],
    companyFacts: state,
  });

  // Record the detected public stack on the lead so the eval and future runs agree.
  if (detected.techStack.length) {
    mutateOutreach((list) => {
      const found = list.entries.find((e) => e.id === target.id);
      if (found && (found.techStack ?? []).join() !== detected.techStack.join()) {
        found.techStack = detected.techStack;
        found.updatedAt = (opts.now ?? (() => new Date()))().toISOString();
      }
      return list.entries;
    }, opts.outreachFile);
  }

  const outcome = await writeWithFallback({
    prompt,
    system: SYSTEM,
    schema: PlaybookBlanksSchema,
    policy: opts.policy,
    meta: { purpose: "log", jobId: entry.id },
  }, opts.deps ?? {});

  if (!outcome.ok) return { ok: false, reason: outcome.reason, template, outcome, providerErrors: outcome.providerErrors };
  const providerErrors: ProviderError[] = [];

  let blanks = outcome.value as PlaybookBlanks;
  // One targeted retry only for a blank the template actually renders.
  const mustRetry = (template === "founder_startup" || template === "dm" || template === "freelance_client") && !blanks.companyHook.trim();
  if (mustRetry || (template === "followup" && !blanks.followupReason.trim())) {
    const retry = await writeWithFallback({
      prompt: `${prompt}\nCORRECTION: a required blank came back empty. Fill ${mustRetry ? "companyHook with a 6-14 word plain-English phrase about the company's product, from companyFacts only" : "followupReason with a 6-14 word genuine reason"} and never leave it empty.`,
      system: SYSTEM, schema: PlaybookBlanksSchema, policy: opts.policy, meta: { purpose: "log", jobId: entry.id },
    }, opts.deps ?? {});
    if (retry.ok) blanks = retry.value as PlaybookBlanks;
  }
  if (!blanks.companyHook.trim() && (template === "founder_startup" || template === "dm" || template === "freelance_client")) {
    // No verified hook means no honest opening sentence: hold rather than render a broken email.
    return { ok: false, reason: "no verified company hook for the founder template, holding", template, outcome, providerErrors };
  }
  // An unverifiable project or skill is replaced deterministically by the best stack match:
  // nothing is invented and no blank is ever left empty.
  // The stack and project are resolved in code from public evidence, never by the writer:
  // an unverifiable or contradictory pair is replaced deterministically.
  const canonical: PlaybookBlanks = { ...blanks, projectId: choice.projectId, skillPair: choice.skillPair as [string, string] };
  const rendered = renderPlaybookOutreach(template, slots, canonical);
  // A template with a blank it cannot fill honestly is held, never rendered half-written.
  if (rendered.incomplete) {
    return { ok: false, reason: `incomplete ${template} render, holding`, template, outcome, providerErrors };
  }
  const draft: EmailDraft = {
    subject: rendered.subject,
    body: stripNoise(rendered.body),
    kind: template === "followup" ? "followup" : "initial",
    createdAt: (opts.now ?? (() => new Date()))().toISOString(),
    approved: false,
    templateUsed: template,
    writerUsed: outcome.provider,
    selectedProject: choice.proof?.name ?? slots.proofs[0]?.name ?? "",
    dmDraft: rendered.dmDraft,
    commentDraft: rendered.commentDraft,
  };
  return { ok: true, draft, template, outcome };
}