/** Post-describe geo gate. India hybrid/on-site stays; non-India hybrid is refused at zero model cost. */
import { describe, expect, it } from "vitest";
import { postDescribeFilter } from "../src/jobs/hardFilters.js";
import { greenhouseSlug } from "../src/sources/ats/greenhouse.js";
import type { Job } from "../src/jobs/normalize.js";

const job = (over: Partial<Job> = {}): Job => ({
  id: "j", source: "test", company: "Acme", title: "Software Engineer Intern", url: "https://job-boards.greenhouse.io/acme/jobs/1", ats: "greenhouse",
  locations: ["Remote"], postedAt: "2026-11-28", terms: [], sponsorship: "unknown", degrees: [], category: null,
  description: "", descriptionSource: "none", ...over,
});

describe("postDescribeFilter", () => {
  it("keeps India hybrid and India on-site", () => {
    expect(postDescribeFilter(job({ locations: ["Bengaluru, India"], description: "Hybrid — 3 days/week in Bengaluru, India" }), "Hybrid — 3 days/week in Bengaluru, India")).toBeNull();
    expect(postDescribeFilter(job({ locations: ["Ahmedabad, India"], description: "On-site 5 days a week in Ahmedabad" }), "On-site 5 days a week in Ahmedabad")).toBeNull();
    expect(postDescribeFilter(job({ offices: ["Pune, India"], workplaceType: "Hybrid" }), "")).toBeNull();
  });

  it("keeps a multi-office role when India is one of the options", () => {
    const description = "Hybrid — Bengaluru or New York";
    expect(postDescribeFilter(job({ locations: ["Bengaluru", "New York"], description }), description)).toBeNull();
  });

  it("hard-skips a remote label contradicted by a US hybrid office", () => {
    const description = "Remote (Hybrid in San Francisco, CA — 3 days/week)";
    expect(postDescribeFilter(job({ locations: ["Remote"], description }), description)).toMatch(/outside India/);
  });

  const leaked: [string, string[], string, RegExp][] = [
    ["Benchling", ["San Francisco, CA", "Remote"], "We are hiring interns to join us in San Francisco. Interns are expected to be on-site 5 days per week. #LI-Hybrid #LI-Remote", /outside India/],
    ["Trainline", ["London", "Remote"], "Intern Engineer, London (Hybrid, 60% in office)", /outside India/],
    ["Kira Learning", ["New York or San Francisco", "Remote"], "Location: San Francisco (in-person 2 days per week). Must be authorized to work in the U.S. for the duration of the internship.", /outside India/],
    ["Method", ["Remote - US, Canada"], "This residency is practical and works with AI agents.", /another region/],
    ["Blueprint AI", ["Remote in USA"], "", /another region/],
    ["Acuity Insurance", ["Remote in USA", "Sheboygan, WI"], "Opportunity details", /another region/],
    ["Mytra", ["Brisbane, CA"], "401(k) plans and employer-subsidized life insurance. Lively, modern combined office and lab space.", /US employment/],
    ["Lean TECHniques", ["Hybrid", "Remote"], "We are looking for software engineering interns with basic programming skills.", /hybrid outside India/],
  ];
  it.each(leaked)("skips the leaked example %s", (_name, locations, description, expected) => {
    const reason = postDescribeFilter(job({ locations, description }), description);
    expect(reason).not.toBeNull();
    expect(reason ?? "").toMatch(expected);
  });

  it("keeps explicitly global remote", () => {
    expect(postDescribeFilter(job({ locations: ["Remote"], description: "Remote, worldwide" }), "Remote, worldwide")).toBeNull();
  });
});

describe("Greenhouse board URLs", () => {
  it("resolves both hosted board forms to the same slug", () => {
    expect(greenhouseSlug("https://job-boards.greenhouse.io/acme/jobs/1")).toBe("acme");
    expect(greenhouseSlug("https://boards.greenhouse.io/acme/jobs/1")).toBe("acme");
  });
});
