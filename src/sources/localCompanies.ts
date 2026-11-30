/** Quiet India/APAC company discovery through a few meaningful public search queries. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { MEGA_CAP_DOMAINS, SEARCH } from "../config.js";
import { searchQuery, type SearchOptions } from "./searchDorks.js";
import { findContacts, normalizeDomain } from "../outreach/findContacts.js";
import { researchCompany } from "../outreach/research.js";
import { isTrainingInstitute } from "../outreach/recipientGuard.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "./xDiscover.js";
import { XOutreachFile, type OutreachEntry, type ResearchBrief } from "./xSchema.js";
import { withStore } from "../util/store.js";

export type LocalPack = "ahmedabad" | "bengaluru" | "pune" | "mumbai" | "hyderabad" | "delhi_ncr" | "remote";

const CITIES: Record<LocalPack, string> = {
  ahmedabad: '"Ahmedabad" OR "Gandhinagar"',
  bengaluru: '"Bengaluru" OR "Bangalore"',
  pune: '"Pune"',
  mumbai: '"Mumbai"',
  hyderabad: '"Hyderabad"',
  delhi_ncr: '"Delhi NCR" OR "Gurugram" OR "Noida"',
  remote: '"remote" OR "work from anywhere" OR "APAC"',
};

/** Public thin dorks. Fee/bond traps and job aggregators are excluded in the query itself. */
export function localQuery(pack: LocalPack): string {
  return `(${CITIES[pack]}) ("software" OR "product" OR "SaaS" OR "engineering" OR "developer") ("careers" OR "hiring" OR "team" OR "contact") -"training fee" -"pay after placement" -bond -"placement fee" -"job aggregator" -naukri -indeed -institute -training -academy -bootcamp -coaching -courses`;
}

type LocalOptions = SearchOptions & { pack: LocalPack; enrich?: boolean; outreach?: string; csv?: string };

/** Runs one pack and adds verified public domains to Cold Outreach; no guessing from names. */
export async function runLocalPack(opts: LocalOptions): Promise<{ pack: LocalPack; found: number; leads: number; queriesUsed: number }> {
  const results = await searchQuery(localQuery(opts.pack), { ...opts, gl: "in", lane: "local" });
  let leads = 0;
  const clock = () => opts.now ?? new Date();
  for (const result of results.slice(0, 12)) {
    let domain: string | undefined;
    try { domain = normalizeDomain(new URL(result.url).hostname); } catch { continue; }
    if (!domain || domain.split(".").length < 2 || MEGA_CAP_DOMAINS.has(domain)) continue;
    // A training institute or coaching academy is not an employer, so it is never added.
    if (isTrainingInstitute(domain, result.title, result.snippet, result.url)) continue;
    let contacts: OutreachEntry["contacts"] = [];
    let techStack: string[] = [];
    let brief: ResearchBrief | undefined;
    if (opts.enrich !== false) {
      const scans = await findContacts([domain], clock);
      contacts = scans[0]?.contacts ?? [];
      techStack = scans[0]?.techStack ?? [];
      brief = await researchCompany(domain, undefined, clock);
    }
    const id = `local:${createHash("sha1").update(domain).digest("hex").slice(0, 12)}`;
    let added = false;
    withStore(() => {
      mutateOutreach((list) => {
        if (list.entries.some((e) => e.domain && normalizeDomain(e.domain) === domain)) return list.entries;
        const entry: OutreachEntry = XOutreachFile.parse({ version: 1, entries: [{
          id, tweetUrl: result.url, founderHandle: domain.split(".")[0] ?? domain, company: domain.split(".")[0] ?? domain,
          domain, sourceKind: "local_company", contacts, techStack, ...(brief ? { researchBrief: brief } : {}),
          roleSummary: result.title.slice(0, 300), status: "new", discoveredAt: clock().toISOString(), updatedAt: clock().toISOString(),
        }] }).entries[0]!;
        list.entries.push(entry);
        added = true;
        return list.entries;
      }, opts.outreach);
    });
    if (added) leads++;
  }
  saveOutreachCsv(loadOutreach(opts.outreach).entries, opts.csv);
  return { pack: opts.pack, found: results.length, leads, queriesUsed: 1 };
}

export const LOCAL_PACKS: LocalPack[] = ["ahmedabad", "bengaluru", "pune", "mumbai", "hyderabad", "delhi_ncr", "remote"];
export const localDailyCap = (): number => SEARCH.enrichmentCap;

/** Zod contract for a cached local-company scan. */
export const LocalScan = z.object({ pack: z.enum(["ahmedabad", "bengaluru", "pune", "mumbai", "hyderabad", "delhi_ncr", "remote"]), found: z.number(), leads: z.number(), queriesUsed: z.number() });
