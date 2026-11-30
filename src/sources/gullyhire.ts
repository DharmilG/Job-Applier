/** Polite, robots-respecting public GullyHire city/fresher listings. Read-only; no submissions. */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { GULLYHIRE } from "../config.js";
import { getText } from "../util/http.js";
import { atsFromUrl, canonicalUrl, type Ats, type Job } from "../jobs/normalize.js";
import { registerBoard } from "./fundedStartups.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "./xDiscover.js";
import { XOutreachFile } from "./xSchema.js";

export const GullyJob = z.object({
  id: z.string(), title: z.string(), company: z.string(), slug: z.string(), city: z.string(),
  url: z.string(), atsUrl: z.string().optional(), ats: z.string().optional(), postedAt: z.string().nullable(), experience: z.string(),
});
export type GullyJob = z.infer<typeof GullyJob>;
export type GullyResult = { jobs: GullyJob[]; companies: { slug: string; name: string; url: string }[]; seeds: number; hand: number; pages: number };

/** Convert listing rows into the shared Job shape for discover's filters and rating. */
export function gullyhireJobs(rows: GullyJob[]): Job[] {
  return rows.map(toJobShape);
}

function toJobShape(j: GullyJob): Job {
  return {
    id: j.id, source: "gullyhire", company: j.company, title: j.title, url: j.url,
    ats: (j.ats ?? "other") as Ats, locations: [j.city], postedAt: j.postedAt, terms: [],
    sponsorship: "unknown", degrees: [], category: null,
  };
}

/** Robots.txt is checked before any listing page is fetched. */
export function robotsAllow(robots: string): boolean {
  const lines = robots.split(/\r?\n/).map((s) => s.trim());
  let global = true;
  let inGlobal = false;
  for (const line of lines) {
    if (/^user-agent:\s*\*/i.test(line)) { inGlobal = true; continue; }
    if (/^user-agent:/i.test(line)) { inGlobal = false; continue; }
    if (inGlobal && /^disallow:\s*\//i.test(line)) global = false;
    if (inGlobal && /^allow:\s*\//i.test(line)) global = true;
  }
  return global;
}

const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

/** Parses the public `ul.seo-roles` card structure into deterministic job rows. */
export function parseGullyListings(html: string, now = new Date()): GullyJob[] {
  const jobs: GullyJob[] = [];
  const block = /<ul class="seo-roles">([\s\S]*?)<\/ul>/i.exec(html)?.[1] ?? "";
  for (const m of block.matchAll(/<li>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)<\/li>/gi)) {
    const [, href, titleHtml, metaHtml] = m;
    if (!href || !titleHtml || !metaHtml) continue;
    const url = href.startsWith("http") ? href : `https://gullyhire.in${href}`;
    const title = unescape(titleHtml.replace(/<[^>]+>/g, ""));
    const companyHref = /<span class="seo-co"><a href="([^"]+)">([\s\S]*?)<\/a><\/span>/i.exec(metaHtml);
    const slug = companyHref?.[1]?.split("/").filter(Boolean).pop() ?? "";
    const company = unescape(companyHref?.[2]?.replace(/<[^>]+>/g, "") ?? "Unknown");
    const experience = /Intern|Fresher 0[-–]\d+\s*y/i.exec(metaHtml)?.[0] ?? "";
    const dateText = /(?:posted|first seen)\s+(\d{1,2}\s+[A-Za-z]{3,}\s+\d{4})/i.exec(metaHtml)?.[1] ?? "";
    const postedAt = dateText ? new Date(`${dateText} 00:00:00 UTC`).toISOString().slice(0, 10) : null;
    if (postedAt) {
      const age = (now.getTime() - Date.parse(postedAt)) / 86_400_000;
      if (age > GULLYHIRE.maxAgeDays || age < -2) continue;
    }
    const ats = atsFromUrl(url);
    jobs.push(GullyJob.parse({
      id: createHash("sha1").update(canonicalUrl(url)).digest("hex").slice(0, 16),
      title, company, slug, city: /ahmedabad|bengaluru|pune|mumbai|hyderabad|delhi/i.exec(href)?.[0] ?? "India",
      url: canonicalUrl(url), ...(ats && ats !== "other" ? { atsUrl: canonicalUrl(url), ats } : {}),
      postedAt, experience,
    }));
  }
  return jobs;
}

const SOFTWARE = /software|engineer|developer|backend|front[- ]?end|full[- ]?stack|data|AI|ML|React|Node|Python|Java|PHP|intern/i;

/** Fetches the configured pages politely and returns parsed jobs plus company leads. */
export async function runGullyhire(opts: { cities?: string[] | undefined; limit?: number | undefined; log?: ((s: string) => void) | undefined; get?: ((url: string) => Promise<string>) | undefined } = {}): Promise<GullyResult> {
  const log = opts.log ?? (() => undefined);
  const get = opts.get ?? ((url: string) => getText(url, { cacheMs: 6 * 60 * 60_000 }));
  const cities = opts.cities ?? GULLYHIRE.paths.map((p) => p.split("/").pop() ?? p);
  const paths = [...new Set(cities.map((c) => (c.includes("/") ? c : `fresher-jobs/${c}`)))].slice(0, GULLYHIRE.maxPages);
  const robots = await get(`${GULLYHIRE.base}/robots.txt`).catch(() => "User-agent: *\nAllow: /");
  if (!robotsAllow(robots)) { log("[gullyhire] robots.txt disallows crawling; skipped"); return { jobs: [], companies: [], seeds: 0, hand: 0, pages: 0 }; }
  const jobs: GullyJob[] = [];
  let pages = 0;
  for (const p of paths) {
    if (pages >= GULLYHIRE.maxPages) break;
    try {
      if (pages > 0) await sleep(GULLYHIRE.delayMs);
      const html = await get(`${GULLYHIRE.base}/${p}`);
      pages++;
      const found = parseGullyListings(html).filter((j) => SOFTWARE.test(j.title)).slice(0, opts.limit ?? 30);
      log(`[gullyhire] ${p}: ${found.length} software fresher roles`);
      jobs.push(...found);
    } catch (e) {
      log(`[gullyhire] ${p} failed: ${String(e)}`);
    }
  }
  const unique = [...new Map(jobs.map((j) => [j.id, j])).values()];
  const companies = [...new Map(unique.map((j) => [j.slug, { slug: j.slug, name: j.company, url: `${GULLYHIRE.base}/company/${j.slug}` }])).values()];
  let seeds = 0;
  for (const j of unique.filter((x) => x.ats && x.ats !== "other")) {
    const ats = j.ats as "greenhouse" | "lever" | "ashby";
    if (ats === "greenhouse" || ats === "lever" || ats === "ashby") {
      if (registerBoard({ ats, slug: j.slug }, j.company)) seeds++;
    }
  }
  const atsSlugs = new Set(unique.filter((x) => x.ats && x.ats !== "other").map((x) => x.slug));
  const hand = unique.filter((j) => !atsSlugs.has(j.slug)).length;
  const at = new Date().toISOString();
  mutateOutreach((list) => {
    for (const c of companies.slice(0, 12)) {
      if (list.entries.some((e) => e.id === `gullyhire:${c.slug}`)) continue;
      list.entries.push(XOutreachFile.parse({ version: 1, entries: [{
        id: `gullyhire:${c.slug}`, tweetUrl: c.url, founderHandle: c.slug, company: c.name,
        sourceKind: "gullyhire", status: "new", discoveredAt: at, updatedAt: at,
      }] }).entries[0]!);
    }
    return list.entries;
  });
  saveOutreachCsv(loadOutreach().entries);
  return { jobs: unique, companies, seeds, hand, pages };
}
