/** Search dorks: exact packs, three adapters, one-credit cap and offline routing. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH } from "../src/config.js";
import { afterDate, ingestDorks, packQuery, searchPack, takeQuery, tavilyParams, type DorkResult } from "../src/sources/searchDorks.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete process.env.SERPER_API_KEY;
  delete process.env.TAVILY_API_KEY;
  vi.restoreAllMocks();
});

function files() {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-dorks-"));
  dirs.push(dir);
  const queue = path.join(dir, "queue.json");
  const targets = path.join(dir, "targets.json");
  const outreach = path.join(dir, "outreach.json");
  const outreachCsv = path.join(dir, "outreach.csv");
  const usage = path.join(dir, "usage.json");
  writeFileSync(queue, JSON.stringify({ version: 1, generatedAt: "2026-11-28T00:00:00Z", entries: [] }));
  return { dir, queue, targets, outreach, outreachCsv, usage };
}

function fetcher(body: unknown) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch & { mock: { calls: [string | URL | Request, RequestInit | undefined][] } };
}

describe("dork packs", () => {
  it("builds the exact India and global queries with a dynamic lookback", () => {
    expect(afterDate(new Date("2026-11-29T12:00:00Z"), 7)).toBe("2026-11-22");
    const india = packQuery("india_roles", "2026-11-22");
    const global = packQuery("global_remote", "2026-11-22");
    expect(india).toBe('(site:jobs.ashbyhq.com OR site:job-boards.greenhouse.io OR site:boards.greenhouse.io OR site:jobs.lever.co OR site:apply.workable.com) ("Software Engineer" OR "Backend" OR "Full Stack" OR "SDE" OR "Intern") ("India" OR "Bengaluru" OR "Bangalore" OR "Ahmedabad" OR "Mumbai" OR "Pune" OR "Hyderabad" OR "Gurugram" OR "Noida") -senior -staff -principal -"3+ years" -"5+ years" after:2026-11-22');
    expect(global).toBe('(site:jobs.ashbyhq.com OR site:job-boards.greenhouse.io OR site:boards.greenhouse.io OR site:jobs.lever.co OR site:apply.workable.com) ("Software Engineer" OR "Backend" OR "Full Stack" OR "SDE" OR "Intern") ("Remote") ("Worldwide" OR "Global" OR "APAC" OR "Anywhere" OR "India") -senior -staff -principal -"3+ years" -"5+ years" -"US only" -"United States only" -"hybrid" -"on-site" after:2026-11-22');
    expect(india).not.toContain("-hybrid");
    expect(global).toContain('-"US only"');
    expect(global).toContain('-"on-site"');
  });

  it("translates Tavily domains and dates out of Google syntax", () => {
    const p = tavilyParams(packQuery("global_remote", "2026-11-22"));
    expect(p.include_domains).toContain("job-boards.greenhouse.io");
    expect(p.include_domains).toContain("boards.greenhouse.io");
    expect(p.start_date).toBe("2026-11-22");
    expect(p.query).not.toContain("site:");
    expect(p.query).not.toContain("after:");
  });
});

describe("search adapters", () => {
  it("defaults to serper with num 10 and gl=in only on the India pack", async () => {
    process.env.SERPER_API_KEY = "test-key";
    const f = fetcher({ organic: [{ link: "https://job-boards.greenhouse.io/acme/jobs/1", title: "Backend Intern", snippet: "Bengaluru" }] });
    const india = await searchPack("india_roles", { provider: "serper", fetcher: f, usageFile: files().usage, after: "2026-11-22" });
    expect(india).toHaveLength(1);
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(body.num).toBe(SEARCH.serper.num);
    expect(body.gl).toBe("in");
    expect(body.q).toContain("after:2026-11-22");
    const f2 = fetcher({ organic: [] });
    await searchPack("global_remote", { provider: "serper", fetcher: f2, usageFile: files().usage, after: "2026-11-22" });
    expect(JSON.parse(String(f2.mock.calls[0]?.[1]?.body)).gl).toBeUndefined();
  });

  it("sends Tavily native parameters instead of raw dork syntax", async () => {
    process.env.TAVILY_API_KEY = "test-key";
    const f = fetcher({ results: [] });
    await searchPack("india_roles", { provider: "tavily", fetcher: f, usageFile: files().usage, after: "2026-11-22" });
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(body.include_domains).toContain("jobs.ashbyhq.com");
    expect(body.start_date).toBe("2026-11-22");
    expect(body.query).not.toMatch(/site:|after:/);
  });

  it("queries a local SearxNG in JSON mode", async () => {
    const f = fetcher({ results: [] });
    await searchPack("india_roles", { provider: "searxng", fetcher: f, usageFile: files().usage, after: "2026-11-22" });
    expect(String(f.mock.calls[0]?.[0])).toContain("format=json");
    expect(String(f.mock.calls[0]?.[0])).toContain("127.0.0.1:8888");
  });

  it("allows only the configured number of queries per day", () => {
    const f = files();
    const now = new Date("2026-11-29T12:00:00Z");
    writeFileSync(f.usage, JSON.stringify({ day: "2026-11-29", count: SEARCH.dailyCap }));
    expect(() => takeQuery(f.usage, now)).toThrow(/daily cap/);
  });
});

describe("dork routing", () => {
  it("queues ATS links, appends India slugs and creates outreach leads", () => {
    const f = files();
    const results: DorkResult[] = [
      { url: "https://job-boards.greenhouse.io/acme/jobs/123", title: "Backend Intern", snippet: "Bengaluru, India", pack: "india_roles" },
      { url: "https://www.linkedin.com/posts/acme-hiring_we-are-hiring-activity-123", title: "Acme is hiring", snippet: "Founder and engineering interns", pack: "india_roles" },
      { url: "https://www.linkedin.com/in/acme-cto", title: "Acme CTO", snippet: "Founder at Acme", pack: "india_roles" },
    ];
    const routed = ingestDorks(results, { queue: f.queue, targets: f.targets, outreach: f.outreach, outreachCsv: f.outreachCsv });
    expect(routed.queued).toBe(1);
    expect(routed.slugs).toBe(1);
    expect(routed.leads).toBeGreaterThanOrEqual(2);
    expect(routed.people).toBeGreaterThanOrEqual(1);
  });
});
