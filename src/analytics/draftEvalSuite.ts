/** Nine-check draft & recipient quality eval. Local-only; no sends, no secrets.
 *
 * Eight of the checks are deterministic: a draft that fails one of them is not a truthful,
 * complete, well-formed email and never reaches Gmail. The ninth, the Kev-4B quality score,
 * only decides whether an *automatic* send is allowed; a manual Tier-2 draft is written for
 * the person to polish even when it falls short.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import { withStore } from "../util/store.js";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry } from "../sources/xSchema.js";
import { hasPlaceholderUrl, playbookProblems, hasTrainingInstituteContext, stackAndCasingProblems } from "../outreach/playbookEval.js";
import { classifyRecipientEmail, isRoleInbox, verifiedFirstName } from "../outreach/recipientGuard.js";
import { cleanCompanyName, greetingFor } from "../outreach/playbook.js";
import { pickDynamicStackAndProject, type DynamicChoice } from "../outreach/techStack.js";

export const CHECKS = [
  "recipient_suitability", "salutation_coherence", "template_coherence", "url_claim_integrity",
  "readability_prose", "completeness_punctuation", "distraction_free_prose",
  "stack_and_casing_coherence", "kev4b_scores",
] as const;
export type CheckName = (typeof CHECKS)[number];

/** The eight deterministic checks. Passing all of them is what allows a manual Tier-2 draft. */
export const DETERMINISTIC_CHECKS = CHECKS.filter((c) => c !== "kev4b_scores");
/** The quality check. Passing it is what allows an automatic send. */
export const QUALITY_CHECK: CheckName = "kev4b_scores";

export const DraftEvalDetail = z.object({
  id: z.string(), checks: z.record(z.enum(CHECKS), z.boolean()), failures: z.array(z.string()),
});
export const DraftEvalSummary = z.object({
  at: z.string(), evaluated: z.number().int(),
  /** Drafts that cleared all eight deterministic checks, so a manual Gmail draft may be made. */
  manualDraftReady: z.number().int(),
  /** Drafts that cleared all nine checks and hold a verified Gmail draft, so a send may proceed. */
  autoSendReady: z.number().int(),
  passRate: z.record(z.enum(CHECKS), z.number()),
  overallReadyRate: z.number(),
  details: z.array(DraftEvalDetail),
});
export type DraftEvalSummary = z.infer<typeof DraftEvalSummary>;

/** Evaluates only leads that carry a draft. */
export function runDraftEval(entries: OutreachEntry[], profile: Profile, now = new Date()): DraftEvalSummary {
  const details: DraftEvalSummary["details"] = [];
  for (const entry of entries) {
    const draft = entry.draft;
    if (!draft) continue;
    const failures: string[] = [];
    const checks = Object.fromEntries(CHECKS.map((c) => [c, false])) as Record<CheckName, boolean>;
    const recipient = entry.email ?? entry.contacts.map((c) => c.email).find(Boolean) ?? "";
    const company = cleanCompanyName(entry.company ?? entry.domain ?? "");
    const text = draft.body;
    const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";

    checks.recipient_suitability = !!recipient && classifyRecipientEmail(recipient, entry.domain) !== "blocked";
    if (!checks.recipient_suitability) failures.push("blocked recipient inbox");

    const expected = greetingFor(draft.writerUsed ? "" : "", company, recipient);
    // A verified human name is only available when the lead actually stores one.
    const human = verifiedFirstName(entry.contacts.map((c) => c.name).find(Boolean) ?? "", company);
    const wanted = isRoleInbox(recipient) ? `Hi ${company} team,` : human ? `Hi ${human},` : "Hi there,";
    checks.salutation_coherence = firstLine === wanted || (!!expected && firstLine === expected);
    if (!checks.salutation_coherence) failures.push(`salutation mismatch (wanted ${wanted})`);

    const referral = /Quick question about|comfortable referring me/i.test(`${draft.subject} ${text}`);
    checks.template_coherence = !(referral && isRoleInbox(recipient));
    if (!checks.template_coherence) failures.push("referral template on role inbox");

    const problems = playbookProblems({ ...draft }, profile, entry);
    checks.url_claim_integrity = !hasPlaceholderUrl(`${draft.subject} ${text}`) && !problems.some((p) => /claim|machine|banned|project/i.test(p));
    if (!checks.url_claim_integrity) failures.push(...problems.slice(0, 3));

    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const paras = text.split(/\n\s*\n/).filter((p) => p.trim()).length;
    const links = text.match(/https?:\/\//g) ?? [];
    checks.readability_prose = words >= (draft.kind === "followup" ? 0 : 80) && words <= (draft.kind === "followup" ? 80 : 150)
      && paras <= 4 && links.length <= 2 && draft.subject.length <= 68
      && !problems.some((p) => /parenthetical|repeated|definition|minimum|cap|subject/i.test(p));
    if (!checks.readability_prose) failures.push(`prose: ${words} words, ${paras} paragraphs, ${links.length} links`);

    // Every rendered blank must be a grammatically complete sentence fragment.
    checks.completeness_punctuation = !problems.some((p) => /incomplete blank|punctuation|double space|raw scrape|truncation|pipe artifact/i.test(p));
    if (!checks.completeness_punctuation) failures.push(...problems.filter((p) => /incomplete|punctuation|raw scrape|truncation|pipe/i.test(p)).slice(0, 3));

    // No em/en-dashes, no invented filler, no training institute.
    checks.distraction_free_prose = !/—|–/.test(text + draft.subject)
      && !/short demo|available on request/i.test(text)
      && !hasTrainingInstituteContext(entry);
    if (!checks.distraction_free_prose) failures.push("em-dash, invented filler or training institute");

    // Check #9: the emphasised language agrees with the company's public stack and the chosen
    // project, acronyms stay uppercase, and no placeholder role phrase was rendered.
    const choice: DynamicChoice = pickDynamicStackAndProject(entry, profile);
    const detectedChoice = { skillPair: choice.skillPair, projectId: choice.projectId };
    const stackProblems = stackAndCasingProblems(draft, profile, entry, detectedChoice);
    checks.stack_and_casing_coherence = stackProblems.length === 0;
    if (!checks.stack_and_casing_coherence) failures.push(...stackProblems.slice(0, 3));

    const scores = entry.draftEval?.scores ?? {};
    checks.kev4b_scores = (scores.is_personalized_to_company ?? 0) >= 0.45 && (scores.matches_candidate_stack ?? 0) >= 0.55
      && (scores.sounds_like_spam_or_template ?? 1) <= 0.30 && (scores.professional_and_concise ?? 0) >= 0.70;
    if (!checks.kev4b_scores) failures.push("Kev-4B gate failed");

    // Auto-send also needs a verified Gmail draft with a live attachment, so it stays a gate
    // on readiness rather than an eighth quality check.
    const verifiedDraft = !!entry.draftId && entry.followUps.length === 0 && !entry.threadId?.startsWith("thread-");
    if (!verifiedDraft) failures.push("no verified Gmail draft / stale threadId");

    details.push({ id: entry.id, checks, failures });
  }
  const evaluated = details.length;
  // A manual Tier-2 draft is allowed as soon as all eight deterministic checks pass, so the
  // Kev-4B score and the presence of a Gmail draft are deliberately not part of this count.
  const manualDraftReady = details.filter((d) => DETERMINISTIC_CHECKS.every((c) => d.checks[c])).length;
  const autoSendReady = details.filter((d) => CHECKS.every((c) => d.checks[c])
    && !d.failures.some((f) => /no verified Gmail draft/i.test(f))).length;
  const passRate = Object.fromEntries(CHECKS.map((c) => [c, evaluated ? details.filter((d) => d.checks[c]).length / evaluated : 0])) as Record<CheckName, number>;
  const deterministicRate = evaluated ? manualDraftReady / evaluated : 0;
  return { at: now.toISOString(), evaluated, manualDraftReady, autoSendReady, passRate, overallReadyRate: deterministicRate, details };
}

export function loadDraftEvalRuns(file = PATHS.draftEvalRuns): DraftEvalSummary[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)
      .map((line) => DraftEvalSummary.safeParse(JSON.parse(line)))
      .filter((r): r is { success: true; data: DraftEvalSummary } => r.success).map((r) => r.data);
  } catch { return []; }
}

export function saveDraftEvalRun(summary: DraftEvalSummary, file = PATHS.draftEvalRuns): void {
  withStore(() => {
    mkdirSync(PATHS.runs, { recursive: true });
    appendFileSync(file, `${JSON.stringify(summary)}\n`);
  });
}

export function formatDraftEval(s: DraftEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return [
    `Draft eval: ${s.evaluated} drafted · ${s.manualDraftReady} manual-draft ready (8 deterministic checks) · ${s.autoSendReady} auto-send ready (all 9 checks + Kev-4B)`,
    ...CHECKS.map((c) => `  ${c}: ${pct(s.passRate[c])}`),
    ...s.details.filter((d) => d.failures.length).slice(0, 5).map((d) => `  ${d.id}: ${d.failures.slice(0, 3).join("; ")}`),
  ].join("\n");
}
