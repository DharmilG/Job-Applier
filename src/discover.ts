/**
 * The discover pipeline: sources → dedupe → pre-filter → describe → rate → queue.
 * No browser involved. Safe to run as often as you like; everything is cached
 * and previously applied jobs keep their status.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { DISCOVER, PATHS, CACHE, enableNaLists, jevEndpoint, jevLocal } from "./config.js";
import { decisionLogTail } from "./run/decisionServer.js";
import { resolveShortLinks } from "./sources/shortLinks.js";
import { JevClient } from "./jev/client.js";
import { describe } from "./jobs/describe.js";
import { capabilityFor } from "./accounts/capability.js";
import { locationTier, postDescribeFilter, preFilter } from "./jobs/hardFilters.js";
import { isWalled, learnedWalledHosts } from "./jobs/walled.js";
import { dedupe, type Job } from "./jobs/normalize.js";
import { entryFor, KEPT_ON_REDISCOVERY, loadQueue, mutateQueue, sortEntries, type QueueEntry, type QueueFile, type QueueStatus } from "./jobs/queue.js";
import { withStore } from "./util/store.js";
import { waitForCoolGpu } from "./util/gpuTelemetry.js";
import { recordDiscoverStat } from "./run/analytics.js";
import { gullyhireJobs, runGullyhire } from "./sources/gullyhire.js";

/** Jobs whose earlier rating still stands: a run or a person already settled them. */
const NOT_RERATED: readonly QueueStatus[] = KEPT_ON_REDISCOVERY.filter((s) => s !== "needs_review" && s !== "in_progress");
/** Jobs kept in the queue when their posting is gone from every list: sent, unconfirmed, or waiting on the person or a run. */
const CARRIED_OVER: readonly QueueStatus[] = KEPT_ON_REDISCOVERY.filter((s) => s !== "skipped" && s !== "failed");
import { rateJob, type FitResult } from "./jobs/rate.js";
import { levelRefusedByTitle, wantsOf } from "./jobs/wants.js";
import { loadRows, saveRows, upsertEntry } from "./log/csv.js";
import { usStatus, type Profile } from "./profile/schema.js";
import type { Answer } from "./jev/types.js";
import { KeyedCache } from "./util/cache.js";
import { fetchAshbyBoard } from "./sources/ats/ashby.js";
import { fetchGreenhouseBoard } from "./sources/ats/greenhouse.js";
import { fetchLeverBoard } from "./sources/ats/lever.js";
import { boardsFromJobs, SEED_BOARDS, type Board } from "./sources/companies.js";
import { fetchReadmeSources } from "./sources/githubReadme.js";
import { fetchIndiaLists } from "./sources/indiaLists.js";
import { fetchRemoteApis } from "./sources/remoteApis.js";
import { fetchYcJobs } from "./sources/yc.js";
import { targetBoards } from "./sources/companiesTarget.js";
import { fetchSimplify } from "./sources/simplify.js";
import { fetchJobsWithPay } from "./sources/jobswithpay.js";
import { importSheet } from "./sources/sheetImport.js";
import { mapLimit } from "./util/http.js";

export const EARLY_CAREER_TITLE = /\b(intern|internship|co-?op|new grad|new graduate|early career|early-career|entry[- ]level|junior|graduate|university|student|campus|associate software|software engineer i\b|engineer i\b|swe i\b)\b/i;

/** A board posting counts as early-career by its title, or by naming the candidate's graduation year. */
export function isEarlyCareerTitle(title: string, gradYear?: number): boolean {
  return EARLY_CAREER_TITLE.test(title) || (gradYear !== undefined && new RegExp(`\\b${gradYear}\\b`).test(title));
}

export type DiscoverOptions = {
  boards?: boolean;
  limit?: number;
  log?: (line: string) => void;
  now?: Date;
  /** The candidate's graduation year: a board title that names it is early-career. */
  gradYear?: number;
  /** Consider postings up to this many days old, for one search. The default is DISCOVER.maxAgeDays. */
  maxAgeDays?: number;
  /** Re-rate postings that already have a terminal rating. */
  forceRerate?: boolean;
};

export type DiscoverSummary = {
  collected: number;
  unique: number;
  preFiltered: number;
  rated: number;
  /** How many of those ratings came from the cache and cost nothing. */
  reused: number;
  queued: number;
  belowThreshold: number;
  skippedByJev: number;
  jevCostUsd: number;
  jevCalls: number;
  /** Jobs queued only because nothing cleared the bar (see DISCOVER.fallbackTop). */
  belowBar: number;
  /** The most common reasons jobs were left out, in plain words, most common first. */
  topReasons: { reason: string; count: number }[];
};

export const BELOW_BAR = "below your usual bar: one of the closest matches this search found";

/** A skip reason grouped with its kind, so "posted 16 days ago" and "posted 40 days ago" count together. */
export function reasonGroup(reason: string): string {
  if (/^posted \d+ days ago/.test(reason)) return "posted too long ago";
  if (/needs an account|account per company/.test(reason)) return "needs an account on the employer's site";
  if (/below threshold/.test(reason)) return "a weak fit for your profile";
  if (/form cannot be read/.test(reason)) return "a form the tool can't read yet";
  return reason;
}

/** When nothing clears the bar, the closest matches are queued anyway, marked, so a search never ends with nothing to look at. */
export function promoteClosest(decided: Decided[], alreadyQueued: boolean): number {
  if (alreadyQueued || decided.some((d) => d.fit?.decision === "apply")) return 0;
  const near = decided
    .filter((d) => d.fit?.decision === "below_threshold" && d.fit.score >= DISCOVER.fallbackMinScore)
    .sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0))
    .slice(0, DISCOVER.fallbackTop);
  for (const d of near) d.fit = { ...(d.fit as FitResult), decision: "apply", reasons: [BELOW_BAR, ...(d.fit as FitResult).reasons] };
  return near.length;
}

export function topReasons(decided: Decided[], n = 3): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of decided) {
    if (d.fit?.decision === "apply") continue;
    const r = d.reason ?? d.fit?.skipReason ?? (d.fit?.decision === "below_threshold" ? "below threshold" : null);
    if (!r) continue;
    const g = reasonGroup(r);
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, n);
}

export async function collectJobs(opts: DiscoverOptions = {}): Promise<Job[]> {
  const log = opts.log ?? (() => {});
  const jobs: Job[] = [];

  const na = enableNaLists();
  const [simplify, readmes, jobsWithPay, india, remote, yc] = await Promise.all([
    na ? fetchSimplify().catch((e) => {
      log(`[sources] simplify failed: ${String(e)}`);
      return [] as Job[];
    }) : Promise.resolve([] as Job[]),
    fetchReadmeSources(),
    na ? fetchJobsWithPay().catch((e) => {
      log(`[sources] jobswithpay failed: ${String(e)}`);
      return [] as Job[];
    }) : Promise.resolve([] as Job[]),
    fetchIndiaLists(log),
    fetchRemoteApis(log),
    fetchYcJobs(undefined, log),
  ]);
  log(`[sources] NA lists ${na ? "on" : "off"}; simplify ${simplify.length}, github lists ${readmes.length}, jobswithpay ${jobsWithPay.length}`);
  jobs.push(...simplify, ...readmes, ...jobsWithPay, ...india, ...remote, ...yc);
  try {
    const gh = await runGullyhire({ log });
    const converted = gullyhireJobs(gh.jobs);
    log(`[sources] gullyhire: ${converted.length} software fresher roles`);
    jobs.push(...converted);
  } catch (e) {
    log(`[sources] gullyhire failed: ${String(e)}`);
  }
  // Before boards are worked out from the links: a short link hides which board a job is on.
  if (opts.boards !== false) await resolveShortLinks(jobs, { log });

  if (existsSync(PATHS.imports)) {
    for (const f of readdirSync(PATHS.imports).filter((f) => f.endsWith(".csv"))) {
      try {
        const imported = importSheet(path.join(PATHS.imports, f));
        log(`[sources] ${f}: ${imported.length} rows`);
        jobs.push(...imported);
      } catch (e) {
        log(`[sources] ${f} failed: ${String(e)}`);
      }
    }
  }

  if (opts.boards !== false) {
    const boards = boardsFromJobs(jobs, [...(enableNaLists() ? SEED_BOARDS : []), ...targetBoards()]);
    log(`[sources] polling ${boards.length} company boards`);
    const results = await mapLimit(boards, DISCOVER.fetchConcurrency, (b: Board) =>
      b.ats === "greenhouse" ? fetchGreenhouseBoard(b.slug, b.company)
      : b.ats === "lever" ? fetchLeverBoard(b.slug, b.company)
      : fetchAshbyBoard(b.slug, b.company),
    );
    let fromBoards = 0;
    results.forEach((r) => {
      if (!r.ok) return;
      const early = r.value.filter((j) => isEarlyCareerTitle(j.title, opts.gradYear));
      fromBoards += early.length;
      jobs.push(...early);
    });
    log(`[sources] boards contributed ${fromBoards} early-career postings`);
  }
  return dedupe(jobs);
}

/** A transient upstream failure must leave the job retryable rather than terminally skipped. */
export const isTransientJevError = (message: string): boolean =>
  /network error|timeout|fetch failed|JEV 4(29|44)|JEV 5\d\d|circuit breaker/i.test(message);

/** One cheap health probe before permanently tripping the breaker. */
export async function decisionServerAlive(): Promise<boolean> {
  try {
    const health = `${new URL(jevEndpoint()).origin}/health`;
    const res = await fetch(health, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** What a search decided about one posting. */
export type Decided = { job: Job; fit: FitResult | null; reason: string | null; failed?: string; retry?: boolean; hand?: boolean };

/**
 * The queue after a search: every posting the search saw, with what a run or a person decided
 * about it kept, plus every job the search did not see that was sent, is unconfirmed, or waits on
 * someone. A posting that left the lists must stay: dropped, it could come back later as a new job
 * and be applied to twice.
 */
/**
 * What a search found, laid over the queue as it is now. `since` is when the search began: a job
 * the search did not see, which another process added or changed after that (a link applied to, an
 * answer saved in the dashboard), is somebody's work in progress and is kept whatever its status.
 */
export function mergeDecided(current: QueueEntry[], decided: Decided[], since?: string): QueueEntry[] {
  const byId = new Map(current.map((e) => [e.job.id, e]));
  const entries = decided.map((d) => {
    const before = byId.get(d.job.id);
    // A job that was not read again this time keeps the posting text it had: the writer needs it on a retry.
    const job = !d.job.description && before?.job.description ? { ...d.job, description: before.job.description, ...(before.job.descriptionSource ? { descriptionSource: before.job.descriptionSource } : {}) } : d.job;
    const e = entryFor(job as Job, d.fit, d.reason, before);
    const transientBefore = !!before?.statusReason?.startsWith("rating failed: JEV network error")
      || !!before?.statusReason?.startsWith("rating failed: JEV timeout");
    if (d.hand) {
      e.status = "needs_review";
      e.statusReason = d.reason;
      e.fit = null;
      e.matchBand = "none";
    } else if (d.retry || transientBefore) {
      e.status = "needs_review";
      e.statusReason = "rating retry after transient JEV error";
      // Never let a stale fit/matchBand survive a retry: it can hide a geo-wrong partial lead.
      e.fit = null;
      e.matchBand = "none";
    } else if (d.failed && !(before && KEPT_ON_REDISCOVERY.includes(before.status))) {
      // A non-transient rating failure marks a job nobody settled as failed; one a run or a person settled keeps its status.
      e.status = "failed";
      e.statusReason = d.failed;
    }
    return e;
  });
  const seen = new Set(entries.map((e) => e.job.id));
  for (const e of current) if (!seen.has(e.job.id) && (CARRIED_OVER.includes(e.status) || (!!since && e.updatedAt > since))) entries.push(e);
  // Recover old entries poisoned by a transient outage, even when the posting is no longer on a list.
  for (const e of entries) {
    if ((e.status === "failed" || e.status === "skipped") && /^rating failed: JEV (network error|timeout)/.test(e.statusReason ?? "")) {
      e.status = "needs_review";
      e.statusReason = "rating retry after transient JEV error";
    }
  }
  return sortEntries(entries);
}

/**
 * Re-checks geography on previously decided, still-actionable rows. A stale partial or queued job
 * that no longer passes the deterministic geo gate is cleared rather than left in the dashboard.
 */
export function purgeStaleGeo(now: Date, files: { queue?: string; rows?: string } = {}): number {
  return withStore(() => {
    let purged = 0;
    const changed = new Set<string>();
    const entries = mutateQueue((q) => {
      for (const e of q.entries) {
        if (e.status !== "queued" && e.status !== "needs_review") continue;
        const job = { ...e.job, description: e.job.description ?? undefined } as unknown as Job;
        const reason = postDescribeFilter(job, job.description ?? "");
        if (!reason) continue;
        e.fit = null;
        e.matchBand = "none";
        e.status = "skipped";
        e.statusReason = `geo recheck: ${reason}`;
        e.waitingFor = null;
        e.updatedAt = now.toISOString();
        changed.add(e.job.id);
        purged++;
      }
      return q.entries;
    }, files.queue);
    if (purged) {
      let rows = loadRows(files.rows);
      for (const e of entries.filter((x) => changed.has(x.job.id))) rows = upsertEntry(rows, e);
      saveRows(rows, files.rows);
    }
    return purged;
  });
}

/**
 * Writes a search's findings. A search runs for minutes and holds no run lock, since it never
 * touches the browser, so an apply run, the dashboard or a second search may change the queue
 * meanwhile. Nothing the search read at its start is written back: the queue is read again here,
 * under the store lock, the findings are laid over what it holds now, and it is saved whole.
 */
export function writeDecided(decided: Decided[], now: Date, since: string, files: { queue?: string; rows?: string } = {}): QueueFile {
  return withStore(() => {
    const merged = mutateQueue((q) => {
      q.generatedAt = now.toISOString();
      q.entries = mergeDecided(q.entries, decided, since);
      return q;
    }, files.queue);
    let rows = loadRows(files.rows);
    for (const e of merged.entries) rows = upsertEntry(rows, e);
    saveRows(rows, files.rows);
    return merged;
  });
}

export async function discover(profile: Profile, jev: JevClient, opts: DiscoverOptions = {}): Promise<{ queue: QueueFile; summary: DiscoverSummary }> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  // The clock's own time, not the one a test may set: it is compared with the times other processes stamp on what they change.
  const began = new Date().toISOString();
  const previous = loadQueue();
  const prevById = new Map(previous.entries.map((e) => [e.job.id, e]));

  const gradYear = profile.education[0]?.gradYear;
  const all = await collectJobs({ ...opts, ...(gradYear !== undefined ? { gradYear } : {}) });
  const learned = learnedWalledHosts();
  const us = usStatus(profile);
  const wants = wantsOf(profile);
  const collected = all.length;
  log(`[discover] ${collected} unique postings`);

  // What this search decided about each posting. The queue entries are built from these at the end,
  // against the queue as it is then: a search takes minutes, and a run may record outcomes meanwhile.
  const decided: Decided[] = [];
  const kept: Job[] = [];
  // An account board counts when the person has an account there or allowed one, even if today's limit of new accounts is used up.
  const withAccount = (url: string) => (capabilityFor(url)?.verdict ?? "no") !== "no";
  const HAND_PORTAL = /keka|zoho|freshteam|darwinbox|smartrecruiters|workday|myworkdayjobs|icims|oracle|successfactors|recruit\./i;
  for (const job of all) {
    const reason = preFilter(job, now, (url) => isWalled(url, learned), us, opts.maxAgeDays, withAccount) ?? levelRefusedByTitle(job.title, wants);
    if (reason && HAND_PORTAL.test(`${job.url} ${job.ats}`) && locationTier(job.locations) === "india" && isEarlyCareerTitle(job.title, profile.education[0]?.gradYear)) {
      // Valid India fresher roles on portals the tool cannot drive belong on Apply by Hand.
      decided.push({ job, fit: null, reason: `by hand: ${reason}`, hand: true });
    } else if (reason) decided.push({ job, fit: null, reason });
    else kept.push(job);
  }
  log(`[discover] ${kept.length} pass the code filters, ${decided.length} do not`);

  // Jobs with a terminal status from an earlier run are not re-rated.
  const toRate = kept.filter((j) => {
    if (opts.forceRerate) return true;
    const prev = prevById.get(j.id);
    // Terminal, already-rated postings are skipped before any description fetch.
    if (prev && NOT_RERATED.includes(prev.status) && prev.fit) {
      decided.push({ job: j, fit: prev.fit as FitResult, reason: null });
      return false;
    }
    return true;
  });
  const regionRank = (j: Job) => {
    const tier = locationTier(j.locations);
    return tier === "india" ? 0 : tier === "apac_remote" || tier === "remote" ? 1 : 2;
  };
  toRate.sort((a, b) => regionRank(a) - regionRank(b) || (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  const limited = typeof opts.limit === "number" ? toRate.slice(0, opts.limit) : toRate;
  log(`[discover] fetching ${limited.length} descriptions`);
  const described = await mapLimit(limited, DISCOVER.fetchConcurrency, (j) => describe(j));
  const ready: Job[] = [];
  let geoDropped = 0;
  described.forEach((r, i) => {
    const job = r.ok ? r.value : (limited[i] as Job);
    const reason = postDescribeFilter(job, job.description ?? "");
    if (reason) {
      decided.push({ job, fit: null, reason });
      geoDropped++;
    } else ready.push(job);
  });
  if (geoDropped) log(`[discover] ${geoDropped} dropped by the post-describe geo filter`);

  log(`[discover] rating ${ready.length} with JEV`);
  const ratings = CACHE.ratings ? new KeyedCache<Record<string, Answer>>(PATHS.ratings) : undefined;
  const transient = isTransientJevError;
  let failures = 0;
  let tripped = false;
  let freshRated = 0;
  const checkpoint = () => writeDecided(decided, now, began);
  if (jevLocal()) await waitForCoolGpu();
  let rated: Array<{ ok: true; value: FitResult } | { ok: false; error: unknown }> | undefined;
  try {
    rated = await mapLimit(ready, DISCOVER.rateConcurrency, async (j) => {
      if (tripped) throw new Error("JEV circuit breaker open after 3 consecutive failures");
      let fit: FitResult;
      try {
        fit = await rateJob(jev, j, profile, now, ratings);
      } catch (err) {
        failures++;
        if (failures >= 3) {
          tripped = true;
          if (jevLocal() && !(await decisionServerAlive())) {
            const tail = decisionLogTail();
            log(`[discover] local decision server stopped during the batch; aborting cleanly. Completed ratings were saved.`);
            if (tail) log(`[discover] decision-server.log tail:\n${tail}`);
          } else {
            log(`[discover] JEV circuit breaker open after ${failures} consecutive failures`);
          }
        }
        throw err;
      }
      failures = 0;
      freshRated++;
      if (freshRated && freshRated % 10 === 0) {
        ratings?.save();
        checkpoint();
        if (jevLocal()) await waitForCoolGpu();
      }
      if (freshRated % 25 === 0 && freshRated > 0) log(`[discover] rated ${freshRated}/${ready.length} (spend $${jev.usage.costUsd.toFixed(4)})`);
      return fit;
    });
  } finally {
    ratings?.save();
    if (freshRated > 0) checkpoint();
  }
  let ratedCount = 0;
  (rated ?? []).forEach((r, i) => {
    const job = ready[i] as Job;
    const message = r.ok ? "" : String(r.error);
    if (r.ok) {
      ratedCount++;
      decided.push({ job, fit: r.value, reason: null });
    } else if (transient(message)) {
      // A transient outage must not poison the queue: leave the job retryable next run.
      decided.push({ job, fit: null, reason: null, retry: true });
    } else {
      decided.push({ job, fit: null, reason: null, failed: `rating failed: ${message.slice(0, 120)}` });
    }
  });

  const belowBar = promoteClosest(decided, previous.entries.some((e) => e.status === "queued"));
  if (belowBar) log(`[discover] nothing cleared the bar; queued the ${belowBar} closest`);
  const reasons = topReasons(decided);
  const queue = writeDecided(decided, now, began);
  const geoPurged = purgeStaleGeo(now);
  if (geoPurged) log(`[discover] ${geoPurged} stale geo-leaked rows purged from the existing queue`);

  const summary: DiscoverSummary = {
    collected,
    unique: all.length,
    preFiltered: all.length - kept.length,
    rated: ratedCount,
    reused: ratings?.hits ?? 0,
    queued: queue.entries.filter((e) => e.status === "queued").length,
    belowThreshold: queue.entries.filter((e) => e.fit?.decision === "below_threshold").length,
    skippedByJev: queue.entries.filter((e) => e.fit?.decision === "skip").length,
    jevCostUsd: jev.usage.costUsd,
    jevCalls: jev.usage.calls,
    belowBar,
    topReasons: reasons,
  };
  recordDiscoverStat({
    collected, preFiltered: all.length - kept.length, geoDropped: geoDropped + geoPurged,
    rated: ratedCount, queued: summary.queued, jevCalls: jev.usage.calls,
  }, now);
  return { queue, summary };
}
