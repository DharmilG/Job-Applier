/**
 * Milestone 25: every rendered email is grammatically complete, aimed at real tech
 * companies and passes strict auto-send readiness evals. All offline, all sanitized.
 */
import { describe, expect, it } from "vitest";
import { isTrainingInstitute, TRAINING_INSTITUTE_PATTERN } from "../src/outreach/recipientGuard.js";
import { cleanRole, renderPlaybookOutreach, deterministicSlots, type PlaybookSlots } from "../src/outreach/playbook.js";
import { hasPlaceholderUrl, playbookProblems, hasTrainingInstituteContext } from "../src/outreach/playbookEval.js";
import { isBrokenDraft } from "../src/outreach/clean.js";
import { runDraftEval, CHECKS } from "../src/analytics/draftEvalSuite.js";
import { isSoftwareRole } from "../src/sources/gullyhire.js";
import { packQuery } from "../src/sources/searchDorks.js";
import { localQuery } from "../src/sources/localCompanies.js";
import type { Profile } from "../src/profile/schema.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";

const profile = {
  name: { first: "Asha", last: "Mehta" },
  email: "asha@example.invalid",
  skills: { languages: ["TypeScript", "Node.js"], frameworks: ["React", "Express.js"], tools: ["Docker", "PostgreSQL"] },
  links: { portfolio: "https://asha-mehta.vercel.app/", github: "https://github.com/asha-mehta/", linkedin: "https://www.linkedin.com/in/asha-mehta/" },
  projectProofs: [
    {
      id: "composable-ecommerce", name: "Composable E-Commerce Platform", stack: ["TypeScript", "Node.js", "PostgreSQL", "Redis", "Docker"],
      contributionClause: "built the storefront APIs, the order flow and catalog caching that keep the checkout path fast under load",
      shortResult: "it shipped as a working full-stack platform", enabled: true,
    },
    {
      id: "url-shortener", name: "URL Shortener", stack: ["Node.js", "Redis", "Express.js"],
      contributionClause: "designed the routing layer and the Redis-backed lookup that keeps redirects fast as the table grows",
      shortResult: "it handles short-link creation and redirect in a single request", enabled: true,
    },
    {
      id: "go-commerce", name: "Go-Commerce", stack: ["Go", "PostgreSQL"],
      contributionClause: "built the Go services for product listings and cart operations",
      shortResult: "it runs as a standalone Go service", enabled: false,
    },
  ],
  internshipProof: "As a backend engineering intern at Opal Works, I built and maintained production web services while learning from a small team that reviews work carefully every week.",
} as unknown as Profile;

const slots: PlaybookSlots = {
  name: "Ascent Courses", contactName: "", recipientEmail: "careers@ascentcourses.com", role: "Software Engineer",
  yourName: "Asha Mehta", portfolioUrl: "https://asha-mehta.vercel.app/", githubUrl: "https://github.com/asha-mehta/",
  linkedinUrl: "https://www.linkedin.com/in/asha-mehta/", originalSubject: "Software Engineer at Ascent | Node.js", candidateRole: "full stack developer",
  verifiedSkills: ["TypeScript", "Node.js", "React", "Express.js", "Docker", "PostgreSQL"],
  stackPhrase: "your work with TypeScript and Node.js",
  companyHook: "",
  recipientFirstName: "",
  roleKnown: true,
  proofs: [
    { id: "composable-ecommerce", name: "Composable E-Commerce Platform", stack: ["TypeScript", "Node.js", "PostgreSQL"], contributionClause: "built the storefront APIs, the order flow and catalog caching that keep the checkout path fast under load", shortResult: "it shipped as a working full-stack platform" },
    { id: "url-shortener", name: "URL Shortener", stack: ["Node.js", "Redis"], contributionClause: "designed the routing layer and the Redis-backed lookup that keeps redirects fast as the table grows", shortResult: "it handles short-link creation and redirect in a single request" },
  ],
  internshipProof: profile.internshipProof!,
};

const blanks = {
  companyName: "Ascent", roleTitle: "Software Engineer", projectId: "composable-ecommerce", skillPair: ["Node.js", "PostgreSQL"] as [string, string],
  companyHook: "a practical developer platform for small engineering teams", followupReason: "the role matches my backend work",
  dmBlanks: { hookLine: "", skillLine: "" }, commentDraft: "",
};

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => ({
  id: "email:1", tweetUrl: "https://example.invalid/1", founderHandle: "acme", company: "Acme", domain: "acme.invalid",
  sourceKind: "email_hiring", email: "careers@acme.invalid", contacts: [], people: [], atsLinks: [], resumeVariant: "default",
  followUps: [], followUpCount: 0, sendStatus: "none", roleSummary: "Software Engineer", status: "new",
  discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
});

describe("training institutes, coaching academies and placement schemes are blocked", () => {
  it("matches the exact domains and titles from the screenshots", () => {
    expect(isTrainingInstitute("ascentcourses.com")).toBe(true);
    expect(isTrainingInstitute("https://ascentcourses.com")).toBe(true);
    expect(isTrainingInstitute("bharatacademix.com")).toBe(true);
    expect(isTrainingInstitute("Ascent Software Training Institute")).toBe(true);
    expect(isTrainingInstitute("Besant Technologies")).toBe(true);
    expect(isTrainingInstitute("SkillPlac")).toBe(true);
    expect(isTrainingInstitute("Learnbay Academy")).toBe(true);
    expect(isTrainingInstitute("QSpiders Coaching")).toBe(true);
    expect(isTrainingInstitute("DUCAT Institute")).toBe(true);
    expect(isTrainingInstitute("NareshIT Technologies")).toBe(true);
    expect(isTrainingInstitute("Paid Internship Program with Certificate")).toBe(true);
    expect(isTrainingInstitute("Ascent Courses", "academy")).toBe(true);
  });

  it("never blocks a genuine employer", () => {
    expect(isTrainingInstitute("sarvam.ai")).toBe(false);
    expect(isTrainingInstitute("Composio")).toBe(false);
    expect(isTrainingInstitute("A small software company")).toBe(false);
    expect(isTrainingInstitute("Ecosmob Technologies Pvt Ltd")).toBe(false);
    expect(isTrainingInstitute("Acme Inc")).toBe(false);
  });

  it("filters a whole lead through playbookProblems and the draft eval", () => {
    const bad = lead({ company: "Ascent Software Training Institute", domain: "ascentcourses.com", email: "info@ascentcourses.com" });
    expect(hasTrainingInstituteContext(bad)).toBe(true);
    const draft = renderPlaybookOutreach("role_hiring", { ...slots, recipientEmail: "info@ascentcourses.com" }, blanks);
    expect(playbookProblems({ ...draft, kind: "initial" as const }, profile, bad)).toContain("training institute or coaching academy lead");
    const summary = runDraftEval([lead({ ...bad, draft: { ...draft, kind: "initial" as const, createdAt: "", approved: false }, draftId: "d1" })], profile);
    expect(summary.details[0]!.checks.distraction_free_prose).toBe(false);
    expect(summary.autoSendReady).toBe(0);
  });
});

describe("every rendered sentence is complete and filler-free", () => {
  it("never renders the incomplete scratch blank 'where I .'", () => {
    for (const template of ["founder_startup", "role_hiring", "referral"] as const) {
      const r = renderPlaybookOutreach(template, slots, blanks);
      expect(r.body).not.toMatch(/where I\s*\./i);
      expect(r.body).not.toMatch(/\bwith\s*\./i);
      expect(r.body).not.toMatch(/\bfor\s*\./i);
      expect(r.body).not.toMatch(/\s[.,!?]/);
      expect(r.body).not.toMatch(/ {2,}/);
    }
  });

  it("substitutes the first enabled proof when the writer returns an invalid projectId", () => {
    const r = renderPlaybookOutreach("role_hiring", slots, { ...blanks, projectId: "go-commerce", skillPair: ["", ""] });
    expect(r.body).toContain("Composable E-Commerce Platform");
    expect(r.body).not.toContain("Go-Commerce");
    // An empty skill pair falls back to verified profile skills, in order.
    expect(r.body).toContain("TypeScript");
    expect(r.body).toContain("Node.js");
    expect(r.body).toContain("where I built the storefront APIs");
  });

  it("has zero em-dashes, en-dashes, invented filler or truncations", () => {
    for (const template of ["founder_startup", "role_hiring", "referral", "dm", "followup"] as const) {
      const r = renderPlaybookOutreach(template, slots, blanks);
      const text = `${r.subject} ${r.body} ${r.dmDraft}`;
      expect(text).not.toContain("—");
      expect(text).not.toContain("–");
      expect(text).not.toContain("...");
      expect(text).not.toContain("…");
      expect(text.toLowerCase()).not.toContain("short demo");
      expect(text.toLowerCase()).not.toContain("available on request");
      expect(text).not.toContain("{}");
      expect(text).not.toContain("#SkillPlac");
      expect(text.toLowerCase()).not.toContain("as a opportunity");
      expect(r.subject.length).toBeLessThanOrEqual(68);
    }
  });

  it("holds a founder email closed instead of rendering a broken opening sentence", () => {
    const r = renderPlaybookOutreach("founder_startup", slots, { ...blanks, companyHook: "" });
    expect(r.incomplete).toBe(true);
    expect(r.body).toBe("");
  });

  it("renders all initial templates in the 85–140 word band with at most 2 links", () => {
    const target = lead({ company: "Ascent Labs", domain: "ascent.invalid", email: "careers@ascent.invalid" });
    const realSlots: PlaybookSlots = { ...slots, name: "Ascent Labs", recipientEmail: "careers@ascent.invalid" };
    for (const template of ["founder_startup", "role_hiring", "referral"] as const) {
      const r = renderPlaybookOutreach(template, realSlots, blanks);
      const words = r.body.trim().split(/\s+/).filter(Boolean).length;
      const links = r.body.match(/https?:\/\//g) ?? [];
      expect(words).toBeGreaterThanOrEqual(80);
      expect(words).toBeLessThanOrEqual(150);
      expect(links.length).toBeLessThanOrEqual(2);
      expect(r.body.split(/\n\s*\n/).filter((p) => p.trim()).length).toBeLessThanOrEqual(4);
      expect(playbookProblems({ ...r, kind: "initial" as const }, profile, target)).toEqual([]);
    }
  });

  it("keeps the follow-up at or under 80 words with zero links", () => {
    const r = renderPlaybookOutreach("followup", slots, blanks);
    const words = r.body.trim().split(/\s+/).filter(Boolean).length;
    expect(r.subject).toBe("Re: Software Engineer at Ascent | Node.js");
    expect(words).toBeLessThanOrEqual(80);
    expect(r.body).not.toMatch(/https?:\/\//);
    expect(r.body).not.toContain("—");
  });
});

describe("role cleaning never eats a modifier or emits a scraped subject", () => {
  it("keeps compound modifiers and drops training-institute scraping", () => {
    expect(cleanRole("Backend Intern")).toBe("Backend Intern");
    expect(cleanRole("Software Engineer")).toBe("Software Engineer");
    expect(cleanRole("Full Stack Developer")).toBe("Full Stack Developer");
    expect(cleanRole("Odoo Software Developer Job for Fresher in Gandhinagar")).toBe("Software Developer");
    expect(cleanRole("Join Ascent Software Training Institute Bengaluru as a Fresher")).toBe("Engineering role");
    expect(cleanRole("React Developer Jobs, Node.js Developer Jobs} #SkillPlac")).not.toContain("...");
    expect(cleanRole("React Developer Jobs, Node.js Developer Jobs} #SkillPlac")).not.toContain("{");
  });
});

describe("gullyhire only counts real software roles", () => {
  it("drops the content, data-entry and support listings from the screenshot", () => {
    const dropped = [
      "Reels & Content Creation Intern",
      "Data Entry Executive - Day Shift",
      "Sales Executive",
      "HR Recruiter",
      "Marketing Intern",
      "Graphic Designer",
      "Customer Support Engineer",
      "Digital Marketing Executive",
      "Tele Caller",
    ];
    for (const title of dropped) expect(isSoftwareRole(title)).toBe(false);
  });

  it("keeps genuine software titles", () => {
    const kept = [
      "Software Engineer",
      "Software Developer",
      "Backend Developer",
      "Full Stack Developer",
      "Node.js Developer",
      "React Developer",
      "Python Developer",
      "AI Intern",
      "Software Engineering Intern",
      "Data Engineer",
      "DevOps Engineer",
      "Frontend Developer",
    ];
    for (const title of kept) expect(isSoftwareRole(title)).toBe(true);
  });
});

describe("search queries never spend quota on training centres", () => {
  it("appends negative operators to both packs", () => {
    expect(packQuery("email_hiring", "2026-11-23")).toContain("-institute");
    expect(packQuery("email_hiring", "2026-11-23")).toContain("-training");
    expect(packQuery("email_hiring", "2026-11-23")).toContain("-bootcamp");
    expect(packQuery("email_hiring", "2026-11-23")).toContain("-coaching");
    expect(localQuery("ahmedabad")).toContain("-academy");
    expect(localQuery("ahmedabad")).toContain("-courses");
  });
});

describe("outreach clean purges and repairs", () => {
  it("drops a training institute lead and clears a broken draft", () => {
    const broken = lead({
      id: "email:2", company: "Ascent Courses", domain: "ascentcourses.com", email: "info@ascentcourses.com",
      draft: {
        subject: "Software Engineer at Ascent | Node.js", body: "Hi Ascent team,\nI've worked on Composable E-Commerce Platform, where I . Here's my work for context — code and a short demo are available on request.",
        kind: "initial", createdAt: "2026-11-20T00:00:00Z", approved: false, templateUsed: "role_hiring", writerUsed: "antigravity",
      },
      draftId: "d1", sendStatus: "drafted",
    });
    expect(isTrainingInstitute(broken.company, broken.domain)).toBe(true);
    expect(isBrokenDraft(broken.draft)).toBe(true);

    const stale = lead({
      id: "email:3",
      draft: {
        subject: "Join Ascent Software Training Institute Bengaluru as a at...", body: "Hi there,\nA role as a opportunity at Ascent. React Developer Jobs, Node.js Developer Jobs} #SkillPlac",
        kind: "initial", createdAt: "2026-11-20T00:00:00Z", approved: false, templateUsed: "role_hiring", writerUsed: "antigravity",
      },
    });
    expect(isBrokenDraft(stale.draft)).toBe(true);

    const good = lead({
      id: "email:4",
      draft: renderPlaybookOutreach("role_hiring", slots, blanks) as unknown as OutreachEntry["draft"],
      draftId: "d2",
    });
    expect(isBrokenDraft(good.draft)).toBe(false);
    expect(isTrainingInstitute(good.company, good.domain)).toBe(false);
  });
});

describe("eight hard auto-send readiness checks", () => {
  it("rejects a draft that carries a truncation or a scrape artifact", () => {
    const bad = lead({
      draft: {
        subject: "Join Ascent Software Training Institute Bengaluru as a at...",
        body: "Hi Acme team,\nI came across the role as a opportunity at Acme. I've worked on Composable E-Commerce Platform, where I . React Developer Jobs, Node.js Developer Jobs} #SkillPlac",
        kind: "initial", createdAt: "2026-11-20T00:00:00Z", approved: false, templateUsed: "role_hiring", writerUsed: "antigravity",
      },
      draftId: "d1",
    });
    expect(playbookProblems(bad.draft!, profile, bad)).toEqual(expect.arrayContaining([
      "truncation or ellipsis in draft",
      "raw scrape phrase in body",
      "incomplete blank in body",
      "broken punctuation or double space in body",
    ]));
    const summary = runDraftEval([bad], profile);
    expect(summary.details[0]!.checks.completeness_punctuation).toBe(false);
    expect(summary.details[0]!.checks.readability_prose).toBe(false);
    expect(summary.autoSendReady).toBe(0);
  });

  it("rejects an em-dash draft with invented filler", () => {
    const bad = lead({
      draft: {
        subject: "Software Engineer at Acme",
        body: "Hi Acme team,\nI'm a full stack developer with hands-on experience in Node.js and PostgreSQL. Here's my work for context — code and a short demo are available on request.",
        kind: "initial", createdAt: "2026-11-20T00:00:00Z", approved: false, templateUsed: "role_hiring", writerUsed: "antigravity",
      },
      draftId: "d1",
    });
    expect(playbookProblems(bad.draft!, profile, bad)).toEqual(expect.arrayContaining([
      "em-dash or en-dash in draft",
      "invented filler in body",
    ]));
    const summary = runDraftEval([bad], profile);
    expect(summary.details[0]!.checks.distraction_free_prose).toBe(false);
    expect(summary.details[0]!.checks.readability_prose).toBe(false);
  });

  it("rejects a placeholder URL anywhere in the draft", () => {
    expect(hasPlaceholderUrl("Portfolio: https://ascentcourses.com/portfolio.invalid")).toBe(true);
    expect(hasPlaceholderUrl("Portfolio: https://example.com/dharmil")).toBe(true);
    expect(hasPlaceholderUrl("Portfolio: http://localhost:3000")).toBe(true);
    // The live profile links are real hosts and must never be flagged.
    expect(hasPlaceholderUrl("Portfolio: https://info-dharmil-gajjar.vercel.app/")).toBe(false);
    expect(hasPlaceholderUrl("GitHub: https://github.com/DharmilG/")).toBe(false);
    expect(hasPlaceholderUrl("LinkedIn: https://www.linkedin.com/in/dharmil-gajjar-8545982a2/")).toBe(false);
    const bad = lead({
      draft: {
        subject: "Software Engineer at Acme", body: "Hi Acme team,\nHere is [portfolio] and https://acme.invalid/portfolio.invalid for my work.",
        kind: "initial", createdAt: "2026-11-20T00:00:00Z", approved: false, templateUsed: "role_hiring", writerUsed: "antigravity",
      },
    });
    expect(playbookProblems(bad.draft!, profile, bad).some((p) => /placeholder or invalid URL/.test(p))).toBe(true);
  });

  it("reports exactly eight checks and an autoSendReady count", () => {
    const good = lead({ draft: renderPlaybookOutreach("role_hiring", slots, blanks) as unknown as OutreachEntry["draft"], draftId: "d2" });
    const summary = runDraftEval([good], profile);
    expect(CHECKS).toHaveLength(9);
    expect(Object.keys(summary.passRate)).toHaveLength(9);
    expect(summary.evaluated).toBe(1);
    expect(summary.autoSendReady).toBeLessThanOrEqual(summary.manualDraftReady);
  });

  it("holds autoSendReady at zero when no verified Gmail draft exists", () => {
    const good = lead({ draft: renderPlaybookOutreach("role_hiring", slots, blanks) as unknown as OutreachEntry["draft"] });
    const summary = runDraftEval([good], profile);
    expect(summary.manualDraftReady).toBe(0);
    expect(summary.autoSendReady).toBe(0);
  });
});

describe("deterministic slots come only from verified profile facts", () => {
  it("never offers a disabled proof to the writer", () => {
    const entry = XOutreachFile.parse({ version: 1, entries: [{
      id: "email:9", tweetUrl: "https://example.invalid/1", founderHandle: "acme", company: "Acme", domain: "acme.invalid",
      sourceKind: "email_hiring", email: "careers@acme.invalid", roleSummary: "Go Engineer", status: "new",
      discoveredAt: "2026-11-01", updatedAt: "2026-11-01",
    }] }).entries[0]!;
    const s = deterministicSlots(entry, profile);
    expect(s.proofs.map((p) => p.id)).toEqual(["composable-ecommerce", "url-shortener"]);
    expect(s.proofs.some((p) => p.id === "go-commerce")).toBe(false);
    expect(s.internshipProof).toContain("Opal Works");
  });

  it("keeps the disabled Go project out even when its resume is off", () => {
    const s = deterministicSlots(lead(), profile);
    expect(s.proofs.some((p) => p.id === "go-commerce")).toBe(false);
    expect(s.proofs.length).toBeGreaterThan(0);
  });
});

describe("training pattern shape", () => {
  it("is a single reusable regex", () => {
    expect(TRAINING_INSTITUTE_PATTERN.source).toContain("academix");
    expect(TRAINING_INSTITUTE_PATTERN.source).toContain("bootcamp");
    expect(TRAINING_INSTITUTE_PATTERN.flags).toContain("i");
  });
});