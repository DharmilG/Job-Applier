/**
 * YC has no public JSON job API. Its public company job pages carry a JSON array in the HTML;
 * this parser reads that data only, with a zod schema, and never evaluates page scripts.
 */
import { z } from "zod";
import { DISCOVER } from "../config.js";
import { atsFromUrl, canonicalUrl, jobId, type Job } from "../jobs/normalize.js";
import { decodeEntities } from "../util/text.js";
import { getText } from "../util/http.js";
import { termsFromTitle } from "./githubReadme.js";
import { ycSlugs as seedSlugs } from "./companiesTarget.js";

const Posting = z.object({
  title: z.string().min(1),
  url: z.string().min(1),
  location: z.string().optional().default(""),
  type: z.string().optional().default(""),
  role: z.string().optional().default(""),
  companyName: z.string().optional().default(""),
});
const Postings = z.array(Posting);

/** Finds the JSON array that follows "jobPostings": in a decoded page. No eval, no regex over scripts. */
export function extractPostings(html: string): unknown {
  const decoded = decodeEntities(html);
  const at = decoded.indexOf('"jobPostings":');
  if (at < 0) return [];
  const open = decoded.indexOf("[", at + '"jobPostings":'.length);
  if (open < 0) return [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = open; i < decoded.length; i++) {
    const ch = decoded[i] as string;
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(decoded.slice(open, i + 1));
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

export function parseYcJobs(html: string, slug: string): Job[] {
  const parsed = Postings.safeParse(extractPostings(html));
  if (!parsed.success) return [];
  const company = parsed.data[0]?.companyName || slug;
  return parsed.data.map((p) => {
    const url = canonicalUrl(new URL(p.url, "https://www.ycombinator.com").toString());
    const locations = p.location.split(/\s*\/\s*|\s*;\s*/).map((s) => s.trim()).filter(Boolean);
    return {
      id: jobId(url), source: `yc:${slug}`, company, title: p.title, url,
      ats: atsFromUrl(url), locations,
      postedAt: null, terms: termsFromTitle(p.title), sponsorship: "unknown",
      degrees: [], category: p.role || p.type || null,
    } satisfies Job;
  });
}

export async function fetchYcJobs(slugs: string[] = seedSlugs(), log: (s: string) => void = () => {}): Promise<Job[]> {
  const out: Job[] = [];
  for (const slug of slugs) {
    try {
      const url = `${DISCOVER.sources.ycJobs}/${encodeURIComponent(slug)}/jobs`;
      const html = await getText(url, { cacheMs: DISCOVER.publicFeedCacheMs });
      const jobs = parseYcJobs(html, slug);
      out.push(...jobs);
      log(`[sources] yc ${slug}: ${jobs.length}`);
    } catch (err) {
      log(`[sources] yc ${slug} failed: ${String(err)}`);
    }
  }
  return out;
}
