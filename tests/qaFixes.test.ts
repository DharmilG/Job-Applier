/** Offline regression coverage for the QA fixes. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JEV_LOCAL, PATHS } from "../src/config.js";
import { estimateTokens, localTokenBudget } from "../src/forms/mapForm.js";
import { isTransientJevError, mergeDecided } from "../src/discover.js";
import { entryFor, type QueueEntry } from "../src/jobs/queue.js";
import type { Job } from "../src/jobs/normalize.js";
import { loadDiscoverMeta, recordPackRun, targetFileFor } from "../src/sources/searchDorks.js";
import { companyOf, isRoundup } from "../src/sources/fundedStartups.js";
import { isPreconditionError } from "../src/report/httpErrors.js";
import { phone } from "../ui/src/lib/format.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const job = (): Job => ({
  id: "j1", source: "test", company: "Acme", title: "Software Engineer Intern", url: "https://job-boards.greenhouse.io/acme/jobs/1",
  ats: "greenhouse", locations: ["Bengaluru, India"], postedAt: "2026-11-28", terms: [], sponsorship: "unknown", degrees: [], category: null,
});

describe("BUG-01 local context budget", () => {
  it("uses 6144 context, 6 fields and a 5500 char description cap", () => {
    expect(JEV_LOCAL.contextTokens).toBe(6144);
    expect(JEV_LOCAL.fieldsPerCall).toBe(6);
    expect(JEV_LOCAL.maxDescriptionChars).toBe(5500);
    expect(localTokenBudget()).toBeLessThan(6144);
  });
  it("estimates tokens for a chunk so an oversized payload can be bisected", () => {
    expect(estimateTokens({ a: "x".repeat(100) })).toBeGreaterThan(0);
    expect(estimateTokens({ a: "x".repeat(25000) })).toBeGreaterThan(localTokenBudget());
  });
});

describe("BUG-02 retryable ratings", () => {
  it("classifies transient JEV errors without treating them as permanent skips", () => {
    expect(isTransientJevError("JEV network error on rate:Acme: TypeError: fetch failed")).toBe(true);
    expect(isTransientJevError("JEV timeout on rate:Acme")).toBe(true);
    expect(isTransientJevError("JEV 503 on rate:Acme")).toBe(true);
    expect(isTransientJevError("not a software role")).toBe(false);
  });
  it("recovers a previously failed transient entry and keeps a retryable result queued", () => {
    const j = job();
    const entry: QueueEntry = entryFor(j, null, null);
    entry.status = "failed";
    entry.statusReason = "rating failed: JEV network error on rate:Acme: TypeError: fetch failed";
    const merged = mergeDecided([entry], [{ job: j, fit: null, reason: null, retry: true }]);
    expect(merged[0]?.status).toBe("needs_review");
    expect(merged[0]?.statusReason).toMatch(/rating retry/);
  });
});

describe("BUG-03 target persistence", () => {
  it("defaults dork targets to the real companies file and honours an override", () => {
    expect(targetFileFor({})).toBe(PATHS.companiesTarget);
    const dir = mkdtempSync(path.join(tmpdir(), "jev-target-"));
    dirs.push(dir);
    const file = path.join(dir, "targets.json");
    expect(targetFileFor({ targets: file })).toBe(file);
  });
});

describe("BUG-04/05 funded cleanup and counts", () => {
  it("skips roundups and extracts clean company names", () => {
    expect(isRoundup("Weekly Funding Report: Funding and acquisitions this week")).toBe(true);
    expect(isRoundup("From Zomato To Zepto: Funding Galore")).toBe(true);
    expect(companyOf("Exclusive: Flowkit raises $12 Mn Series A from Acme Ventures")).toBe("Flowkit");
    expect(companyOf("Orbitbox is a bootstrapped AI devtool", "orbitbox.dev")).toBe("Orbitbox");
    expect(companyOf("Fintech startup raises $4 Mn from investors")).not.toMatch(/^(To|And|Weekly)$/);
  });
});

describe("BUG-06 per-pack metadata", () => {
  it("persists and reloads counts per pack", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-meta-"));
    dirs.push(dir);
    const file = path.join(dir, "discover-meta.json");
    recordPackRun("india_roles", { queued: 2, companiesAdded: 1, queriesUsed: 1 }, file, new Date("2026-11-29T12:00:00Z"));
    recordPackRun("global_remote", { queued: 3, companiesAdded: 0, queriesUsed: 1 }, file, new Date("2026-11-29T12:05:00Z"));
    const meta = loadDiscoverMeta(file);
    expect(meta.india_roles?.queued).toBe(2);
    expect(meta.global_remote?.queued).toBe(3);
    expect(meta.india_roles?.lastRunAt).not.toBe(meta.global_remote?.lastRunAt);
  });
});

describe("BUG-07/08 server and ui polish", () => {
  it("maps only expected preconditions to 422", () => {
    expect(isPreconditionError("Gmail compose is not connected. Connect it: npx jev gmail connect-compose")).toBe(true);
    expect(isPreconditionError("SERPER_API_KEY is not set")).toBe(true);
    expect(isPreconditionError("unexpected null pointer")).toBe(false);
  });
  it("normalizes country codes with one plus", () => {
    expect(phone("+91", "8320633350")).toBe("+91 8320633350");
    expect(phone("91", "8320633350")).toBe("+91 8320633350");
    expect(phone(undefined, undefined)).toBe("—");
  });
});
