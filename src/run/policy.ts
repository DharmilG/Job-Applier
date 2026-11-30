/**
 * The person's standing instructions for the daily run: how many applications, which jobs, which
 * documents, how much JEV may cost. `daily` sends applications with nobody watching, so it does
 * nothing until this file exists, and it checks every job against it in code before the form is opened.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { DAILY, DISCOVER, OUTREACH, PATHS, WRITER_CHAIN_DEFAULT, WRITER_PROVIDERS_DEFAULT, WRITER_PROVIDER_IDS } from "../config.js";
import type { QueueEntry } from "../jobs/queue.js";

export const Policy = z.object({
  version: z.literal(1).default(1),
  /** Applications a day. */
  target: z.number().int().min(1).max(DAILY.maxTarget).default(DAILY.target),
  /** Where a job may be: vancouver, canada, remote, us, international, unclear. Empty means anywhere the search kept. */
  where: z.array(z.enum(["vancouver", "canada", "india", "apac_remote", "remote", "us", "international", "unclear"])).default([]),
  /** Which kinds of job. The India role names map onto internship or new_grad. Empty means all. */
  levels: z.array(z.enum(["internship", "new_grad", "sde1", "associate", "get", "founding_engineer"])).default([]),
  /** The lowest fit score a job may have. */
  minScore: z.number().min(0).max(1).default(DISCOVER.applyThreshold),
  /** Execution mode. manual always holds; auto sends exact matches; hands_free is the scheduled daily run. */
  mode: z.enum(["manual", "auto", "hands_free"]).optional(),
  /** Local cadence preset. Unset keeps the upstream limits for compatibility. */
  pace: z.enum(["careful", "steady", "fast"]).optional(),
  /** Never on by default: a separate opt-in for direct outreach email sending. */
  outreachSendEnabled: z.boolean().default(false),
  /** Separate switch for automated cold-email sending. Never on by default. */
  outreachAutoSend: z.boolean().default(false),
  /** Hard cap for Tier 3 sends per local day. */
  outreachDailyCap: z.number().int().min(1).max(25).default(12),
  /** Jittered gap between automated sends. */
  outreachGapMs: z.array(z.number().int().nonnegative()).length(2).default([...OUTREACH.autoSendGapMs]),
  /** Stop automated sending for the day after this many bounces. */
  outreachMaxBouncesPerDay: z.number().int().min(1).max(10).default(OUTREACH.maxBouncesPerDay),
  /** Ordered stateless writer providers; switching one off skips it without consuming quota. */
  writerChain: z.array(z.enum(WRITER_PROVIDER_IDS)).default(WRITER_CHAIN_DEFAULT),
  writerProviders: z.record(z.enum(WRITER_PROVIDER_IDS), z.boolean()).default(WRITER_PROVIDERS_DEFAULT),
  writerModels: z.record(z.string(), z.string()).default({}),
  /** Business days before a first follow-up, and the hard cap on total follow-ups. */
  followupWaitBusinessDays: z.number().int().min(1).max(30).default(OUTREACH.followupWaitBusinessDays),
  maxFollowUps: z.number().int().min(0).max(OUTREACH.maxFollowUps).default(OUTREACH.autoEligibleFollowUps),
  /** Let an exact match be sent without a person at the keyboard. Off by default. */
  autoApprove: z.boolean().default(false),
  /** The weakest band auto-approve may send. */
  minBand: z.enum(["exact", "partial"]).default("exact"),
  /** Which job boards, by the name in the queue: greenhouse, lever, ashby, workday and so on. Empty means every board the tool fills. */
  boards: z.array(z.string()).default([]),
  /** Employers never applied to by the daily run. A name here matches any company whose name contains it. */
  excludeEmployers: z.array(z.string()).default([]),
  /** A resume written for each job, and a cover letter where a form has a box for one. */
  documents: z.object({ tailor: z.boolean().default(false), cover: z.boolean().default(false) }).prefault({}),
  /** The most JEV may cost in one day. The run stops when it is reached. */
  jevBudgetUsd: z.number().min(0).default(DAILY.jevBudgetUsd),
});
export type Policy = z.infer<typeof Policy>;

/** The policy, or null when the person has not written one. A file that is not valid is an error, never a default. */
export function loadPolicy(file = PATHS.policy): Policy | null {
  if (!existsSync(file)) return null;
  const parsed = Policy.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 3).join("; ")}`);
  return parsed.data;
}

/** Why the policy keeps a job out of the daily run, or null when it may go. */
export function policyRefuses(e: QueueEntry, p: Policy): string | null {
  const company = e.job.company.toLowerCase();
  const excluded = p.excludeEmployers.find((x) => x.trim() && company.includes(x.trim().toLowerCase()));
  if (excluded) return `you excluded ${excluded}`;
  if (p.boards.length && !p.boards.includes(e.job.ats)) return `${e.job.ats} is not one of your boards`;
  if ((e.fit?.score ?? 0) < p.minScore) return `its fit score is under ${p.minScore}`;
  if (p.autoApprove) {
    const band = e.matchBand ?? "none";
    if (band === "none") return "it has no exact or partial match band";
    if (p.minBand === "exact" && band !== "exact") return "it is a partial match, which is never sent unattended";
  }
  const tier = e.fit?.locationTier;
  if (p.where.length && !(tier && (p.where as string[]).includes(tier))) return `it is not in ${p.where.join(", ")}`;
  const level = (e.fit?.answers.level as { choice?: string } | undefined)?.choice;
  const named = p.levels.map((l) => (l === "internship" ? "internship" : "new_grad"));
  if (named.length && !(level && named.includes(level as "internship" | "new_grad"))) return `it is not ${p.levels.join(" or ")}`;
  return null;
}
