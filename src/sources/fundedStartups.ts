/**
 * Public funding-news radar. RSS and public HTML are parsed with plain string helpers, screened by
 * Kev-4B, then resolved to real domains only when a page actually links to them. No blind .com
 * guessing, no XML dependency, no PII in git.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { FUNDED, PATHS } from "../config.js";
import { choice, noul } from "../jev/questions.js";
import type { JevClient } from "../jev/client.js";
import type { Profile } from "../profile/schema.js";
import { getJson, getText } from "../util/http.js";
import { withStore, writeAtomic } from "../util/store.js";
import { TargetFile } from "./companiesTarget.js";
import { FundingInfo, XOutreachFile, type OutreachEntry, type PublicContact, type ResearchBrief } from "./xSchema.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "./xDiscover.js";
import { findContacts, normalizeDomain } from "../outreach/findContacts.js";
import { researchCompany } from "../outreach/research.js";
import { searchPack } from "./searchDorks.js";

type Fetcher = typeof fetch;
export type Article = { title: string; url: string; publishedAt: string | null; html: string; source: string };
export type Screened = {
  article: Article; company: string; stage: FundingInfo["stage"];
  amount?: string; investors: string[]; isSoftware: number; hiringFit: number;
};
export type RadarFiles = { outreach?: string; csv?: string; targets?: string; usage?: string };
export type RadarOptions = {
  now?: Date; fetcher?: Fetcher; jev?: JevClient; profile: Profile; enrich?: boolean; rate?: boolean;
  resolveDomains?: boolean; limit?: number; files?: RadarFiles;
};

const ArticleSchema = z.object({
  title: z.string().min(1).max(300), url: z.string().url(), publishedAt: z.string().nullable(),
  html: z.string().max(200_000), source: z.string(),
});
const KEYWORDS = /\b(rais(?:e|es|ed|ing)|funding|series\s+[a-d]|seed|pre[- ]seed|bootstrapped|startups?\s+to\s+watch|secures?|backed\s+by|acqui(?:re|res|red|sition)|funding\s+round)\b/i;
const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|quot|#39|lt|gt|nbsp);/g, (m) => ENTITIES[m] ?? m);
const strip = (s: string) => decode(s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function tag(block: string, name: string): string {
  return new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i").exec(block)?.[1] ?? "";
}

/** Parses RSS 2.0 items with bounded regular expressions. */
export function parseRss(xml: string, source: string): Article[] {
  const out: Article[] = [];
  for (const block of xml.match(/<item[\s\S]*?<\/item>/gi) ?? []) {
    const title = strip(tag(block, "title"));
    const rawUrl = strip(tag(block, "link"));
    const rawDate = strip(tag(block, "pubDate"));
    const parsed = ArticleSchema.safeParse({
      title,
      url: rawUrl,
      publishedAt: rawDate ? (() => { const t = Date.parse(rawDate); return Number.isFinite(t) ? new Date(t).toISOString() : null; })() : null,
      html: (tag(block, "content:encoded") || tag(block, "description")).slice(0, 200_000),
      source,
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** Entrackr publishes only HTML. Cards are anchors with a funding headline and a nearby date. */
export function parseEntrackrHtml(html: string, source = "entrackr"): Article[] {
  const out: Article[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = strip(m[2] ?? "");
    if (title.length < 12 || !KEYWORDS.test(title)) continue;
    const dateText = /(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},\s+\d{4}/i.exec(html.slice(m.index ?? 0, (m.index ?? 0) + 600))?.[0];
    const t = dateText ? Date.parse(`${dateText} 00:00:00 GMT`) : Number.NaN;
    const parsed = ArticleSchema.safeParse({
      title, url: decode(m[1] ?? ""), publishedAt: Number.isFinite(t) ? new Date(t).toISOString() : null,
      html: html.slice(Math.max(0, (m.index ?? 0) - 300), (m.index ?? 0) + 1200), source,
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** Deterministic pre-filter: save model calls on stale or unrelated articles. */
export function preFilterArticles(articles: Article[], now = new Date(), maxAgeDays = FUNDED.maxAgeDays): Article[] {
  return articles.filter((a) => {
    if (isRoundup(a.title, a.url)) return false;
    if (!KEYWORDS.test(a.title)) return false;
    if (!a.publishedAt) return true;
    const age = (now.getTime() - Date.parse(a.publishedAt)) / 86_400_000;
    return age <= maxAgeDays;
  });
}

export const SCREEN_QUESTIONS = {
  is_funding_or_spotlight: noul("Is this article about a company raising a round, a funding spotlight, or a startup to watch? News about acquisitions, IPOs or layoffs is false.", {
    true: "A funding round, accelerator/spotlight list, or startup-to-watch feature",
    false: "An acquisition, IPO, policy story, layoff, or unrelated news",
  }),
  stage: choice("What stage is the company at?", {
    pre_seed: "Pre-seed or accelerator backed", seed: "Seed round", series_a: "Series A", series_b: "Series B",
    bootstrapped: "Bootstrapped or self-funded, no outside round announced",
    later_stage: "Series C or later, IPO, debt-only financing, or an acquisition", other: "Not a company funding story",
  }),
  is_software_or_ai_product: noul("Is the company's main product software, an AI product, or a developer tool? Hardware, D2C consumer goods, industrial, pharma and pure marketplaces are false.", {
    true: "Software, SaaS, AI, developer tooling or a software platform",
    false: "Hardware, D2C, industrial, biotech, food, or a physical-goods business",
  }),
  india_or_remote_hiring_fit: noul("Could this company hire someone in India or hire them remotely from India?", {
    true: "India-based, APAC, or hiring remote globally",
    false: "A local-only non-India business with no remote hiring",
  }),
};

const FUNDED_STAGES = new Set(["pre_seed", "seed", "series_a", "series_b"]);
const STOP_PREFIX = /^(exclusive|breaking|report|update|decoding|fintrackr|weekly funding report|news|snippets)\s*:\s*/i;
const COMPANY_STOP = /^(the|a|an|how|why|what|india|startup|startups|exclusive|decoding|former|to|and|weekly|from|funding|report)$/i;
const FUNDING_VERB = /\b(raises?|secures?|bags?|snags?|closes?|lands?|nets?|gets|picks up|raised)\b/i;
const ROUNDUP = /^(weekly funding report|from .* to .*|funding galore|funding and acquisitions|startups? to watch|top \d+|this week in)/i;

/** True for listicles and roundups that describe many companies, not one lead. */
export function isRoundup(title: string, url = ""): boolean {
  return ROUNDUP.test(title.replace(STOP_PREFIX, "").trim())
    || /weekly[- ]funding|funding[- ]roundup|\/weekly\//i.test(url);
}

/** Company name from a headline or a verified domain, without trusting the rest of the article. */
export function companyOf(title: string, domain?: string): string {
  if (domain) {
    const label = domain.split(".")[0]?.replace(/[-_]/g, " ").trim();
    if (label && label.length > 2) return label.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  const clean = title.replace(STOP_PREFIX, "").trim();
  const beforeVerb = FUNDING_VERB.exec(clean)?.index ?? clean.length;
  const head = clean.slice(0, beforeVerb);
  const words = head.match(/[A-Z][A-Za-z0-9&.-]*/g) ?? [];
  const kept = words.filter((w) => !COMPANY_STOP.test(w) && !/^(To|And|weekly)$/i.test(w));
  if (/['’]s\b|\bexec\b|\bformer\b/i.test(head) && kept.length > 1) return kept.slice(-1).join(" ");
  return kept.slice(0, 2).join(" ") || clean.slice(0, 40);
}

function details(article: Article): { amount?: string; investors: string[] } {
  const text = strip(article.html);
  const amount = /\$\s?[\d.]+\s?(?:mn|bn|m|b|cr|lakh|k)/i.exec(`${article.title} ${text}`)?.[0]?.trim();
  const match = /(?:backed by|investors?|from|led by)\s+([A-Z][\w&.]+(?:\s*,\s*[A-Z][\w&.]+){0,5})/i.exec(`${article.title} ${text}`);
  const investors = match?.[1]?.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5) ?? [];
  return { ...(amount ? { amount } : {}), investors };
}

/** Deterministic fallback for `funded --no-rate`: stage from the headline, no model call. */
export function screenByKeywords(article: Article): Screened | null {
  const title = article.title.toLowerCase();
  const stage: FundingInfo["stage"] | "other" = /series\s*b/.test(title) ? "series_b"
    : /series\s*a/.test(title) ? "series_a"
    : /pre[- ]seed/.test(title) ? "pre_seed"
    : /seed/.test(title) ? "seed"
    : /bootstrapped|self-funded|startup to watch|startups to watch/.test(title) ? "bootstrapped"
    : "other";
  if (stage === "other" || (stage === "bootstrapped" && !FUNDED.includeBootstrapped)) return null;
  return { article, company: companyOf(article.title), stage, ...details(article), isSoftware: 1, hiringFit: 1 };
}

/** One batched JEV call per article. Refusals and non-funding stories are skipped cleanly. */
export async function screenArticle(jev: JevClient, article: Article, profile: Profile, now = new Date(), includeBootstrapped = FUNDED.includeBootstrapped): Promise<Screened | null> {
  const answers = await jev.decide({
    article: { title: article.title, summary: strip(article.html).slice(0, 3000), published_at: article.publishedAt, source: article.source },
    candidate: { summary: profile.summary, skills: profile.skills, preferred_locations: profile.preferences.preferredLocations, graduation: profile.education[0]?.gradYear ?? null },
    checked_at: now.toISOString(),
  }, SCREEN_QUESTIONS, `funded:${article.source}`);
  if (Object.values(answers).some((a) => a?.type === "refusal")) return null;
  const yes = (k: string) => { const a = answers[k]; return a?.type === "noul" ? a.noul : 0; };
  const stage = answers.stage?.type === "choice" ? answers.stage.choice : "other";
  if (yes("is_funding_or_spotlight") < 0.5) return null;
  if (yes("india_or_remote_hiring_fit") < FUNDED.indiaOrRemoteMin) return null;
  if (!FUNDED_STAGES.has(stage) && !(stage === "bootstrapped" && includeBootstrapped)) return null;
  const software = yes("is_software_or_ai_product");
  const min = stage === "bootstrapped" ? FUNDED.softwareMinBootstrapped : FUNDED.softwareMinFunded;
  if (software < min) return null;
  return { article, company: companyOf(article.title), stage: stage as FundingInfo["stage"], ...details(article), isSoftware: software, hiringFit: yes("india_or_remote_hiring_fit") };
}

const IGNORED_HOST = /(^|\.)(twitter|x|linkedin|facebook|instagram|youtube|t\.co|bit\.ly|google|doubleclick|cdn|cloudfront|inc42|yourstory|techcrunch|entrackr|crunchbase|medium|substack)\./i;
const INVESTOR_HOST = /(capital|ventures|ventur|partners|vc|fund|angel|invest)/i;

/** Extracts the startup's own domain from outbound links. Returns null rather than guessing. */
export function resolveDomain(article: Article, sourceHosts: string[] = []): string | null {
  for (const m of article.html.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)) {
    try {
      const url = new URL(m[1] ?? "");
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      if (!/\.[a-z]{2,}$/i.test(host)) continue;
      if (IGNORED_HOST.test(host) || INVESTOR_HOST.test(host)) continue;
      if (sourceHosts.some((s) => host === s || host.endsWith(`.${s}`))) continue;
      return host;
    } catch {
      /* a malformed link says nothing */
    }
  }
  return null;
}

async function fetchJson(fetcher: Fetcher | undefined, url: string): Promise<unknown> {
  if (fetcher) {
    const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`board probe returned ${res.status}`);
    return res.json();
  }
  return getJson(url, { cacheMs: FUNDED.pageCacheMs });
}

const BoardList = z.object({ jobs: z.array(z.unknown()).default([]) });

/** Probes at most three slug candidates against the three public ATS APIs. */
export async function probeAts(company: string, domain: string, fetcher?: Fetcher): Promise<{ ats: "greenhouse" | "lever" | "ashby"; slug: string } | null> {
  const candidates = [...new Set([domain.split(".")[0] ?? "", company.toLowerCase().replace(/[^a-z0-9]/g, "")])].filter(Boolean).slice(0, FUNDED.atsProbeLimitPerCompany);
  for (const slug of candidates) {
    const endpoints: { ats: "greenhouse" | "lever" | "ashby"; url: string }[] = [
      { ats: "greenhouse", url: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs` },
      { ats: "lever", url: `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json` },
      { ats: "ashby", url: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}` },
    ];
    for (const endpoint of endpoints) {
      try {
        const raw = await fetchJson(fetcher, endpoint.url);
        const jobs = Array.isArray(raw) ? raw : BoardList.safeParse(raw).data?.jobs ?? [];
        if (jobs.length) return { ats: endpoint.ats, slug };
      } catch {
        /* an absent board is not an error */
      }
    }
  }
  return null;
}

/** Registers a verified active board for the normal discovery run. */
export function registerBoard(board: { ats: "greenhouse" | "lever" | "ashby"; slug: string }, company: string, file = PATHS.companiesTarget): boolean {
  return withStore(() => {
    let target = TargetFile.parse({});
    if (existsSync(file)) {
      try { target = TargetFile.parse(JSON.parse(readFileSync(file, "utf8"))); } catch { target = TargetFile.parse({}); }
    }
    if (target.boards.some((b) => b.slug.toLowerCase() === board.slug.toLowerCase())) return false;
    target.boards.push({ ats: board.ats, slug: board.slug, company, region: "Remote" });
    writeAtomic(file, JSON.stringify(target, null, 2));
    return true;
  });
}

/** Dedupes by normalized domain or company name and keeps the newest funding metadata. */
export function upsertLead(s: Screened, domain: string | undefined, brief: ResearchBrief | undefined, contacts: PublicContact[], techStack: string[] = [], files: RadarFiles = {}): OutreachEntry {
  const funding: FundingInfo = FundingInfo.parse({
    stage: s.stage, ...(s.amount ? { amount: s.amount } : {}),
    ...(s.article.publishedAt ? { announcedAt: s.article.publishedAt.slice(0, 10) } : {}),
    investors: s.investors, articleUrl: s.article.url, source: s.article.source,
  });
  let saved!: OutreachEntry;
  mutateOutreach((list) => {
    const key = domain ? normalizeDomain(domain) : "";
    const existing = list.entries.find((e) => {
      // One article is one lead, even when two headlines resolve to different cleaned names.
      const sameArticle = e.funding?.articleUrl === s.article.url || e.tweetUrl === s.article.url;
      const sameDomain = !!key && !!e.domain && normalizeDomain(e.domain) === key;
      const sameCompany = !!e.company && e.company.trim().toLowerCase() === s.company.trim().toLowerCase() && s.company.length > 3;
      return sameArticle || sameDomain || sameCompany;
    });
    if (existing) {
      const older = existing.funding?.announcedAt ?? "";
      if (!older || (funding.announcedAt ?? "") > older) existing.funding = funding;
      existing.sourceKind = "funded_radar";
      existing.domain = existing.domain ?? domain;
      existing.contacts = [...existing.contacts, ...contacts].filter((c, i, all) => all.findIndex((x) => x.email === c.email) === i);
      if (techStack.length) existing.techStack = [...new Set([...(existing.techStack ?? []), ...techStack])].slice(0, 12);
      if (brief && !existing.researchBrief) existing.researchBrief = brief;
      existing.updatedAt = new Date().toISOString();
      saved = existing;
    } else {
      const id = `funded:${createHash("sha1").update(s.article.url).digest("hex").slice(0, 12)}`;
      saved = XOutreachFile.parse({ version: 1, entries: [{
        id, tweetUrl: s.article.url, founderHandle: s.company, company: s.company,
        ...(domain ? { domain } : {}), sourceKind: "funded_radar", funding,
        ...(contacts.length ? { contacts } : {}), ...(brief ? { researchBrief: brief } : {}),
        ...(techStack.length ? { techStack } : {}),
        roleSummary: `${s.stage.replace(/_/g, " ")}${s.amount ? ` · ${s.amount}` : ""}`,
        status: "new", discoveredAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }] }).entries[0]!;
      list.entries.push(saved);
    }
    return list.entries;
  }, files.outreach);
  saveOutreachCsv(loadOutreach(files.outreach).entries, files.csv);
  return saved;
}

/** Fetches one article page and, when asked, uses one capped search lookup for a domain. */
async function findArticleDomain(article: Article, opts: RadarOptions, sourceHosts: string[]): Promise<string | null> {
  const direct = resolveDomain(article, sourceHosts);
  if (direct || !opts.resolveDomains) return direct;
  try {
    const results = await searchPack("india_roles", {
      lane: "funded",
      ...(opts.fetcher ? { fetcher: opts.fetcher } : {}),
      ...(opts.files?.usage ? { usageFile: opts.files.usage } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
    return resolveDomain({ ...article, html: results.map((r) => `<a href="${r.url}">${r.title}</a>`).join(" ") }, sourceHosts);
  } catch {
    return null;
  }
}

/** End-to-end radar run. Every network read goes through the injected fetcher in tests. */
export async function runFundedRadar(opts: RadarOptions): Promise<{ articles: number; screened: number; kept: number; leads: number; boards: number }> {
  const load = async (url: string) => {
    if (opts.fetcher) {
      const res = await opts.fetcher(url, { headers: { accept: "text/html, application/xml" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`feed returned ${res.status}`);
      return res.text();
    }
    return getText(url, { cacheMs: FUNDED.pageCacheMs });
  };
  const articles: Article[] = [];
  for (const feed of FUNDED.feeds) {
    try { articles.push(...parseRss(await load(feed.url), feed.name)); } catch { /* one dead feed does not stop the run */ }
  }
  try { articles.push(...parseEntrackrHtml(await load(FUNDED.entrackr.url))); } catch { /* optional fallback */ }
  const fresh = preFilterArticles(articles, opts.now, FUNDED.maxAgeDays).slice(0, opts.limit ?? FUNDED.maxArticlesPerRun);
  const sourceHosts = [...FUNDED.feeds.map((f) => new URL(f.url).hostname), new URL(FUNDED.entrackr.url).hostname];
  let kept = 0;
  let leads = 0;
  let boards = 0;
  for (const article of fresh) {
    const screened = opts.rate === false ? screenByKeywords(article) : await screenArticle(opts.jev as JevClient, article, opts.profile, opts.now);
    if (!screened) continue;
    kept++;
    const domain = await findArticleDomain(article, opts, sourceHosts) ?? undefined;
    if (domain) screened.company = companyOf(screened.article.title, domain);
    if (domain) {
      const board = await probeAts(screened.company, domain, opts.fetcher);
      if (board && registerBoard(board, screened.company, opts.files?.targets)) boards++;
    }
    let contacts: PublicContact[] = [];
    let techStack: string[] = [];
    let brief: ResearchBrief | undefined;
    if (domain && opts.enrich !== false) {
      const clock = () => opts.now ?? new Date();
      const scans = await findContacts([domain], clock);
      contacts = scans[0]?.contacts ?? [];
      techStack = scans[0]?.techStack ?? [];
      brief = await researchCompany(domain, undefined, clock);
    }
    const before = loadOutreach(opts.files?.outreach).entries.length;
    upsertLead(screened, domain, brief, contacts, techStack, opts.files);
    const after = loadOutreach(opts.files?.outreach).entries.length;
    if (after > before) leads++;
  }
  return { articles: articles.length, screened: fresh.length, kept, leads, boards };
}
