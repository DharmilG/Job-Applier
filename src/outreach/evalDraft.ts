/** Two-layer draft eval: deterministic truth gates, then one batched Kev-4B quality call.
 *
 * The two layers answer different questions. The deterministic gates (the 8 checks) ask
 * "is this draft a truthful, complete, well-formed email at all", and failing one means the
 * draft must never reach Gmail. The Kev-4B gate asks "is this draft good enough to send without
 * a human looking at it", and failing it means the draft is written as a Tier-2 Gmail draft
 * for the person to polish before they click Send.
 */
import { existsSync } from "node:fs";
import { noul } from "../jev/questions.js";
import { DRAFT_EVAL_LOCAL, jevLocal } from "../config.js";
import type { JevClient } from "../jev/client.js";
import type { Profile } from "../profile/schema.js";
import type { DraftEval, OutreachEntry } from "../sources/xSchema.js";
import { mutateOutreach } from "../sources/xDiscover.js";
import { checkDraft } from "./draftEmail.js";
import { playbookProblems, scrubPlaybook, targetContext, TEMPLATE_VOCABULARY } from "./playbookEval.js";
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

/**
 * The Kev-4B thresholds an automatic send must clear. These live in one place so the manual
 * review note, the draft eval suite and the delivery gate can never disagree about them.
 */
export const AUTO_SEND_KEV_GATE = {
  personalizationMin: 0.45,
  stackMin: 0.55,
  spamMax: 0.30,
  professionalMin: 0.70,
} as const;

/** The four quality scores, with the human-readable label and the gate each must clear. */
export const KEV_SCORES: readonly { label: string; key: string; min: number | null; max: number | null }[] = [
  { label: "personalization", key: "is_personalized_to_company", min: AUTO_SEND_KEV_GATE.personalizationMin, max: null },
  { label: "stack", key: "matches_candidate_stack", min: AUTO_SEND_KEV_GATE.stackMin, max: null },
  { label: "spam", key: "sounds_like_spam_or_template", min: null, max: AUTO_SEND_KEV_GATE.spamMax },
  { label: "professional", key: "professional_and_concise", min: AUTO_SEND_KEV_GATE.professionalMin, max: null },
];

/** The score a manual reviewer should look at first: the one furthest past its gate. */
export function weakestKevScore(scores: Record<string, number>): { label: string; score: number; gate: number } {
  const scored = KEV_SCORES.map((s) => {
    const score = scores[s.key] ?? (s.key === "sounds_like_spam_or_template" ? 1 : 0);
    // Distance past the gate, normalised so a 0.10 miss on a 0.45 gate is comparable to a
    // 0.05 miss on a 0.30 gate.
    const gate = s.min ?? s.max ?? 0;
    const miss = s.max !== null ? Math.max(0, score - s.max) / s.max : Math.max(0, gate - score) / gate;
    return { label: s.label, score, gate, miss };
  }).sort((a, b) => b.miss - a.miss || a.score - b.score);
  return { label: scored[0]!.label, score: scored[0]!.score, gate: scored[0]!.gate };
}

/** Evaluates a lead's stored draft and persists the verdict on the lead. */
export async function evalOutreachDraft(
  entry: OutreachEntry,
  profile: Profile,
  jev: JevClient,
  opts: { now?: Date; outreachFile?: string } = {},
): Promise<DraftEval> {
  const now = opts.now ?? new Date();
  const scores: Record<string, number> = {};
  const draft = entry.draft;

  // Layer 1: the deterministic gates. Any failure here means the draft never reaches Gmail,
  // so the quality model is not even asked.
  const deterministicReasons: string[] = [];
  if (!draft?.subject.trim() || !draft.body.trim()) deterministicReasons.push("draft is missing a subject or body");
  else {
    try {
      checkDraft({ subject: draft.subject, body: scrubPlaybook(draft.body) }, profile, draft.kind, { funding: entry.funding, brief: entry.researchBrief, extra: [...targetContext(entry), ...TEMPLATE_VOCABULARY] });
    } catch (err) {
      deterministicReasons.push(err instanceof Error ? err.message : String(err));
    }
    for (const problem of playbookProblems(draft, profile, entry)) deterministicReasons.push(problem);
  }
  const job: Job = {
    id: entry.id, source: entry.sourceKind, company: entry.company ?? entry.domain ?? "target", title: entry.roleSummary,
    url: entry.tweetUrl, ats: "other", locations: [], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
    ...(entry.researchBrief ? { description: entry.researchBrief.stackHints } : {}),
  };
  const resume = chooseResume(job, profile);
  if (!existsSync(resume.path)) deterministicReasons.push("selected resume PDF is not present");
  const deterministicPassed = deterministicReasons.length === 0;

  // Layer 2: the quality model. A shortfall here flags the draft for review, it does not stop it.
  const kevReasons: string[] = [];
  if (!deterministicPassed) {
    // The quality question was never asked, so nothing scored well enough to auto-send.
    kevReasons.push("the deterministic gates failed, so no quality score was taken");
  } else if (draft?.subject.trim() && draft.body.trim()) {
    try {
      const answers = await jev.decide({
        draft: { subject: draft.subject, body: draft.body, kind: draft.kind },
        researchBrief: entry.researchBrief ? JSON.stringify(entry.researchBrief) : "",
        candidateSummary: profile.summary,
      }, QUESTIONS, `outreach-eval:${entry.id}`);
      if (Object.values(answers).some((a) => a?.type === "refusal")) kevReasons.push("the decision model refused a quality question");
      else {
        for (const [key, answer] of Object.entries(answers)) {
          if (answer?.type === "noul") scores[key] = answer.noul;
        }
        const gate = jevLocal() ? DRAFT_EVAL_LOCAL : AUTO_SEND_KEV_GATE;
        if ((scores.is_personalized_to_company ?? 0) < gate.personalizationMin) kevReasons.push("not personalized to the company");
        if ((scores.matches_candidate_stack ?? 0) < gate.stackMin) kevReasons.push("does not match the candidate stack");
        if ((scores.sounds_like_spam_or_template ?? 1) > gate.spamMax) kevReasons.push("reads like spam or a template");
        if ((scores.professional_and_concise ?? 0) < gate.professionalMin) kevReasons.push("not professional and concise");
      }
    } catch (err) {
      kevReasons.push(err instanceof Error ? err.message : String(err));
    }
  }
  const kevPassed = kevReasons.length === 0;

  const evaluated: DraftEval = {
    passed: deterministicPassed && kevPassed,
    deterministicPassed,
    kevPassed,
    kevReasons,
    reasons: [...deterministicReasons, ...kevReasons],
    scores,
    evaluatedAt: now.toISOString(),
  };
  mutateOutreach((list) => {
    const found = list.entries.find((e) => e.id === entry.id);
    if (found) { found.draftEval = evaluated; found.updatedAt = now.toISOString(); }
    return list.entries;
  }, opts.outreachFile);
  return evaluated;
}
