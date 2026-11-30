/** Two-layer draft eval: deterministic truth gates, then one batched Kev-4B quality call. */
import { existsSync } from "node:fs";
import { noul } from "../jev/questions.js";
import { DRAFT_EVAL_LOCAL, jevLocal } from "../config.js";
import type { JevClient } from "../jev/client.js";
import type { Profile } from "../profile/schema.js";
import type { DraftEval, OutreachEntry } from "../sources/xSchema.js";
import { mutateOutreach } from "../sources/xDiscover.js";
import { checkDraft } from "./draftEmail.js";
import { playbookProblems, scrubPlaybook, targetContext } from "./playbookEval.js";
import { chooseResume } from "../documents/resumeSelect.js";
import type { Job } from "../jobs/normalize.js";

const QUESTIONS = {
  is_personalized_to_company: noul("Does this email refer to the target company's own product, role or research in a specific way?", {
    true: "It names a concrete company fact from the brief or posting", false: "It reads like the same note sent to any company",
  }),
  matches_candidate_stack: noul("Does the email mention a skill or project the candidate actually has, without inventing one?", {
    true: "It matches the candidate facts provided", false: "It claims skills or experience not in the candidate facts",
  }),
  sounds_like_spam_or_template: noul("Does this read like spam, a mass template, or empty hype?", {
    true: "Generic hype, pressure, or bulk-mail phrasing", false: "Specific, plain and human",
  }),
  professional_and_concise: noul("Is the email professional, concise and free of pushy or manipulative language?", {
    true: "Short, polite and concrete", false: "Pushy, vague, too long or unprofessional",
  }),
};

/** Evaluates a lead's stored draft and persists the verdict on the lead. */
export async function evalOutreachDraft(
  entry: OutreachEntry,
  profile: Profile,
  jev: JevClient,
  opts: { now?: Date; outreachFile?: string } = {},
): Promise<DraftEval> {
  const now = opts.now ?? new Date();
  const reasons: string[] = [];
  const scores: Record<string, number> = {};
  const draft = entry.draft;
  if (!draft?.subject.trim() || !draft.body.trim()) reasons.push("draft is missing a subject or body");
  else {
    try {
      checkDraft({ subject: draft.subject, body: scrubPlaybook(draft.body) }, profile, draft.kind, { funding: entry.funding, brief: entry.researchBrief, extra: [...targetContext(entry), "API Node React TypeScript PostgreSQL Redis Python Go Portfolio GitHub LinkedIn"] });
    } catch (err) {
      reasons.push(err instanceof Error ? err.message : String(err));
    }
    for (const problem of playbookProblems(draft, profile, entry)) reasons.push(problem);
  }
  const job: Job = {
    id: entry.id, source: entry.sourceKind, company: entry.company ?? entry.domain ?? "target", title: entry.roleSummary,
    url: entry.tweetUrl, ats: "other", locations: [], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
    ...(entry.researchBrief ? { description: entry.researchBrief.stackHints } : {}),
  };
  const resume = chooseResume(job, profile);
  if (!existsSync(resume.path)) reasons.push("selected resume PDF is not present");

  if (reasons.length === 0) {
    try {
      const answers = await jev.decide({
        draft: { subject: draft?.subject ?? "", body: draft?.body ?? "", kind: draft?.kind ?? "initial" },
        researchBrief: entry.researchBrief ? JSON.stringify(entry.researchBrief) : "",
        candidateSummary: profile.summary,
      }, QUESTIONS, `outreach-eval:${entry.id}`);
      if (Object.values(answers).some((a) => a?.type === "refusal")) reasons.push("the decision model refused a quality question");
      else {
        for (const [key, answer] of Object.entries(answers)) {
          if (answer?.type === "noul") scores[key] = answer.noul;
        }
        const gate = jevLocal() ? DRAFT_EVAL_LOCAL : {
          personalizationMin: 0.70, stackMin: 0.70, spamMax: 0.25, professionalMin: 0.70,
        };
        if ((scores.is_personalized_to_company ?? 0) < gate.personalizationMin) reasons.push("not personalized to the company");
        if ((scores.matches_candidate_stack ?? 0) < gate.stackMin) reasons.push("does not match the candidate stack");
        if ((scores.sounds_like_spam_or_template ?? 1) > gate.spamMax) reasons.push("reads like spam or a template");
        if ((scores.professional_and_concise ?? 0) < gate.professionalMin) reasons.push("not professional and concise");
      }
    } catch (err) {
      reasons.push(err instanceof Error ? err.message : String(err));
    }
  }

  const evaluated: DraftEval = { passed: reasons.length === 0, reasons, scores, evaluatedAt: now.toISOString() };
  mutateOutreach((list) => {
    const found = list.entries.find((e) => e.id === entry.id);
    if (found) { found.draftEval = evaluated; found.updatedAt = now.toISOString(); }
    return list.entries;
  }, opts.outreachFile);
  return evaluated;
}
