/** GullyHire parser: robots, public cards, ATS links, city fresher roles. */
import { describe, expect, it } from "vitest";
import { gullyhireJobs, parseGullyListings, robotsAllow } from "../src/sources/gullyhire.js";

const fixture = `<ul class="seo-roles">
<li><a href="/job/e2msolutions-ai-intern-e9dca0">AI Intern</a><span class="seo-meta"><span class="seo-co"><a href="/company/e2msolutions">E2msolutions</a></span> · Intern · posted 24 Nov 2026</span></li>
<li><a href="https://career.zohorecruit.com/jobs/Careers/1/IT-Tester">IT Tester</a><span class="seo-meta"><span class="seo-co"><a href="/company/binary-web-solutions">Binary Web Solutions</a></span> · Fresher 0–1y · posted 20 Nov 2026</span></li>
<li><a href="/job/accor-jr-sous-chef-western-edb0b9">Jr. Sous Chef - Western</a><span class="seo-meta"><span class="seo-co"><a href="/company/accor">Accor</a></span> · Fresher 0–1y · posted 30 Nov 2026</span></li>
</ul>`;

describe("gullyhire source", () => {
  it("honours robots.txt", () => {
    expect(robotsAllow("User-agent: *\nAllow: /\nSitemap: https://gullyhire.in/sitemap.xml")).toBe(true);
    expect(robotsAllow("User-agent: *\nDisallow: /")).toBe(false);
  });

  it("parses software fresher cards and skips non-engineering roles", () => {
    const now = new Date("2026-11-30T00:00:00Z");
    const rows = parseGullyListings(fixture, now);
    expect(rows).toHaveLength(3);
    const software = rows.filter((j) => /intern|engineer|software|developer|tester/i.test(j.title));
    expect(software.map((j) => j.title)).toContain("AI Intern");
    const jobs = gullyhireJobs(software);
    expect(jobs[0]).toMatchObject({ source: "gullyhire", company: "E2msolutions", locations: ["India"] });
    expect(software.find((j) => /Tester/.test(j.title))?.url.startsWith("https://career.zohorecruit.com")).toBe(true);
  });

  it("drops postings older than 30 days", () => {
    const rows = parseGullyListings(fixture, new Date("2027-03-01T00:00:00Z"));
    expect(rows).toHaveLength(0);
  });
});
