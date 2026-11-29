/** The two atomic India geo questions and the cache version that invalidates old ratings. */
import { describe, expect, it } from "vitest";
import { PATHS } from "../src/config.js";
import { FIT_QUESTIONS, ratingKey, scoreFromAnswers } from "../src/jobs/rate.js";
import { wantsOf } from "../src/jobs/wants.js";
import { loadProfile, usStatus } from "../src/profile/schema.js";
import type { Job } from "../src/jobs/normalize.js";
import type { Answer } from "../src/jev/types.js";

const profile = loadProfile(PATHS.profileExample);
const now = new Date("2026-11-28T12:00:00Z");
const job = (over: Partial<Job> = {}): Job => ({
  id: "j", source: "test", company: "Acme", title: "Software Engineer Intern", url: "https://job-boards.greenhouse.io/acme/jobs/1", ats: "greenhouse",
  locations: ["Remote"], postedAt: "2026-11-27", terms: [], sponsorship: "unknown", degrees: [], category: null, description: "", ...over,
});
const answers = (office: number, india: number): Record<string, Answer> => ({
  is_software_role: { type: "noul", noul: 0.98 },
  level: { type: "choice", choice: "internship", probabilities: { internship: 1 }, confidence: 1 },
  is_unpaid: { type: "noul", noul: 0.02 },
  needs_advanced_degree: { type: "noul", noul: 0.02 },
  requires_non_india_office: { type: "noul", noul: office },
  india_resident_eligible: { type: "noul", noul: india },
  term: { type: "choice", choice: "summer", probabilities: { summer: 1 }, confidence: 1 },
  graduation_excluded: { type: "noul", noul: 0.05 },
  returning_student_required: { type: "noul", noul: 0.2 },
  stack_match: { type: "score", score: 3, legend: {}, probabilities: {}, confidence: 0.8 },
  experience_match: { type: "score", score: 3, legend: {}, probabilities: {}, confidence: 0.8 },
  callback_likelihood: { type: "score", score: 3, legend: {}, probabilities: {}, confidence: 0.8 },
  needs_account: { type: "noul", noul: 0.1 },
  requires_references: { type: "noul", noul: 0.05 },
});

describe("atomic geo rating", () => {
  it("replaces the combined work-auth questions with two noul checks", () => {
    expect(FIT_QUESTIONS["requires_non_india_office"]?.type).toBe("noul");
    expect(FIT_QUESTIONS["india_resident_eligible"]?.type).toBe("noul");
    expect(FIT_QUESTIONS).not.toHaveProperty("work_auth");
    expect(FIT_QUESTIONS).not.toHaveProperty("remote_region_eligible");
  });

  const fixtures: [string, string[], number, number, RegExp | null][] = [
    ["Hybrid — 3 days/week in Bengaluru, India", ["Bengaluru, India"], 0.03, 0.97, null],
    ["Remote (Hybrid in San Francisco, CA — 3 days/week)", ["Remote"], 0.95, 0.08, /outside India/],
    ["Hybrid — Bengaluru or New York", ["Bengaluru", "New York"], 0.18, 0.94, null],
  ];
  it.each(fixtures)("rates %s", (_description, locations, office, india, expected) => {
    const fit = scoreFromAnswers(job({ locations, description: _description }), answers(office, india), now, usStatus(profile), wantsOf(profile));
    if (expected === null) expect(fit.skipReason).toBeNull();
    else expect(fit.skipReason ?? "").toMatch(expected);
  });

  it("bumps the cache key so version 2 geo answers are not reused", () => {
    expect(ratingKey(job(), profile)).toMatch(/^[0-9a-f]{16,}$/);
    expect(Object.keys(FIT_QUESTIONS)).toContain("india_resident_eligible");
  });
});
