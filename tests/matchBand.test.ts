/** Match bands decide what may be sent unattended and what is listed for the person. */
import { describe, expect, it } from "vitest";
import { bandOf, partialReason } from "../src/jobs/matchBand.js";
import { entryFor } from "../src/jobs/queue.js";
import { Policy, policyRefuses } from "../src/run/policy.js";
import type { FitResult } from "../src/jobs/rate.js";
import type { Job } from "../src/jobs/normalize.js";

const job: Job = {
  id: "j1", source: "test", company: "Example", title: "Software Intern", url: "https://boards.greenhouse.io/example/jobs/1",
  ats: "greenhouse", locations: ["Bengaluru"], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
};

function fit(score: number, stack: number, region: number): FitResult {
  return {
    score, decision: "apply", skipReason: null, reasons: [],
    components: { stackMatch: stack / 4, experienceMatch: 1, callbackLikelihood: 1, levelFit: 1, termFit: 1, interviewPractical: 1 },
    locationTier: "international",
    answers: { india_resident_eligible: { type: "noul", noul: region } },
  };
}

describe("match bands", () => {
  it("is exact only with score, stack and region all above the bar", () => {
    expect(bandOf(fit(0.9, 3, 0.9))).toBe("exact");
    expect(bandOf(fit(0.9, 2, 0.9))).toBe("partial");
    expect(bandOf(fit(0.9, 3, 0.7))).toBe("partial");
    expect(bandOf(fit(0.6, 2, 0.9))).toBe("partial");
    expect(bandOf(fit(0.4, 2, 0.9))).toBe("none");
    expect(bandOf({ ...fit(0.9, 4, 1), decision: "skip", skipReason: "unpaid" })).toBe("none");
  });

  it("names the missing skill in the by-hand reason", () => {
    expect(partialReason(fit(0.7, 2, 0.9))).toMatch(/stack 2\/4/);
  });

  it("holds a partial match outside the fill queue", () => {
    const entry = entryFor(job, fit(0.7, 2, 0.9), null);
    expect(entry.matchBand).toBe("partial");
    expect(entry.status).toBe("needs_review");
    expect(entry.statusReason).toMatch(/^partial match:/);
  });
});

describe("auto-approve policy", () => {
  it("refuses partial bands and jobs with no band by default", () => {
    const policy = Policy.parse({ autoApprove: true, minBand: "exact" });
    expect(policyRefuses({ ...entryFor(job, fit(0.7, 2, 0.9), null) }, policy)).toMatch(/partial match/);
    expect(policyRefuses({ ...entryFor(job, null, null) }, policy)).toMatch(/fit score|no exact or partial/);
    expect(policyRefuses({ ...entryFor(job, fit(0.9, 4, 1), null) }, policy)).toBeNull();
  });

  it("does not apply the band rule when auto-approve is off", () => {
    const policy = Policy.parse({});
    expect(policy.autoApprove).toBe(false);
    expect(policyRefuses({ ...entryFor(job, fit(0.7, 2, 0.9), null) }, policy)).toBeNull();
  });
});
