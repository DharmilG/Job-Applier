/** Playbook templates, deterministic gates, and consistent-denominator conversion metrics. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileSchema } from "../src/profile/schema.js";
import { pickOutreachTemplate, renderPlaybookOutreach, deterministicSlots, verifiedProjectNames, PlaybookBlanksSchema, greetingFor, cleanRole, cleanCompanyName, type PlaybookBlanks, type PlaybookSlots } from "../src/outreach/playbook.js";
import { playbookProblems } from "../src/outreach/playbookEval.js";
import { outreachQuality } from "../src/run/analytics.js";
import { draftPlaybook } from "../src/outreach/playbookDraft.js";
import { evalOutreachDraft } from "../src/outreach/evalDraft.js";
import { JevClient } from "../src/jev/client.js";
import type { OutreachEntry } from "../src/sources/xSchema.js";

const profile = ProfileSchema.parse(JSON.parse(readFileSync(new URL("../data/profile.example.json", import.meta.url), "utf8")));
const project = verifiedProjectNames(profile)[0] ?? "Composable E-Commerce Platform";
const skill = (profile.skills?.languages ?? [])[0] ?? "TypeScript";
const entry = (over: Partial<OutreachEntry> = {}): OutreachEntry => ({
  id: "e1", tweetUrl: "https://example.invalid/1", founderHandle: "example", company: "Example Labs", domain: "example.invalid",
  sourceKind: "funded_radar", contacts: [], people: [], atsLinks: [], resumeVariant: "default", followUps: [], followUpCount: 0,
  sendStatus: "none", roleSummary: "Backend intern", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
});
const blanks = (over: Partial<PlaybookBlanks> = {}): PlaybookBlanks => PlaybookBlanksSchema.parse({
  productObservation: `I read that ${entry().company} is building a practical developer product that removes a repeated workflow problem for small engineering teams, which is exactly the kind of tooling I enjoy studying and using every day.`,
  selectedProjectName: project,
  relevanceLine: `Your work lines up with the backend and API experience I have built around ${skill}, node services, react interfaces and postgres storage, and I would love to apply that to a real product team where details matter and the feedback loop is short.`,
  followupReason: "I am still interested because the role combines production backend work with a small team, which is where I do my best work and want to grow next year.",
  dmBlanks: { hookLine: "Hi, I saw your hiring post and the product looks genuinely useful.", skillLine: "I build Node.js and React services and would love to share my portfolio." },
  commentDraft: "This looks like a useful product. I build backend APIs and would be glad to share my portfolio if helpful.",
  ...over,
});
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe("playbook template selection", () => {
  it("chooses founder, role, referral, DM and follow-up templates", () => {
    expect(pickOutreachTemplate(entry())).toBe("founder_startup");
    expect(pickOutreachTemplate(entry({ sourceKind: "email_hiring" }))).toBe("role_hiring");
    expect(pickOutreachTemplate(entry({ sourceKind: "x" }), { email: "x@y.invalid", roleKind: "engineering", sourceUrl: "https://x" , foundAt: "x" })).toBe("referral");
    expect(pickOutreachTemplate(entry({ sourceKind: "x" }), { email: "x@y.invalid", roleKind: "hr", sourceUrl: "https://x", foundAt: "x" })).toBe("role_hiring");
    expect(pickOutreachTemplate(entry({ draft: { subject: "Hi", body: "old", kind: "followup", approved: false, createdAt: "x" } }))).toBe("followup");
  });
});

describe("deterministic rendering", () => {
  const slots = deterministicSlots(entry(), profile);
  it("renders templates 1, 2, 3, 5 and 6 with the expected subjects", () => {
    const founder = renderPlaybookOutreach("founder_startup", slots, blanks());
    const role = renderPlaybookOutreach("role_hiring", slots, blanks());
    const referral = renderPlaybookOutreach("referral", slots, blanks());
    const dm = renderPlaybookOutreach("dm", slots, blanks());
    const follow = renderPlaybookOutreach("followup", slots, blanks());
    expect(founder.subject).toContain("Interested in building with");
    expect(role.subject).toContain("Backend intern at Example Labs");
    expect(referral.subject).toContain("Quick question about");
    expect(dm.body).toBe("");
    expect(dm.dmDraft).toMatch(/Portfolio:/i);
    expect(follow.subject).toContain("Re:");
    for (const r of [founder, role, referral]) {
      expect(words(r.body)).toBeGreaterThanOrEqual(80);
      expect(words(r.body)).toBeLessThanOrEqual(150);
      expect((r.body.match(/https?:\/\//g) ?? []).length).toBeLessThanOrEqual(2);
    }
    expect(founder.body).toContain(slots.githubUrl);
    expect(role.body).toContain(slots.linkedinUrl);
    expect(referral.body).toContain(slots.portfolioUrl);
    expect(referral.body).not.toContain(slots.githubUrl);
    expect((follow.body.match(/https?:\/\//g) ?? []).length).toBe(0);
    expect(words(follow.body)).toBeLessThanOrEqual(80);
  });
});

describe("playbook truth gates", () => {
  const slots = deterministicSlots(entry(), profile);
  const good = renderPlaybookOutreach("founder_startup", slots, blanks());

  it("accepts a clean rendered draft with a verified project", () => {
    const problems = playbookProblems({ subject: good.subject, body: good.body, kind: "initial", selectedProject: project }, profile, entry());
    expect(problems).toEqual([]);
  });

  it("accepts company and recipient names that come from the target record", () => {
    const targeted = entry({
      company: "Vinayak Labs", founderHandle: "vinayak", domain: "vinayak.invalid",
      contacts: [{ email: "v@vinayak.invalid", roleKind: "founder", sourceUrl: "https://vinayak.invalid", foundAt: "x", name: "Vinayak Rao" }],
    });
    const rendered = renderPlaybookOutreach("founder_startup", deterministicSlots(targeted, profile), blanks());
    const body = rendered.body.replace(/Vinayak Labs/g, "Vinayak Labs").replace(/Vinayak/g, "Vinayak");
    const problems = playbookProblems({ subject: rendered.subject, body, kind: "initial", selectedProject: project }, profile, targeted);
    expect(problems.join(" ")).not.toMatch(/unverified claim:.*Vinayak/);
  });

  it("rejects an unverified project", () => {
    const problems = playbookProblems({ subject: good.subject, body: good.body, kind: "initial", selectedProject: "Made Up Systems" }, profile, entry());
    expect(problems.join(" ")).toMatch(/not in the profile/);
  });

  it("rejects banned cringe phrases", () => {
    for (const phrase of ["Hello Sir", "Respected Ma'am", "esteemed organization", "kindly let me know", "passionate developer"]) {
      const problems = playbookProblems({ subject: good.subject, body: `${phrase}. ${good.body}`, kind: "initial", selectedProject: project }, profile);
      expect(problems.join(" ")).toMatch(/banned phrase/);
    }
  });

  it("enforces the word caps and paragraph and link counts", () => {
    const short = playbookProblems({ subject: "s", body: "too short", kind: "initial" }, profile);
    expect(short.join(" ")).toMatch(/minimum/);
    const long = playbookProblems({ subject: "s", body: Array.from({ length: 160 }, () => "word").join(" "), kind: "initial" }, profile);
    expect(long.join(" ")).toMatch(/150-word/);
    const follow = playbookProblems({ subject: "s", body: Array.from({ length: 95 }, () => "word").join(" "), kind: "followup" }, profile);
    expect(follow.join(" ")).toMatch(/80-word/);
    const links = playbookProblems({ subject: "s", body: `${good.body}\n\nhttps://a.invalid https://b.invalid https://c.invalid`, kind: "initial" }, profile);
    expect(links.join(" ")).toMatch(/2-link cap/);
  });
});

describe("exact templates and clean formatting", () => {
  const slots: PlaybookSlots = {
    ...deterministicSlots(entry(), profile), name: "odoo", contactName: "hapt-odoo",
    role: "Odoo Software Developer Job for Fresher in Gandhinagar",
    portfolioUrl: "https://portfolio.invalid", githubUrl: "https://github.invalid", linkedinUrl: "https://linkedin.invalid",
  };
  const b = blanks();
  const goodBody = renderPlaybookOutreach("founder_startup", slots, b).body;

  it("cleans company and role and rejects username greetings", () => {
    expect(cleanCompanyName("odoo")).toBe("Odoo");
    expect(cleanRole("Odoo Software Developer Job for Fresher in Gandhinagar")).toBe("Software Developer");
    expect(greetingFor("hapt-odoo", "odoo")).toBe("Hi Odoo team,");
    expect(greetingFor("Aarav", "odoo")).toBe("Hi Aarav,");
  });

  it("renders templates 1, 2, 3, 5 and 6 with bounded subjects and links", () => {
    const founder = renderPlaybookOutreach("founder_startup", slots, b);
    const role = renderPlaybookOutreach("role_hiring", slots, b);
    const referral = renderPlaybookOutreach("referral", slots, b);
    const dm = renderPlaybookOutreach("dm", slots, b);
    const follow = renderPlaybookOutreach("followup", { ...slots, originalSubject: "Original" }, b);
    expect(founder.subject).toBe("Interested in building with Odoo");
    expect(role.subject).toContain("Software Developer at Odoo");
    expect(referral.subject).toContain("Quick question about");
    expect(follow.subject).toBe("Re: Original");
    expect(dm.dmDraft).toContain("Portfolio:");
    for (const r of [founder, role, referral]) {
      expect(r.subject.length).toBeLessThanOrEqual(68);
      expect((r.body.match(/https?:\/\//g) ?? []).length).toBeLessThanOrEqual(2);
      expect(greetingFor(slots.contactName, slots.name)).toBe("Hi Odoo team,");
    }
  });

  it("rejects Wikipedia openers and repeated project sentences", () => {
    const bad = { subject: "s", body: `Odoo provides a suite of business apps.`, kind: "initial" as const };
    const problems = playbookProblems({ ...bad, selectedProject: project }, profile, entry());
    expect(problems.join(" ")).toMatch(/definition opener/);
    const repeated = playbookProblems({ subject: "s", body: `${goodBody} I built ${project} again with ${project}.`, kind: "initial" as const, selectedProject: project }, profile);
    expect(repeated.join(" ")).toMatch(/repeated/);
  });
});

describe("auto-research and calibrated local Kev-4B gates", () => {
  const originalProvider = process.env.JEV_PROVIDER;
  afterEach(() => {
    if (originalProvider === undefined) delete process.env.JEV_PROVIDER;
    else process.env.JEV_PROVIDER = originalProvider;
  });

  it("researches a domain before drafting when the brief is missing", async () => {
    process.env.JEV_PROVIDER = "openrouter";
    const research = vi.fn(async () => ({ companySummary: "Acme builds APIs", productNotes: "A developer platform", stackHints: "node", hiringNotes: "", sources: [], fetchedAt: "x" }));
    const result = await draftPlaybook(entry({ domain: "acme.invalid", researchBrief: undefined }), profile, {
      research, skipResearch: false,
      deps: { exec: async () => '```json\n{"productObservation":"Acme builds a developer API.","selectedProjectName":"' + project + '","relevanceLine":"My Node work fits.","dmBlanks":{"hookLine":"Hi","skillLine":"I build APIs"},"commentDraft":"Useful product."}\n```' },
    });
    expect(research).toHaveBeenCalledWith("acme.invalid");
    expect(result.ok).toBe(true);
  });

  it("holds a lead with no brief, funding, or post snippet", async () => {
    const result = await draftPlaybook(entry({ domain: "acme.invalid", researchBrief: undefined, roleSummary: "", dmMethod: "", replySnippet: "" }), profile, { skipResearch: true });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(/no verified company context/);
  });

  it("passes the real 0.539 / 0.678 / 0.204 / 0.843 draft locally and holds spam", async () => {
    process.env.JEV_PROVIDER = "local";
    const dir = mkdtempSync(path.join(tmpdir(), "jev-kev-eval-"));
    const resume = path.join(dir, "resume.pdf");
    writeFileSync(resume, "%PDF-1.4 test");
    const withResume = { ...profile, resume: { ...profile.resume, path: resume } };
    const good = renderPlaybookOutreach("founder_startup", deterministicSlots(entry(), withResume), blanks());
    const draft = { subject: good.subject, body: good.body, kind: "initial" as const, createdAt: "x", approved: false, selectedProject: project };
    const fake = (scores: Record<string, number>) => ({ decide: async () => Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, { type: "noul", noul: v }])) }) as unknown as JevClient;
    const real = await evalOutreachDraft({ ...entry(), draft }, withResume, fake({
      is_personalized_to_company: 0.5390477572140393, matches_candidate_stack: 0.6779063085623712,
      sounds_like_spam_or_template: 0.20418553970754372, professional_and_concise: 0.8425150735242122,
    }));
    expect(real.reasons).toEqual([]);
    expect(real.passed).toBe(true);
    const spam = await evalOutreachDraft({ ...entry(), draft }, withResume, fake({
      is_personalized_to_company: 0.2, matches_candidate_stack: 0.9, sounds_like_spam_or_template: 0.5, professional_and_concise: 0.9,
    }));
    expect(spam.passed).toBe(false);
    expect(spam.reasons.join(" ")).toMatch(/personalized|spam/);
  });
});

describe("conversion metrics use one delivered denominator", () => {
  const delivered = (over: Partial<OutreachEntry>): OutreachEntry => entry({
    ...over,
    followUps: [{ sentAt: "2026-11-01T00:00:00Z", subject: "s", deliveryTier: "tier3_send" }],
    draft: { subject: "s", body: "b", kind: "initial", approved: false, createdAt: "x", templateUsed: over.draft?.templateUsed ?? "founder_startup" },
  });
  const quality = outreachQuality([
    delivered({ status: "replied", replyKind: "interested", draft: { subject: "s", body: "b", kind: "initial", approved: false, createdAt: "x", templateUsed: "founder_startup" } }),
    delivered({ status: "interview", replyKind: "interview", sourceKind: "email_hiring", draft: { subject: "s", body: "b", kind: "initial", approved: false, createdAt: "x", templateUsed: "role_hiring" } }),
    delivered({ status: "new", sourceKind: "email_hiring", draft: { subject: "s", body: "b", kind: "initial", approved: false, createdAt: "x", templateUsed: "role_hiring" } }),
  ]);
  it("computes reply, positive and outcome rates against delivered", () => {
    expect(quality.playbook.delivered).toBe(3);
    expect(quality.playbook.byTemplate.founder_startup?.replyRate).toBe(1);
    expect(quality.playbook.byTemplate.role_hiring?.delivered).toBe(2);
    expect(quality.playbook.byTemplate.role_hiring?.positiveReplyRate).toBeCloseTo(0.5);
    expect(quality.playbook.byTemplate.role_hiring?.outcomeRate).toBeCloseTo(0.5);
    expect(quality.playbook.bySource.email_hiring?.replyRate).toBeCloseTo(0.5);
  });
});
