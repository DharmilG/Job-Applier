/** Milestone 20 stabilisation, all offline with sanitized fixtures. */
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JEV_LOCAL } from "../src/config.js";
import { postDescribeFilter } from "../src/jobs/hardFilters.js";
import { decisionLogTail } from "../src/run/decisionServer.js";
import { decisionServerAlive, purgeStaleGeo } from "../src/discover.js";
import { cleanEmailAddress, filterContactsForDomain, NOISE_DOMAINS, contact } from "../src/outreach/deepContacts.js";
import { extractEmails } from "../src/outreach/findContacts.js";
import { recipientCandidates } from "../src/outreach/verify.js";
import { cleanOutreach } from "../src/outreach/clean.js";
import { takeQuery } from "../src/sources/searchDorks.js";
import { gpuSnapshotSync } from "../src/util/gpuTelemetry.js";
import type { QueueEntry } from "../src/jobs/queue.js";
import { XOutreachFile, XWatchlistFile, type OutreachEntry } from "../src/sources/xSchema.js";

const dirs: string[] = [];
const NOW = () => new Date("2026-11-30T09:00:00Z");
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const baseEntry = (over: Partial<QueueEntry> = {}): QueueEntry => ({
  job: { id: "j1", source: "test", company: "Example", title: "Software Intern", url: "https://jobs.example.invalid/1", ats: "greenhouse", locations: ["Bengaluru"], postedAt: "2026-11-20", terms: [], sponsorship: "unknown", degrees: [], category: null },
  fit: { score: 0.6, decision: "apply", skipReason: null, reasons: [], components: {}, locationTier: "india", answers: {} },
  preFilterReason: null, status: "queued", statusReason: null, attempts: 0, discoveredAt: "2026-11-20T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z", appliedAt: null, notes: null, waitingFor: null, answers: [], replies: [], response: null, ...over,
});

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => ({
  id: "e1", tweetUrl: "https://example.invalid/1", founderHandle: "example", company: "Example Labs", domain: "example.invalid",
  sourceKind: "funded_radar", email: "founder@example.invalid", contacts: [], people: [], atsLinks: [], resumeVariant: "default",
  followUps: [], followUpCount: 0, sendStatus: "none", roleSummary: "Backend", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
});

describe("server flags and crash log", () => {
  it("ships 6144/q4_0 flags and a 512 MB cache with 6-field chunks", () => {
    expect(JEV_LOCAL.contextTokens).toBe(6144);
    expect(JEV_LOCAL.fieldsPerCall).toBe(6);
    expect(JEV_LOCAL.cacheRamMb).toBe(512);
    expect(JEV_LOCAL.serverFlags).toEqual(["-c", "6144", "-b", "1024", "-ub", "1024", "-fa", "on", "-ctk", "q4_0", "-ctv", "q4_0", "-ngl", "99", "--parallel", "1"]);
  });
  it("reads the tail of the detached server log", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-log-"));
    dirs.push(dir);
    const file = path.join(dir, "decision-server.log");
    writeFileSync(file, "first\nsecond\nthird\n");
    expect(decisionLogTail(2, file)).toBe("second\nthird");
  });
});

describe("stale geo purge", () => {
  it("rejects an explicit US-only location even when the description says global", () => {
    const job = { ...baseEntry().job, locations: ["Remote in USA"] };
    expect(postDescribeFilter(job as never, "a role with global impact and worldwide teams")).toBe("remote is limited to another region");
    expect(postDescribeFilter(baseEntry().job as never, "global impact")).toBeNull();
  });

  it("clears a US-only partial and keeps an India queued row", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-geo-"));
    dirs.push(dir);
    const queue = path.join(dir, "queue.json");
    const rows = path.join(dir, "all.csv");
    writeFileSync(queue, JSON.stringify({ version: 1, generatedAt: "2026-11-20T00:00:00Z", entries: [
      baseEntry({ job: { ...baseEntry().job, id: "us", company: "OpenSesame", locations: ["Remote in USA"], source: "simplify+jobswithpay" }, matchBand: "partial" }),
      baseEntry({ job: { ...baseEntry().job, id: "in", locations: ["Bengaluru"] }, matchBand: "partial" }),
      baseEntry({ job: { ...baseEntry().job, id: "us2", company: "OpenSesame Two", locations: ["Remote in USA"] }, fit: null, matchBand: "none", status: "needs_review" }),
    ] }));
    const purged = purgeStaleGeo(NOW(), { queue, rows });
    expect(purged).toBe(2);
    const saved = JSON.parse(readFileSync(queue, "utf8"));
    const us = saved.entries.find((e: QueueEntry) => e.job.company === "OpenSesame");
    const india = saved.entries.find((e: QueueEntry) => e.job.company === "Example");
    expect(us).toMatchObject({ status: "skipped", fit: null, matchBand: "none" });
    expect(us?.statusReason).toMatch(/geo recheck/);
    expect(saved.entries.find((e: QueueEntry) => e.job.company === "OpenSesame Two")).toMatchObject({ status: "skipped", fit: null });
    expect(india?.status).toBe("queued");
  });

  it("probes the decision server health once and fails closed", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response("ok", { status: 200 })) as typeof fetch;
    expect(await decisionServerAlive()).toBe(true);
    globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
    expect(await decisionServerAlive()).toBe(false);
    globalThis.fetch = original;
  });
});

describe("deep email junk filtering", () => {
  it("unescapes and strips scrape boundary garbage", () => {
    expect(cleanEmailAddress("\\u003e__info@zensar.com")).toBe("info@zensar.com");
    expect(cleanEmailAddress("u003einfo@postman.com")).toBe("info@postman.com");
    expect(cleanEmailAddress("'dev@acme.invalid'")).toBe("dev@acme.invalid");
    expect(extractEmails("__info@acme.invalid", "https://acme.invalid", NOW().toISOString()).map((c) => c.email)).toEqual(["info@acme.invalid"]);
  });
  it("refuses placeholder domains and off-domain addresses", () => {
    for (const d of NOISE_DOMAINS) expect(contact(`founder@${d}`, "html", "x", "https://example.invalid", NOW().toISOString(), 0.6)).toBeNull();
    const c = contact("someone@gmail.com", "html", "x", "https://acme.invalid", NOW().toISOString(), 0.6);
    expect(c).not.toBeNull();
    expect(filterContactsForDomain([c!], "acme.invalid")).toEqual([]);
    expect(filterContactsForDomain([c!], "acme.invalid", true)).toHaveLength(1);
    const own = contact("founder@acme.invalid", "html", "x", "https://acme.invalid", NOW().toISOString(), 0.6);
    expect(filterContactsForDomain([own!], "acme.invalid")).toHaveLength(1);
  });
});

describe("contact recipient fallback", () => {
  it("ranks founder before hiring, HR, engineering and general", () => {
    const entry = lead({ email: "", contacts: [
      { email: "general@example.invalid", roleKind: "general", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
      { email: "hr@example.invalid", roleKind: "hr", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
      { email: "founder@example.invalid", roleKind: "founder", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
      { email: "dev@example.invalid", roleKind: "engineering", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
    ] });
    expect(recipientCandidates(entry)).toEqual([
      "founder@example.invalid", "hr@example.invalid", "dev@example.invalid", "general@example.invalid",
    ]);
  });
});

describe("outreach hygiene", () => {
  it("dedupes by article URL, drops roundups, fixes slugs, migrates local rows and purges junk", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-clean-"));
    dirs.push(dir);
    const outreach = path.join(dir, "outreach.json");
    const csv = path.join(dir, "outreach.csv");
    const watchlist = path.join(dir, "watchlist.json");
    const article = "https://techcrunch.invalid/2026/11/everful/";
    writeFileSync(outreach, JSON.stringify(XOutreachFile.parse({ entries: [
      lead({ id: "a", company: "Everful", funding: { stage: "seed", amount: "$1M", investors: [], articleUrl: article, source: "techcrunch" } }),
      lead({ id: "b", company: "Everful", funding: { stage: "seed", amount: "$1M", investors: [], articleUrl: article, source: "techcrunch" }, researchBrief: undefined }),
      lead({ id: "c", company: "Nov VC", tweetUrl: "https://yourstory.invalid/weekly-funding-roundup-nov-21" }),
      lead({ id: "local:1", sourceKind: "manual_domain", email: "", contacts: [
        { email: "someone@gmail.com", roleKind: "general", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
      ], people: [{ name: "A", roleKind: "founder", profileUrl: "https://www.linkedin.com/in/amy-jiang/en", platform: "linkedin", sourceUrl: "https://example.invalid" }] }),
      lead({ id: "garble", company: "Fintech To", founderHandle: "Fintech To", email: "founder@fintech.invalid" }),
      lead({ id: "mega", sourceKind: "local_company", company: "google", domain: "google.com", email: "dev@google.com" }),
    ] })));
    writeFileSync(watchlist, JSON.stringify(XWatchlistFile.parse({ accounts: [
      { handle: "visajobsdaily", discoveredAt: "2026-11-01", lastCheckedAt: "2026-11-01", lastSeenTweetId: "1", hitCount: 1 },
      { handle: "real_founder", discoveredAt: "2026-11-01", lastCheckedAt: "2026-11-01", lastSeenTweetId: "1", hitCount: 1 },
    ] })));
    const s = cleanOutreach({ outreach, csv, watchlist });
    expect(s.before).toBe(6);
    expect(s.garbledRemoved).toBe(1);
    expect(s.megaCapRemoved).toBe(1);
    expect(s.roundupsRemoved).toBe(1);
    expect(s.duplicatesRemoved).toBe(1);
    expect(s.migrated).toBe(1);
    expect(s.junkEmailsRemoved).toBe(1);
    expect(s.botsRemoved).toBe(1);
    const after = JSON.parse(readFileSync(outreach, "utf8"));
    expect(after.entries.some((e: OutreachEntry) => e.sourceKind === "local_company")).toBe(true);
    expect(after.entries.some((e: OutreachEntry) => /nov vc/i.test(e.company ?? ""))).toBe(false);
    expect(after.entries.some((e: OutreachEntry) => e.people.some((p) => /\/en$/.test(p.profileUrl)))).toBe(false);
    expect(cleanOutreach({ outreach, csv, watchlist }).duplicatesRemoved).toBe(0);
  });
});

describe("search lanes and GPU analytics", () => {
  it("enforces a per-lane cap without touching the other lanes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-lanes-"));
    dirs.push(dir);
    const file = path.join(dir, "search-usage.json");
    const now = NOW();
    takeQuery(file, now, "funded");
    takeQuery(file, now, "funded");
    expect(() => {
      for (let i = 0; i < 10; i++) takeQuery(file, now, "funded");
    }).toThrow(/lane funded cap/);
    takeQuery(file, now, "dorks");
    const used = JSON.parse(readFileSync(file, "utf8"));
    expect(used.lanes.funded).toBe(6);
    expect(used.lanes.dorks).toBe(1);
    expect(used.day).toBe("2026-11-30");
  });

  it("exposes a complete GPU snapshot shape", () => {
    const g = gpuSnapshotSync();
    expect(g).toHaveProperty("tempC");
    expect(g).toHaveProperty("vramUsedMiB");
    expect(g).toHaveProperty("vramTotalMiB");
    expect(g).toHaveProperty("utilPct");
    expect(g.sampledAt).toMatch(/^\d{4}-/);
  });
});
