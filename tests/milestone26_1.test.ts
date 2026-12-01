/**
 * Milestone 26.1: the verified company hook reaches Template 3 sentence 1, and the manual
 * Tier-2 draft gate is separated from the strict auto-send gate. All offline and sanitized.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnv } from "../src/config.js";
import { loadProfile } from "../src/profile/schema.js";
import { deterministicSlots, renderPlaybookOutreach, verifiedCompanyHook, type PlaybookSlots } from "../src/outreach/playbook.js";
import { playbookProblems } from "../src/outreach/playbookEval.js";
import { runDraftEval, CHECKS, DETERMINISTIC_CHECKS } from "../src/analytics/draftEvalSuite.js";
import { runOutreach } from "../src/outreach/autoSend.js";
import { evalOutreachDraft, weakestKevScore, AUTO_SEND_KEV_GATE } from "../src/outreach/evalDraft.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";
import { MemoryStore } from "../src/accounts/secrets.js";
import type { ComposeClient } from "../src/mail/gmail.js";
import type { JevClient } from "../src/jev/client.js";

loadEnv();
const profile = loadProfile();
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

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

/** A lead whose research brief carries a verbatim product sentence. */
const WITH_BRIEF: Partial<OutreachEntry> = {
  researchBrief: {
    companySummary: "Acme is a practical developer platform for small engineering teams that removes a repeated workflow problem.",
    productNotes: "The Acme Platform gives engineering teams one place to run their builds.",
    stackHints: "TypeScript Node.js React",
    hiringNotes: "", sources: ["https://acme.invalid/about"], fetchedAt: "2026-11-01",
  },
};

const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe("Template 3 injects the verified company hook", () => {
  it("puts the hook in sentence 1 of a role-less referral", () => {
    const entry = lead({ ...WITH_BRIEF, company: "sarvam ai", domain: "sarvam.ai", roleSummary: "", sourceKind: "manual_domain", email: "vinayak@sarvam.ai" });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    const first = r.body.split("\n").find((l) => l.includes("engineering team")) ?? "";
    expect(first).toBe("I noticed you work on the engineering team at Sarvam AI and I've been following your work on a practical developer platform.");
    // The words come from the lead's own public pages, so the phrase is verified.
    expect(verifiedCompanyHook(entry)).toBe("a practical developer platform");
    expect(countWords(r.body)).toBeGreaterThanOrEqual(85);
    expect(countWords(r.body)).toBeLessThanOrEqual(140);
    expect(r.body).not.toContain("—");
    expect(r.body).not.toContain("–");
    expect((r.body.match(/https?:\/\//g) ?? []).length).toBe(1);
    expect(r.body.split(/\n\s*\n/).filter((p) => p.trim())).toHaveLength(4);
    expect(playbookProblems({ ...r, kind: "initial" }, profile, entry)).toEqual([]);
  });

  it("puts the hook in sentence 1 of a named-role referral", () => {
    const entry = lead({ ...WITH_BRIEF, roleSummary: "Backend Engineer" });
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks());
    expect(r.body).toContain("I came across the Backend Engineer opening at Acme, noticed that you work there, and I've been following your work on ");
    expect(r.body).toContain("a practical developer platform.");
    expect(countWords(r.body)).toBeGreaterThanOrEqual(85);
    expect(countWords(r.body)).toBeLessThanOrEqual(140);
    expect(r.body.split(/\n\s*\n/).filter((p) => p.trim())).toHaveLength(4);
  });

  it("falls back to the plain opening sentence with no trailing clause", () => {
    for (const role of ["Backend Engineer", ""]) {
      const entry = lead({ roleSummary: role });
      const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks({ companyHook: "" }));
      // Sentence 1 is the line after the greeting, and it closes cleanly on its own.
      const opening = r.body.split("\n").slice(1).find((l) => l.length > 10) ?? "";
      expect(opening.endsWith(".")).toBe(true);
      expect(opening).not.toContain("I've been following");
      expect(opening).not.toContain("your work on ");
      expect(r.body).not.toMatch(/\s+\.|\s*,\s*\./);
      expect(playbookProblems({ ...r, kind: "initial" }, profile, entry)).toEqual([]);
    }
  });

  it("prefers a hook derived verbatim from the brief over the writer's wording", () => {
    const entry = lead({ ...WITH_BRIEF });
    expect(verifiedCompanyHook(entry)).toBe("a practical developer platform");
    const r = renderPlaybookOutreach("referral", slotsFor(entry), blanks({ companyHook: "some invented phrase about nothing" }));
    expect(r.body).toContain("a practical developer platform.");
    expect(r.body).not.toContain("some invented phrase");
  });

  it("returns an empty hook when the brief has no clean product sentence", () => {
    expect(verifiedCompanyHook(lead())).toBe("");
    expect(verifiedCompanyHook(lead({ researchBrief: { companySummary: "Log In Sign Up Contact Us Menu Skip", productNotes: "", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" } }))).toBe("");
  });
});

describe("manual Tier-2 draft gate is split from the auto-send gate", () => {
  const fakeJev = (personalization: number, stack = 0.9, spam = 0.10, professional = 0.9) => ({
    decide: async () => ({
      is_personalized_to_company: { type: "noul", noul: personalization },
      matches_candidate_stack: { type: "noul", noul: stack },
      sounds_like_spam_or_template: { type: "noul", noul: spam },
      professional_and_concise: { type: "noul", noul: professional },
    }),
  }) as unknown as JevClient;

  const fakeCompose = () => {
    const drafts: string[] = [];
    const sends: string[] = [];
    const client: ComposeClient = {
      createDraft: async (raw) => { drafts.push(raw); return { id: "d1", messageId: "t-1" }; },
      sendMessage: async (raw) => { sends.push(raw); return { id: "m1", threadId: "t-1" }; },
    };
    return { client, drafts, sends };
  };

  const setup = (leads: OutreachEntry[], policy: Record<string, unknown> = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-m261-"));
    dirs.push(dir);
    const resume = path.join(dir, "resume.pdf");
    writeFileSync(resume, "%PDF-1.4 test");
    const localProfile = { ...profile, resume: { ...profile.resume, path: resume } };
    const files = { outreach: path.join(dir, "o.json"), csv: path.join(dir, "o.csv"), policy: path.join(dir, "p.json"), pauses: path.join(dir, "pauses.json"), mxCache: path.join(dir, "mx.json") };
    writeFileSync(files.outreach, JSON.stringify(XOutreachFile.parse({ entries: leads })));
    writeFileSync(files.policy, JSON.stringify({ version: 1, mode: "manual", outreachAutoSend: false, ...policy }));
    return { files, localProfile };
  };

  const runOnce = async (leads: OutreachEntry[], policy: Record<string, unknown>, personalization: number) => {
    const s = setup(leads, policy);
    const { client, drafts, sends } = fakeCompose();
    const summary = await runOutreach({ count: leads.length, files: s.files }, {
      now: () => new Date("2026-11-30T09:00:00Z"), resolver: async () => [{ exchange: "mail.acme.invalid", priority: 10 }],
      jev: fakeJev(personalization), compose: client, profile: s.localProfile,
      sleep: async () => undefined, jitter: () => 0,
      draft: async () => ({ subject: "Backend Engineer at Acme", body: READY_BODY, resumeVariant: "default" as const }),
    });
    return { summary, drafts, sends, files: s.files };
  };

  /** A body that clears every one of the eight deterministic checks. */
  const READY_BODY = [
    "Hi Acme team,",
    "I came across the Backend Engineer opportunity at Acme and wanted to reach out directly.",
    "",
    "I'm a full stack developer with hands-on experience in TypeScript and Node.js. I've worked on Composable E-Commerce Platform, where I built the storefront APIs, the order flow and catalog caching that keep the checkout path fast under load. Most recently, I interned as a backend engineer at Opal Works (through Nov 2026), building and maintaining production web services.",
    "",
    "Are you still considering candidates for this position? I'd love to be considered.",
    "",
    "Thanks,",
    "Dharmil Gajjar",
    "Portfolio: https://info-dharmil-gajjar.vercel.app/",
    "LinkedIn: https://www.linkedin.com/in/dharmil-gajjar-8545982a2/",
  ].join("\n");

  it("drafts a Tier 2 Gmail draft in manual mode despite a weak quality score", async () => {
    const { summary, drafts, sends } = await runOnce([lead()], {}, 0.35);
    expect(summary.sent).toBe(0);
    expect(sends).toHaveLength(0);
    expect(drafts).toHaveLength(1);
    expect(summary.held).toEqual([]);
    expect(summary.manualReview).toHaveLength(1);
    expect(summary.manualReview[0]!.note).toContain("manual review: personalization 0.35");
  });

  it("never auto-sends the same draft even when auto-send is enabled", async () => {
    const { summary, drafts, sends } = await runOnce(
      [lead()],
      { mode: "auto", outreachAutoSend: true },
      0.35,
    );
    expect(sends).toHaveLength(0);
    expect(drafts).toHaveLength(0);
    expect(summary.held).toEqual([{ id: "domain:acme.invalid", reason: expect.stringContaining("not personalized") }]);
  });

  it("auto-sends when the score clears the gate", async () => {
    const { summary, sends, drafts } = await runOnce(
      [lead()],
      { mode: "auto", outreachAutoSend: true },
      0.60,
    );
    expect(summary.held).toEqual([]);
    expect(sends).toHaveLength(1);
    expect(drafts).toHaveLength(0);
  });

  it("never drafts a draft that fails a deterministic check, in manual mode", async () => {
    // An em-dash, a broken blank and a training institute each fail a different check.
    const broken = [
      lead({ id: "email:1", company: "Acme", email: "a@acme.invalid", draft: { subject: "s", body: "Hi Acme team,\nI've worked on X, where I . Here's my work for context — code.", kind: "initial", createdAt: "", approved: false } }),
      lead({ id: "email:2", company: "Ascent Courses", email: "b@ascentcourses.com", draft: { subject: "s", body: READY_BODY, kind: "initial", createdAt: "", approved: false } }),
      lead({ id: "email:3", company: "Acme", email: "c@acme.invalid", draft: { subject: "Join Ascent Software Training Institute at...", body: READY_BODY, kind: "initial", createdAt: "", approved: false } }),
      lead({ id: "email:4", company: "Acme", email: "d@acme.invalid", draft: { subject: "s", body: "Hi Acme team,\nHere is https://acme.invalid/portfolio.invalid.", kind: "initial", createdAt: "", approved: false } }),
    ];
    const s = setup(broken, {});
    const { client, drafts, sends } = fakeCompose();
    const summary = await runOutreach({ count: broken.length, files: s.files }, {
      now: () => new Date("2026-11-30T09:00:00Z"), resolver: async () => [{ exchange: "mail.acme.invalid", priority: 10 }],
      jev: fakeJev(0.9), compose: client, profile: s.localProfile,
      sleep: async () => undefined, jitter: () => 0,
      draft: async () => ({ subject: "s", body: READY_BODY, resumeVariant: "default" as const }),
    });
    expect(sends).toHaveLength(0);
    expect(drafts).toHaveLength(0);
    expect(summary.held.length).toBe(broken.length);
    expect(summary.held.every((h) => /where I|em-dash|training|placeholder|ellipsis/i.test(h.reason))).toBe(true);
  });
});

describe("the eval suite reports both readiness counts", () => {
  it("counts manual-draft readiness and auto-send readiness separately", () => {
    // A referral is only ever sent to a named engineer, never to a role inbox.
    const entry = lead({ techStack: [], roleSummary: "Software Engineer", sourceKind: "manual_domain", email: "vinayak@acme.invalid" });
    const rendered = renderPlaybookOutreach("referral", deterministicSlots(entry, profile), blanks());
    const ready = lead({
      ...entry,
      draft: { ...rendered, kind: "initial" as const, createdAt: "", approved: false },
      draftId: "d1",
      draftEval: { passed: true, deterministicPassed: true, kevPassed: true, kevReasons: [], reasons: [], scores: { is_personalized_to_company: 0.6, matches_candidate_stack: 0.7, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }, evaluatedAt: "" },
    });
    const review = lead({
      id: "domain:review.invalid", sourceKind: "manual_domain", email: "ada@acme.invalid",
      draft: { ...rendered, kind: "initial" as const, createdAt: "", approved: false },
      draftId: "d2",
      draftEval: { passed: false, deterministicPassed: true, kevPassed: false, kevReasons: ["not personalized to the company"], reasons: ["not personalized to the company"], scores: { is_personalized_to_company: 0.35, matches_candidate_stack: 0.7, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }, evaluatedAt: "" },
    });
    const summary = runDraftEval([ready, review], profile);
    expect(DETERMINISTIC_CHECKS).toHaveLength(8);
    expect(CHECKS).toHaveLength(9);
    expect(summary.manualDraftReady).toBe(2);
    expect(summary.autoSendReady).toBe(1);
  });

  it("names the weakest score a reviewer should look at first", () => {
    expect(weakestKevScore({ is_personalized_to_company: 0.35, matches_candidate_stack: 0.9, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }).label).toBe("personalization");
    expect(weakestKevScore({ is_personalized_to_company: 0.9, matches_candidate_stack: 0.3, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }).label).toBe("stack");
    expect(weakestKevScore({ is_personalized_to_company: 0.9, matches_candidate_stack: 0.9, sounds_like_spam_or_template: 0.9, professional_and_concise: 0.9 }).label).toBe("spam");
    expect(AUTO_SEND_KEV_GATE).toEqual({ personalizationMin: 0.45, stackMin: 0.55, spamMax: 0.3, professionalMin: 0.7 });
  });

  it("keeps deterministicPassed false but reasons explicit when the model is unreachable", async () => {
    const entry = lead({
      draft: { subject: "Backend Engineer at Acme", body: "Hi Acme team,\nI came across the role and I've worked on the platform.", kind: "initial" as const, createdAt: "", approved: false },
    });
    const broken = { decide: async () => { throw new Error("Kev-4B is not reachable"); } } as unknown as JevClient;
    const dir = mkdtempSync(path.join(tmpdir(), "jev-m261b-"));
    dirs.push(dir);
    const evaluated = await evalOutreachDraft(entry, profile, broken, { outreachFile: path.join(dir, "o.json") });
    expect(evaluated.deterministicPassed).toBe(false);
    expect(evaluated.kevPassed).toBe(false);
    expect(evaluated.passed).toBe(false);
  });
});

describe("scoped draft deletion is untouched by the new gates", () => {
  it("still deletes only a draft the record itself names", async () => {
    const { discardRecordedDraft } = await import("../src/outreach/delivery.js");
    const deleted: string[] = [];
    const store = new MemoryStore();
    const compose = {
      createDraft: async () => ({ id: "d", messageId: "m" }),
      sendMessage: async () => ({ id: "m", threadId: "t" }),
      deleteDraft: async (id: string) => { deleted.push(id); },
    };
    expect(await discardRecordedDraft("r123456", { compose, store })).toBe(true);
    expect(await discardRecordedDraft("user-draft", { compose, store })).toBe(false);
    expect(deleted).toEqual(["r123456"]);
  });
});