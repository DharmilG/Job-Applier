/**
 * Milestone 26: dynamic public-stack detection with a TypeScript default, stack-to-project
 * alignment, acronym-safe casing, natural role-less phrasing and the 9-check readiness eval.
 * All offline and sanitized.
 */
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config.js";
import { loadProfile } from "../src/profile/schema.js";
import { cleanCompanyName, cleanRole, deterministicSlots, renderPlaybookOutreach, hasNamedRole, type PlaybookSlots } from "../src/outreach/playbook.js";
import { detectStackFromText, githubLanguagesFromData, pickDynamicStackAndProject, canonicalLanguage } from "../src/outreach/techStack.js";
import { playbookProblems, stackAndCasingProblems } from "../src/outreach/playbookEval.js";
import { runDraftEval, CHECKS } from "../src/analytics/draftEvalSuite.js";
import { isBrokenDraft } from "../src/outreach/clean.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";

loadEnv();
const profile = loadProfile();

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => XOutreachFile.parse({ version: 1, entries: [{
  id: "domain:acme.invalid", tweetUrl: "https://acme.invalid/jobs", founderHandle: "acme", company: "Acme",
  domain: "acme.invalid", sourceKind: "email_hiring", email: "careers@acme.invalid", roleSummary: "Software Engineer",
  status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
}] }).entries[0]!;

const slotsFor = (entry: OutreachEntry): PlaybookSlots => deterministicSlots(entry, profile);

const blanks = (over: Record<string, unknown> = {}) => ({
  companyName: "Acme", roleTitle: "Software Engineer", projectId: "composable-ecommerce",
  skillPair: ["TypeScript", "Node.js"] as [string, string],
  companyHook: "a practical developer platform for small engineering teams", followupReason: "the role matches my backend work",
  dmBlanks: { hookLine: "", skillLine: "" }, commentDraft: "", ...over,
});

describe("acronym-safe company name normalization", () => {
  it("keeps every standard tech acronym uppercase", () => {
    expect(cleanCompanyName("sarvam.ai")).toBe("Sarvam AI");
    expect(cleanCompanyName("sarvam ai")).toBe("Sarvam AI");
    expect(cleanCompanyName("composio")).toBe("Composio");
    expect(cleanCompanyName("mlops.io")).toBe("MLOps IO");
    expect(cleanCompanyName("saas labs")).toBe("SaaS Labs");
    expect(cleanCompanyName("api first")).toBe("API First");
    expect(cleanCompanyName("deeplearning.ai")).toBe("Deeplearning AI");
  });

  it("never renders Sarvam Ai anywhere in a draft", () => {
    const entry = lead({ company: "sarvam ai", domain: "sarvam.ai", roleSummary: "AI Intern" });
    const rendered = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    expect(`${rendered.subject} ${rendered.body}`).not.toMatch(/\bAi\b/);
    expect(`${rendered.subject} ${rendered.body}`).toContain("Sarvam AI");
  });
});

describe("dynamic public stack detection", () => {
  it("reads a company stack from the target text", () => {
    expect(detectStackFromText("Odoo developer")).toContain("Odoo");
    expect(detectStackFromText("Senior Python engineer with FastAPI")).toContain("Python");
    expect(detectStackFromText("Full stack TypeScript React developer")).toContain("TypeScript");
    expect(detectStackFromText("Node.js backend services")).toContain("Node.js");
  });

  it("counts public GitHub org repo languages, most common first", () => {
    const langs = githubLanguagesFromData([
      { name: "a", language: "Python" }, { name: "b", language: "Python" },
      { name: "c", language: "JavaScript" }, { name: "d", language: "TypeScript" },
      { name: "e", language: null },
    ]);
    expect(langs[0]).toBe("Python");
    expect(langs).toContain("JavaScript");
    expect(langs).toContain("TypeScript");
  });

  it("maps GitHub's language spelling onto the canonical name", () => {
    expect(canonicalLanguage("Python")).toBe("Python");
    expect(canonicalLanguage("JavaScript")).toBe("JavaScript");
    expect(canonicalLanguage("Go")).toBe("Go");
    expect(canonicalLanguage("Nope")).toBeNull();
  });

  it("defaults to TypeScript with the composable-ecommerce proof for an unknown company", () => {
    const choice = pickDynamicStackAndProject(lead(), profile);
    expect(choice.primaryLanguage).toBe("TypeScript");
    expect(choice.skillPair[0]).toBe("TypeScript");
    expect(choice.projectId).toBe("composable-ecommerce");
    expect(choice.proof?.stack).toContain("TypeScript");
  });

  it("also defaults to TypeScript for a known web/TypeScript company", () => {
    const choice = pickDynamicStackAndProject(lead({ techStack: ["TypeScript", "JavaScript", "React"] }), profile);
    expect(choice.primaryLanguage).toBe("TypeScript");
    expect(choice.skillPair[0]).toBe("TypeScript");
    expect(choice.projectId).toBe("composable-ecommerce");
  });

  it("switches to Python and the ML proof for a Python AI company", () => {
    const choice = pickDynamicStackAndProject(lead({ techStack: ["Python", "TypeScript"], roleSummary: "AI Intern" }), profile);
    expect(choice.primaryLanguage).toBe("Python");
    expect(choice.skillPair[0]).toBe("Python");
    expect(choice.projectId).toBe("stock-direction-predictor");
    expect(choice.proof?.stack).toContain("Python");
  });

  it("gives Odoo Python with JavaScript alongside", () => {
    const choice = pickDynamicStackAndProject(lead({ techStack: ["Python", "JavaScript"], roleSummary: "Odoo Developer" }), profile);
    expect(choice.primaryLanguage).toBe("Python");
    expect(choice.skillPair).toContain("JavaScript");
    expect(choice.projectId).toBe("stock-direction-predictor");
  });

  it("never contradicts the emphasised language with the chosen project", () => {
    // Python-first always pairs with the Python proof, whatever the role wording, so sentence 1's
    // language and sentence 2's project can never disagree.
    for (const role of ["Python backend engineer", "AI Intern", "Odoo Developer", "Machine Learning Engineer"]) {
      const choice = pickDynamicStackAndProject(lead({ techStack: ["Python", "TypeScript"], roleSummary: role }), profile);
      expect(choice.primaryLanguage).toBe("Python");
      expect(choice.skillPair[0]).toBe("Python");
      expect(choice.projectId).toBe("stock-direction-predictor");
      expect(choice.proof?.stack).toContain("Python");
    }
  });

  it("never offers the disabled Go project", () => {
    for (const entry of [
      lead(),
      lead({ techStack: ["Python"] }),
      lead({ techStack: ["Go"] }),
      lead({ roleSummary: "Go developer" }),
    ]) {
      expect(pickDynamicStackAndProject(entry, profile).projectId).not.toBe("go-commerce");
      expect(pickDynamicStackAndProject(entry, profile).proof?.id).not.toBe("go-commerce");
    }
  });

  it("writes the detected stack onto deterministic slots", () => {
    const entry = lead({ techStack: ["Python", "TypeScript"], roleSummary: "AI Intern" });
    expect(slotsFor(entry).stackPhrase).toBe("your work with Python and TypeScript");
    expect(slotsFor(lead({ roleSummary: "Backend engineer" })).stackPhrase).toBe("");
  });
});

describe("role-less phrasing never reads as a placeholder", () => {
  it("marks a lead with no specific posting", () => {
    expect(hasNamedRole(lead({ roleSummary: "Software Engineer" }))).toBe(true);
    expect(hasNamedRole(lead({ roleSummary: "" }))).toBe(false);
    expect(hasNamedRole(lead({ roleSummary: "Technologies is AI ML Engineers" }))).toBe(false);
    expect(cleanRole("Technologies is AI ML Engineers")).toBe("Engineering role");
  });

  it("renders natural exploratory phrasing for a referral with no posting", () => {
    const entry = lead({ company: "Acme", roleSummary: "", sourceKind: "manual_domain", email: "vinayak@acme.invalid" });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    expect(r.subject).toBe("Quick question about engineering at Acme");
    expect(r.body).toContain("I noticed you work on the engineering team at Acme");
    expect(r.body).toContain("If your team is hiring interns or new grad engineers");
    expect(r.body).not.toContain("engineering role");
    expect(`${r.subject} ${r.body}`).not.toContain("the engineering role opening");
    const words = r.body.trim().split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(85);
    expect(words).toBeLessThanOrEqual(135);
    expect(playbookProblems({ ...r, kind: "initial" }, profile, entry)).toEqual([]);
  });

  it("keeps the named-role referral wording when a posting exists", () => {
    const entry = lead({ roleSummary: "Backend Engineer" });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    expect(r.subject).toBe("Quick question about Backend Engineer at Acme");
    expect(r.body).toContain("I came across the Backend Engineer opening at Acme");
  });

  it("closes the sentence cleanly when no verified hook exists", () => {
    const entry = lead({ company: "Acme", roleSummary: "", sourceKind: "manual_domain", email: "vinayak@acme.invalid", techStack: ["Python", "TypeScript"] });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks({ companyHook: "" }));
    expect(r.body).toContain("I noticed you work on the engineering team at Acme.");
    expect(r.body).not.toContain("your work on");
    expect(r.body).not.toContain("stackPhrase");
    expect(r.body).not.toMatch(/\s(and|,)\s*\./);
  });
});

describe("crisp internship proof", () => {
  it("is one clean sentence naming the employer and the dates", () => {
    expect(profile.internshipProof).toBe("Most recently, I interned as a backend engineer at Opal Works (through Nov 2026), building and maintaining production web services.");
    const entry = lead();
    const r = renderPlaybookOutreach("role_hiring", slotsFor(entry), blanks());
    expect(r.body).toContain(profile.internshipProof);
    const words = r.body.trim().split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(80);
  });
});

describe("nine hard auto-send readiness checks", () => {
  it("rejects a mangled acronym in the subject or body", () => {
    const problems = stackAndCasingProblems(
      { subject: "Quick question about engineering role at Sarvam Ai", body: "Hi there,\nA role at Sarvam Ai.", kind: "initial", selectedProject: "" },
      profile,
    );
    expect(problems.some((p) => /mangled acronym: Ai/.test(p))).toBe(true);
    expect(problems.some((p) => /placeholder role phrase/.test(p))).toBe(true);
  });

  it("rejects a placeholder role phrase", () => {
    for (const phrase of ["the engineering role opening", "about engineering role at", "the engineering role opportunity"]) {
      const problems = stackAndCasingProblems(
        { subject: "Quick question", body: `Hi there,\nI came across ${phrase} at Acme.`, kind: "initial", selectedProject: "" },
        profile,
      );
      expect(problems).toContain(`placeholder role phrase: ${phrase}`);
    }
  });

  it("rejects a skill pair that contradicts the detected stack", () => {
    const entry = lead({ techStack: ["TypeScript", "JavaScript", "React"] });
    const problems = stackAndCasingProblems(
      { subject: "Backend Engineer at Acme", body: "Hi there,\nExperience in Go.", kind: "initial", selectedProject: "" },
      profile, entry, { skillPair: ["Go", "TypeScript"], projectId: "go-commerce" },
    );
    expect(problems.some((p) => /not in the detected stack/.test(p))).toBe(true);
  });

  it("makes a Python-first company lead with Python", () => {
    const entry = lead({ techStack: ["Python", "JavaScript"] });
    const problems = stackAndCasingProblems(
      { subject: "Backend Engineer at Acme", body: "Hi there,\nExperience in Go.", kind: "initial", selectedProject: "" },
      profile, entry, { skillPair: ["Go", "TypeScript"], projectId: "go-commerce" },
    );
    expect(problems.some((p) => /must lead with Python/.test(p))).toBe(true);
  });

  it("defaults to TypeScript when the stack is unknown", () => {
    const problems = stackAndCasingProblems(
      { subject: "Backend Engineer at Acme", body: "Hi there,\nExperience in Go.", kind: "initial", selectedProject: "" },
      profile, lead(), { skillPair: ["Go", "TypeScript"], projectId: "go-commerce" },
    );
    expect(problems.some((p) => /must default to TypeScript/.test(p))).toBe(true);
  });

  it("accepts a coherent TypeScript pair with the matching project", () => {
    const problems = stackAndCasingProblems(
      { subject: "Backend Engineer at Acme", body: "Hi there,\nExperience in TypeScript.", kind: "initial", selectedProject: "Composable E-Commerce Platform" },
      profile, lead(), { skillPair: ["TypeScript", "Node.js"], projectId: "composable-ecommerce" },
    );
    expect(problems).toEqual([]);
  });

  it("rejects a project that contradicts the emphasised language", () => {
    const problems = stackAndCasingProblems(
      { subject: "AI Intern at Sarvam AI", body: "Hi there,\nExperience in Python.", kind: "initial", selectedProject: "Composable E-Commerce Platform" },
      profile, lead({ techStack: ["Python"] }), { skillPair: ["Python", "TypeScript"], projectId: "composable-ecommerce" },
    );
    expect(problems.some((p) => /does not match the emphasised language/.test(p))).toBe(true);
  });

  it("surfaces nine checks and an autoSendReady count", () => {
    const entry = lead({ techStack: [], roleSummary: "Software Engineer" });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    const summary = runDraftEval([lead({ ...entry, draft: { ...r, kind: "initial", createdAt: "", approved: false }, draftId: "d1" })], profile);
    expect(CHECKS).toHaveLength(9);
    expect(Object.keys(summary.passRate)).toHaveLength(9);
    expect(summary.details[0]!.checks.stack_and_casing_coherence).toBe(true);
    expect(summary.autoSendReady).toBe(0);
  });
});

describe("scoped stale draft cleanup", () => {
  it("only discards a draft the record itself names", async () => {
    const { discardRecordedDraft } = await import("../src/outreach/delivery.js");
    const deleted: string[] = [];
    const compose = {
      createDraft: async () => ({ id: "d", messageId: "m" }),
      sendMessage: async () => ({ id: "m", threadId: "t" }),
      deleteDraft: async (id: string) => { deleted.push(id); },
    };
    expect(await discardRecordedDraft("r123456", { compose })).toBe(true);
    expect(await discardRecordedDraft("", { compose })).toBe(false);
    expect(await discardRecordedDraft("not a real id!", { compose })).toBe(false);
    // An unrelated draft is never named, so it is never touched.
    expect(deleted).toEqual(["r123456"]);
    expect(await discardRecordedDraft("unrelated-user-draft", { compose: null })).toBe(false);
  });

  it("clears a broken draft's record along with its id", () => {
    const broken = lead({ draftId: "r123456", draft: {
      subject: "Hi there, I came across the role as a opportunity at Acme. React Developer Jobs, Node.js Developer Jobs} #SkillPlac",
      body: "Hi there,\nI've worked on Composable E-Commerce Platform, where I . Here's my work for context — code and a short demo are available on request.",
      kind: "initial", createdAt: "", approved: false,
    } });
    expect(isBrokenDraft(broken.draft)).toBe(true);
  });
});