/** Milestone 24: placeholder URLs, salutation/template coherence, prose and delivery hygiene. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ProfileSchema } from "../src/profile/schema.js";
import { greetingFor, renderPlaybookOutreach, deterministicSlots, type PlaybookSlots } from "../src/outreach/playbook.js";
import { hasPlaceholderUrl, playbookProblems } from "../src/outreach/playbookEval.js";
import { isRoleInbox, classifyRecipientEmail, verifiedFirstName } from "../src/outreach/recipientGuard.js";
import { runDraftEval } from "../src/analytics/draftEvalSuite.js";
import type { OutreachEntry } from "../src/sources/xSchema.js";

const profile = ProfileSchema.parse(JSON.parse(readFileSync(new URL("../data/profile.example.json", import.meta.url), "utf8")));

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => ({
  id: "e1", tweetUrl: "https://example.invalid/1", founderHandle: "acme", company: "Acme", domain: "acme.invalid",
  sourceKind: "email_hiring", email: "careers@acme.invalid", contacts: [], people: [], atsLinks: [],
  resumeVariant: "default", followUps: [], followUpCount: 0, sendStatus: "none", roleSummary: "Backend engineer",
  status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
});

const slots = (over: Partial<PlaybookSlots> = {}, contacts: any[] = []): PlaybookSlots => ({
  ...deterministicSlots(lead(contacts.length ? { contacts } : {}), profile),
  portfolioUrl: "https://portfolio.invalid", githubUrl: "https://git.invalid",
  linkedinUrl: "https://li.invalid", ...over,
});

const goodBlanks = {
  productObservation: "the engineering work described in the posting",
  selectedProjectName: deterministicSlots(lead(), profile).verifiedProjects[0] ?? "Composable E-Commerce Platform",
  relevanceLine: "I have spent the last year building backend services with node, typescript and postgresql, including caching and API design for a storefront project. That work taught me how to keep endpoints fast and data models simple, which is the kind of engineering your team needs.",
  followupReason: "the role matches my backend work",
  dmBlanks: { hookLine: "hi", skillLine: "I build APIs" },
  commentDraft: "useful",
};

describe("placeholder URL guard", () => {
  it("rejects .invalid, .example, example.com, localhost and bracket placeholders", () => {
    expect(hasPlaceholderUrl("Portfolio: https://portfolio.invalid")).toBe(true);
    expect(hasPlaceholderUrl("https://acme.example")).toBe(true);
    expect(hasPlaceholderUrl("https://example.com")).toBe(true);
    expect(hasPlaceholderUrl("http://localhost:3000")).toBe(true);
    expect(hasPlaceholderUrl("see [portfolio]")).toBe(true);
    expect(hasPlaceholderUrl("https://github.com/real")).toBe(false);
  });
  it("flags a placeholder link inside a rendered draft", () => {
    const rendered = renderPlaybookOutreach("role_hiring", slots(), goodBlanks);
    expect(playbookProblems({ subject: rendered.subject, body: rendered.body, kind: "initial", selectedProject: goodBlanks.selectedProjectName }, profile).join(" ")).toMatch(/placeholder or invalid URL/);
  });
});

describe("recipient, salutation and template coherence", () => {
  it("classifies role inboxes and personal inboxes", () => {
    expect(isRoleInbox("careers@acme.invalid")).toBe(true);
    expect(isRoleInbox("hapt@odoo.com")).toBe(false);
    expect(classifyRecipientEmail("hapt@odoo.com", "odoo.com")).toBe("auto_ok");
  });
  it("uses the coherent salutation for each inbox type", () => {
    expect(greetingFor("", "acme", "careers@acme.invalid")).toBe("Hi Acme team,");
    expect(greetingFor("Harshil", "acme", "hapt@acme.invalid")).toBe("Hi Harshil,");
    expect(greetingFor("hapt-odoo", "acme", "hapt@acme.invalid")).toBe("Hi there,");
    expect(greetingFor("Jira", "acme", "x@acme.invalid")).toBe("Hi there,");
  });
  it("resolves a verified first name but not a username or a role word", () => {
    expect(verifiedFirstName("Harshil Patel", "acme")).toBe("Harshil");
    expect(verifiedFirstName("hapt-odoo", "acme")).toBeNull();
    expect(verifiedFirstName("Careers", "acme")).toBeNull();
  });
  it("renders Template 3 without a parenthetical dump and with a LinkedIn link cap", () => {
    const rendered = renderPlaybookOutreach("referral", slots(), goodBlanks);
    expect(rendered.body).toContain("I've also built");
    expect(rendered.body).not.toMatch(/\(\s*I have spent/);
    for (const t of ["founder_startup", "role_hiring", "referral"]) {
      const r = renderPlaybookOutreach(t as any, slots(), goodBlanks);
      expect((r.body.match(/https?:\/\//g) ?? []).length).toBeLessThanOrEqual(2);
    }
  });
});

describe("draft eval suite", () => {
  it("marks a coherent draft ready and lists failures otherwise", () => {
    const rendered = renderPlaybookOutreach("role_hiring", slots({ portfolioUrl: "https://example.invalid", linkedinUrl: "https://example.invalid" }), goodBlanks);
    const readyEntry = lead({
      email: "hapt@acme.invalid", contacts: [{ email: "hapt@acme.invalid", roleKind: "engineering", sourceUrl: "https://acme.invalid", foundAt: "x", name: "Harshil Patel" }],
      draft: { subject: rendered.subject, body: rendered.body.replace("https://example.invalid", "https://portfolio.invalid"), kind: "initial", createdAt: "x", approved: true, templateUsed: "role_hiring", writerUsed: "antigravity" },
      draftId: "d1", sendStatus: "drafted",
      draftEval: { passed: true, reasons: [], scores: {}, evaluatedAt: "x" },
    });
    const summary = runDraftEval([readyEntry], profile);
    expect(summary.evaluated).toBe(1);
    expect(summary.details[0]?.checks.recipient_suitability).toBe(true);
    const weak = lead({
      email: "jira@acme.invalid",
      draft: { subject: rendered.subject, body: rendered.body, kind: "initial", createdAt: "x", approved: false, templateUsed: "referral", writerUsed: "x" },
    });
    const weakOut = runDraftEval([weak], profile);
    expect(weakOut.details[0]?.checks.recipient_suitability).toBe(false);
  });
});