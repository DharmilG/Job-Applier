/**
 * Public no-auth remote job APIs. Every payload is parsed with zod before it becomes a Job.
 * Remotive asks for attribution and only a few calls a day; the shared HTTP cache enforces that.
 */
import { z } from "zod";
import { DISCOVER } from "../config.js";
import { atsFromUrl, canonicalUrl, jobId, type Job } from "../jobs/normalize.js";
import { getText } from "../util/http.js";
import { termsFromTitle } from "./githubReadme.js";

const Remotive = z.object({ jobs: z.array(z.object({
  id: z.number().optional(), url: z.string(), title: z.string(), company_name: z.string(),
  category: z.string().optional().default(""), tags: z.array(z.string()).default([]),
  publication_date: z.string().optional().default(""), candidate_required_location: z.string().optional().default(""),
})) });

const Jobicy = z.object({ jobs: z.array(z.object({
  id: z.number().optional(), url: z.string(), jobTitle: z.string().optional(), title: z.string().optional(),
  companyName: z.string().optional().default(""), jobGeo: z.string().optional().default(""),
  jobLevel: z.string().optional().default(""), jobIndustry: z.array(z.string()).default([]),
  pubDate: z.string().optional().default(""),
})) });

const Himalayas = z.object({ jobs: z.array(z.object({
  title: z.string(), companyName: z.string().optional().default(""), companySlug: z.string().optional().default(""),
  locationRestrictions: z.array(z.string()).default([]), seniority: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]), pubDate: z.number().optional(), applicationLink: z.string().optional(),
  guid: z.string().optional(),
})) });

function job(parts: Omit<Job, "id" | "ats">): Job {
  const url = canonicalUrl(parts.url);
  return { ...parts, url, id: jobId(url), ats: atsFromUrl(url) };
}

export function parseRemotive(payload: unknown): Job[] {
  const parsed = Remotive.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.jobs.map((j) => job({
    source: "remotive (attribution: remotive.com)", company: j.company_name, title: j.title,
    url: j.url, locations: j.candidate_required_location.split(/,\s*/).map((s) => s.trim()).filter(Boolean),
    postedAt: j.publication_date || null, terms: termsFromTitle(j.title), sponsorship: "unknown",
    degrees: [], category: j.category || null,
  }));
}

export function parseJobicy(payload: unknown): Job[] {
  const parsed = Jobicy.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.jobs.map((j) => job({
    source: "jobicy (attribution: jobicy.com)", company: j.companyName, title: j.jobTitle ?? j.title ?? "",
    url: j.url, locations: j.jobGeo.split(/,|\|/).map((s) => s.trim()).filter(Boolean),
    postedAt: j.pubDate || null, terms: termsFromTitle(j.jobTitle ?? j.title ?? ""), sponsorship: "unknown",
    degrees: [], category: j.jobIndustry[0] ?? j.jobLevel ?? null,
  }));
}

export function parseHimalayas(payload: unknown): Job[] {
  const parsed = Himalayas.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.jobs.map((j) => {
    const url = canonicalUrl(j.applicationLink ?? (j.guid?.startsWith("http") ? j.guid : "https://himalayas.app/"));
    return job({
      source: "himalayas", company: j.companyName || j.companySlug, title: j.title,
      url, locations: j.locationRestrictions,
      postedAt: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : null,
      terms: termsFromTitle(j.title), sponsorship: "unknown", degrees: [], category: j.categories[0] ?? j.seniority[0] ?? null,
    });
  });
}

async function fetchJson(url: string): Promise<unknown> {
  const text = await getText(url, { cacheMs: DISCOVER.publicFeedCacheMs });
  return JSON.parse(text) as unknown;
}

export async function fetchRemoteApis(log: (s: string) => void = () => {}): Promise<Job[]> {
  const feeds = [
    { url: `${DISCOVER.sources.remotive}?limit=50&category=software-dev`, parse: parseRemotive, name: "remotive" },
    { url: `${DISCOVER.sources.jobicy}?count=50&tag=engineering`, parse: parseJobicy, name: "jobicy" },
    { url: `${DISCOVER.sources.himalayas}?limit=50`, parse: parseHimalayas, name: "himalayas" },
  ];
  const out: Job[] = [];
  for (const feed of feeds) {
    try {
      const jobs = feed.parse(await fetchJson(feed.url));
      out.push(...jobs);
      log(`[sources] ${feed.name}: ${jobs.length}`);
    } catch (err) {
      log(`[sources] ${feed.name} failed: ${String(err)}`);
    }
  }
  return out;
}
