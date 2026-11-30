/** Milestone 17a: funded-radar dedupe and people-path cleanup, offline. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { companyOf, isRoundup, upsertLead, type Screened } from "../src/sources/fundedStartups.js";
import { profileNameFromUrl } from "../src/outreach/findContacts.js";
import { loadOutreach } from "../src/sources/xDiscover.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("funded headline cleanup", () => {
  it("drops roundups by URL even when the headline is editorial", () => {
    expect(isRoundup("VC inflow dips on modest deal activity", "https://yourstory.com/2026/11/weekly-funding-roundup-nov-21-27")).toBe(true);
  });
  it("prefers the real brand from a possessive pedigree intro", () => {
    expect(companyOf("Former Alibaba exec's Everful raises $48.5M to connect retailers")).toBe("Everful");
  });
});

describe("public profile paths", () => {
  it("rejects locale and directory paths", () => {
    expect(profileNameFromUrl("https://cn.linkedin.com/in/amy-jiang-378929196/en")).toBe("Amy Jiang 378929196");
    expect(profileNameFromUrl("https://www.linkedin.com/in/en")).toBeNull();
    expect(profileNameFromUrl("https://www.linkedin.com/in/company")).toBeNull();
    expect(profileNameFromUrl("https://www.linkedin.com/in/jobs")).toBeNull();
  });
});

describe("article dedupe", () => {
  it("keeps one lead when two cleaned names share an article", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-funded-dedupe-"));
    dirs.push(dir);
    const outreach = path.join(dir, "outreach.json");
    const csv = path.join(dir, "outreach.csv");
    const article = { title: "Former Alibaba exec's Everful raises $48.5M", url: "https://techcrunch.com/2026/11/19/everful-raises/", publishedAt: "2026-11-19T00:00:00Z", html: "", source: "techcrunch-startups" };
    const base: Screened = { article, company: "Everful", stage: "series_b", amount: "$48.5M", investors: [], isSoftware: 0.9, hiringFit: 0.8 };
    upsertLead(base, undefined, undefined, [], [], { outreach, csv });
    upsertLead({ ...base, company: "Former Alibaba Everful" }, undefined, undefined, [], [], { outreach, csv });
    expect(loadOutreach(outreach).entries).toHaveLength(1);
  });
});
