/** Offline fixtures for the India, remote API and YC parsers, plus deterministic hard filters. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseYcJobs } from "../src/sources/yc.js";
import { parseHimalayas, parseJobicy, parseRemotive } from "../src/sources/remoteApis.js";
import { parseReadmeTable } from "../src/sources/githubReadme.js";
import { loadTargets } from "../src/sources/companiesTarget.js";
import { locationTier, preFilter } from "../src/jobs/hardFilters.js";
import type { Job } from "../src/jobs/normalize.js";

const fixture = (name: string) => readFileSync(path.join(process.cwd(), "tests", "fixtures", name), "utf8");
const json = (name: string): unknown => JSON.parse(fixture(name)) as unknown;

describe("India and remote parsers", () => {
  it("reads YC jobs from the embedded JSON array", () => {
    const jobs = parseYcJobs(fixture("yc-jobs.html"), "example-startup");
    expect(jobs).toHaveLength(2);
    expect(jobs[0]?.title).toBe("Backend Engineering Intern");
    expect(jobs[0]?.company).toBe("Example Startup");
    expect(jobs[0]?.url).toMatch(/ycombinator\.com\/companies\/example-startup\/jobs\//);
  });

  it("reads the three public remote APIs with zod", () => {
    expect(parseRemotive(json("remotive.json"))[0]?.source).toContain("attribution: remotive.com");
    expect(parseJobicy(json("jobicy.json"))[0]?.title).toBe("Software Engineer I");
    expect(parseHimalayas(json("himalayas.json"))[0]?.locations).toContain("India");
  });

  it("reads both India markdown table shapes", () => {
    const jobs = parseReadmeTable(fixture("india-readme.md"), "test-india");
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    expect(jobs.some((j) => j.title === "Backend Engineering Intern")).toBe(true);
  });

  it("keeps a company's name out of a markdown link and out of a raw hostname", () => {
    const jobs = parseReadmeTable(fixture("india-readme.md"), "test-india");
    // "**[Example Startup](https://example.invalid/c)**" is the name, never the link.
    expect(jobs[0]?.company).toBe("Example Startup");
    for (const j of jobs) {
      expect(j.company).not.toMatch(/https?:\/\//);
      expect(j.company).not.toMatch(/\[|\]|\(|\)/);
    }
  });

  it("loads a seeded target file", () => {
    const targets = loadTargets();
    expect(targets.boards.some((b) => b.slug === "cloudsek")).toBe(true);
    expect(targets.ycSlugs).toContain("cityfurnish");
  });
});

describe("deterministic India hard filters", () => {
  const job = (over: Partial<Job> = {}): Job => ({
    id: "j", source: "test", company: "Example", title: "Backend Engineer Intern",
    url: "https://boards.greenhouse.io/example/jobs/1", ats: "greenhouse",
    locations: ["Bengaluru"], postedAt: null, terms: [], sponsorship: "unknown",
    degrees: [], category: null, ...over,
  });

  it("recognizes India and APAC remote tiers", () => {
    expect(locationTier(["Bengaluru, India"])).toBe("india");
    expect(locationTier(["Ahmedabad"])).toBe("india");
    expect(locationTier(["Delhi NCR"])).toBe("india");
    expect(locationTier(["Remote - APAC"])).toBe("apac_remote");
  });

  it("skips senior roles, fee traps, non-software noise and foreign-only remote", () => {
    expect(preFilter(job({ title: "Senior Backend Engineer" }))).toMatch(/senior/);
    expect(preFilter(job({ title: "Backend Intern", description: "Pay after placement training fee" }))).toMatch(/fee|bond/);
    expect(preFilter(job({ title: "HR Intern" }))).toMatch(/not a software role/);
    expect(preFilter(job({ locations: ["Remote - US only"] }))).toMatch(/another region/);
    expect(preFilter(job())).toBeNull();
  });
});
