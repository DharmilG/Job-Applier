/** Milestone 16: NA gating, fast gate, persistent India targets and retry hygiene. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JEV_LOCAL, enableNaLists } from "../src/config.js";
import { fastReject } from "../src/jobs/fastGate.js";
import { entryFor, type QueueEntry } from "../src/jobs/queue.js";
import { mergeDecided } from "../src/discover.js";
import { TargetFile } from "../src/sources/companiesTarget.js";
import type { Job } from "../src/jobs/normalize.js";

const job = (over: Partial<Job> = {}): Job => ({
  id: "j1", source: "test", company: "Acme", title: "Software Engineer Intern", url: "https://boards.greenhouse.io/acme/jobs/1",
  ats: "greenhouse", locations: ["Bengaluru, India"], postedAt: "2026-11-28", terms: [], sponsorship: "unknown", degrees: [], category: null, ...over,
});

describe("fast gate", () => {
  it("rejects obvious geo and non-software roles before JEV", () => {
    expect(fastReject(job({ locations: ["Remote in USA"] }), "Must reside in the US")).toMatch(/geo-restricted/);
    expect(fastReject(job({ title: "Mechanical Engineer Intern" }), "")).toMatch(/not a software role/);
    expect(fastReject(job({ title: "Unpaid Software Intern" }), "")).toMatch(/unpaid/);
  });
  it("keeps India hybrid and ordinary software roles", () => {
    expect(fastReject(job(), "Hybrid, 3 days a week in Bengaluru, India")).toBeNull();
    expect(fastReject(job(), "Build TypeScript services with a small team")).toBeNull();
  });
  it("starts rating at one local slot with a RAM prompt cache", () => {
    expect(JEV_LOCAL.cacheRamMb).toBeGreaterThan(0);
    expect(JEV_LOCAL.parallelHint).toContain("--parallel 2");
  });
});

describe("India-first source gating", () => {
  it("keeps North American lists opt-in", () => {
    expect(enableNaLists({})).toBe(false);
    expect(enableNaLists({ JEV_ENABLE_NA_LISTS: "1" })).toBe(true);
  });
  it("ships an expanded, seed-free example target file", () => {
    const parsed = TargetFile.parse(JSON.parse(readFileSync("data/companies-target.example.json", "utf8")));
    expect(parsed.boards.length).toBeGreaterThanOrEqual(80);
    expect(parsed.boards.length).toBeLessThanOrEqual(100);
    expect(parsed.ycSlugs).not.toContain("example-startup");
  });
});

describe("retry hygiene", () => {
  it("clears stale fit and match band when a retryable rating is reprocessed", () => {
    const j = job();
    const entry: QueueEntry = entryFor(j, null, null);
    entry.status = "failed";
    entry.statusReason = "rating failed: JEV network error on rate:Acme: TypeError: fetch failed";
    entry.fit = { score: 0.59, decision: "apply", skipReason: null, reasons: [], components: {}, locationTier: "us", answers: {} };
    entry.matchBand = "partial";
    const merged = mergeDecided([entry], [{ job: j, fit: null, reason: null, retry: true }]);
    expect(merged[0]?.status).toBe("needs_review");
    expect(merged[0]?.fit).toBeNull();
    expect(merged[0]?.matchBand).toBe("none");
  });
});
