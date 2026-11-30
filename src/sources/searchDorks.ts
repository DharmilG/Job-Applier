/**
 * Public search-dork discovery. One query per pack, provider-agnostic, capped per day.
 * ATS links become queue entries and target slugs; hiring posts and public profile links become
 * Cold Outreach leads. No credential is ever logged and every payload is parsed with Zod.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS, SEARCH, searchProvider, type SearchProvider } from "../config.js";
import { canonicalUrl, jobId, type Ats, type Job } from "../jobs/normalize.js";
import { entryFor, mutateQueue } from "../jobs/queue.js";
import { withStore, writeAtomic } from "../util/store.js";
import { TargetFile } from "./companiesTarget.js";
import { ashbySlug } from "./ats/ashby.js";
import { greenhouseSlug } from "./ats/greenhouse.js";
import { leverSlug } from "./ats/lever.js";
import { XOutreachFile, type OutreachEntry, type PublicPerson } from "./xSchema.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "./xDiscover.js";
import { profileNameFromUrl } from "../outreach/findContacts.js";
import { isTrainingInstitute } from "../outreach/recipientGuard.js";

export type DorkPackName = "india_roles" | "global_remote" | "email_hiring";
export type DorkResult = { url: string; title: string; snippet: string; pack: DorkPackName };
type Fetcher = typeof fetch;

const ATS_SITES = "(site:jobs.ashbyhq.com OR site:job-boards.greenhouse.io OR site:boards.greenhouse.io OR site:jobs.lever.co OR site:apply.workable.com)";
const ROLE_WORDS = '("Software Engineer" OR "Backend" OR "Full Stack" OR "SDE" OR "Intern")';
const INDIA_PLACES = '("India" OR "Bengaluru" OR "Bangalore" OR "Ahmedabad" OR "Mumbai" OR "Pune" OR "Hyderabad" OR "Gurugram" OR "Noida")';
const SENIOR_CUT = '-senior -staff -principal -"3+ years" -"5+ years"';

const EMAIL_PHRASES = '("send your resume" OR "share your resume" OR "share your cv" OR "email your resume" OR "drop your resume")';
const EMAIL_STACK = '("backend" OR "full stack" OR "software engineer" OR "SDE" OR "Node" OR "React" OR "Python" OR "intern" OR "fresher")';

/** A training centre or placement scheme never pays for a software engineer, so it is never searched. */
export const TRAINING_NEGATIVES = '-institute -training -academy -courses -bootcamp -coaching -"placement guarantee"';

/** Builds the exact Google dork for a pack, with the lookback date filled in. */
export function packQuery(pack: DorkPackName, after: string): string {
  if (pack === "email_hiring") {
    return `${EMAIL_PHRASES} ("@") ${EMAIL_STACK} ${INDIA_PLACES} ${SENIOR_CUT} ${TRAINING_NEGATIVES} after:${after}`;
  }
  return pack === "india_roles"
    ? `${ATS_SITES} ${ROLE_WORDS} ${INDIA_PLACES} ${SENIOR_CUT} after:${after}`
    : `${ATS_SITES} ${ROLE_WORDS} ("Remote") ("Worldwide" OR "Global" OR "APAC" OR "Anywhere" OR "India") ${SENIOR_CUT} -"US only" -"United States only" -"hybrid" -"on-site" after:${after}`;
}

/** Global remote variant of the direct-email pack. */
export function emailHiringGlobalQuery(after: string): string {
  return `${EMAIL_PHRASES} ("@") ${EMAIL_STACK} ("remote") ("Worldwide" OR "Global" OR "APAC" OR "India" OR "Anywhere") ${SENIOR_CUT} -"US only" -"United States only" -"hybrid" after:${after}`;
}

export function afterDate(now = new Date(), days = SEARCH.afterDays): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

/** Tavily has no site:/after: syntax: convert the dork to its own domain and date fields. */
export function tavilyParams(query: string): { query: string; include_domains: string[]; start_date?: string } {
  const domains = [...query.matchAll(/site:([^\s)]+)/g)].map((m) => m[1]?.replace(/[()]/g, "") ?? "").filter(Boolean);
  const after = /after:(\d{4}-\d{2}-\d{2})/.exec(query)?.[1];
  const clean = query
    .replace(/site:[^\s)]+/g, "")
    .replace(/after:\d{4}-\d{2}-\d{2}/g, "")
    .replace(/\(\s*OR\s*/g, "(")
    .replace(/\s+OR\s+/g, " OR ")
    .replace(/[()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { query: clean, include_domains: [...new Set(domains)], ...(after ? { start_date: after } : {}) };
}

const Usage = z.object({ day: z.string(), count: z.number().int().nonnegative(), lanes: z.record(z.string(), z.number().int().nonnegative()).default({}) });
export type SearchLane = keyof typeof SEARCH.lanes;
const PackMeta = z.object({
  lastRunAt: z.string(), queued: z.number().int().nonnegative(), companiesAdded: z.number().int().nonnegative(),
  outreachAdded: z.number().int().nonnegative(), queriesUsed: z.number().int().nonnegative(),
});
export type PackMeta = z.infer<typeof PackMeta>;

/** Last-run counts per dork/funded pack, persisted outside git. */
export function loadDiscoverMeta(file = PATHS.discoverMeta): Record<string, PackMeta> {
  if (!existsSync(file)) return {};
  try { return z.record(z.string(), PackMeta).parse(JSON.parse(readFileSync(file, "utf8"))); }
  catch { return {}; }
}

export function recordPackRun(
  pack: string,
  counts: { queued?: number; companiesAdded?: number; outreachAdded?: number; queriesUsed?: number },
  file = PATHS.discoverMeta,
  now = new Date(),
): void {
  withStore(() => {
    const meta = loadDiscoverMeta(file);
    meta[pack] = {
      lastRunAt: now.toISOString(),
      queued: counts.queued ?? 0,
      companiesAdded: counts.companiesAdded ?? 0,
      outreachAdded: counts.outreachAdded ?? 0,
      queriesUsed: counts.queriesUsed ?? 0,
    };
    writeAtomic(file, JSON.stringify(meta, null, 2));
  });
}

/** One query costs one credit. The counter lives with the other git-ignored run records. */
export function takeQuery(file = PATHS.searchUsage, now = new Date(), lane?: SearchLane): void {
  withStore(() => {
    const day = now.toISOString().slice(0, 10);
    let usage = Usage.parse({ day, count: 0 });
    if (existsSync(file)) {
      try {
        const found = Usage.parse(JSON.parse(readFileSync(file, "utf8")));
        if (found.day === day) usage = found;
      } catch {
        /* a broken counter starts fresh for today, never blocks the run */
      }
    }
    if (usage.count >= SEARCH.dailyCap) throw new Error(`search daily cap of ${SEARCH.dailyCap} queries reached`);
    if (lane) {
      const cap = SEARCH.lanes[lane];
      const used = usage.lanes[lane] ?? 0;
      if (used >= cap) throw new Error(`search lane ${lane} cap of ${cap} queries reached`);
      usage.lanes[lane] = used + 1;
    }
    usage.count += 1;
    writeAtomic(file, JSON.stringify(usage, null, 2));
  });
}

/** Lane for a dork pack. Funded and deep-email callers pass their lane explicitly. */
export const packLane = (pack: DorkPackName): SearchLane => pack === "email_hiring" ? "deepEmail" : "dorks";

const SerperReply = z.object({ organic: z.array(z.object({ link: z.string(), title: z.string().default(""), snippet: z.string().default("") })).default([]) });
const TavilyReply = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().default(""), content: z.string().default("") })).default([]) });
const SearxReply = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().default(""), content: z.string().optional() })).default([]) });

async function json(fetcher: Fetcher, url: string, init: RequestInit): Promise<unknown> {
  const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(SEARCH.timeoutMs) });
  if (!res.ok) throw new Error(`search returned ${res.status}`);
  return res.json();
}

export type SearchOptions = { provider?: SearchProvider; fetcher?: Fetcher; usageFile?: string; now?: Date; gl?: "in" | "us"; lane?: SearchLane };

/** Non-secret readiness of the configured provider, for the dashboard. */
export function searchStatus(file = PATHS.searchUsage, now = new Date()): { provider: SearchProvider; configured: boolean; usedToday: number; dailyCap: number } {
  const provider = searchProvider();
  const configured = provider === "serper" ? !!process.env.SERPER_API_KEY?.trim() : provider === "tavily" ? !!process.env.TAVILY_API_KEY?.trim() : true;
  const day = now.toISOString().slice(0, 10);
  let used = 0;
  if (existsSync(file)) {
    try {
      const found = Usage.parse(JSON.parse(readFileSync(file, "utf8")));
      if (found.day === day) used = found.count;
    } catch {
      /* an unreadable counter reads as zero */
    }
  }
  return { provider, configured, usedToday: used, dailyCap: SEARCH.dailyCap };
}

/** Runs any Google-style query through the chosen provider. Each call consumes one daily credit. */
export async function searchQuery(query: string, opts: SearchOptions = {}, pack: DorkPackName = "india_roles"): Promise<DorkResult[]> {
  const provider = opts.provider ?? searchProvider();
  const fetcher = opts.fetcher ?? fetch;
  takeQuery(opts.usageFile, opts.now, opts.lane ?? packLane(pack));

  let raw: DorkResult[] = [];
  if (provider === "serper") {
    const key = process.env.SERPER_API_KEY?.trim();
    if (!key) throw new Error("SERPER_API_KEY is not set. Add it to .env.");
    const reply = SerperReply.parse(await json(fetcher, SEARCH.serper.url, {
      method: "POST",
      headers: { "content-type": "application/json", "X-API-KEY": key },
      body: JSON.stringify({ q: query, num: SEARCH.serper.num, ...(opts.gl ? { gl: opts.gl } : {}) }),
    }));
    raw = reply.organic.map((r) => ({ url: r.link, title: r.title, snippet: r.snippet, pack }));
  } else if (provider === "tavily") {
    const key = process.env.TAVILY_API_KEY?.trim();
    if (!key) throw new Error("TAVILY_API_KEY is not set. Add it to .env.");
    const params = tavilyParams(query);
    const reply = TavilyReply.parse(await json(fetcher, SEARCH.tavily.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: key, query: params.query, include_domains: params.include_domains, start_date: params.start_date, max_results: SEARCH.tavily.maxResults, search_depth: "basic" }),
    }));
    raw = reply.results.map((r) => ({ url: r.url, title: r.title, snippet: r.content, pack }));
  } else {
    const url = `${SEARCH.searxng.url}?q=${encodeURIComponent(query)}&format=json&language=en-IN`;
    const reply = SearxReply.parse(await json(fetcher, url, { method: "GET", headers: { accept: "application/json" } }));
    raw = reply.results.map((r) => ({ url: r.url, title: r.title, snippet: r.content ?? "", pack }));
  }

  const seen = new Set<string>();
  return raw.filter((r) => {
    let url: string;
    try { url = canonicalUrl(r.url); } catch { return false; }
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  }).map((r) => ({ ...r, url: canonicalUrl(r.url) }));
}

/** Runs one pack through the chosen provider. Each call consumes exactly one daily credit. */
export async function searchPack(pack: DorkPackName, opts: { provider?: SearchProvider; after?: string; fetcher?: Fetcher; usageFile?: string; now?: Date; lane?: SearchLane } = {}): Promise<DorkResult[]> {
  const query = packQuery(pack, opts.after ?? afterDate(opts.now));
  return searchQuery(query, { ...opts, ...(pack === "india_roles" || pack === "email_hiring" ? { gl: "in" as const } : {}) }, pack);
}

function atsOf(url: string, pack: DorkPackName): { job: Job; ats: Ats; slug: string; region: string } | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let ats: Ats;
  let slug = "";
  if (host.includes("greenhouse.io")) {
    ats = "greenhouse";
    slug = greenhouseSlug(url) ?? "";
  } else if (host.includes("ashbyhq.com")) {
    ats = "ashby";
    slug = ashbySlug(url) ?? "";
  } else if (host.includes("lever.co")) {
    ats = "lever";
    slug = leverSlug(url) ?? "";
  } else if (host.includes("workable.com")) {
    ats = "other";
    slug = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
  } else return null;
  if (!slug) return null;
  return {
    job: {
      id: jobId(url), source: `dork:${pack}:${ats}:${slug}`, company: slug.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      title: "Software Engineer", url, ats, locations: [], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
    },
    ats,
    slug,
    region: pack === "india_roles" ? "India" : "Remote",
  };
}

function companyOf(title: string, fallback: string): string {
  return /([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+)?)/.exec(title)?.[1] ?? fallback;
}

export function personOf(url: string, snippet: string): PublicPerson {
  const platform: PublicPerson["platform"] = /linkedin\.com/i.test(url) ? "linkedin" : /x\.com|twitter\.com/i.test(url) ? "x" : /github\.com/i.test(url) ? "github" : "website";
  const roleKind: PublicPerson["roleKind"] = /founder|ceo|cto/i.test(snippet) ? "founder" : /hr|recruit|talent|people/i.test(snippet) ? "hr" : /engineer|developer/i.test(snippet) ? "engineering" : "other";
  const name = platform === "linkedin" ? profileNameFromUrl(url) ?? platform : /^@?([\w-]+)/.exec(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "")?.[1] ?? platform;
  return { name, roleKind, profileUrl: url, platform, sourceUrl: url };
}

export type IngestOptions = { queue?: string; targets?: string; outreach?: string; outreachCsv?: string; now?: Date };

/** CLI and HTTP both persist discovered boards to the real target file unless a test overrides it. */
export const targetFileFor = (opts: { targets?: string }): string => opts.targets ?? PATHS.companiesTarget;

/** Routes one pack's results to the queue, the company seed file and Cold Outreach. */
export function ingestDorks(results: DorkResult[], opts: IngestOptions = {}): { queued: number; slugs: number; leads: number; people: number } {
  const at = (opts.now ?? new Date()).toISOString();
  const added = { queued: 0, slugs: 0, leads: 0, people: 0 };
  const boards: { ats: "greenhouse" | "lever" | "ashby"; slug: string; company: string; region: string }[] = [];

  mutateQueue((q) => {
    for (const r of results) {
      const found = atsOf(r.url, r.pack);
      if (!found) continue;
      if (q.entries.some((e) => e.job.id === found.job.id)) continue;
      const e = entryFor(found.job, null, null);
      e.status = "queued";
      e.statusReason = "found by search dork; awaiting rating";
      q.entries.push(e);
      added.queued++;
      if (found.ats === "greenhouse" || found.ats === "lever" || found.ats === "ashby") {
        boards.push({ ats: found.ats, slug: found.slug, company: found.job.company, region: found.region });
      }
    }
    return q;
  }, opts.queue);

  if (boards.length) {
    const targetFile = targetFileFor(opts);
    withStore(() => {
      let target = TargetFile.parse({});
      if (existsSync(targetFile)) {
        try { target = TargetFile.parse(JSON.parse(readFileSync(targetFile, "utf8"))); } catch { target = TargetFile.parse({}); }
      }
      for (const b of boards) {
        if (target.boards.some((x) => x.slug.toLowerCase() === b.slug.toLowerCase())) continue;
        target.boards.push(b);
        added.slugs++;
      }
      writeAtomic(targetFile, JSON.stringify(target, null, 2));
    });
  }

  const leads = results.filter((r) => /linkedin\.com\/(posts|in)\/|x\.com\/[^/]+\/status\//i.test(r.url));
  mutateOutreach((list) => {
    for (const r of leads) {
      const company = companyOf(r.title, "Web lead");
      const existing = list.entries.find((e) => `${e.company} ${e.domain}`.toLowerCase().includes(company.toLowerCase()) && company !== "Web lead");
      if (/linkedin\.com\/in\//i.test(r.url)) {
        const person = personOf(r.url, r.snippet);
        if (existing) {
          if (!existing.people.some((p) => p.profileUrl === person.profileUrl)) { existing.people.push(person); added.people++; }
          continue;
        }
      }
      const id = `dork:${createHash("sha1").update(r.url).digest("hex").slice(0, 12)}`;
      if (list.entries.some((e) => e.id === id)) continue;
      const entry: OutreachEntry = XOutreachFile.parse({ version: 1, entries: [{
        id, tweetUrl: r.url, founderHandle: /^@?([\w-]+)/.exec(new URL(r.url).pathname.split("/")[1] ?? "")?.[1] ?? company,
        company, sourceKind: "dork_post", roleSummary: r.snippet.slice(0, 400),
        ...(/linkedin\.com\/in\//i.test(r.url) ? { people: [personOf(r.url, r.snippet)] } : {}),
        status: "new", discoveredAt: at, updatedAt: at,
      }] }).entries[0]!;
      if (/linkedin\.com\/in\//i.test(r.url)) added.people++;
      list.entries.push(entry);
      added.leads++;
    }
    return list.entries;
  }, opts.outreach);
  saveOutreachCsv(loadOutreach(opts.outreach).entries, opts.outreachCsv);

  return added;
}

const GENERIC_LOCAL = /^(noreply|no-reply|donotreply|mailer-daemon|support|privacy|legal|billing|admin|team|hello|contact|info)\b/i;

/** A recipient from a public "email your resume" post, never an alias or asset name. */
export function extractHiringEmail(text: string): string | null {
  const found = text.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) ?? [];
  for (const raw of found) {
    const email = raw.toLowerCase();
    const local = email.split("@")[0] ?? "";
    if (GENERIC_LOCAL.test(local) || /\.(png|jpe?g|svg|gif)$/i.test(email)) continue;
    return email;
  }
  return null;
}

/** Routes direct-email hiring posts into Cold Outreach, deduped by recipient and canonical URL. */
export function routeEmailHiring(
  results: DorkResult[],
  files: { outreach?: string; csv?: string } = {},
  now = new Date(),
): { queued: number; slugs: number; leads: number; people: number; outreachAdded: number; skipped: number } {
  const at = now.toISOString();
  let added = 0;
  let skipped = 0;
  mutateOutreach((list) => {
    for (const result of results) {
      const email = extractHiringEmail(`${result.title} ${result.snippet}`);
      if (!email) { skipped++; continue; }
      const url = canonicalUrl(result.url);
      if (list.entries.some((e) => e.email === email || e.tweetUrl === url)) { skipped++; continue; }
      const domain = email.split("@")[1];
      if (!domain) { skipped++; continue; }
      // A training centre or placement scheme never pays for a software engineer.
      if (isTrainingInstitute(`${result.title} ${result.snippet}`, result.url, domain)) { skipped++; continue; }
      const company = domain.split(".")[0]?.replace(/[-_]/g, " ") || "Hiring team";
      list.entries.push(XOutreachFile.parse({ version: 1, entries: [{
        id: `email:${createHash("sha1").update(`${email}|${url}`).digest("hex").slice(0, 12)}`,
        tweetUrl: url, founderHandle: company, company, domain, sourceKind: "email_hiring", email,
        roleSummary: result.snippet.slice(0, 400), status: "new", discoveredAt: at, updatedAt: at,
      }] }).entries[0]!);
      added++;
    }
    return list.entries;
  }, files.outreach);
  saveOutreachCsv(loadOutreach(files.outreach).entries, files.csv);
  return { queued: 0, slugs: 0, leads: added, people: 0, outreachAdded: added, skipped };
}

/** Search and route one pack in one call. */
export async function runDorkPack(pack: DorkPackName, opts: {
  provider?: SearchProvider; after?: string; fetcher?: Fetcher; usageFile?: string; now?: Date;
  ingest?: IngestOptions; outreachFiles?: { outreach?: string; csv?: string };
} = {}) {
  const results = await searchPack(pack, opts);
  if (pack === "email_hiring") {
    const routed = routeEmailHiring(results, opts.outreachFiles ?? {}, opts.now ?? new Date());
    return { results, routed };
  }
  return { results, routed: ingestDorks(results, opts.ingest ?? {}) };
}

/** One capped people/referral dork for a lead. Only public profile links are returned. */
export async function findPeopleFor(
  company: string,
  domain: string | undefined,
  opts: SearchOptions = {},
): Promise<{ people: PublicPerson[]; queriesUsed: number }> {
  const name = company.trim() || domain?.split(".")[0] || "";
  if (!name) return { people: [], queriesUsed: 0 };
  const query = `site:linkedin.com/in "${name}" ("Founder" OR "CTO" OR "Engineering Manager" OR "Recruiter")`;
  const results = await searchQuery(query, { ...opts, gl: "in" });
  const seen = new Set<string>();
  const people = results
    .filter((r) => /linkedin\.com\/in\/|github\.com\/[\w-]+\/?$|x\.com\/[\w-]+\/?$/i.test(r.url))
    .map((r) => personOf(r.url, r.snippet))
    .filter((p) => {
      if (seen.has(p.profileUrl)) return false;
      seen.add(p.profileUrl);
      return true;
    });
  return { people, queriesUsed: 1 };
}
