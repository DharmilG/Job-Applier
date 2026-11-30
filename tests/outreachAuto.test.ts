/** Milestone 18 outreach, all offline: dork extraction, MX/cooldown, eval-gated pacing and bounces. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS } from "../src/config.js";
import { loadProfile } from "../src/profile/schema.js";
import { emailHiringGlobalQuery, extractHiringEmail, packQuery, routeEmailHiring, type DorkResult } from "../src/sources/searchDorks.js";
import { checkMx, verifyOutreachTarget } from "../src/outreach/verify.js";
import { pauseState, runOutreach } from "../src/outreach/autoSend.js";
import { recordOutreachBounce } from "../src/run/inbox.js";
import { loadOutreach } from "../src/sources/xDiscover.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";
import { COMPOSE_TOKEN_EXPIRED, type ComposeClient } from "../src/mail/gmail.js";
import type { JevClient } from "../src/jev/client.js";

const base = loadProfile(PATHS.profileExample);
const NOW = new Date("2026-11-29T09:00:00Z");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const resolver = async () => [{ exchange: "mail.example.invalid", priority: 10 }];
const badResolver = async (): Promise<{ exchange: string; priority: number }[]> => { throw new Error("ENOTFOUND"); };

function lead(over: Partial<OutreachEntry> = {}): OutreachEntry {
  return {
    id: "e1", tweetUrl: "https://example.invalid/jobs/1", founderHandle: "example", company: "Example Labs",
    domain: "example.invalid", sourceKind: "email_hiring", email: "founder@example.invalid",
    contacts: [], people: [], atsLinks: [], resumeVariant: "default", followUps: [], followUpCount: 0, sendStatus: "none",
    roleSummary: "Backend engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
  };
}

function setup(leads: OutreachEntry[] = [lead()], policy: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-auto-"));
  dirs.push(dir);
  const resume = path.join(dir, "resume.pdf");
  writeFileSync(resume, "%PDF-1.4 test");
  const profile = { ...base, resume: { ...base.resume, path: resume } };
  const outreach = path.join(dir, "outreach.json");
  const csv = path.join(dir, "outreach.csv");
  const policyFile = path.join(dir, "policy.json");
  const pauses = path.join(dir, "pauses.json");
  const mx = path.join(dir, "mx.json");
  writeFileSync(outreach, JSON.stringify(XOutreachFile.parse({ entries: leads })));
  writeFileSync(policyFile, JSON.stringify({ version: 1, mode: "manual", outreachAutoSend: false, ...policy }));
  return { dir, profile, outreach, csv, policyFile, pauses, mx, files: { outreach, csv, policy: policyFile, pauses, mxCache: mx } };
}

function fakeJev(): JevClient {
  return {
    decide: async () => ({
      is_personalized_to_company: { type: "noul", noul: 0.9 }, matches_candidate_stack: { type: "noul", noul: 0.9 },
      sounds_like_spam_or_template: { type: "noul", noul: 0.05 }, professional_and_concise: { type: "noul", noul: 0.9 },
    }),
  } as unknown as JevClient;
}

const fakeCompose = (fail = "") => {
  const drafts: string[] = [];
  const sends: string[] = [];
  const client: ComposeClient = {
    createDraft: async (raw) => { drafts.push(raw); return { id: "d1", messageId: "thread-1" }; },
    sendMessage: async (raw) => { if (fail) throw new Error(fail); sends.push(raw); return { id: "m1", threadId: "thread-1" }; },
  };
  return { client, drafts, sends };
};

describe("email_hiring dork", () => {
  it("builds direct-email queries for India and global remote", () => {
    expect(packQuery("email_hiring", "2026-11-20")).toMatch(/send your resume/);
    expect(packQuery("email_hiring", "2026-11-20")).toContain("-senior");
    expect(packQuery("email_hiring", "2026-11-20")).toContain("after:2026-11-20");
    expect(emailHiringGlobalQuery("2026-11-20")).toContain('-"US only"');
    expect(emailHiringGlobalQuery("2026-11-20")).toContain("remote");
  });

  it("extracts a real recipient and filters aliases and image assets", () => {
    expect(extractHiringEmail("Send your resume to founder@acme.invalid")).toBe("founder@acme.invalid");
    expect(extractHiringEmail("noreply@acme.invalid support@acme.invalid founder@acme.invalid")).toBe("founder@acme.invalid");
    expect(extractHiringEmail("logo@2x.png")).toBeNull();
  });

  it("routes posts once by recipient and canonical URL", () => {
    const { dir } = setup([]);
    const results: DorkResult[] = [
      { url: "https://example.invalid/post/1?utm=x", title: "Backend intern", snippet: "Send your resume to hiring@acme.invalid", pack: "email_hiring" },
      { url: "https://example.invalid/post/2", title: "Backend intern", snippet: "Send your resume to hiring@acme.invalid", pack: "email_hiring" },
    ];
    const first = routeEmailHiring(results, { outreach: path.join(dir, "outreach.json"), csv: path.join(dir, "outreach.csv") }, NOW);
    const second = routeEmailHiring(results, { outreach: path.join(dir, "outreach.json"), csv: path.join(dir, "outreach.csv") }, NOW);
    expect(first.outreachAdded).toBe(1);
    expect(second.outreachAdded).toBe(0);
    expect(loadOutreach(path.join(dir, "outreach.json")).entries[0]?.sourceKind).toBe("email_hiring");
  });
});

describe("MX and cooldown guards", () => {
  it("checks MX through an injected resolver and caches it for 24h", async () => {
    const { mx } = setup([]);
    const spy = vi.fn(resolver);
    expect(await checkMx("good.invalid", { resolver: spy, now: NOW, cacheFile: mx })).toBe("valid");
    expect(await checkMx("good.invalid", { resolver: spy, now: NOW, cacheFile: mx })).toBe("valid");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await checkMx("bad.invalid", { resolver: badResolver, now: NOW, cacheFile: mx })).toBe("invalid");
  });

  it("rejects a bad recipient, an already-contacted address and a 14-day company cooldown", async () => {
    const { mx } = setup([]);
    const opts = { resolver, now: NOW, cacheFile: mx };
    expect((await verifyOutreachTarget(lead({ email: "noreply@one.invalid" }), [], opts)).reason).toBe("blocked_recipient");
    const first = lead({ email: "a@one.invalid" });
    const contacted = lead({ id: "other", email: "a@one.invalid", status: "emailed", followUpCount: 1 });
    expect((await verifyOutreachTarget(first, [first, contacted], opts)).reason).toBe("already_contacted_recipient");
    const second = lead({ email: "c@two.invalid" });
    const cooled = lead({ id: "other", email: "b@two.invalid", lastContactedAt: NOW.toISOString() });
    expect((await verifyOutreachTarget(second, [second, cooled], opts)).reason).toBe("company_cooldown_active");
    expect((await verifyOutreachTarget(first, [first], opts)).ok).toBe(true);
  });
});

describe("paced outreach runner", () => {
  const deps = (compose: ComposeClient) => ({
    now: () => NOW, resolver, jev: fakeJev(), compose, sleep: async () => undefined, jitter: () => 0,
    draft: async () => ({
      subject: "Backend intern",
      body: "hi, i am a backend intern and i build production web services in my spare time. my main stack is node and typescript and react and postgres and redis and python and go. i built an e-commerce platform with a clear separation between the api and the storefront, and i added caching for the catalog and a simple order flow. i also built a stock predictor that cleans data, trains a small model and explains the result in plain language. your product looks practical and i would like to help with the backend work. thanks for reading.",
      resumeVariant: "default" as const,
    }),
  });

  it("drafts only in manual mode and never sends", async () => {
    const s = setup();
    const { client, drafts, sends } = fakeCompose();
    const summary = await runOutreach({ count: 1, files: s.files }, { ...deps(client), profile: s.profile });
    expect(summary.mode).toBe("manual");
    expect(summary.autoSendEnabled).toBe(false);
    expect(summary.sent).toBe(0);
    expect(summary.drafted).toBe(1);
    expect(drafts).toHaveLength(1);
    expect(sends).toHaveLength(0);
  });

  it("only auto-sends when both mode and outreachAutoSend are on", async () => {
    const s = setup([lead()], { mode: "auto", outreachAutoSend: true });
    const { client, sends } = fakeCompose();
    const summary = await runOutreach({ count: 1, files: s.files }, { ...deps(client), profile: s.profile });
    expect(summary.autoSendEnabled).toBe(true);
    expect(summary.sent).toBe(1);
    expect(sends).toHaveLength(1);
    const stored = loadOutreach(s.outreach).entries[0];
    expect(stored?.rfcMessageId).toMatch(/^<.*@jev\.local>$/);
    expect(stored?.followUps[0]?.deliveryTier).toBe("tier3_send");
  });

  it("sets In-Reply-To and References from the persisted Message-ID on a follow-up", async () => {
    const s = setup([lead({ followUps: [{ sentAt: "2026-11-20T10:00:00Z", subject: "hi", deliveryTier: "tier3_send", rfcMessageId: "<prev@jev.local>" }] })]);
    const { client, drafts } = fakeCompose();
    // A follow-up must fit the short follow-up template, so the run uses a short body.
    const summary = await runOutreach({ count: 1, files: s.files }, {
      ...deps(client),
      draft: async () => ({
        subject: "Re: hi",
        body: "Hi Example Labs team,\nJust following up on my previous email about Backend engineer.\n\nI'm still interested because the role matches my backend work, and I thought my experience with the e-commerce platform might be worth considering.\n\nWould this be relevant to your team at the moment?\nThanks,\nAda Lovelace",
        resumeVariant: "default" as const,
      }),
      profile: s.profile,
    });
    const raw = Buffer.from(drafts[0] ?? "", "base64url").toString("utf8");
    if (!raw) console.log("HELD=" + JSON.stringify(summary.held));
    expect(raw).toContain("In-Reply-To: <prev@jev.local>");
    expect(raw).toContain("References: <prev@jev.local>");
  });

  it("stops at the daily cap", async () => {
    const s = setup([
      lead({ id: "e1", email: "a@one.invalid", domain: "one.invalid" }),
      lead({ id: "e2", email: "b@two.invalid", domain: "two.invalid" }),
    ], { mode: "auto", outreachAutoSend: true, outreachDailyCap: 1 });
    const { client, sends } = fakeCompose();
    const summary = await runOutreach({ count: 2, files: s.files }, { ...deps(client), profile: s.profile });
    expect(summary.sent).toBe(1);
    expect(sends).toHaveLength(1);
    expect(summary.held.some((h) => /cap/i.test(h.reason))).toBe(true);
  });

  it("pauses gracefully on invalid_grant without changing the lead's state", async () => {
    const s = setup([lead()], { mode: "auto", outreachAutoSend: true });
    const { client } = fakeCompose("invalid_grant");
    const summary = await runOutreach({ count: 1, files: s.files }, { ...deps(client), profile: s.profile });
    expect(summary.paused).toContain("connect-compose");
    expect(pauseState(NOW, s.pauses).paused).toBe(true);
    expect(pauseState(NOW, s.pauses).reason).toBe(COMPOSE_TOKEN_EXPIRED);
    expect(loadOutreach(s.outreach).entries[0]?.status).toBe("new");
  });

  it("uses a public contact email when the lead has no top-level recipient", async () => {
    const s = setup([lead({ email: "", contacts: [
      { email: "founder@example.invalid", roleKind: "founder", sourceUrl: "https://example.invalid", foundAt: "2026-11-01" },
    ] })]);
    const { client, drafts } = fakeCompose();
    const summary = await runOutreach({ count: 1, files: s.files }, { ...deps(client), profile: s.profile });
    expect(summary.held.some((h) => h.reason === "invalid_email")).toBe(false);
    expect(drafts).toHaveLength(1);
    expect(loadOutreach(s.outreach).entries[0]?.email).toBe("founder@example.invalid");
  });
});

describe("read-only bounce handling", () => {
  it("marks leads bounced and pauses automated sending after two bounces", () => {
    const s = setup([
      lead({ id: "b1", email: "a@one.invalid", domain: "one.invalid", status: "emailed", replyMessageId: undefined }),
      lead({ id: "b2", email: "b@two.invalid", domain: "two.invalid", status: "emailed", replyMessageId: undefined }),
    ], { outreachMaxBouncesPerDay: 2 });
    const dsn = (id: string) => ({ id, from: "mailer-daemon@googlemail.com", fromName: "Mail Delivery Subsystem", subject: "Delivery Status Notification", snippet: "550 5.1.1 Address not found", receivedAt: NOW.getTime() });
    expect(recordOutreachBounce("b1", dsn("dsn-1"), { outreach: s.outreach, outreachCsv: s.csv, pauses: s.pauses, policy: s.policyFile })).toBe(true);
    expect(pauseState(NOW, s.pauses).paused).toBe(false);
    expect(recordOutreachBounce("b2", dsn("dsn-2"), { outreach: s.outreach, outreachCsv: s.csv, pauses: s.pauses, policy: s.policyFile })).toBe(true);
    expect(pauseState(NOW, s.pauses).paused).toBe(true);
    const entries = loadOutreach(s.outreach).entries;
    expect(entries.filter((e) => e.status === "bounced")).toHaveLength(2);
  });
});
