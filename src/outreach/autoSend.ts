/**
 * Paced outreach runner. In manual mode (and by default) it only drafts: zero emails leave this
 * machine. Automated sending needs BOTH mode auto/hands_free AND outreachAutoSend: true in policy.
 * Every send passes MX verification, a two-layer draft eval, the daily cap and the bounce pause.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { OUTREACH, PATHS } from "../config.js";
import { localDay } from "../run/daily.js";
import { loadPolicy } from "../run/policy.js";
import { loadProfile } from "../profile/schema.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "../sources/xDiscover.js";
import type { OutreachEntry } from "../sources/xSchema.js";
import { defaultStore, type SecretStore } from "../accounts/secrets.js";
import { COMPOSE_TOKEN_EXPIRED, isComposeTokenError, gmailComposeClient, type ComposeClient } from "../mail/gmail.js";
import { JevClient } from "../jev/client.js";
import { withStore, writeAtomic } from "../util/store.js";
import { recipientCandidates, verifyOutreachTarget, withRecipient, type MxResolver } from "./verify.js";
import { evalOutreachDraft, weakestKevScore } from "./evalDraft.js";
import { deliver } from "./delivery.js";
import { draftPlaybook } from "./playbookDraft.js";

const PauseSchema = z.object({
  days: z.record(z.string(), z.object({
    bounces: z.number().int().nonnegative(),
    paused: z.boolean(),
    reason: z.string().optional(),
  })).default({}),
  tokenExpired: z.string().optional(),
});
export type PauseFile = z.infer<typeof PauseSchema>;

export function loadPauses(file = PATHS.outreachPauses): PauseFile {
  if (!existsSync(file)) return PauseSchema.parse({});
  try { return PauseSchema.parse(JSON.parse(readFileSync(file, "utf8"))); }
  catch { return PauseSchema.parse({}); }
}

export function mutatePauses<T>(fn: (p: PauseFile) => T, file = PATHS.outreachPauses): T {
  return withStore(() => {
    const p = loadPauses(file);
    const out = fn(p);
    writeAtomic(file, JSON.stringify(p, null, 2));
    return out;
  });
}

/** Current sending pause: a bounce pause for today, or an expired compose token. */
export function pauseState(now = new Date(), file = PATHS.outreachPauses): { paused: boolean; reason?: string } {
  const p = loadPauses(file);
  const day = p.days[localDay(now)];
  if (day?.paused) return { paused: true, reason: day.reason ?? "outreach paused after too many bounces" };
  if (p.tokenExpired) return { paused: true, reason: p.tokenExpired };
  return { paused: false };
}

/** Adds one bounce to today's count and pauses automated sending at the configured threshold. */
export function recordBounce(now = new Date(), maxBounces: number = OUTREACH.maxBouncesPerDay, file = PATHS.outreachPauses): { count: number; paused: boolean } {
  const day = localDay(now);
  return mutatePauses((p) => {
    const row = p.days[day] ?? { bounces: 0, paused: false };
    row.bounces += 1;
    if (row.bounces >= maxBounces) {
      row.paused = true;
      row.reason = `${row.bounces} bounced emails today; automated outreach paused until tomorrow`;
    }
    p.days[day] = row;
    return { count: row.bounces, paused: row.paused };
  }, file);
}

/** Pauses the whole runner when Gmail reports the 7-day Testing refresh-token expiry. */
export function pauseForToken(message = COMPOSE_TOKEN_EXPIRED, file = PATHS.outreachPauses): void {
  mutatePauses((p) => { p.tokenExpired = message; }, file);
}

export function clearTokenPause(file = PATHS.outreachPauses): void {
  mutatePauses((p) => { p.tokenExpired = undefined; }, file);
}

const SOURCE_PRIORITY: Record<string, number> = { email_hiring: 0, funded_radar: 1, x: 2, local_company: 3 };
const byPriority = (a: OutreachEntry, b: OutreachEntry) =>
  (SOURCE_PRIORITY[a.sourceKind] ?? 4) - (SOURCE_PRIORITY[b.sourceKind] ?? 4);

export type OutreachRunOptions = { count?: number; dry?: boolean; force?: boolean; files?: { outreach?: string; csv?: string; policy?: string; pauses?: string; mxCache?: string } };
export type OutreachRunDeps = {
  now?: () => Date;
  compose?: ComposeClient | null;
  store?: SecretStore;
  resolver?: MxResolver;
  jev?: JevClient | null;
  profile?: ReturnType<typeof loadProfile>;
  sleep?: (ms: number) => Promise<void>;
  jitter?: () => number;
  draft?: (entry: OutreachEntry) => Promise<{
    subject: string; body: string; resumeVariant: "default" | "go";
    templateUsed?: string | undefined; writerUsed?: string | undefined; selectedProject?: string | undefined;
    dmDraft?: string | undefined; commentDraft?: string | undefined;
  }>;
};
export type OutreachRunSummary = {
  /** Leads drafted in manual mode whose quality score fell short, for the person to polish. */
  manualReview: { id: string; note: string }[];
  mode: "manual" | "auto";
  autoSendEnabled: boolean;
  considered: number;
  drafted: number;
  sent: number;
  held: { id: string; reason: string }[];
  skipped: number;
  paused?: string | undefined;
};

function defaultJev(): JevClient | null {
  try { return new JevClient(); } catch { return null; }
}

/**
 * Verify -> eval -> draft/send loop. Nothing is sent in manual mode; with autoSend off the run
 * only prepares Tier 2 drafts. A failed gate holds the lead with reasons and never sends it.
 */
export async function runOutreach(opts: OutreachRunOptions = {}, deps: OutreachRunDeps = {}): Promise<OutreachRunSummary> {
  const now = deps.now ?? (() => new Date());
  const files = opts.files ?? {};
  const policy = loadPolicy(files.policy);
  const mode: "manual" | "auto" = policy?.mode === "auto" || policy?.mode === "hands_free" ? "auto" : "manual";
  const autoSendEnabled = mode === "auto" && policy?.outreachAutoSend === true;
  const summary: OutreachRunSummary = { mode, autoSendEnabled, considered: 0, drafted: 0, sent: 0, held: [], skipped: 0, manualReview: [] };
  const pausesFile = files.pauses ?? PATHS.outreachPauses;

  if (autoSendEnabled && !opts.dry) {
    const pause = pauseState(now(), pausesFile);
    if (pause.paused) return { ...summary, paused: pause.reason };
  }

  const profile = deps.profile ?? loadProfile();
  const jev = deps.jev !== undefined ? deps.jev : defaultJev();
  const all = loadOutreach(files.outreach).entries;
  const today = localDay(now());
  const sentToday = all.reduce((n, e) => n + e.followUps.filter((f) => f.sentAt.slice(0, 10) === today && f.deliveryTier === "tier3_send").length, 0);
  const cap = policy?.outreachDailyCap ?? OUTREACH.autoSendDailyCap;
  const gap = policy?.outreachGapMs ?? [...OUTREACH.autoSendGapMs];
  const jitter = deps.jitter ?? Math.random;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const draftFn = deps.draft ?? (async (entry: OutreachEntry) => {
    const result = await draftPlaybook(entry, profile, { policy: policy ?? undefined });
    if (!result.ok) throw new Error(result.reason);
    return {
      subject: result.draft.subject, body: result.draft.body, resumeVariant: "default" as const,
      templateUsed: result.template, writerUsed: result.outcome?.provider ?? result.draft.writerUsed,
      selectedProject: result.draft.selectedProject, dmDraft: result.draft.dmDraft, commentDraft: result.draft.commentDraft,
    };
  });

  let sentThisRun = 0;
  const contacted = new Set(all.filter((e) => e.followUpCount > 0 || ["emailed", "replied", "interview"].includes(e.status)).map((e) => (e.email ?? "").toLowerCase()).filter(Boolean));
  const candidates = [...all].sort(byPriority).filter((e) => e.status === "new" && (e.email || e.contacts.some((c) => c.email)));
  for (const entry of candidates.slice(0, Math.max(0, opts.count ?? candidates.length))) {
    summary.considered++;
    const verifyOpts: { resolver?: MxResolver; now?: Date; cacheFile?: string } = { now: now() };
    if (deps.resolver) verifyOpts.resolver = deps.resolver;
    if (files.mxCache) verifyOpts.cacheFile = files.mxCache;
    let verification = await verifyOutreachTarget(entry, all, verifyOpts);
    // A lead found as a public contact on a page has no top-level email: try the best one before holding.
    if (!verification.ok && verification.reason === "invalid_email") {
      const candidates = recipientCandidates(entry);
      for (const candidate of candidates.slice(entry.email ? 1 : 0)) {
        const attempted = await verifyOutreachTarget(withRecipient(entry, candidate), all, verifyOpts);
        if (attempted.ok) { verification = attempted; break; }
      }
    }
    if (verification.ok && verification.email && verification.email !== entry.email) {
      mutateOutreach((list) => {
        const e = list.entries.find((x) => x.id === entry.id);
        if (e && !e.email) { e.email = verification.email; e.updatedAt = now().toISOString(); }
        return list.entries;
      }, files.outreach);
    }
    if (verification.mxStatus === "valid" || verification.mxStatus === "invalid") {
      mutateOutreach((list) => {
        const e = list.entries.find((x) => x.id === entry.id);
        if (e) { e.mxStatus = verification.mxStatus; e.mxCheckedAt = now().toISOString(); }
        return list.entries;
      }, files.outreach);
    }
    if (!verification.ok) {
      summary.held.push({ id: entry.id, reason: verification.reason ?? "verification failed" });
      continue;
    }
    if (verification.email && contacted.has(verification.email)) {
      summary.held.push({ id: entry.id, reason: "already_contacted_recipient" });
      continue;
    }

    if (!entry.draft?.subject || !entry.draft.body) {
      try {
        const made = await draftFn(entry);
        // A follow-up is stored as one, so the short-template word band is applied to it.
        const isFollowUp = entry.followUps.some((f) => f.deliveryTier === "tier3_send");
        const stored = { ...made, kind: isFollowUp ? ("followup" as const) : ("initial" as const), createdAt: now().toISOString(), approved: autoSendEnabled };
        mutateOutreach((list) => {
          const e = list.entries.find((x) => x.id === entry.id);
          if (e) {
            e.draft = stored;
            e.resumeVariant = made.resumeVariant;
            e.updatedAt = now().toISOString();
          }
          return list.entries;
        }, files.outreach);
        entry.draft = stored;
        summary.drafted++;
      } catch (err) {
        summary.held.push({ id: entry.id, reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }

    if (!jev) {
      summary.held.push({ id: entry.id, reason: "Kev-4B is not reachable; draft held" });
      continue;
    }
    const evalOpts: { now?: Date; outreachFile?: string } = { now: now() };
    if (files.outreach) evalOpts.outreachFile = files.outreach;
    const evaluated = await evalOutreachDraft(entry, profile, jev, evalOpts);
    // A deterministic failure is unsendable in every mode: the draft never reaches Gmail.
    if (!evaluated.deterministicPassed) {
      summary.held.push({ id: entry.id, reason: evaluated.reasons.join("; ") || "draft eval failed" });
      continue;
    }
    // A Kev-4B shortfall only stops an automatic send. In manual mode the draft is still written
    // as a Gmail draft for the person to polish before they click Send, and the weakest score
    // is reported so they know which one to work on.
    let manualReviewNote = "";
    if (!evaluated.kevPassed) {
      if (autoSendEnabled && !opts.dry) {
        summary.held.push({ id: entry.id, reason: evaluated.kevReasons.join("; ") || "draft quality below the auto-send gate" });
        continue;
      }
      const weakest = weakestKevScore(evaluated.scores);
      manualReviewNote = `drafted (manual review: ${weakest.label} ${weakest.score.toFixed(2)} below the ${weakest.gate.toFixed(2)} gate)`;
    }

    if (autoSendEnabled && !opts.dry) {
      if (sentToday + sentThisRun >= cap) {
        summary.held.push({ id: entry.id, reason: "daily outreach send cap reached" });
        continue;
      }
      const pause = pauseState(now(), pausesFile);
      if (pause.paused) { summary.paused = pause.reason; break; }
    }

    const tier = autoSendEnabled && !opts.dry ? "tier3_send" : "tier2_draft";
    const compose = deps.compose !== undefined ? deps.compose : gmailComposeClient(deps.store ?? defaultStore());
    if (!compose) {
      summary.held.push({ id: entry.id, reason: "Gmail compose is not connected; held in the dashboard" });
      continue;
    }
    const draft = entry.draft;
    if (!draft) continue;
    const deliverFiles: { outreach?: string; csv?: string; policy?: string } = {};
    if (files.outreach) deliverFiles.outreach = files.outreach;
    if (files.csv) deliverFiles.csv = files.csv;
    if (files.policy) deliverFiles.policy = files.policy;
    const deliverDeps: { compose: ComposeClient; now: () => Date; store?: SecretStore; profile?: ReturnType<typeof loadProfile> } = { compose, now, profile };
    if (deps.store) deliverDeps.store = deps.store;
    // Only a previously SENT message is a real thread. A stored rfcMessageId alone proves nothing:
    // carrying it on an initial draft made Gmail reject it and bypassed the idempotency guard.
    const priorSent = entry.followUps.filter((f) => f.deliveryTier === "tier3_send").at(-1)?.rfcMessageId ?? entry.followUps.at(-1)?.rfcMessageId ?? "";
    try {
      await deliver({
        id: entry.id, tier, to: verification.email ?? "", subject: draft.subject, body: draft.body,
        ...(priorSent ? { inReplyTo: priorSent, references: priorSent } : {}),
        ...(opts.force && !priorSent ? { force: true } : {}),
      }, deliverFiles, deliverDeps);
      if (tier === "tier3_send") {
        summary.sent++;
        sentThisRun++;
        if (verification.email) contacted.add(verification.email);
      } else if (manualReviewNote) {
        // A Tier 2 draft in manual mode is a draft the person still has to read before sending.
        summary.manualReview.push({ id: entry.id, note: manualReviewNote });
      }
    } catch (err) {
      if (isComposeTokenError(err)) {
        pauseForToken(COMPOSE_TOKEN_EXPIRED, pausesFile);
        summary.paused = COMPOSE_TOKEN_EXPIRED;
        break;
      }
      summary.held.push({ id: entry.id, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }

    if (tier === "tier3_send" && sentThisRun < candidates.length && gap.length === 2) {
      const [lo, hi] = gap as [number, number];
      await sleep(lo + Math.floor(jitter() * Math.max(0, hi - lo + 1)));
    }
  }
  saveOutreachCsv(loadOutreach(files.outreach).entries, files.csv);
  return summary;
}
