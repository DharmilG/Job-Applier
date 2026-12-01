/**
 * Assisted X handoff. This module never opens a browser or a mailbox: the harness writes captured
 * tweets to data/imports/x-*.json, and this code validates, deduplicates and routes them.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../config.js";
import { withStore, writeAtomic } from "../util/store.js";
import { atsFromUrl, canonicalUrl, jobId } from "../jobs/normalize.js";
import type { Job } from "../jobs/normalize.js";
import { entryFor, loadQueue, mutateQueue } from "../jobs/queue.js";
import { emptyRow, loadRows, saveRows } from "../log/csv.js";
import { followShortLink } from "./shortLinks.js";
import { choice } from "../jev/questions.js";
import { noul } from "../jev/questions.js";
import type { JevClient } from "../jev/client.js";
import { CapturedTweet, XImportFile, XOutreachFile, XWatchlistFile, type OutreachEntry, type XImportFile as Imports } from "./xSchema.js";

const ATS_HOST = /(greenhouse|lever\.co|ashbyhq|workable\.com|rippling|bamboohr|jobvite|jazzhr|myworkdayjobs|ycombinator\.com\/companies\/[^/]+\/jobs\/)/i;
const EMAIL = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/;
const DM = /\b(dm|message|inbox) me\b/i;

/** x.com and twitter.com are one site; tracking query strings are not part of a tweet's identity. */
export function canonicalTweetUrl(url: string): string {
  try {
    const u = new URL(url.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!/(^|\.)twitter\.com$|(^|\.)x\.com$/i.test(host)) return canonicalUrl(url.trim());
    const parts = u.pathname.split("/").filter(Boolean);
    const status = parts.findIndex((p) => p === "status" || p === "statuses");
    const handle = status > 0 ? parts[0] : "";
    const id = status >= 0 ? parts[status + 1] : undefined;
    return id ? `https://x.com/${handle}/status/${id}` : `https://x.com/${parts.join("/")}`;
  } catch {
    return url.trim();
  }
}

export function loadXImport(file: string): Imports {
  try {
    return XImportFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (err) {
    throw new Error(`${file} is not a valid X import: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function xImportFiles(dir = PATHS.imports): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^x-.*\.json$/i.test(f)).map((f) => path.join(dir, f)).sort();
}

export function loadWatchlist(file = PATHS.xWatchlist): XWatchlistFile {
  if (!existsSync(file)) return XWatchlistFile.parse({});
  try {
    return XWatchlistFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return XWatchlistFile.parse({});
  }
}

export function mutateWatchlist<T>(fn: (list: XWatchlistFile) => T, file = PATHS.xWatchlist): T {
  return withStore(() => {
    const list = loadWatchlist(file);
    const out = fn(list);
    writeAtomic(file, JSON.stringify(list, null, 2));
    return out;
  });
}

export function loadOutreach(file = PATHS.outreach): XOutreachFile {
  if (!existsSync(file)) return XOutreachFile.parse({});
  try {
    return XOutreachFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return XOutreachFile.parse({});
  }
}

export function mutateOutreach<T>(fn: (list: XOutreachFile) => T, file = PATHS.outreach): T {
  return withStore(() => {
    const list = loadOutreach(file);
    const out = fn(list);
    writeAtomic(file, JSON.stringify(list, null, 2));
    return out;
  });
}

const OUTREACH_COLUMNS = ["id", "tweet_url", "founder_handle", "company", "email", "dm_method", "role_summary", "score", "status", "discovered_at", "updated_at", "reply_at", "reply_kind", "reply_snippet", "reply_message_id"] as const;

export function outreachCsv(entries: OutreachEntry[]): string {
  const cell = (v: string | number | undefined) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = entries.map((e) => [
    e.id, e.tweetUrl, e.founderHandle, e.company, e.email, e.dmMethod, e.roleSummary,
    e.score, e.status, e.discoveredAt, e.updatedAt, e.replyAt, e.replyKind, e.replySnippet, e.replyMessageId,
  ]);
  return [OUTREACH_COLUMNS.join(","), ...rows.map((row) => row.map((v) => cell(v)).join(","))].join("\r\n") + "\r\n";
}

export function saveOutreachCsv(entries: OutreachEntry[], file = PATHS.outreachCsv): void {
  writeAtomic(file, outreachCsv(entries));
}

/** Register a hiring account once, case-insensitively, and advance what was last seen. */
export function registerAccount(tweet: CapturedTweet, now: string, file = PATHS.xWatchlist, curated = false): void {
  const handle = tweet.authorHandle.trim().replace(/^@/, "");
  // A curated account the person chose is registered even when it reposts jobs: the blocklist
  // exists to keep bots out of a watchlist, not to overrule a person's own choice.
  if (!curated && isAggregator(handle)) return;
  mutateWatchlist((list) => {
    const found = list.accounts.find((a) => a.handle.toLowerCase() === handle.toLowerCase());
    if (!found) {
      list.accounts.push({ handle, discoveredAt: now, lastCheckedAt: now, lastSeenTweetId: tweet.tweetId, hitCount: 1, curated_job_source: curated });
      return;
    }
    if (curated) found.curated_job_source = true;
    found.lastCheckedAt = now;
    found.hitCount += 1;
    if (!found.lastSeenTweetId || Number(tweet.tweetId) > Number(found.lastSeenTweetId) || found.lastSeenTweetId === tweet.tweetId) found.lastSeenTweetId = tweet.tweetId;
  }, file);
}

export type Route = { kind: "ats" | "outreach"; url?: string | undefined; email?: string | undefined; dmMethod?: string | undefined };

/** ATS links first; everything else becomes outreach with a deterministic contact cue. */
export async function routeTweet(tweet: CapturedTweet): Promise<Route> {
  // Aggregator accounts hide the link in their own first reply, so the parent tweet's links are
  // only half the picture: the author replies are searched second.
  const candidates = [...tweet.expandedUrls, ...tweet.authorReplies.flatMap((r) => r.expandedUrls)];
  for (const raw of candidates) {
    let short = false;
    try {
      short = /(^|\.)t\.co$/i.test(new URL(raw).hostname);
    } catch {
      continue;
    }
    const url = await (short ? followShortLink(raw).catch(() => null) : Promise.resolve(raw));
    if (url && ATS_HOST.test(url)) return { kind: "ats", url };
  }
  const email = tweet.extractedEmail ?? EMAIL.exec(tweet.text)?.[0];
  const dmMethod = DM.test(tweet.text) || tweet.dmRequested ? "DM the author on X" : undefined;
  return { kind: "outreach", email, dmMethod };
}

/** Every destination a hiring tweet links to, from the parent and the author's replies. */
export function allTweetLinks(tweet: CapturedTweet): string[] {
  return [...tweet.expandedUrls, ...tweet.authorReplies.flatMap((r) => r.expandedUrls)];
}

/**
 * The destinations of a hiring tweet that a person must apply to by hand: a LinkedIn sign-in
 * job page, a company portal or a bespoke form. Both the parent's links and the author's
 * replies are searched, because that is where aggregators hide them.
 */
export function handOnlyLinks(tweet: CapturedTweet): string[] {
  return [...new Set(allTweetLinks(tweet))].filter((u) => isHandOnlyDestination(u));
}

/** ATS hosts the tool can fill a form on without a sign-in wall. */
const FILLABLE_ATS = /greenhouse\.io$|lever\.co$|ashbyhq\.com$|workable\.com$|smartrecruiters\.com$|myworkdayjobs\.com$|keka\.com$|zohorecruit\.com$|dover\.io$|rippling\.com$/i;
/** Destinations that always require the person: a sign-in wall or a bespoke portal. */
const HAND_ONLY = /linkedin\.com$|(^|\.)careers?\.(arm|google|microsoft)\.com$|(^|\.)jobs\.lever\.co$|(^|\.)binary\.so$/i;

/**
 * A job destination the tool cannot fill in a browser on its own: a sign-in wall or a portal
 * with no machine-fillable form. These go to Apply by Hand with the tweet kept as context.
 */
export function isHandOnlyDestination(url: string): boolean {
  const host = (() => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } })();
  // A string that is not a URL at all is not a destination: it is dropped, never hand-applied.
  if (!host) return false;
  if (FILLABLE_ATS.test(host)) return false;
  if (HAND_ONLY.test(host)) return true;
  // Anything that is not a recognised ATS is a company portal, i.e. a bespoke form.
  return !ATS_HOST.test(url);
}

export type XSummary = { scanned: number; ats: string[]; outreach: string[]; skipped: number; accounts: number };
export type XDiscoverDeps = {
  files?: string[] | undefined;
  watchlistFile?: string | undefined;
  outreachFile?: string | undefined;
  csvFile?: string | undefined;
  now?: (() => Date) | undefined;
  rate?: boolean | undefined;
  jev?: JevClient | undefined;
  /** Injected by tests; the real default writes the same Job shape discover uses. */
  enqueue?: ((url: string) => Promise<boolean>) | undefined;
  score?: ((tweet: CapturedTweet) => Promise<number>) | undefined;
};

function stubJob(url: string, source: string): Job {
  const name = new URL(url).hostname.replace(/^www\./, "");
  return {
    id: jobId(canonicalUrl(url)), source, company: name, title: "Role from X discovery",
    url: canonicalUrl(url), ats: atsFromUrl(url), locations: [], postedAt: null,
    terms: [], sponsorship: "unknown", degrees: [], category: null,
  };
}

/** Accounts whose whole purpose is reposting jobs. They are never watched as hiring people. */
export const AGGREGATOR_BLOCKLIST = new Set([
  "visajobsdaily", "rozgarjobsdotin", "jobswithpay", "remotejobs", "hiringdaily", "fresherjobs", "techjobs",
  "naukri", "naukricareers", "indeed", "monster", "shine", "timesjobs", "foundit", "apna", "cutshort",
  "hirist", "instahyre", "remoteok", "weworkremotely", "dice", "angellistjobs", "linkedinjobs", "internshala",
]);
export const AGGREGATOR_PATTERN = /(daily|aggregator|bot|dotin|jobs$|_jobs|hirings|hiringdaily|careersdaily|jobalert|jobs4u|fresherworld)/i;
export type XAuthorKind = "founder_or_hiring_manager" | "recruiter" | "job_aggregator_bot" | "irrelevant";

/** Cheap deterministic blocklist first; the model is only used for a claimed person. */
export function isAggregator(handle: string): boolean {
  const h = handle.replace(/^@/, "").toLowerCase();
  return AGGREGATOR_BLOCKLIST.has(h) || AGGREGATOR_PATTERN.test(h);
}

export async function classifyXAuthor(tweet: CapturedTweet, jev?: JevClient): Promise<XAuthorKind> {
  const handle = tweet.authorHandle.replace(/^@/, "");
  if (isAggregator(handle)) return "job_aggregator_bot";
  if (!jev) return /we are hiring|we're hiring|hiring a|looking for|founder|ceo|cto|recruiter|talent/i.test(tweet.text) ? "founder_or_hiring_manager" : "irrelevant";
  try {
    const answers = await jev.decide(
      { post: { handle, text: tweet.text.slice(0, 1200) } },
      { kind: choice("Who wrote this X post?", {
        founder_or_hiring_manager: "A founder, CTO, engineering manager or hiring manager hiring for their own team",
        recruiter: "A recruiter or talent partner sharing a role",
        job_aggregator_bot: "An account that reposts job listings or aggregated hiring links",
        irrelevant: "A personal, news or unrelated post",
      }) },
      "x-author",
    );
    const kind = answers.kind;
    return kind?.type === "choice" ? kind.choice as XAuthorKind : "irrelevant";
  } catch {
    return "irrelevant";
  }
}

function recordXEval(handle: string, kind: XAuthorKind, at: string): void {
  try {
    mkdirSync(path.dirname(PATHS.xEval), { recursive: true });
    appendFileSync(PATHS.xEval, `${JSON.stringify({ at, handle, kind })}\n`);
  } catch {
    /* precision logging is best effort */
  }
}

/** True when the watchlist marks this handle as a job source the person chose themselves. */
export function isCuratedSource(handle: string, file = PATHS.xWatchlist): boolean {
  const h = handle.trim().replace(/^@/, "").toLowerCase();
  if (!h) return false;
  return loadWatchlist(file).accounts.some((a) => a.handle.toLowerCase() === h && a.curated_job_source);
}

export type ManualRow = { company: string; title: string; url: string; reason: string; note: string };

/**
 * Writes a hand-only destination into the application record, where `manual.csv` and the Apply
 * by Hand screen read it. Both those files are rebuilt from the record on every save, so a row
 * with a left-for-you status is what makes a hand-only link reach the person.
 */
export function recordHandOnly(url: string, tweet: CapturedTweet): void {
  const company = tweet.company ?? tweet.authorHandle.replace(/^@/, "");
  const title = (tweet.text.split(/\n/)[0] ?? "Role from X discovery").slice(0, 120);
  const rows = loadRows();
  const link = canonicalUrl(url);
  // One row per destination, so the same link found twice does not appear twice.
  if (rows.some((r) => r["Job Link"] === link)) return;
  const row = emptyRow();
  row.Company = company;
  row["Role / Title"] = title;
  row["Job Link"] = link;
  row.ATS = atsFromUrl(link);
  // The status column is read back as a human word, not the status key.
  row["App. Status"] = "Sign-in needed";
  row["Skip Reason"] = `LinkedIn sign-in or company portal: apply by hand. Tweet: ${tweet.tweetUrl}`;
  row["Job ID"] = jobId(link);
  row.Source = "x-discover";
  rows.push(row);
  saveRows(rows);
}

export async function discoverX(deps: XDiscoverDeps = {}): Promise<XSummary> {
  const at: string = (deps.now ?? (() => new Date()))().toISOString();
  const files = deps.files ?? xImportFiles();
  const seen = new Set<string>();
  const summary: XSummary = { scanned: 0, ats: [], outreach: [], skipped: 0, accounts: 0 };
  const queueEntries = loadQueue().entries;
  const known = new Set(queueEntries.map((e) => jobId(e.job.url)));
  const enqueue = deps.enqueue ?? (async (url: string) => {
    const id = jobId(canonicalUrl(url));
    if (known.has(id)) return false;
    const entry = { ...entryFor(stubJob(url, "x-discover"), null, "from X discovery; not rated"), status: "queued" as const, statusReason: "from X discovery; not rated" };
    mutateQueue((q) => { q.entries = [entry, ...q.entries.filter((e) => e.job.id !== id)]; });
    return true;
  });
  for (const file of files) {
    const tweets = loadXImport(file).tweets.map((t) => CapturedTweet.parse(t));
    for (const tweet of tweets) {
      const id = canonicalTweetUrl(tweet.tweetUrl);
      if (seen.has(id)) { summary.skipped++; continue; }
      seen.add(id);
      summary.scanned++;
      // A curated account the person chose keeps its registration even when the blocklist
      // would otherwise treat it as a reposter.
      const curated = isCuratedSource(tweet.authorHandle, deps.watchlistFile);
      const authorKind = curated ? "recruiter" : await classifyXAuthor(tweet, deps.jev);
      recordXEval(tweet.authorHandle, authorKind, at);
      registerAccount(tweet, at, deps.watchlistFile, curated);
      const route = await routeTweet(tweet);
      if (route.kind === "ats" && route.url) {
        // A destination the tool cannot fill on its own goes to Apply by Hand with the tweet
        // kept as context, instead of being dropped.
        if (isHandOnlyDestination(route.url)) {
          recordHandOnly(route.url, tweet);
          continue;
        }
        const ok = await enqueue(route.url);
        if (ok) summary.ats.push(route.url);
        else summary.skipped++;
        continue;
      }
      // An aggregator's parent tweet often links nowhere, with every apply link in its own
      // first reply. Those links are all still destinations and are routed individually.
      const handOnly = handOnlyLinks(tweet);
      if (handOnly.length) {
        for (const url of handOnly) recordHandOnly(url, tweet);
        continue;
      }
      const score = deps.score ? await deps.score(tweet)
        : tweet.extractedEmail ? 0.7 : tweet.dmRequested ? 0.6 : 0.5;
      mutateOutreach((list) => {
        const i = list.entries.findIndex((e) => e.id === id);
        const base: OutreachEntry = {
          id, tweetUrl: id, founderHandle: tweet.authorHandle.replace(/^@/, ""), company: tweet.company,
          sourceKind: "x", contacts: [], people: [], atsLinks: [], followUps: [], followUpCount: 0,
          techStack: [], resumeVariant: "default", sendStatus: "none",
          email: route.email, dmMethod: route.dmMethod, roleSummary: tweet.text.slice(0, 500), score,
          status: "new", discoveredAt: at, updatedAt: at,
        };
        if (i >= 0) list.entries[i] = { ...list.entries[i] as OutreachEntry, ...base, status: (list.entries[i] as OutreachEntry).status, discoveredAt: (list.entries[i] as OutreachEntry).discoveredAt };
        else list.entries.push(base);
      }, deps.outreachFile);
      summary.outreach.push(id);
    }
  }
  summary.accounts = loadWatchlist(deps.watchlistFile).accounts.length;
  saveOutreachCsv(loadOutreach(deps.outreachFile).entries, deps.csvFile);
  return summary;
}

/** Optional JEV scoring, used only when the caller asks for a rated pass. */
export async function scoreTweetWithJev(jev: JevClient, tweet: CapturedTweet): Promise<number> {
  const a = (await jev.decide({ text: tweet.text.slice(0, 4000) }, { hiring: noul("Is this an early-career software hiring post?", { true: "It offers an internship or entry-level software role", false: "It is not such an offer" }) }, "x-outreach")).hiring;
  return a?.type === "noul" ? a.noul : 0;
}
