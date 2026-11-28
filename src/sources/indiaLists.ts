/** India internship and fresher trackers. Both are markdown tables parsed by the shipped parser. */
import { DISCOVER } from "../config.js";
import { parseReadmeTable } from "./githubReadme.js";
import { getText } from "../util/http.js";
import type { Job } from "../jobs/normalize.js";

export async function fetchIndiaLists(log: (s: string) => void = () => {}): Promise<Job[]> {
  const feeds = [
    { url: DISCOVER.sources.indiaFresher, source: "india-fresher" },
    { url: DISCOVER.sources.indiaFresherSecondary, source: "india-fresher-secondary" },
  ];
  const out: Job[] = [];
  for (const feed of feeds) {
    try {
      const jobs = parseReadmeTable(await getText(feed.url, { cacheMs: DISCOVER.publicFeedCacheMs }), feed.source);
      out.push(...jobs);
      log(`[sources] ${feed.source}: ${jobs.length}`);
    } catch (err) {
      log(`[sources] ${feed.source} failed: ${String(err)}`);
    }
  }
  return out;
}
