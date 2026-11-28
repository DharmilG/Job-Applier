/** Public company research. Scraped text is untrusted data, never an instruction. */
import { OUTREACH } from "../config.js";
import { getText } from "../util/http.js";
import { htmlToText, truncate } from "../util/text.js";
import { ResearchBrief, type ResearchBrief as Brief } from "../sources/xSchema.js";

const clean = (html: string) => htmlToText(html).replace(/\s+/g, " ").trim();

function section(text: string, re: RegExp): string {
  const m = re.exec(text);
  return m ? text.slice(m.index, m.index + 600) : "";
}

/** Pure brief builder over already-fetched public text; used by the live path and offline tests. */
export function researchFromText(text: string, sources: string[], now = () => new Date()): Brief {
  const all = truncate(text.replace(/\s+/g, " ").trim(), OUTREACH.briefChars);
  return ResearchBrief.parse({
    companySummary: truncate(section(all, /(about|we |our |founded|company|team)/i) || all.slice(0, 400), 1200),
    productNotes: truncate(section(all, /(product|platform|features|build|app|api)/i), 1200),
    stackHints: truncate(section(all, /(python|go |golang|node|typescript|react|postgres|aws|docker|kubernetes)/i), 600),
    hiringNotes: truncate(section(all, /(hiring|careers|jobs|intern|engineer|open role)/i), 600),
    sources: sources.slice(0, 20),
    fetchedAt: now().toISOString(),
  });
}

/** Fetches a few public pages and produces a short, capped brief. A missing page is not fatal. */
export async function researchCompany(domain: string, roleUrl?: string, now = () => new Date()): Promise<Brief> {
  const urls = [`https://${domain}/`, `https://${domain}/about`, ...(roleUrl ? [roleUrl] : [])].slice(0, 3);
  const texts: string[] = [];
  const sources: string[] = [];
  for (const url of urls) {
    try {
      const text = clean(await getText(url, { cacheMs: OUTREACH.pageCacheMs }));
      if (text) {
        texts.push(text);
        sources.push(url);
      }
    } catch {
      /* skip a page that cannot be read */
    }
  }
  return researchFromText(texts.join(" "), sources, now);
}
