/** Public discovery, research, draft gates and delivery tiers, all offline. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GMAIL, PATHS } from "../src/config.js";
import { MemoryStore } from "../src/accounts/secrets.js";
import { Secret } from "../src/util/redact.js";
import { gmailComposeClient } from "../src/mail/gmail.js";
import { extractEmails, extractPeople, normalizeDomain, splitDomains } from "../src/outreach/findContacts.js";
import { researchFromText } from "../src/outreach/research.js";
import { checkDraft, draftEmail, manualDraftHint } from "../src/outreach/draftEmail.js";
import { deliver } from "../src/outreach/delivery.js";
import { deterministicSlots, renderPlaybookOutreach } from "../src/outreach/playbook.js";
import { loadOutreach } from "../src/sources/xDiscover.js";
import { candidatesForOutreach } from "../src/mail/status.js";
import { buildOutreach } from "../src/report/data.js";
import { localDay } from "../src/run/daily.js";
import { loadProfile } from "../src/profile/schema.js";
import type { OutreachEntry } from "../src/sources/xSchema.js";

const fixture = path.join(process.cwd(), "tests", "fixtures", "company-page.html");
const html = readFileSync(fixture, "utf8");
const profile = loadProfile(PATHS.profileExample);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete process.env.WRITER_BACKEND;
});

function setup(sendEnabled = false, cap = 10) {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-outreach-"));
  dirs.push(dir);
  const outreach = path.join(dir, "outreach.json");
  const csvFile = path.join(dir, "outreach.csv");
  const policy = path.join(dir, "policy.json");
  writeFileSync(policy, JSON.stringify({ version: 1, outreachSendEnabled: sendEnabled, outreachDailyCap: cap }));
  return { outreach, csvFile, policy, files: { outreach, csv: csvFile, policy } };
}

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => ({
  id: "domain:example.invalid", tweetUrl: "https://example.invalid", founderHandle: "example", company: "Example Labs",
  domain: "example.invalid", sourceKind: "manual_domain", email: "founders@example.invalid",
  contacts: [], people: [], atsLinks: [], resumeVariant: "default", followUps: [], followUpCount: 0, sendStatus: "none",
  roleSummary: "Backend engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
});

describe("public contact and people discovery", () => {
  it("normalizes domains and deduplicates a pasted list", () => {
    expect(normalizeDomain("https://www.sarvam.ai/about")).toBe("sarvam.ai");
    expect(splitDomains("sarvam.ai\ncomposio.dev, sarvam.ai")).toEqual(["sarvam.ai", "composio.dev"]);
  });

  it("keeps founder/HR emails and rejects aliases and assets", () => {
    const found = extractEmails(html, "https://example.invalid", "2026-11-28T00:00:00Z");
    expect(found.map((c) => c.email)).toContain("founders@example.invalid");
    expect(found.map((c) => c.email)).toContain("careers@example.invalid");
    expect(found.map((c) => c.email)).not.toContain("noreply@example.invalid");
    expect(found.some((c) => c.email.includes("@2x.png"))).toBe(false);
    expect(found.find((c) => c.email.startsWith("careers"))?.roleKind).toBe("hiring");
  });

  it("extracts public profile links for referral outreach", () => {
    const people = extractPeople(html, "https://example.invalid");
    expect(people.some((p) => p.platform === "linkedin" && p.profileUrl.includes("linkedin.com/in"))).toBe(true);
    expect(people.some((p) => p.platform === "github")).toBe(true);
    expect(people.some((p) => p.platform === "x")).toBe(true);
  });

  it("builds a capped, zod-valid research brief", () => {
    const brief = researchFromText("We are a team building a Go and PostgreSQL platform. We are hiring interns. ".repeat(200), ["https://example.invalid"], () => new Date("2026-11-28T00:00:00Z"));
    expect(brief.fetchedAt).toBe(new Date("2026-11-28T00:00:00Z").toISOString());
    expect(brief.companySummary.length).toBeLessThanOrEqual(2000);
    expect(brief.sources).toEqual(["https://example.invalid"]);
  });
});

describe("draft quality gates", () => {
  it("accepts a truthful concise draft and rejects invented claims and slop", () => {
    checkDraft({ subject: "Backend internship", body: "I built a backend with TypeScript and PostgreSQL." }, profile, "initial");
    expect(() => checkDraft({ subject: "Backend", body: "I built ZetaCorp in 47 weeks." }, profile, "initial")).toThrow(/profile does not say/);
    expect(() => checkDraft({ subject: "Hello", body: "I am excited to apply to your company." }, profile, "initial")).toThrow(/machine-written/);
    expect(() => checkDraft({ subject: "Hello", body: "I build things. ".repeat(60) }, profile, "initial")).toThrow(/word limit/);
  });

  it("uses the interactive fallback with no model call", async () => {
    process.env.WRITER_BACKEND = "human";
    expect(manualDraftHint()).toMatch(/your CLI/);
    await expect(draftEmail({ kind: "initial", company: "Example", roleSummary: "Backend" }, profile)).rejects.toThrow(/WRITER_BACKEND=human/);
  });
});

describe("delivery tiers", () => {
  it("Tier 1 returns a Gmail compose link and marks manual sent on request", async () => {
    const s = setup();
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [lead()] }));
    const result = await deliver({ id: lead().id, tier: "tier1_manual", to: "", subject: "Hi", body: "Body", markSent: true }, s.files);
    expect(result.composeUrl).toContain("mail.google.com/mail/");
    expect(loadOutreach(s.outreach).entries[0]?.status).toBe("emailed");
    expect(readFileSync(s.csvFile, "utf8")).toContain("emailed");
  });

  it("Tier 2 creates a Gmail draft with the resume attached", async () => {
    const s = setup();
    // The readiness gate re-reads the live profile, so the body is rendered from it too.
    const rendered = renderPlaybookOutreach("role_hiring", deterministicSlots(lead(), loadProfile()), {
      companyName: "Example Labs", roleTitle: "Backend Engineer", projectId: "composable-ecommerce",
      skillPair: ["Node.js", "PostgreSQL"], companyHook: "", followupReason: "",
      dmBlanks: { hookLine: "", skillLine: "" }, commentDraft: "",
    });
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [lead()] }));
    const calls: unknown[] = [];
    const compose = {
      createDraft: async (raw: string) => { calls.push(raw); return { id: "d1", messageId: "t-1" }; },
      sendMessage: async () => ({ id: "m1", threadId: "t-1" }),
    };
    const result = await deliver({ id: lead().id, tier: "tier2_draft", to: "", subject: rendered.subject, body: rendered.body }, s.files, { compose });
    expect(result.attachments).toContain("resume.pdf");
    expect(calls).toHaveLength(1);
    expect(loadOutreach(s.outreach).entries[0]?.draftId).toBe("d1");
  });

  it("Tier 2 refuses a draft that cannot pass the readiness gates", async () => {
    const s = setup();
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [lead()] }));
    const compose = { createDraft: async () => ({ id: "d1", messageId: "t-1" }), sendMessage: async () => ({ id: "m1", threadId: "t-1" }) };
    // The incomplete scratch blank and the invented filler from the screenshots.
    await expect(deliver({
      id: lead().id, tier: "tier2_draft", to: "", subject: "Software Engineer at Example Labs",
      body: "Hi Example Labs team,\nI've worked on Composable E-Commerce Platform, where I . Here's my work for context — code and a short demo are available on request.",
    }, s.files, { compose })).rejects.toThrow(/send-ready/);
    expect(loadOutreach(s.outreach).entries[0]?.draftId).toBeUndefined();
  });

  it("Tier 2 refuses a training institute lead", async () => {
    const s = setup();
    const bad = lead({ company: "Ascent Courses", domain: "ascentcourses.com", email: "info@ascentcourses.com" });
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [bad] }));
    const compose = { createDraft: async () => ({ id: "d1", messageId: "t-1" }), sendMessage: async () => ({ id: "m1", threadId: "t-1" }) };
    await expect(deliver({ id: bad.id, tier: "tier2_draft", to: "", subject: "A role", body: "Body" }, s.files, { compose }))
      .rejects.toThrow(/training institute/);
    expect(loadOutreach(s.outreach).entries[0]?.draftId).toBeUndefined();
  });

  it("Tier 3 stays blocked unless enabled and approved, then respects the cap", async () => {
    const s = setup(true);
    const unapproved = lead();
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [unapproved] }));
    const compose = { createDraft: async () => ({ id: "d1", messageId: "t1" }), sendMessage: async () => ({ id: "m1", threadId: "t1" }) };
    await expect(deliver({ id: unapproved.id, tier: "tier3_send", to: "", subject: "Hi", body: "Body" }, s.files, { compose })).rejects.toThrow(/approve/);
    const approved = lead({ draft: { subject: "Hi", body: "Body", kind: "initial", createdAt: "2026-11-28T00:00:00Z", approved: true } });
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [approved] }));
    const result = await deliver({ id: approved.id, tier: "tier3_send", to: "", subject: "Hi", body: "Body" }, s.files, { compose });
    expect(result.messageId).toBe("m1");
    expect(loadOutreach(s.outreach).entries[0]?.followUpCount).toBe(1);

    const capped = setup(true, 1);
    const used = lead({ draft: approved.draft, followUps: [{ sentAt: `${localDay(new Date())}T12:00:00.000Z`, subject: "Hi", deliveryTier: "tier3_send" }], followUpCount: 1 });
    writeFileSync(capped.outreach, JSON.stringify({ version: 1, entries: [used] }));
    await expect(deliver({ id: used.id, tier: "tier3_send", to: "", subject: "Hi", body: "Body" }, capped.files, { compose })).rejects.toThrow(/cap/);
  });
});

describe("replies and sorting", () => {
  it("matches a thread id before name heuristics", () => {
    const withThread = lead({ threadId: "thread-9" });
    const mail = { id: "m1", from: "someone@gmail.com", fromName: "Unknown", subject: "Re: Hi", snippet: "Yes", receivedAt: Date.now(), threadId: "thread-9" };
    expect(candidatesForOutreach(mail, [withThread]).map((e) => e.id)).toEqual([withThread.id]);
  });

  it("sorts by follow-up count without flagging overdue leads", () => {
    const s = setup();
    writeFileSync(s.outreach, JSON.stringify({ version: 1, entries: [
      lead({ id: "a", followUpCount: 0 }), lead({ id: "b", followUpCount: 3, lastContactedAt: "2026-11-20" }),
    ] }));
    expect(buildOutreach(s.outreach, "followUps").map((e) => e.id)).toEqual(["b", "a"]);
    expect(buildOutreach(s.outreach, "lastContacted").map((e) => e.id)).toEqual(["b", "a"]);
  });
});

describe("Gmail compose scope isolation", () => {
  it("keeps the readonly and compose tokens in different secret-store items", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-gmail-scope-"));
    dirs.push(dir);
    const file = path.join(dir, "gmail.json");
    writeFileSync(file, JSON.stringify({ clientId: "client.apps.googleusercontent.com", email: "candidate@example.invalid", connectedAt: "2026-11-28T00:00:00Z" }));
    const store = new MemoryStore();
    store.set(GMAIL.refreshTokenItem, new Secret("readonly-token"));
    store.set(GMAIL.clientSecretItem, new Secret("client-secret"));
    const seen: string[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "access-token", expires_in: 3600 }), { status: 200 });
      seen.push(String((init?.headers as Record<string, string>)?.authorization ?? ""));
      return new Response(JSON.stringify({ id: "d1", threadId: "t1" }), { status: 200 });
    }) as typeof fetch;
    const client = gmailComposeClient(store, { file, fetcher });
    await expect(client?.createDraft("raw")).rejects.toThrow(/connect-compose/);
    expect(seen).toHaveLength(0);
    store.set(GMAIL.composeRefreshTokenItem, new Secret("compose-token"));
    await client?.createDraft("raw");
    expect(seen[0]).toBe("Bearer access-token");
  });
});
