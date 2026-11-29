/** Milestone 16 profile and form-memory hardening, offline. */
import { describe, expect, it } from "vitest";
import { PATHS } from "../src/config.js";
import { loadProfile } from "../src/profile/schema.js";
import { valueFor } from "../src/profile/fieldKeys.js";
import type { Job } from "../src/jobs/normalize.js";

const profile = loadProfile(PATHS.profile);
const job: Job = {
  id: "j", source: "test", company: "Example Employer", title: "Intern", url: "https://job-boards.greenhouse.io/example/jobs/1",
  ats: "greenhouse", locations: ["Ahmedabad, India"], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
};

describe("career facts", () => {
  it("records the current employment and compensation facts", () => {
    expect(profile.career.currentlyEmployed).toBe(false);
    expect(profile.career.currentCompany).toBe("N/A");
    expect(profile.career.currentCtc).toBe("0");
    expect(profile.career.expectedCtc).toBe("5 LPA");
    expect(profile.career.expectedCtcRange).toBe("4.5 LPA - 7 LPA");
    expect(profile.career.expectedStipend).toBe("30,000 INR/month");
    expect(profile.career.noticePeriod).toBe("Immediate");
    expect(profile.career.yearsOfExperience).toBe("1");
    expect(profile.career.fullTimeYearsOfExperience).toBe("0");
    expect(profile.career.headline.length).toBeGreaterThan(10);
  });
  it("stores the Go-Commerce link while keeping the Go resume disabled", () => {
    expect(profile.projects.some((p) => p.name === "Go-Commerce" && p.link === "https://github.com/DharmilG/Go-commerce")).toBe(true);
    expect(profile.resumeVariants?.go?.enabled).toBe(false);
  });
  it("maps current_company to the candidate, never the posting company", () => {
    expect(valueFor(profile, "current_company")).toBe("N/A");
    expect(valueFor(profile, "current_company")).not.toBe(job.company);
    expect(valueFor(profile, "notice_period_days")).toBe("0");
    expect(valueFor(profile, "expected_ctc_numeric")).toBe("500000");
  });
  it("keeps standing answers for the held recurring questions", () => {
    for (const question of ["What is your expected CTC?", "What is your notice period?"]) {
      expect(profile.answers.some((a) => a.question === question)).toBe(true);
    }
  });
});
